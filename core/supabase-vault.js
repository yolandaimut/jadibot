// modul hybrid 3-tier priority sync, backup sesi terenkripsi 3 jam, dan auto-restore vault
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { unzipSync, zipSync } from 'fflate';
import {
  FORCE_VAULT_RESTORE,
  MAIN_DATABASE_FILE_PATH,
  PLUGINS_ROOT_DIR,
  SESSION_DORMANT_TTL_MS,
  SESSION_SUPERSEDED_TTL_MS,
  SESSION_UNREGISTERED_TTL_MS,
  SESSIONS_ROOT_FOLDER_PATH,
  SESSIONS_VOLUME_ROOT,
  VAULT_SESSIONS_BACKUP_INTERVAL_MS,
  VAULT_SESSIONS_ENCRYPTION_KEY
} from './config.js';
import { GLOBAL_MESSAGES } from './messages.js';
import { getSupabaseVaultConfig } from './supabase-storage.js';

const VAULT_DB_OBJECT_PATH = 'state/database.json';
const VAULT_PLUGINS_OBJECT_PATH = 'state/plugins-bundle.zip';
const VAULT_EXTRAS_OBJECT_PATH = 'state/vault-extras.zip';
const VAULT_SESSIONS_OBJECT_PATH = 'state/sessions-backup.enc';
const VAULT_TENANTS_PREFIX = 'state/tenants';
const TENANTS_LOCAL_DIR = path.join(SESSIONS_VOLUME_ROOT, 'tenants');

// konstanta jeda 3-tier priority sync dan batas ukuran arsip
const DB_SYNC_DEBOUNCE_MS = 2000;
const DB_SYNC_MAX_WAIT_MS = 5000;
const PLUGINS_SYNC_DEBOUNCE_MS = 2000;
const PLUGINS_SYNC_MAX_WAIT_MS = 5000;
const EXTRAS_SYNC_DEBOUNCE_MS = 3000;
const EXTRAS_SYNC_MAX_WAIT_MS = 5000;
const TENANT_SYNC_DEBOUNCE_MS = 2500;
const TENANT_SYNC_MAX_WAIT_MS = 6000;
const SESSIONS_SYNC_DEBOUNCE_MS = 5000;
const MAX_EXTRA_FILE_BYTES = 5 * 1024 * 1024;
const MAX_SESSION_FILE_BYTES = 2 * 1024 * 1024;

let isRestoringFromVault = false;
let isVaultBucketVerified = false;
let activeSessionsProviderFn = () => new Set();

let dbDebounceTimer = null;
let dbMaxWaitTimer = null;
let pluginsDebounceTimer = null;
let pluginsMaxWaitTimer = null;
let extrasDebounceTimer = null;
let extrasMaxWaitTimer = null;
let sessionsDebounceTimer = null;
let sessionsPeriodicInterval = null;

const tenantDebounceTimers = new Map();
const tenantMaxWaitTimers = new Map();
const currentTenantUploadPromises = new Map();
const queuedTenantUploads = new Set();
const lastUploadedTenantHashes = new Map();

let currentDbUploadPromise = null;
let hasQueuedDbUpload = false;
let currentPluginsUploadPromise = null;
let hasQueuedPluginsUpload = false;
let currentExtrasUploadPromise = null;
let hasQueuedExtrasUpload = false;
let currentSessionsUploadPromise = null;
let hasQueuedSessionsUpload = false;

let lastUploadedDbHash = '';
let lastUploadedPluginsHash = '';
let lastUploadedExtrasHash = '';
let lastUploadedSessionsHash = '';

const vaultSyncMetrics = {
  lastBootRestoreAt: 0,
  lastDbSyncAt: 0,
  lastTenantsSyncAt: 0,
  lastPluginsSyncAt: 0,
  lastExtrasSyncAt: 0,
  lastSessionsSyncAt: 0,
  lastPrunedSessionsCount: 0,
  lastError: ''
};

// daftarkan penyedia daftar folder sesi aktif dari session-manager untuk whitelist
export function registerActiveSessionsProvider(providerFn) {
  if (typeof providerFn === 'function') {
    activeSessionsProviderFn = providerFn;
  }
}

// Hitung hash sha-256 buffer untuk mencegah unggah ulang data identik
function computeBufferSha256(bufferObj) {
  return crypto.createHash('sha256').update(bufferObj).digest('hex');
}

// Tulis berkas lokal secara atomic melalui file sementara
function writeLocalFileAtomic(targetPath, dataBufferOrString) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, dataBufferOrString);
  fs.renameSync(tempPath, targetPath);
}

// Bersihkan pasangan timer debounce dan max-wait
function clearDbSyncTimers() {
  if (dbDebounceTimer) {
    clearTimeout(dbDebounceTimer);
    dbDebounceTimer = null;
  }
  if (dbMaxWaitTimer) {
    clearTimeout(dbMaxWaitTimer);
    dbMaxWaitTimer = null;
  }
}

function clearPluginsSyncTimers() {
  if (pluginsDebounceTimer) {
    clearTimeout(pluginsDebounceTimer);
    pluginsDebounceTimer = null;
  }
  if (pluginsMaxWaitTimer) {
    clearTimeout(pluginsMaxWaitTimer);
    pluginsMaxWaitTimer = null;
  }
}

function clearExtrasSyncTimers() {
  if (extrasDebounceTimer) {
    clearTimeout(extrasDebounceTimer);
    extrasDebounceTimer = null;
  }
  if (extrasMaxWaitTimer) {
    clearTimeout(extrasMaxWaitTimer);
    extrasMaxWaitTimer = null;
  }
}

// Pindai file .js plugin secara rekursif tanpa ketergantungan sirkular
function scanVaultPluginFiles(baseDir = PLUGINS_ROOT_DIR, currentDir = baseDir) {
  if (!fs.existsSync(currentDir)) return [];
  const collected = [];
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...scanVaultPluginFiles(baseDir, fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('.temp_')) {
      const relPosix = path.relative(baseDir, fullPath).split(path.sep).join('/');
      collected.push(relPosix);
    }
  }
  return collected.sort((a, b) => a.localeCompare(b));
}

// Periksa apakah database.json lokal masih kosong atau belum terisi data akun
function isLocalDatabaseEmptyOrDefault() {
  if (!fs.existsSync(MAIN_DATABASE_FILE_PATH)) return true;
  try {
    const parsed = JSON.parse(fs.readFileSync(MAIN_DATABASE_FILE_PATH, 'utf-8'));
    if (!parsed || typeof parsed !== 'object') return true;
    const usersCount = Object.keys(parsed.users || {}).length;
    const accountsCount = Object.keys(parsed.authAccounts || {}).length;
    const profilesCount = Object.keys(parsed.userProfiles || {}).length;
    const chatCount = Array.isArray(parsed.publicChatMessages) ? parsed.publicChatMessages.length : 0;
    const vouchersCount = Object.keys(parsed.vouchers || {}).length;
    return usersCount === 0 && accountsCount === 0 && profilesCount === 0 && chatCount === 0 && vouchersCount === 0;
  } catch {
    return true;
  }
}

