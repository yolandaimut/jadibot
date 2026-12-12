// penyimpanan database terisolasi per akun (tenants/<googleUserId>.json) dengan ram cache, atomic write, dan idle eviction
import fs from 'fs';
import path from 'path';
import { SESSIONS_VOLUME_ROOT } from './config.js';
import {
  deleteTenantFromVault,
  scheduleTenantVaultSync,
  syncTenantToVaultImmediate
} from './supabase-vault.js';

export const TENANTS_ROOT_DIR = path.join(SESSIONS_VOLUME_ROOT, 'tenants');

const TENANT_WRITE_DEBOUNCE_MS = 1500;
const TENANT_WRITE_MAX_WAIT_MS = 5000;
const TENANT_IDLE_EVICT_MS = 2 * 60 * 60 * 1000;
const TENANT_EVICT_INTERVAL_MS = 10 * 60 * 1000;

const tenantRamCache = new Map();
let tenantEvictionInterval = null;

// memformat ukuran byte menjadi label ringkas
function formatTenantBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// membersihkan id akun agar aman dari path traversal
export function sanitizeTenantUserId(rawUserId) {
  return String(rawUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

// meresolusi path file json dan cadangan bak milik satu akun
export function resolveTenantFilePaths(rawUserId) {
  const safeId = sanitizeTenantUserId(rawUserId);
  if (!safeId) return null;

  const resolvedRoot = path.resolve(TENANTS_ROOT_DIR);
  const jsonPath = path.resolve(resolvedRoot, `${safeId}.json`);
  const backupPath = path.resolve(resolvedRoot, `${safeId}.bak`);

  if (!jsonPath.startsWith(`${resolvedRoot}${path.sep}`)) return null;
  return { safeId, jsonPath, backupPath };
}

// membersihkan timer penulisan tertunda milik satu entri cache tenant
function clearTenantEntryTimers(cacheEntry) {
  if (!cacheEntry) return;
  if (cacheEntry.flushTimer) {
    clearTimeout(cacheEntry.flushTimer);
    cacheEntry.flushTimer = null;
  }
  if (cacheEntry.maxWaitTimer) {
    clearTimeout(cacheEntry.maxWaitTimer);
    cacheEntry.maxWaitTimer = null;
  }
}

// menulis satu file tenant secara sinkron atomic lengkap dengan salinan bak
function writeTenantDiskSync(cacheEntry) {
  if (!cacheEntry || !cacheEntry.data) return false;
  clearTenantEntryTimers(cacheEntry);

  fs.mkdirSync(TENANTS_ROOT_DIR, { recursive: true });
  const serialized = JSON.stringify(cacheEntry.data);
  const tempPath = `${cacheEntry.jsonPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    fs.writeFileSync(tempPath, serialized, 'utf-8');
    fs.renameSync(tempPath, cacheEntry.jsonPath);
    fs.writeFileSync(cacheEntry.backupPath, serialized, 'utf-8');
    cacheEntry.isDirty = false;
    cacheEntry.lastDiskWriteAt = Date.now();
    return true;
  } catch (writeErr) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // abaikan error pembersihan file sementara
    }
    throw writeErr;
  }
}

// menjalankan penulisan async berurutan per akun agar tidak memblokir event loop
function executeAsyncTenantFlush(cacheEntry) {
  if (!cacheEntry) return Promise.resolve();
  clearTenantEntryTimers(cacheEntry);

  cacheEntry.writePromise = cacheEntry.writePromise
    .then(async () => {
      if (!cacheEntry.data || !cacheEntry.isDirty) return;
      const serialized = JSON.stringify(cacheEntry.data);
      cacheEntry.isDirty = false;

      await fs.promises.mkdir(TENANTS_ROOT_DIR, { recursive: true });
      const tempPath = `${cacheEntry.jsonPath}.${process.pid}.${Date.now()}.tmp`;
      try {
        await fs.promises.writeFile(tempPath, serialized, 'utf-8');
        await fs.promises.rename(tempPath, cacheEntry.jsonPath);
        await fs.promises.writeFile(cacheEntry.backupPath, serialized, 'utf-8');
        cacheEntry.lastDiskWriteAt = Date.now();
        scheduleTenantVaultSync(cacheEntry.safeId);
      } catch (asyncErr) {
        cacheEntry.isDirty = true;
        await fs.promises.unlink(tempPath).catch(() => {});
        console.error(`[TENANT ASYNC FLUSH ERROR:${cacheEntry.safeId}]`, asyncErr.message);
      }
    })
    .catch(() => {});

  return cacheEntry.writePromise;
}

// menjadwalkan penulisan debounced dengan batas tunggu maksimal per akun
function scheduleAsyncTenantFlush(cacheEntry) {
  if (cacheEntry.flushTimer) clearTimeout(cacheEntry.flushTimer);
  cacheEntry.flushTimer = setTimeout(() => {
    executeAsyncTenantFlush(cacheEntry);
  }, TENANT_WRITE_DEBOUNCE_MS);
  if (typeof cacheEntry.flushTimer.unref === 'function') cacheEntry.flushTimer.unref();

  if (!cacheEntry.maxWaitTimer) {
    cacheEntry.maxWaitTimer = setTimeout(() => {
      executeAsyncTenantFlush(cacheEntry);
    }, TENANT_WRITE_MAX_WAIT_MS);
    if (typeof cacheEntry.maxWaitTimer.unref === 'function') cacheEntry.maxWaitTimer.unref();
  }
}

// memulai pembersihan otomatis entri tenant idle lebih dari 2 jam dari ram
function startTenantIdleEvictionWorker() {
  if (tenantEvictionInterval) return;

  tenantEvictionInterval = setInterval(() => {
    const nowMs = Date.now();
    for (const [safeId, entry] of tenantRamCache.entries()) {
      if (!entry || entry.isDirty) continue;
      if (nowMs - Number(entry.lastAccessAt || 0) > TENANT_IDLE_EVICT_MS) {
        clearTenantEntryTimers(entry);
        tenantRamCache.delete(safeId);
      }
    }
  }, TENANT_EVICT_INTERVAL_MS);

  if (typeof tenantEvictionInterval.unref === 'function') {
    tenantEvictionInterval.unref();
  }
}

startTenantIdleEvictionWorker();

// membaca data mentah akun dari ram cache atau disk dengan pemulihan otomatis dari cadangan bak
export function readRawTenantRecord(googleUserId) {
  const paths = resolveTenantFilePaths(googleUserId);
  if (!paths) return null;

  const cached = tenantRamCache.get(paths.safeId);
  if (cached && cached.data && typeof cached.data === 'object') {
    cached.lastAccessAt = Date.now();
    return cached.data;
  }

  let parsedData = null;

  if (fs.existsSync(paths.jsonPath)) {
    try {
      const content = JSON.parse(fs.readFileSync(paths.jsonPath, 'utf-8'));
      if (content && typeof content === 'object' && !Array.isArray(content)) {
        parsedData = content;
      }
    } catch {
      parsedData = null;
    }
  }

  if (!parsedData && fs.existsSync(paths.backupPath)) {
    try {
      const backupContent = JSON.parse(fs.readFileSync(paths.backupPath, 'utf-8'));
      if (backupContent && typeof backupContent === 'object' && !Array.isArray(backupContent)) {
        parsedData = backupContent;
        fs.writeFileSync(paths.jsonPath, JSON.stringify(parsedData), 'utf-8');
      }
    } catch {
      parsedData = null;
    }
  }

  if (!parsedData) return null;

  tenantRamCache.set(paths.safeId, {
    safeId: paths.safeId,
    jsonPath: paths.jsonPath,
    backupPath: paths.backupPath,
    data: parsedData,
    isDirty: false,
    lastAccessAt: Date.now(),
    lastDiskWriteAt: 0,
    flushTimer: null,
    maxWaitTimer: null,
    writePromise: Promise.resolve()
  });

  return parsedData;
}

// menyimpan data akun ke ram cache, file atomic terpisah, dan menjadwalkan sync vault per akun
export function writeRawTenantRecordAtomic(googleUserId, recordObject, { immediate = false } = {}) {
  const paths = resolveTenantFilePaths(googleUserId);
  if (!paths || !recordObject || typeof recordObject !== 'object') return null;

  let entry = tenantRamCache.get(paths.safeId);
  if (!entry) {
    entry = {
      safeId: paths.safeId,
      jsonPath: paths.jsonPath,
      backupPath: paths.backupPath,
      data: recordObject,
      isDirty: true,
      lastAccessAt: Date.now(),
      lastDiskWriteAt: 0,
      flushTimer: null,
      maxWaitTimer: null,
      writePromise: Promise.resolve()
    };
    tenantRamCache.set(paths.safeId, entry);
  } else {
    entry.data = recordObject;
    entry.isDirty = true;
    entry.lastAccessAt = Date.now();
  }

  if (immediate) {
    writeTenantDiskSync(entry);
    syncTenantToVaultImmediate(paths.safeId).catch(() => {});
  } else {
    scheduleAsyncTenantFlush(entry);
  }

  return entry.data;
}

// menghapus file lokal, cadangan bak, cache ram, dan arsip vault milik satu akun secara permanen
export function deleteTenantRecordPermanently(googleUserId) {
  const paths = resolveTenantFilePaths(googleUserId);
  if (!paths) return false;

  const entry = tenantRamCache.get(paths.safeId);
  if (entry) {
    clearTenantEntryTimers(entry);
    tenantRamCache.delete(paths.safeId);
  }

  try {
    if (fs.existsSync(paths.jsonPath)) fs.unlinkSync(paths.jsonPath);
  } catch {
    // abaikan jika berkas sudah terhapus
  }
  try {
    if (fs.existsSync(paths.backupPath)) fs.unlinkSync(paths.backupPath);
  } catch {
    // abaikan jika berkas cadangan sudah terhapus
  }

  deleteTenantFromVault(paths.safeId).catch(() => {});
  return true;
}

// membersihkan cache ram seluruh tenant saat rollback database dilakukan
export function invalidateAllTenantRamCaches() {
  for (const entry of tenantRamCache.values()) {
    clearTenantEntryTimers(entry);
  }
  tenantRamCache.clear();
}

// menulis seluruh entri tenant yang belum tersimpan di ram ke disk secara sinkron
export function flushAllDirtyTenantsToDiskSync() {
  let flushedCount = 0;
  for (const entry of tenantRamCache.values()) {
    if (entry && entry.isDirty) {
      writeTenantDiskSync(entry);
      flushedCount += 1;
    }
  }
  return flushedCount;
}

// memastikan seluruh tenant dirty sudah tertulis ke disk lalu sinkron ke supabase vault
export async function flushDirtyTenantsToVaultImmediate() {
  const dirtyIds = [];
  for (const entry of tenantRamCache.values()) {
    if (!entry) continue;
    if (entry.isDirty) {
      dirtyIds.push(entry.safeId);
      await executeAsyncTenantFlush(entry);
    } else {
      await entry.writePromise.catch(() => {});
    }
  }

  if (dirtyIds.length > 0) {
    await Promise.all(dirtyIds.map((id) => syncTenantToVaultImmediate(id).catch(() => false)));
  }

  return dirtyIds.length;
}

// mengambil seluruh daftar id akun yang memiliki file tenant di volume
export function listTenantIdsOnDisk() {
  const idSet = new Set(tenantRamCache.keys());
  if (!fs.existsSync(TENANTS_ROOT_DIR)) return Array.from(idSet);

  try {
    for (const fileEntry of fs.readdirSync(TENANTS_ROOT_DIR, { withFileTypes: true })) {
      if (!fileEntry.isFile()) continue;
      if (!fileEntry.name.endsWith('.json') || fileEntry.name.endsWith('.tmp')) continue;
      const baseId = fileEntry.name.slice(0, -5);
      if (baseId) idSet.add(baseId);
    }
  } catch {
    // abaikan error sementara pembacaan folder tenants
  }

  return Array.from(idSet);
}

// mengambil ringkasan metrik penyimpanan dan cache ram seluruh tenant
export function getTenantStorageMetrics() {
  let totalBytes = 0;
  let tenantsCountOnDisk = 0;

  if (fs.existsSync(TENANTS_ROOT_DIR)) {
    try {
      for (const fileEntry of fs.readdirSync(TENANTS_ROOT_DIR, { withFileTypes: true })) {
        if (!fileEntry.isFile() || !fileEntry.name.endsWith('.json')) continue;
        tenantsCountOnDisk += 1;
        try {
          totalBytes += fs.statSync(path.join(TENANTS_ROOT_DIR, fileEntry.name)).size;
        } catch {
          // lewati file sementara
        }
      }
    } catch {
      // abaikan error pembacaan direktori
    }
  }

  let dirtyTenantsCount = 0;
  for (const entry of tenantRamCache.values()) {
    if (entry?.isDirty) dirtyTenantsCount += 1;
  }

  return {
    tenantsCountOnDisk,
    tenantsLoadedInRam: tenantRamCache.size,
    dirtyTenantsCount,
    totalBytes,
    totalSizeLabel: formatTenantBytes(totalBytes)
  };
}