// Pastikan bucket privat xucore-vault tersedia dengan status public false
async function ensurePrivateVaultBucketExists() {
  const { supabaseUrl, supabaseKey, vaultBucketName, isEnabled } = getSupabaseVaultConfig();
  if (!isEnabled) return false;
  if (isVaultBucketVerified) return true;

  const headers = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    'Content-Type': 'application/json'
  };

  try {
    const checkRes = await fetch(`${supabaseUrl}/storage/v1/bucket/${encodeURIComponent(vaultBucketName)}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(12000)
    });

    if (checkRes.ok) {
      const bucketMeta = await checkRes.json().catch(() => ({}));
      if (bucketMeta?.public === true) {
        console.warn(`[VAULT SECURITY WARN] Bucket "${vaultBucketName}" berstatus PUBLIC. Ubah ke PRIVATE di Supabase Dashboard.`);
      }
      isVaultBucketVerified = true;
      return true;
    }

    const createRes = await fetch(`${supabaseUrl}/storage/v1/bucket`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: vaultBucketName,
        name: vaultBucketName,
        public: false
      }),
      signal: AbortSignal.timeout(12000)
    });

    if (createRes.ok || createRes.status === 409) {
      isVaultBucketVerified = true;
      console.log(`[VAULT] Private bucket "${vaultBucketName}" siap digunakan.`);
      return true;
    }

    const errText = await createRes.text().catch(() => '');
    throw new Error(`HTTP ${createRes.status}: ${errText.slice(0, 160)}`);
  } catch (bucketErr) {
    vaultSyncMetrics.lastError = `Bucket check: ${bucketErr.message}`;
    console.error(`[VAULT WARN] Gagal memverifikasi bucket privat: ${bucketErr.message}`);
    return false;
  }
}

// Unggah buffer ke objek privat di bucket xucore-vault
async function uploadVaultObject(objectPath, dataBuffer, contentType = 'application/octet-stream') {
  const { supabaseUrl, supabaseKey, vaultBucketName, isEnabled } = getSupabaseVaultConfig();
  if (!isEnabled) return false;

  const isReady = await ensurePrivateVaultBucketExists();
  if (!isReady) return false;

  const endpoint = `${supabaseUrl}/storage/v1/object/${encodeURIComponent(vaultBucketName)}/${objectPath}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`,
      'Content-Type': contentType,
      'x-upsert': 'true'
    },
    body: dataBuffer,
    signal: AbortSignal.timeout(30000)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Upload ${objectPath} HTTP ${res.status}: ${errText.slice(0, 160)}`);
  }

  return true;
}

// Unduh objek privat dari bucket xucore-vault menggunakan service_role jwt
async function downloadVaultObject(objectPath) {
  const { supabaseUrl, supabaseKey, vaultBucketName, isEnabled } = getSupabaseVaultConfig();
  if (!isEnabled) return null;

  const endpoint = `${supabaseUrl}/storage/v1/object/${encodeURIComponent(vaultBucketName)}/${objectPath}`;
  const res = await fetch(endpoint, {
    method: 'GET',
    headers: {
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`
    },
    signal: AbortSignal.timeout(25000)
  });

  if (res.status === 404 || res.status === 400) {
    return null;
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Download ${objectPath} HTTP ${res.status}: ${errText.slice(0, 160)}`);
  }

  return Buffer.from(await res.arrayBuffer());
}

// mengunggah database.json ke supabase vault dengan pengaman anti-macet isSyncing
export async function syncDatabaseToVaultNow(forceUpload = false) {
  if (isRestoringFromVault || !fs.existsSync(MAIN_DATABASE_FILE_PATH)) return false;
  if (!forceUpload && isLocalDatabaseEmptyOrDefault()) return false;

  if (currentDbUploadPromise) {
    hasQueuedDbUpload = true;
    return currentDbUploadPromise;
  }

  clearDbSyncTimers();

  const runJob = Promise.resolve().then(async () => {
    try {
      const rawBuffer = fs.readFileSync(MAIN_DATABASE_FILE_PATH);
      if (!rawBuffer.length) return false;

      const currentHash = computeBufferSha256(rawBuffer);
      if (!forceUpload && currentHash === lastUploadedDbHash) {
        return false;
      }

      await uploadVaultObject(VAULT_DB_OBJECT_PATH, rawBuffer, 'application/json');
      lastUploadedDbHash = currentHash;
      vaultSyncMetrics.lastDbSyncAt = Date.now();
      vaultSyncMetrics.lastError = '';
      return true;
    } catch (syncErr) {
      vaultSyncMetrics.lastError = syncErr.message;
      console.error(`[VAULT DB SYNC WARN] ${syncErr.message}`);
      return false;
    } finally {
      if (currentDbUploadPromise === runJob) {
        currentDbUploadPromise = null;
      }
      if (hasQueuedDbUpload) {
        hasQueuedDbUpload = false;
        scheduleDatabaseVaultSync();
      }
    }
  });

  currentDbUploadPromise = runJob;
  return runJob;
}

// Jalur tier 1 kritis 0 detik: pastikan database.json terbaru langsung masuk supabase
export async function syncDatabaseToVaultImmediate() {
  if (isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return false;
  clearDbSyncTimers();
  if (currentDbUploadPromise) {
    await currentDbUploadPromise.catch(() => {});
  }
  return syncDatabaseToVaultNow(false);
}

// mengemas folder plugins ke arsip zip tanpa membuat status isSyncing macet
export async function syncPluginsToVaultNow(forceUpload = false) {
  if (isRestoringFromVault) return false;

  if (currentPluginsUploadPromise) {
    hasQueuedPluginsUpload = true;
    return currentPluginsUploadPromise;
  }

  clearPluginsSyncTimers();

  const runJob = Promise.resolve().then(async () => {
    try {
      const pluginRelPaths = scanVaultPluginFiles(PLUGINS_ROOT_DIR);
      const zipEntries = {};

      for (const relPath of pluginRelPaths) {
        const fullPath = path.join(PLUGINS_ROOT_DIR, relPath);
        if (fs.existsSync(fullPath)) {
          zipEntries[relPath] = new Uint8Array(fs.readFileSync(fullPath));
        }
      }

      const hashDigest = crypto.createHash('sha256');
      for (const relPath of Object.keys(zipEntries).sort()) {
        hashDigest.update(relPath);
        hashDigest.update(zipEntries[relPath]);
      }
      const contentHash = hashDigest.digest('hex');

      if (!forceUpload && contentHash === lastUploadedPluginsHash) {
        return false;
      }

      const archiveBuffer = Buffer.from(zipSync(zipEntries, { level: 6 }));
      await uploadVaultObject(VAULT_PLUGINS_OBJECT_PATH, archiveBuffer, 'application/zip');
      lastUploadedPluginsHash = contentHash;
      vaultSyncMetrics.lastPluginsSyncAt = Date.now();
      vaultSyncMetrics.lastError = '';
      return true;
    } catch (syncErr) {
      vaultSyncMetrics.lastError = syncErr.message;
      console.error(`[VAULT PLUGINS SYNC WARN] ${syncErr.message}`);
      return false;
    } finally {
      if (currentPluginsUploadPromise === runJob) {
        currentPluginsUploadPromise = null;
      }
      if (hasQueuedPluginsUpload) {
        hasQueuedPluginsUpload = false;
        schedulePluginsVaultSync();
      }
    }
  });

  currentPluginsUploadPromise = runJob;
  return runJob;
}

// Jalur tier 1 kritis 0 detik untuk perubahan plugin di ide beserta disabled-plugins.json
export async function syncPluginsToVaultImmediate() {
  if (isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return false;
  clearPluginsSyncTimers();
  clearExtrasSyncTimers();
  const [pluginsOk, extrasOk] = await Promise.all([
    syncPluginsToVaultNow(false),
    syncVaultExtrasNow(false)
  ]);
  return Boolean(pluginsOk || extrasOk);
}

// mengemas lid.json dan berkas konfigurasi pendukung ke vault-extras.zip tanpa macet isSyncing
export async function syncVaultExtrasNow(forceUpload = false) {
  if (isRestoringFromVault || !fs.existsSync(SESSIONS_VOLUME_ROOT)) return false;

  if (currentExtrasUploadPromise) {
    hasQueuedExtrasUpload = true;
    return currentExtrasUploadPromise;
  }

  clearExtrasSyncTimers();

  const runJob = Promise.resolve().then(async () => {
    try {
      const zipEntries = {};
      const rootEntries = fs.readdirSync(SESSIONS_VOLUME_ROOT, { withFileTypes: true });

      for (const entry of rootEntries) {
        if (!entry.isFile()) continue;
        const fileName = entry.name;
        if (fileName === 'database.json' || fileName.endsWith('.tmp')) continue;
        const isTrackedExtra = fileName === '.session_secret' || fileName === 'lid.json' || fileName.endsWith('.json');
        if (!isTrackedExtra) continue;

        const fullPath = path.join(SESSIONS_VOLUME_ROOT, fileName);
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= 0 || stat.size > MAX_EXTRA_FILE_BYTES) continue;
          const fileBuf = fs.readFileSync(fullPath);
          if (fileName === 'lid.json' && fileBuf.toString('utf-8').trim() === '{}') continue;
          zipEntries[fileName] = new Uint8Array(fileBuf);
        } catch {
          // lewati berkas sementara yang sedang ditulis
        }
      }

      if (Object.keys(zipEntries).length === 0) return false;

      const hashDigest = crypto.createHash('sha256');
      for (const key of Object.keys(zipEntries).sort()) {
        hashDigest.update(key);
        hashDigest.update(zipEntries[key]);
      }
      const contentHash = hashDigest.digest('hex');

      if (!forceUpload && contentHash === lastUploadedExtrasHash) {
        return false;
      }

      const archiveBuffer = Buffer.from(zipSync(zipEntries, { level: 6 }));
      await uploadVaultObject(VAULT_EXTRAS_OBJECT_PATH, archiveBuffer, 'application/zip');
      lastUploadedExtrasHash = contentHash;
      vaultSyncMetrics.lastExtrasSyncAt = Date.now();
      vaultSyncMetrics.lastError = '';
      return true;
    } catch (syncErr) {
      vaultSyncMetrics.lastError = syncErr.message;
      console.error(`[VAULT EXTRAS SYNC WARN] ${syncErr.message}`);
      return false;
    } finally {
      if (currentExtrasUploadPromise === runJob) {
        currentExtrasUploadPromise = null;
      }
      if (hasQueuedExtrasUpload) {
        hasQueuedExtrasUpload = false;
        scheduleVaultExtrasSync();
      }
    }
  });

  currentExtrasUploadPromise = runJob;
  return runJob;
}

// Jalur tier 2: jeda 2 detik dengan batas paksa max-wait 5 detik anti-starvation
export function scheduleDatabaseVaultSync() {
  if (isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return;

  if (dbDebounceTimer) clearTimeout(dbDebounceTimer);
  dbDebounceTimer = setTimeout(() => {
    clearDbSyncTimers();
    syncDatabaseToVaultNow(false).catch(() => {});
  }, DB_SYNC_DEBOUNCE_MS);
  dbDebounceTimer.unref();

  if (!dbMaxWaitTimer) {
    dbMaxWaitTimer = setTimeout(() => {
      clearDbSyncTimers();
      syncDatabaseToVaultNow(false).catch(() => {});
    }, DB_SYNC_MAX_WAIT_MS);
    dbMaxWaitTimer.unref();
  }
}

// Jadwalkan unggah plugins secara debounced 2 detik dengan max-wait 5 detik
export function schedulePluginsVaultSync() {
  if (isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return;

  if (pluginsDebounceTimer) clearTimeout(pluginsDebounceTimer);
  pluginsDebounceTimer = setTimeout(() => {
    clearPluginsSyncTimers();
    Promise.all([
      syncPluginsToVaultNow(false),
      syncVaultExtrasNow(false)
    ]).catch(() => {});
  }, PLUGINS_SYNC_DEBOUNCE_MS);
  pluginsDebounceTimer.unref();

  if (!pluginsMaxWaitTimer) {
    pluginsMaxWaitTimer = setTimeout(() => {
      clearPluginsSyncTimers();
      Promise.all([
        syncPluginsToVaultNow(false),
        syncVaultExtrasNow(false)
      ]).catch(() => {});
    }, PLUGINS_SYNC_MAX_WAIT_MS);
    pluginsMaxWaitTimer.unref();
  }
}

// Jalur tier 3 event-driven: unggah file pendukung dalam 3-5 detik tanpa jeda 10 menit
export function scheduleVaultExtrasSync() {
  if (isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return;

  if (extrasDebounceTimer) clearTimeout(extrasDebounceTimer);
  extrasDebounceTimer = setTimeout(() => {
    clearExtrasSyncTimers();
    syncVaultExtrasNow(false).catch(() => {});
  }, EXTRAS_SYNC_DEBOUNCE_MS);
  extrasDebounceTimer.unref();

  if (!extrasMaxWaitTimer) {
    extrasMaxWaitTimer = setTimeout(() => {
      clearExtrasSyncTimers();
      syncVaultExtrasNow(false).catch(() => {});
    }, EXTRAS_SYNC_MAX_WAIT_MS);
    extrasMaxWaitTimer.unref();
  }
}

// enkripsi dan dekripsi buffer arsip sesi menggunakan aes-256-gcm
function deriveSessionsAesKey() {
  return crypto.createHash('sha256').update(String(VAULT_SESSIONS_ENCRYPTION_KEY)).digest();
}

function encryptVaultBuffer(plainBuffer) {
  const key = deriveSessionsAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]);
}

function decryptVaultBuffer(encryptedBuffer) {
  if (!Buffer.isBuffer(encryptedBuffer) || encryptedBuffer.length <= 28) {
    throw new Error(GLOBAL_MESSAGES.vault.invalidEncryptedSession);
  }
  const key = deriveSessionsAesKey();
  const iv = encryptedBuffer.subarray(0, 12);
  const authTag = encryptedBuffer.subarray(12, 28);
  const cipherData = encryptedBuffer.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(cipherData), decipher.final()]);
}

// baca master database.json secara aman khusus validasi kepemilikan sesi
function readMasterDbForSessionValidation() {
  if (!fs.existsSync(MAIN_DATABASE_FILE_PATH)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(MAIN_DATABASE_FILE_PATH, 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.users !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

// memeriksa status kredensial dan waktu aktivitas folder sesi
function inspectSessionFolderState(folderPath) {
  let ownerMeta = null;
  const ownerPath = path.join(folderPath, '.owner.json');
  if (fs.existsSync(ownerPath)) {
    try {
      ownerMeta = JSON.parse(fs.readFileSync(ownerPath, 'utf-8'));
    } catch {
      ownerMeta = null;
    }
  }

  let isRegistered = false;
  let credsPhone = '';
  const credsPath = path.join(folderPath, 'creds.json');
  if (fs.existsSync(credsPath)) {
    try {
      const creds = JSON.parse(fs.readFileSync(credsPath, 'utf-8'));
      const hasPairingAccount = Boolean(creds?.account?.accountSignatureKey || creds?.account?.details);
      isRegistered = Boolean(creds?.me?.id && (creds.registered === true || hasPairingAccount));
      credsPhone = String(creds?.me?.id || '').split(':')[0].split('@')[0].replace(/\D/g, '');
    } catch {
      isRegistered = false;
    }
  }

  let latestMtimeMs = 0;
  try {
    latestMtimeMs = fs.statSync(folderPath).mtimeMs;
    for (const entry of fs.readdirSync(folderPath, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const st = fs.statSync(path.join(folderPath, entry.name));
      if (st.mtimeMs > latestMtimeMs) latestMtimeMs = st.mtimeMs;
    }
  } catch {
    // abaikan error pembacaan stat berkas sementara
  }

  return { ownerMeta, isRegistered, credsPhone, latestMtimeMs };
}

// pembersih sesi sampah berlapis whitelist ketat agar nol salah hapus
export function pruneStaleAndOrphanSessions(explicitActiveNames = null) {
  if (isRestoringFromVault || !fs.existsSync(SESSIONS_ROOT_FOLDER_PATH)) {
    return { deletedCount: 0, deletedFolders: [], skipped: true };
  }

  // wajib batalkan pembersihan jika database.json tidak valid agar tidak salah hapus
  const masterDb = readMasterDbForSessionValidation();
  if (!masterDb) {
    return { deletedCount: 0, deletedFolders: [], skipped: true };
  }

  const activeNames = explicitActiveNames instanceof Set
    ? explicitActiveNames
    : (activeSessionsProviderFn() || new Set());

  const usersMap = masterDb.users || {};
  const profilesMap = masterDb.userProfiles || {};
  const authAccountUserIds = new Set(
    Object.values(masterDb.authAccounts || {})
      .map((acc) => String(acc?.userId || '').trim())
      .filter(Boolean)
  );

  const referencedFolderNames = new Set();
  const referencedPhones = new Set();
  for (const [uid, rec] of Object.entries(usersMap)) {
    if (rec?.sessionName) referencedFolderNames.add(String(rec.sessionName).trim());
    if (rec?.phoneNumber) referencedPhones.add(String(rec.phoneNumber).replace(/\D/g, ''));
    if (uid) referencedFolderNames.add(`qr_${uid}`);
  }

  const nowMs = Date.now();
  const deletedFolders = [];

  for (const entry of fs.readdirSync(SESSIONS_ROOT_FOLDER_PATH, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folderName = entry.name;
    const folderPath = path.join(SESSIONS_ROOT_FOLDER_PATH, folderName);

    // whitelist ketat: jangan pernah sentuh sesi yang sedang connected atau connecting
    if (activeNames.has(folderName)) continue;

    const info = inspectSessionFolderState(folderPath);
    const ownerId = String(info.ownerMeta?.googleUserId || '').trim();
    const idleAgeMs = Math.max(0, nowMs - Number(info.latestMtimeMs || nowMs));
    let deleteReason = '';

    if (ownerId) {
      const accountStillExists =
        Boolean(usersMap[ownerId]) ||
        Boolean(profilesMap[ownerId]) ||
        authAccountUserIds.has(ownerId);

      if (!accountStillExists) {
        deleteReason = 'ACCOUNT_DELETED';
      } else {
        const userRecord = usersMap[ownerId] || null;
        const activeConfiguredName = String(userRecord?.sessionName || '').trim();
        const isSupersededFolder = activeConfiguredName && activeConfiguredName !== folderName;
        const isLoggedOutInDb = userRecord && userRecord.sessionName === null && userRecord.phoneNumber === null;

        if ((isSupersededFolder || isLoggedOutInDb) && idleAgeMs > SESSION_SUPERSEDED_TTL_MS) {
          deleteReason = isLoggedOutInDb ? 'LOGGED_OUT_ORPHAN' : 'SUPERSEDED_SESSION';
        }
      }
    } else {
      const isReferenced =
        referencedFolderNames.has(folderName) ||
        (info.credsPhone && referencedPhones.has(info.credsPhone));
      if (!isReferenced && idleAgeMs > SESSION_UNREGISTERED_TTL_MS) {
        deleteReason = 'UNOWNED_ORPHAN';
      }
    }

    if (!deleteReason && !info.isRegistered && idleAgeMs > SESSION_UNREGISTERED_TTL_MS) {
      deleteReason = 'UNREGISTERED_ABANDONED';
    }

    if (!deleteReason && info.isRegistered) {
      const lastUsedAt = Number(info.ownerMeta?.lastConnectedAt || info.latestMtimeMs || 0);
      if (lastUsedAt > 0 && nowMs - lastUsedAt > SESSION_DORMANT_TTL_MS) {
        deleteReason = 'DORMANT_UNUSED';
      }
    }

    if (deleteReason) {
      try {
        fs.rmSync(folderPath, { recursive: true, force: true });
        deletedFolders.push({ folderName, reason: deleteReason });
      } catch {
        // abaikan jika folder sedang terkunci oleh os
      }
    }
  }

  vaultSyncMetrics.lastPrunedSessionsCount = deletedFolders.length;
  if (deletedFolders.length > 0) {
    console.log(
      `[SESSION GC] Dihapus ${deletedFolders.length} sesi sampah -> ${deletedFolders.map((d) => `${d.folderName}(${d.reason})`).join(', ')}`
    );
  }

  return { deletedCount: deletedFolders.length, deletedFolders, skipped: false };
}

// mengemas arsip sesi terenkripsi aes-256-gcm tanpa membuat status isSyncing macet
export async function syncSessionsToVaultNow(forceUpload = false) {
  const effectiveForce = Boolean(forceUpload || syncSessionsToVaultNow._forceNext);
  syncSessionsToVaultNow._forceNext = false;

  if (isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return false;
  if (!effectiveForce && isLocalDatabaseEmptyOrDefault()) return false;

  if (currentSessionsUploadPromise) {
    hasQueuedSessionsUpload = true;
    if (effectiveForce) syncSessionsToVaultNow._forceNext = true;
    return currentSessionsUploadPromise;
  }

  if (sessionsDebounceTimer) {
    clearTimeout(sessionsDebounceTimer);
    sessionsDebounceTimer = null;
  }

  const runJob = Promise.resolve().then(async () => {
    try {
      pruneStaleAndOrphanSessions();
      if (!fs.existsSync(SESSIONS_ROOT_FOLDER_PATH)) return false;

      const masterDb = readMasterDbForSessionValidation();
      const usersMap = masterDb?.users || {};
      const zipEntries = {};

      for (const entry of fs.readdirSync(SESSIONS_ROOT_FOLDER_PATH, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const folderName = entry.name;
        const folderPath = path.join(SESSIONS_ROOT_FOLDER_PATH, folderName);
        const info = inspectSessionFolderState(folderPath);
        if (!info.isRegistered) continue;

        const ownerId = String(info.ownerMeta?.googleUserId || '').trim();
        if (masterDb && ownerId) {
          const ownerRec = usersMap[ownerId];
          if (!ownerRec || ownerRec.sessionName === null) continue;
        }

        for (const fileEntry of fs.readdirSync(folderPath, { withFileTypes: true })) {
          if (!fileEntry.isFile()) continue;
          const fileName = fileEntry.name;
          if (!fileName.endsWith('.json') || fileName.endsWith('.tmp')) continue;

          const fullFilePath = path.join(folderPath, fileName);
          try {
            const stat = fs.statSync(fullFilePath);
            if (stat.size <= 0 || stat.size > MAX_SESSION_FILE_BYTES) continue;
            zipEntries[`${folderName}/${fileName}`] = new Uint8Array(fs.readFileSync(fullFilePath));
          } catch {
            // lewati berkas sementara yang sedang ditulis baileys
          }
        }
      }

      if (!effectiveForce && Object.keys(zipEntries).length === 0 && !lastUploadedSessionsHash) {
        return false;
      }

      const hashDigest = crypto.createHash('sha256');
      for (const key of Object.keys(zipEntries).sort()) {
        hashDigest.update(key);
        hashDigest.update(zipEntries[key]);
      }
      const contentHash = hashDigest.digest('hex');

      if (!effectiveForce && contentHash === lastUploadedSessionsHash) {
        return false;
      }

      const rawZipBuffer = Buffer.from(zipSync(zipEntries, { level: 6 }));
      const encryptedBuffer = encryptVaultBuffer(rawZipBuffer);
      await uploadVaultObject(VAULT_SESSIONS_OBJECT_PATH, encryptedBuffer, 'application/octet-stream');

      lastUploadedSessionsHash = contentHash;
      vaultSyncMetrics.lastSessionsSyncAt = Date.now();
      vaultSyncMetrics.lastError = '';
      return true;
    } catch (syncErr) {
      vaultSyncMetrics.lastError = syncErr.message;
      console.error(`[VAULT SESSIONS SYNC WARN] ${syncErr.message}`);
      return false;
    } finally {
      if (currentSessionsUploadPromise === runJob) {
        currentSessionsUploadPromise = null;
      }
      if (hasQueuedSessionsUpload) {
        hasQueuedSessionsUpload = false;
        scheduleSessionsVaultSync(Boolean(syncSessionsToVaultNow._forceNext));
      }
    }
  });

  currentSessionsUploadPromise = runJob;
  return runJob;
}

// jadwalkan pembaruan arsip sesi terenkripsi dengan opsi paksa saat logout atau hapus sesi
export function scheduleSessionsVaultSync(forceUpload = false) {
  if (isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return;
  if (forceUpload) syncSessionsToVaultNow._forceNext = true;
  if (sessionsDebounceTimer) clearTimeout(sessionsDebounceTimer);
  sessionsDebounceTimer = setTimeout(() => {
    sessionsDebounceTimer = null;
    syncSessionsToVaultNow(Boolean(syncSessionsToVaultNow._forceNext)).catch(() => {});
  }, forceUpload ? 1200 : SESSIONS_SYNC_DEBOUNCE_MS);
  sessionsDebounceTimer.unref();
}

// mulai worker periodik backup sesi terenkripsi setiap 3 jam
export function startPeriodicSessionsVaultWorker(providerFn = null) {
  if (typeof providerFn === 'function') {
    registerActiveSessionsProvider(providerFn);
  }
  if (sessionsPeriodicInterval) return;

  // jalankan pembersihan dan backup awal 2 menit setelah boot agar sesi selesai connect dulu
  setTimeout(() => {
    syncSessionsToVaultNow(false).catch(() => {});
  }, 2 * 60 * 1000).unref();

  sessionsPeriodicInterval = setInterval(() => {
    syncSessionsToVaultNow(false).catch(() => {});
  }, VAULT_SESSIONS_BACKUP_INTERVAL_MS);
  sessionsPeriodicInterval.unref();
}

// membersihkan timer debounce dan max-wait milik satu tenant
function clearTenantSyncTimers(safeId) {
  const deb = tenantDebounceTimers.get(safeId);
  if (deb) {
    clearTimeout(deb);
    tenantDebounceTimers.delete(safeId);
  }
  const maxW = tenantMaxWaitTimers.get(safeId);
  if (maxW) {
    clearTimeout(maxW);
    tenantMaxWaitTimers.delete(safeId);
  }
}

// mengambil daftar objek file di dalam prefix bucket privat supabase
async function listVaultObjectsByPrefix(prefixPath) {
  const { supabaseUrl, supabaseKey, vaultBucketName, isEnabled } = getSupabaseVaultConfig();
  if (!isEnabled) return [];

  const endpoint = `${supabaseUrl}/storage/v1/object/list/${encodeURIComponent(vaultBucketName)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      prefix: String(prefixPath || '').replace(/^\/+|\/+$/g, ''),
      limit: 1000,
      offset: 0,
      sortBy: { column: 'name', order: 'asc' }
    }),
    signal: AbortSignal.timeout(20000)
  });

  if (!res.ok) return [];
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

// menghapus satu objek privat dari bucket xucore-vault
async function deleteVaultObject(objectPath) {
  const { supabaseUrl, supabaseKey, vaultBucketName, isEnabled } = getSupabaseVaultConfig();
  if (!isEnabled || !objectPath) return false;

  const isReady = await ensurePrivateVaultBucketExists();
  if (!isReady) return false;

  const endpoint = `${supabaseUrl}/storage/v1/object/${encodeURIComponent(vaultBucketName)}`;
  const res = await fetch(endpoint, {
    method: 'DELETE',
    headers: {
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ prefixes: [objectPath] }),
    signal: AbortSignal.timeout(15000)
  });

  return res.ok;
}

// mengunggah satu file database akun (tenants/<id>.json) ke supabase vault dengan deduplikasi hash
export async function syncTenantToVaultNow(rawUserId, forceUpload = false) {
  const safeId = String(rawUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId || isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return false;

  const localPath = path.join(TENANTS_LOCAL_DIR, `${safeId}.json`);
  if (!fs.existsSync(localPath)) return false;

  const activePromise = currentTenantUploadPromises.get(safeId);
  if (activePromise) {
    queuedTenantUploads.add(safeId);
    return activePromise;
  }

  clearTenantSyncTimers(safeId);

  const runJob = Promise.resolve().then(async () => {
    try {
      const rawBuffer = fs.readFileSync(localPath);
      if (!rawBuffer.length) return false;

      const currentHash = computeBufferSha256(rawBuffer);
      if (!forceUpload && currentHash === lastUploadedTenantHashes.get(safeId)) {
        return false;
      }

      await uploadVaultObject(`${VAULT_TENANTS_PREFIX}/${safeId}.json`, rawBuffer, 'application/json');
      lastUploadedTenantHashes.set(safeId, currentHash);
      vaultSyncMetrics.lastTenantsSyncAt = Date.now();
      vaultSyncMetrics.lastError = '';
      return true;
    } catch (syncErr) {
      vaultSyncMetrics.lastError = `Tenant ${safeId}: ${syncErr.message}`;
      console.error(`[VAULT TENANT SYNC WARN:${safeId}] ${syncErr.message}`);
      return false;
    } finally {
      if (currentTenantUploadPromises.get(safeId) === runJob) {
        currentTenantUploadPromises.delete(safeId);
      }
      if (queuedTenantUploads.has(safeId)) {
        queuedTenantUploads.delete(safeId);
        scheduleTenantVaultSync(safeId);
      }
    }
  });

  currentTenantUploadPromises.set(safeId, runJob);
  return runJob;
}

// mengunggah file tenant secara instan untuk perubahan transaksi penting
export async function syncTenantToVaultImmediate(rawUserId) {
  const safeId = String(rawUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId || isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return false;

  clearTenantSyncTimers(safeId);
  const activePromise = currentTenantUploadPromises.get(safeId);
  if (activePromise) {
    await activePromise.catch(() => {});
  }
  return syncTenantToVaultNow(safeId, false);
}

// menjadwalkan unggah file tenant per akun dengan debounce dan batas tunggu maksimal
export function scheduleTenantVaultSync(rawUserId) {
  const safeId = String(rawUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId || isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return;

  const prevDeb = tenantDebounceTimers.get(safeId);
  if (prevDeb) clearTimeout(prevDeb);

  const debTimer = setTimeout(() => {
    clearTenantSyncTimers(safeId);
    syncTenantToVaultNow(safeId, false).catch(() => {});
  }, TENANT_SYNC_DEBOUNCE_MS);
  if (typeof debTimer.unref === 'function') debTimer.unref();
  tenantDebounceTimers.set(safeId, debTimer);

  if (!tenantMaxWaitTimers.has(safeId)) {
    const maxTimer = setTimeout(() => {
      clearTenantSyncTimers(safeId);
      syncTenantToVaultNow(safeId, false).catch(() => {});
    }, TENANT_SYNC_MAX_WAIT_MS);
    if (typeof maxTimer.unref === 'function') maxTimer.unref();
    tenantMaxWaitTimers.set(safeId, maxTimer);
  }
}

// menghapus file tenant dari supabase vault saat akun dihapus permanen
export async function deleteTenantFromVault(rawUserId) {
  const safeId = String(rawUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return false;

  clearTenantSyncTimers(safeId);
  queuedTenantUploads.delete(safeId);
  lastUploadedTenantHashes.delete(safeId);

  try {
    return await deleteVaultObject(`${VAULT_TENANTS_PREFIX}/${safeId}.json`);
  } catch (delErr) {
    console.error(`[VAULT TENANT DELETE WARN:${safeId}] ${delErr.message}`);
    return false;
  }
}

// mengunggah seluruh file tenant yang berubah ke supabase vault secara paralel terbatas
export async function syncAllTenantsToVaultNow(forceUpload = false) {
  if (isRestoringFromVault || !getSupabaseVaultConfig().isEnabled) return 0;
  if (!fs.existsSync(TENANTS_LOCAL_DIR)) return 0;

  let syncedCount = 0;
  const tenantFiles = fs
    .readdirSync(TENANTS_LOCAL_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !entry.name.endsWith('.tmp'))
    .map((entry) => entry.name.slice(0, -5));

  for (const safeId of tenantFiles) {
    const ok = await syncTenantToVaultNow(safeId, forceUpload).catch(() => false);
    if (ok) syncedCount += 1;
  }

  return syncedCount;
}

// paksa sinkronisasi penuh database master, semua tenant, plugins, extras, dan sesi terenkripsi
export async function syncAllVaultDataNow(reason = 'manual') {
  clearDbSyncTimers();
  clearPluginsSyncTimers();
  clearExtrasSyncTimers();
  if (sessionsDebounceTimer) {
    clearTimeout(sessionsDebounceTimer);
    sessionsDebounceTimer = null;
  }

  const isForce = reason === 'manual' || reason === 'initial-seed';
  const [dbSynced, tenantsSyncedCount, pluginsSynced, extrasSynced, sessionsSynced] = await Promise.all([
    syncDatabaseToVaultNow(isForce),
    syncAllTenantsToVaultNow(isForce),
    syncPluginsToVaultNow(isForce),
    syncVaultExtrasNow(isForce),
    syncSessionsToVaultNow(isForce)
  ]);

  if (dbSynced || tenantsSyncedCount > 0 || pluginsSynced || extrasSynced || sessionsSynced) {
    console.log(
      `[VAULT SYNC:${reason}] DB=${dbSynced ? 'OK' : 'SKIP'} | Tenants=${tenantsSyncedCount} | Plugins=${pluginsSynced ? 'OK' : 'SKIP'} | Extras=${extrasSynced ? 'OK' : 'SKIP'} | Sessions=${sessionsSynced ? 'OK' : 'SKIP'}`
    );
  }

  return {
    isSuccess: true,
    dbSynced,
    tenantsSyncedCount,
    pluginsSynced,
    extrasSynced,
    sessionsSynced,
    status: getVaultSyncStatus()
  };
}

// pulihkan otomatis database master, seluruh file tenant per akun, plugins, extras, dan sesi terenkripsi saat boot
export async function restoreVaultFromSupabaseOnBoot() {
  const { isEnabled, vaultBucketName } = getSupabaseVaultConfig();
  if (!isEnabled) {
    return { restored: false, reason: GLOBAL_MESSAGES.vault.notConfigured };
  }

  const isBucketOk = await ensurePrivateVaultBucketExists();
  if (!isBucketOk) {
    return { restored: false, reason: GLOBAL_MESSAGES.vault.bucketInaccessible };
  }

  const forceRestore = Boolean(FORCE_VAULT_RESTORE);
  let restoredDb = false;
  let restoredTenantsCount = 0;
  let restoredPluginsCount = 0;
  let restoredExtrasCount = 0;
  let restoredSessionsCount = 0;

  isRestoringFromVault = true;
  try {
    // pulihkan database.json bila disk lokal kosong atau belum ada data
    const shouldRestoreDb = forceRestore || isLocalDatabaseEmptyOrDefault();
    if (shouldRestoreDb) {
      const cloudDbBuffer = await downloadVaultObject(VAULT_DB_OBJECT_PATH).catch(() => null);
      if (cloudDbBuffer && cloudDbBuffer.length > 2) {
        const parsedCloudDb = JSON.parse(cloudDbBuffer.toString('utf-8'));
        if (parsedCloudDb && typeof parsedCloudDb === 'object' && typeof parsedCloudDb.users === 'object') {
          writeLocalFileAtomic(MAIN_DATABASE_FILE_PATH, cloudDbBuffer);
          lastUploadedDbHash = computeBufferSha256(cloudDbBuffer);
          restoredDb = true;
          console.log(`[VAULT RESTORE] database.json dipulihkan dari bucket privat "${vaultBucketName}".`);
        }
      }
    }

    // pulihkan file database per akun (tenants/<id>.json) yang belum ada di disk lokal
    fs.mkdirSync(TENANTS_LOCAL_DIR, { recursive: true });
    const candidateTenantIds = new Set();

    const remoteTenantItems = await listVaultObjectsByPrefix(VAULT_TENANTS_PREFIX).catch(() => []);
    for (const item of remoteTenantItems) {
      const nameStr = String(item?.name || '').trim();
      if (!nameStr.endsWith('.json')) continue;
      const safeId = nameStr.slice(0, -5).replace(/[^a-zA-Z0-9_-]/g, '');
      if (safeId) candidateTenantIds.add(safeId);
    }

    const latestMasterForTenants = readMasterDbForSessionValidation();
    if (latestMasterForTenants) {
      for (const uid of Object.keys(latestMasterForTenants.users || {})) {
        if (/(@s\.whatsapp\.net|@lid)$/i.test(uid)) continue;
        const safeId = String(uid).replace(/[^a-zA-Z0-9_-]/g, '');
        if (safeId) candidateTenantIds.add(safeId);
      }
    }

    for (const safeId of candidateTenantIds) {
      const localTenantPath = path.join(TENANTS_LOCAL_DIR, `${safeId}.json`);
      const localBackupPath = path.join(TENANTS_LOCAL_DIR, `${safeId}.bak`);
      if (!forceRestore && fs.existsSync(localTenantPath)) continue;

      const cloudTenantBuf = await downloadVaultObject(`${VAULT_TENANTS_PREFIX}/${safeId}.json`).catch(() => null);
      if (!cloudTenantBuf || cloudTenantBuf.length < 2) continue;

      try {
        const parsedTenant = JSON.parse(cloudTenantBuf.toString('utf-8'));
        if (parsedTenant && typeof parsedTenant === 'object') {
          writeLocalFileAtomic(localTenantPath, cloudTenantBuf);
          writeLocalFileAtomic(localBackupPath, cloudTenantBuf);
          lastUploadedTenantHashes.set(safeId, computeBufferSha256(cloudTenantBuf));
          restoredTenantsCount += 1;
        }
      } catch {
        // lewati file tenant rusak
      }
    }

    if (restoredTenantsCount > 0) {
      console.log(`[VAULT RESTORE] ${restoredTenantsCount} database per-akun dipulihkan dari "${vaultBucketName}".`);
    }

    // pulihkan seluruh folder plugins bila direktori plugins lokal masih kosong
    const existingLocalPlugins = scanVaultPluginFiles(PLUGINS_ROOT_DIR);
    if (forceRestore || existingLocalPlugins.length === 0) {
      const cloudPluginsZip = await downloadVaultObject(VAULT_PLUGINS_OBJECT_PATH).catch(() => null);
      if (cloudPluginsZip && cloudPluginsZip.length > 0) {
        const extractedFiles = unzipSync(new Uint8Array(cloudPluginsZip));
        const resolvedPluginsRoot = path.resolve(PLUGINS_ROOT_DIR);
        fs.mkdirSync(resolvedPluginsRoot, { recursive: true });

        for (const [relPathRaw, fileBytes] of Object.entries(extractedFiles)) {
          const cleanRel = String(relPathRaw || '').replaceAll('\\', '/').replace(/^\/+/, '');
          if (!cleanRel || !cleanRel.endsWith('.js') || cleanRel.includes('..')) continue;

          const targetFullPath = path.resolve(resolvedPluginsRoot, cleanRel);
          if (!targetFullPath.startsWith(`${resolvedPluginsRoot}${path.sep}`)) continue;

          writeLocalFileAtomic(targetFullPath, Buffer.from(fileBytes));
          restoredPluginsCount += 1;
        }

        if (restoredPluginsCount > 0) {
          console.log(`[VAULT RESTORE] ${restoredPluginsCount} file plugin dipulihkan dari "${vaultBucketName}".`);
        }
      }
    }

    // pulihkan lid.json dan file pendukung inti dari vault saat volume kosong atau terhapus
    const cloudExtrasZip = await downloadVaultObject(VAULT_EXTRAS_OBJECT_PATH).catch(() => null);
    if (cloudExtrasZip && cloudExtrasZip.length > 0) {
      const extractedExtras = unzipSync(new Uint8Array(cloudExtrasZip));
      const resolvedVolumeRoot = path.resolve(SESSIONS_VOLUME_ROOT);
      fs.mkdirSync(resolvedVolumeRoot, { recursive: true });

      for (const [rawName, fileBytes] of Object.entries(extractedExtras)) {
        const safeBaseName = path.basename(String(rawName || '').trim());
        if (!safeBaseName || safeBaseName === 'database.json' || safeBaseName.endsWith('.tmp')) continue;
        if (safeBaseName !== '.session_secret' && !safeBaseName.endsWith('.json')) continue;

        const targetPath = path.resolve(resolvedVolumeRoot, safeBaseName);
        if (!targetPath.startsWith(`${resolvedVolumeRoot}${path.sep}`)) continue;

        let isLocalEmptyOrPlaceholder = !fs.existsSync(targetPath);
        if (!isLocalEmptyOrPlaceholder && safeBaseName === 'lid.json') {
          try {
            const currentLidContent = fs.readFileSync(targetPath, 'utf-8').trim();
            isLocalEmptyOrPlaceholder = !currentLidContent || currentLidContent === '{}';
          } catch {
            isLocalEmptyOrPlaceholder = true;
          }
        }

        if (!forceRestore && !isLocalEmptyOrPlaceholder) continue;

        writeLocalFileAtomic(targetPath, Buffer.from(fileBytes));
        if (safeBaseName === 'lid.json') {
          lastUploadedExtrasHash = '';
        }
        restoredExtrasCount += 1;
      }

      if (restoredExtrasCount > 0) {
        console.log(`[VAULT RESTORE] ${restoredExtrasCount} file konfigurasi & lid.json dipulihkan.`);
      }
    }

    // pulihkan sesi terenkripsi dengan validasi silang terhadap database.json terbaru
    fs.mkdirSync(SESSIONS_ROOT_FOLDER_PATH, { recursive: true });
    const existingRegisteredLocalSessions = fs
      .readdirSync(SESSIONS_ROOT_FOLDER_PATH, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && inspectSessionFolderState(path.join(SESSIONS_ROOT_FOLDER_PATH, ent.name)).isRegistered);

    if (forceRestore || existingRegisteredLocalSessions.length === 0) {
      const encryptedSessionsBuf = await downloadVaultObject(VAULT_SESSIONS_OBJECT_PATH).catch(() => null);
      if (encryptedSessionsBuf && encryptedSessionsBuf.length > 28) {
        try {
          const decryptedZipBuf = decryptVaultBuffer(encryptedSessionsBuf);
          const extractedMap = unzipSync(new Uint8Array(decryptedZipBuf));
          const latestMasterDb = readMasterDbForSessionValidation();
          const latestUsers = latestMasterDb?.users || {};

          const groupedByFolder = new Map();
          for (const [rawRel, bytes] of Object.entries(extractedMap)) {
            const cleanRel = String(rawRel || '').replaceAll('\\', '/').replace(/^\/+/, '');
            const parts = cleanRel.split('/').filter(Boolean);
            if (parts.length !== 2) continue;
            const [folderName, fileName] = parts;
            if (!/^[a-zA-Z0-9_-]+$/.test(folderName) || !fileName.endsWith('.json') || fileName.includes('..')) {
              continue;
            }
            if (!groupedByFolder.has(folderName)) groupedByFolder.set(folderName, new Map());
            groupedByFolder.get(folderName).set(fileName, Buffer.from(bytes));
          }

          const resolvedSessionsRoot = path.resolve(SESSIONS_ROOT_FOLDER_PATH);
          for (const [folderName, filesMap] of groupedByFolder.entries()) {
            const credsBuf = filesMap.get('creds.json');
            if (!credsBuf) continue;

            const ownerBuf = filesMap.get('.owner.json');
            if (latestMasterDb && ownerBuf) {
              try {
                const ownerObj = JSON.parse(ownerBuf.toString('utf-8'));
                const ownerId = String(ownerObj?.googleUserId || '').trim();
                if (ownerId) {
                  const dbUser = latestUsers[ownerId];
                  if (!dbUser || dbUser.sessionName === null || (dbUser.sessionName && dbUser.sessionName !== folderName)) {
                    continue;
                  }
                }
              } catch {
                continue;
              }
            }

            const targetDir = path.resolve(resolvedSessionsRoot, folderName);
            if (!targetDir.startsWith(`${resolvedSessionsRoot}${path.sep}`)) continue;
            fs.mkdirSync(targetDir, { recursive: true });

            for (const [fileName, fileBuf] of filesMap.entries()) {
              writeLocalFileAtomic(path.join(targetDir, fileName), fileBuf);
            }
            restoredSessionsCount += 1;
          }

          if (restoredSessionsCount > 0) {
            console.log(`[VAULT RESTORE] ${restoredSessionsCount} sesi WhatsApp terenkripsi dipulihkan dari "${vaultBucketName}".`);
          }
        } catch (decryptErr) {
          console.error(`[VAULT SESSIONS RESTORE WARN] Gagal dekripsi arsip sesi: ${decryptErr.message}`);
        }
      }
    }

    vaultSyncMetrics.lastBootRestoreAt = Date.now();
  } catch (restoreErr) {
    vaultSyncMetrics.lastError = restoreErr.message;
    console.error(`[VAULT RESTORE WARN] ${restoreErr.message}`);
  } finally {
    isRestoringFromVault = false;
  }

  // seed awal ke supabase bila disk lokal sudah terisi namun vault belum sinkron
  if (!restoredDb && !isLocalDatabaseEmptyOrDefault()) {
    syncDatabaseToVaultNow(false).catch(() => {});
  }
  if (restoredTenantsCount === 0 && fs.existsSync(TENANTS_LOCAL_DIR)) {
    syncAllTenantsToVaultNow(false).catch(() => {});
  }
  if (restoredPluginsCount === 0 && scanVaultPluginFiles(PLUGINS_ROOT_DIR).length > 0) {
    syncPluginsToVaultNow(false).catch(() => {});
  }
  syncVaultExtrasNow(false).catch(() => {});

  return {
    restored: restoredDb || restoredTenantsCount > 0 || restoredPluginsCount > 0 || restoredExtrasCount > 0 || restoredSessionsCount > 0,
    restoredDb,
    restoredTenantsCount,
    restoredPluginsCount,
    restoredExtrasCount,
    restoredSessionsCount
  };
}

// ringkasan status sinkronisasi vault termasuk tenant per akun dan backup sesi terenkripsi
export function getVaultSyncStatus() {
  const { vaultBucketName, isEnabled } = getSupabaseVaultConfig();
  return {
    isEnabled,
    bucketName: vaultBucketName,
    isBucketVerified: isVaultBucketVerified,
    isSyncing: Boolean(
      currentDbUploadPromise ||
      currentPluginsUploadPromise ||
      currentExtrasUploadPromise ||
      currentSessionsUploadPromise ||
      currentTenantUploadPromises.size > 0
    ),
    hasPendingTimer: Boolean(
      dbDebounceTimer || dbMaxWaitTimer || pluginsDebounceTimer || pluginsMaxWaitTimer ||
      extrasDebounceTimer || extrasMaxWaitTimer || sessionsDebounceTimer ||
      tenantDebounceTimers.size > 0 || tenantMaxWaitTimers.size > 0
    ),
    ...vaultSyncMetrics
  };
}

// Flush sinkronisasi tertunda saat server menerima sinyal stop atau restart
export async function flushPendingVaultSyncOnShutdown() {
  if (!getSupabaseVaultConfig().isEnabled) return;
  try {
    await Promise.race([
      syncAllVaultDataNow('shutdown'),
      new Promise((resolve) => setTimeout(resolve, 8000))
    ]);
  } catch {
    // Abaikan error saat proses shutdown berlangsung
  }
}