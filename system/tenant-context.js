// manajer isolasi database global.db per googleUserId berbasis AsyncLocalStorage dan JavaScript Proxy
import { AsyncLocalStorage } from 'node:async_hooks';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import models from './models.js';
import {
  readRawTenantRecord,
  sanitizeTenantUserId,
  writeRawTenantRecordAtomic
} from '../core/tenant-db.js';

const tenantAsyncStorage = new AsyncLocalStorage();
const botOwnerRegistry = new Map();
const tenantRuntimeBuckets = new Map();

const TENANT_BUCKET_SAVE_DEBOUNCE_MS = 1200;
const TENANT_BUCKET_IDLE_EVICT_MS = 2 * 60 * 60 * 1000;
const TENANT_BUCKET_EVICT_INTERVAL_MS = 10 * 60 * 1000;

let legacyGlobalSnapshot = { users: {}, groups: {}, chats: {} };
let bucketEvictionInterval = null;

// memeriksa apakah nilai merupakan plain object biasa
function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

// melakukan deep clone aman untuk objek data json
function deepCloneSafe(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

// menyaring hanya properti yang berbeda dari template default agar file tenant tetap ringkas
export function compactEntityAgainstTemplate(sourceObj, templateObj = {}, alwaysKeepKeys = []) {
  if (!isPlainObject(sourceObj)) return {};
  const keepSet = new Set(alwaysKeepKeys);
  const compact = {};

  for (const [key, val] of Object.entries(sourceObj)) {
    if (key === 'status_per_bot' || val === undefined || typeof val === 'function') continue;

    if (keepSet.has(key)) {
      compact[key] = deepCloneSafe(val);
      continue;
    }

    if (templateObj && Object.prototype.hasOwnProperty.call(templateObj, key)) {
      const defVal = templateObj[key];

      if (Array.isArray(val) && Array.isArray(defVal)) {
        if (JSON.stringify(val) !== JSON.stringify(defVal)) {
          compact[key] = deepCloneSafe(val);
        }
        continue;
      }

      if (isPlainObject(val) && isPlainObject(defVal)) {
        const nestedDiff = compactEntityAgainstTemplate(val, defVal);
        if (Object.keys(nestedDiff).length > 0) {
          compact[key] = nestedDiff;
        }
        continue;
      }

      if (val !== defVal) {
        compact[key] = deepCloneSafe(val);
      }
      continue;
    }

    compact[key] = deepCloneSafe(val);
  }

  return compact;
}

// menggabungkan data ringkas dari disk dengan nilai default template secara rekursif
export function hydrateEntityWithTemplate(storedObj, templateObj = {}) {
  const base = deepCloneSafe(templateObj || {});
  if (!isPlainObject(storedObj)) return base;

  const mergeRecursive = (target, patch) => {
    for (const [key, val] of Object.entries(patch)) {
      if (key === 'status_per_bot' || val === undefined || typeof val === 'function') continue;
      if (isPlainObject(val) && isPlainObject(target[key])) {
        mergeRecursive(target[key], val);
      } else {
        target[key] = deepCloneSafe(val);
      }
    }
  };

  mergeRecursive(base, storedObj);
  return base;
}

// menyimpan referensi snapshot legacy surya-db.json khusus untuk migrasi satu kali data status_per_bot lama
export function setLegacyGlobalDbSnapshot(rawLegacyDb = null) {
  if (!isPlainObject(rawLegacyDb)) return;
  legacyGlobalSnapshot = {
    users: isPlainObject(rawLegacyDb.users) ? rawLegacyDb.users : {},
    groups: isPlainObject(rawLegacyDb.groups) ? rawLegacyDb.groups : {},
    chats: isPlainObject(rawLegacyDb.chats) ? rawLegacyDb.chats : {}
  };
}

// menjalankan fungsi sinkron maupun asinkron dalam konteks googleUserId tertentu
export function runWithTenantContext(googleUserId, callbackFn) {
  const safeId = sanitizeTenantUserId(googleUserId);
  if (!safeId) return callbackFn();

  const currentStore = tenantAsyncStorage.getStore();
  if (currentStore && currentStore.googleUserId === safeId) {
    return callbackFn();
  }
  return tenantAsyncStorage.run({ googleUserId: safeId }, callbackFn);
}

// mengambil googleUserId aktif pada konteks eksekusi saat ini
export function getCurrentTenantId() {
  return tenantAsyncStorage.getStore()?.googleUserId || '';
}

// mendaftarkan pemetaan botJid dan nomor telepon bot ke googleUserId pemiliknya
export function registerBotOwnerMapping(botJidOrPhone, googleUserId) {
  const safeUid = sanitizeTenantUserId(googleUserId);
  if (!safeUid || !botJidOrPhone) return;

  const rawStr = String(botJidOrPhone).trim();
  const normalizedJid = rawStr.includes('@') ? jidNormalizedUser(rawStr) : '';
  const digits = rawStr.split('@')[0].split(':')[0].replace(/\D/g, '');

  if (normalizedJid) botOwnerRegistry.set(normalizedJid, safeUid);
  if (digits) botOwnerRegistry.set(digits, safeUid);
}

// menghapus pemetaan botJid atau nomor bot dari registri saat sesi diputus permanen
export function unregisterBotOwnerMapping(botJidOrPhone) {
  if (!botJidOrPhone) return;
  const rawStr = String(botJidOrPhone).trim();
  const normalizedJid = rawStr.includes('@') ? jidNormalizedUser(rawStr) : '';
  const digits = rawStr.split('@')[0].split(':')[0].replace(/\D/g, '');

  if (normalizedJid) botOwnerRegistry.delete(normalizedJid);
  if (digits) botOwnerRegistry.delete(digits);
}

// meresolusi googleUserId dari parameter eksplisit, AsyncLocalStorage, atribut soket, atau registri bot
export function resolveGoogleUserIdFromClient(client = null, explicitOwnerId = '') {
  const fromExplicit = sanitizeTenantUserId(explicitOwnerId);
  if (fromExplicit) return fromExplicit;

  const fromAsync = getCurrentTenantId();
  if (fromAsync) return fromAsync;

  const fromSocketProp = sanitizeTenantUserId(client?._xuOwnerId || '');
  if (fromSocketProp) return fromSocketProp;

  const rawBotId = String(client?.user?.jid || client?.user?.id || '').trim();
  if (!rawBotId) return '';

  const normalizedJid = jidNormalizedUser(rawBotId);
  const digits = normalizedJid.split('@')[0].split(':')[0].replace(/\D/g, '');
  return botOwnerRegistry.get(normalizedJid) || botOwnerRegistry.get(digits) || '';
}

// membentuk objek grup penuh milik tenant dari groupConfigs lama saat migrasi pertama kali
function buildHydratedGroupFromLegacyGroupCfg(groupJid, rawCfg = {}) {
  const src = isPlainObject(rawCfg) ? rawCfg : {};
  const toBotPlaceholder = (txt, fallback) => {
    const clean = String(txt || '').trim();
    if (!clean) return fallback;
    return clean.replaceAll('@user', '+user').replaceAll('@group', '+group').slice(0, 600);
  };

  return hydrateEntityWithTemplate(
    {
      jid: groupJid,
      welcome: Boolean(src.welcomeEnabled ?? src.w),
      welcomeText: toBotPlaceholder(src.welcomeMessage ?? src.wt, models.groups.welcomeText),
      goodbye: Boolean(src.goodbyeEnabled ?? src.g),
      goodbyeText: toBotPlaceholder(src.goodbyeMessage ?? src.gt, models.groups.goodbyeText),
      antilink: Boolean(src.antiLink ?? src.al),
      antitoxic: Boolean(src.antiToxic ?? src.at),
      antidelete: Boolean(src.antidelete ?? src.ad),
      antihacked: Boolean(src.antihacked ?? src.ah),
      antibot: Boolean(src.antibot ?? src.ab),
      antiluar: Boolean(src.antiluar ?? src.ao),
      detect: Boolean(src.detect ?? src.dt),
      verification: Boolean(src.verification ?? src.vf),
      autosholat: Boolean(src.autosholat ?? src.as),
      autokicksider: Boolean(src.autokicksider ?? src.ak),
      mute: Boolean(src.mute ?? src.mt),
      city: String(src.city ?? src.ct ?? 'semarang').trim().slice(0, 48) || 'semarang'
    },
    models.groups
  );
}

// memuat atau menginisialisasi bucket users, groups, dan chats terisolasi untuk satu googleUserId
export function getTenantBucket(googleUserId) {
  const safeId = sanitizeTenantUserId(googleUserId);
  if (!safeId) return null;

  const existing = tenantRuntimeBuckets.get(safeId);
  if (existing) {
    existing.lastAccessAt = Date.now();
    return existing;
  }

  const rawTenant = readRawTenantRecord(safeId) || {};
  const hydratedGroups = {};
  const hydratedUsers = {};
  const hydratedChats = {};
  let needsInitialPersist = false;

  if (isPlainObject(rawTenant.waGroups)) {
    for (const [jid, grpVal] of Object.entries(rawTenant.waGroups)) {
      if (!String(jid || '').endsWith('@g.us') || !isPlainObject(grpVal)) continue;
      const cleanGrp = hydrateEntityWithTemplate({ ...grpVal, jid }, models.groups);
      delete cleanGrp.status_per_bot;
      hydratedGroups[jid] = cleanGrp;
    }
  } else if (isPlainObject(rawTenant.settings?.groupConfigs)) {
    for (const [jid, cfgVal] of Object.entries(rawTenant.settings.groupConfigs)) {
      if (!String(jid || '').endsWith('@g.us') || !isPlainObject(cfgVal)) continue;
      hydratedGroups[jid] = buildHydratedGroupFromLegacyGroupCfg(jid, cfgVal);
      needsInitialPersist = true;
    }
  }

  if (isPlainObject(rawTenant.waUsers)) {
    for (const [jid, usrVal] of Object.entries(rawTenant.waUsers)) {
      if (!/(@s\.whatsapp\.net|@lid)$/i.test(jid) || !isPlainObject(usrVal)) continue;
      const keys = Object.keys(usrVal);
      const isMinimalPrivateUser = keys.length > 0 && keys.every((k) => k === 'id' || k === 'jid' || k === 'name');
      if (isMinimalPrivateUser) {
        hydratedUsers[jid] = {
          id: usrVal.id || jid,
          name: usrVal.name || jid.split('@')[0]
        };
      } else {
        const cleanUsr = hydrateEntityWithTemplate({ ...usrVal, id: jid, jid }, models.users);
        delete cleanUsr.status_per_bot;
        hydratedUsers[jid] = cleanUsr;
      }
    }
  } else if (isPlainObject(legacyGlobalSnapshot.users)) {
    for (const [jid, legacyUsr] of Object.entries(legacyGlobalSnapshot.users)) {
      if (!/(@s\.whatsapp\.net|@lid)$/i.test(jid) || !isPlainObject(legacyUsr)) continue;
      const scopedBucket = legacyUsr.status_per_bot?.[safeId];
      if (!isPlainObject(scopedBucket)) continue;

      const migratedUser = hydrateEntityWithTemplate(
        {
          ...legacyUsr,
          id: jid,
          jid,
          limit: scopedBucket.limit ?? legacyUsr.limit,
          premium: Boolean(scopedBucket.premium),
          banned: Boolean(scopedBucket.banned)
        },
        models.users
      );
      delete migratedUser.status_per_bot;
      hydratedUsers[jid] = migratedUser;
      needsInitialPersist = true;
    }
  }

  if (isPlainObject(rawTenant.waChats)) {
    for (const [jid, chatVal] of Object.entries(rawTenant.waChats)) {
      if (!/(@s\.whatsapp\.net|@g\.us)$/i.test(jid) || !isPlainObject(chatVal)) continue;
      hydratedChats[jid] = hydrateEntityWithTemplate(chatVal, models.chats);
    }
  }

  const bucket = {
    googleUserId: safeId,
    users: hydratedUsers,
    groups: hydratedGroups,
    chats: hydratedChats,
    isDirty: needsInitialPersist,
    lastAccessAt: Date.now(),
    saveTimer: null
  };

  tenantRuntimeBuckets.set(safeId, bucket);
  if (needsInitialPersist) {
    scheduleTenantRuntimeSave(safeId);
  }
  return bucket;
}

// memadatkan seluruh koleksi users, groups, dan chats milik satu tenant sebelum disimpan ke file json
function serializeTenantBucketCompact(bucket) {
  const compactGroups = {};
  for (const [jid, grpObj] of Object.entries(bucket.groups || {})) {
    if (!String(jid || '').endsWith('@g.us') || !isPlainObject(grpObj)) continue;
    compactGroups[jid] = compactEntityAgainstTemplate(grpObj, models.groups, ['jid']);
  }

  const compactUsers = {};
  for (const [jid, usrObj] of Object.entries(bucket.users || {})) {
    if (!/(@s\.whatsapp\.net|@lid)$/i.test(jid) || !isPlainObject(usrObj)) continue;
    const keys = Object.keys(usrObj);
    const isMinimalPrivateUser = keys.length > 0 && keys.every((k) => k === 'id' || k === 'jid' || k === 'name');
    if (isMinimalPrivateUser) {
      compactUsers[jid] = {
        id: usrObj.id || jid,
        name: String(usrObj.name || jid.split('@')[0]).slice(0, 80)
      };
    } else {
      compactUsers[jid] = compactEntityAgainstTemplate(usrObj, models.users, ['id', 'jid', 'name']);
    }
  }

  const compactChats = {};
  for (const [jid, chatObj] of Object.entries(bucket.chats || {})) {
    if (!/(@s\.whatsapp\.net|@g\.us)$/i.test(jid) || !isPlainObject(chatObj)) continue;
    const compactedChat = compactEntityAgainstTemplate(chatObj, models.chats);
    if (Object.keys(compactedChat).length > 0) {
      compactChats[jid] = compactedChat;
    }
  }

  return {
    waGroups: compactGroups,
    waUsers: compactUsers,
    waChats: compactChats
  };
}

// menulis koleksi runtime milik satu tenant ke tenants/<googleUserId>.json secara atomic dan sinkron ke vault
export function flushTenantRuntimeNow(googleUserId, { immediate = false } = {}) {
  const safeId = sanitizeTenantUserId(googleUserId);
  if (!safeId) return false;

  const bucket = tenantRuntimeBuckets.get(safeId);
  if (!bucket) return false;

  if (bucket.saveTimer) {
    clearTimeout(bucket.saveTimer);
    bucket.saveTimer = null;
  }

  const existingRecord = readRawTenantRecord(safeId) || { googleUserId: safeId };
  const compacted = serializeTenantBucketCompact(bucket);

  writeRawTenantRecordAtomic(
    safeId,
    {
      ...existingRecord,
      googleUserId: safeId,
      waGroups: compacted.waGroups,
      waUsers: compacted.waUsers,
      waChats: compacted.waChats
    },
    { immediate }
  );

  bucket.isDirty = false;
  return true;
}

// menjadwalkan penyimpanan debounced koleksi runtime tenant agar pesan masuk beruntun tidak membebani disk
export function scheduleTenantRuntimeSave(googleUserId = '') {
  const safeId = sanitizeTenantUserId(googleUserId || getCurrentTenantId());
  if (!safeId) return;

  const bucket = tenantRuntimeBuckets.get(safeId);
  if (!bucket) return;

  bucket.isDirty = true;
  bucket.lastAccessAt = Date.now();

  if (bucket.saveTimer) clearTimeout(bucket.saveTimer);
  bucket.saveTimer = setTimeout(() => {
    bucket.saveTimer = null;
    flushTenantRuntimeNow(safeId, { immediate: false });
  }, TENANT_BUCKET_SAVE_DEBOUNCE_MS);
  if (typeof bucket.saveTimer.unref === 'function') bucket.saveTimer.unref();
}

// menghapus cache bucket runtime milik satu akun saat akun dihapus atau rollback
export function clearTenantRuntimeBucket(googleUserId = '') {
  const safeId = sanitizeTenantUserId(googleUserId);
  if (!safeId) {
    for (const bucket of tenantRuntimeBuckets.values()) {
      if (bucket.saveTimer) clearTimeout(bucket.saveTimer);
    }
    tenantRuntimeBuckets.clear();
    return;
  }

  const bucket = tenantRuntimeBuckets.get(safeId);
  if (bucket) {
    if (bucket.saveTimer) clearTimeout(bucket.saveTimer);
    tenantRuntimeBuckets.delete(safeId);
  }
}

// menyapu bucket runtime yang idle lebih dari 2 jam dari memori ram
function startTenantBucketIdleEviction() {
  if (bucketEvictionInterval) return;

  bucketEvictionInterval = setInterval(() => {
    const nowMs = Date.now();
    for (const [safeId, bucket] of tenantRuntimeBuckets.entries()) {
      if (!bucket || bucket.isDirty || bucket.saveTimer) continue;
      if (nowMs - Number(bucket.lastAccessAt || 0) > TENANT_BUCKET_IDLE_EVICT_MS) {
        tenantRuntimeBuckets.delete(safeId);
      }
    }
  }, TENANT_BUCKET_EVICT_INTERVAL_MS);

  if (typeof bucketEvictionInterval.unref === 'function') {
    bucketEvictionInterval.unref();
  }
}

startTenantBucketIdleEviction();

// membuat Proxy dinamis untuk global.db.users, global.db.groups, dan global.db.chats berbasis AsyncLocalStorage
export function createScopedCollectionProxy(collectionName, fallbackTarget = {}) {
  const resolveTarget = () => {
    const activeUid = getCurrentTenantId();
    if (activeUid) {
      const bucket = getTenantBucket(activeUid);
      if (bucket && isPlainObject(bucket[collectionName])) {
        return bucket[collectionName];
      }
    }
    return fallbackTarget;
  };

  return new Proxy({}, {
    get(_dummy, prop) {
      if (prop === '__isTenantScopedProxy') return true;
      const activeObj = resolveTarget();
      return Reflect.get(activeObj, prop);
    },
    set(_dummy, prop, value) {
      const activeObj = resolveTarget();
      const ok = Reflect.set(activeObj, prop, value);
      const activeUid = getCurrentTenantId();
      if (activeUid) scheduleTenantRuntimeSave(activeUid);
      return ok;
    },
    deleteProperty(_dummy, prop) {
      const activeObj = resolveTarget();
      const ok = Reflect.deleteProperty(activeObj, prop);
      const activeUid = getCurrentTenantId();
      if (activeUid) scheduleTenantRuntimeSave(activeUid);
      return ok;
    },
    has(_dummy, prop) {
      return Reflect.has(resolveTarget(), prop);
    },
    ownKeys() {
      return Reflect.ownKeys(resolveTarget());
    },
    getOwnPropertyDescriptor(_dummy, prop) {
      const desc = Reflect.getOwnPropertyDescriptor(resolveTarget(), prop);
      if (!desc) return undefined;
      return { ...desc, configurable: true };
    },
    defineProperty(_dummy, prop, descriptor) {
      const activeObj = resolveTarget();
      const ok = Reflect.defineProperty(activeObj, prop, descriptor);
      const activeUid = getCurrentTenantId();
      if (activeUid) scheduleTenantRuntimeSave(activeUid);
      return ok;
    }
  });
}

// memasang properti Proxy dinamis pada objek global.db agar tidak bisa ditimpa secara tidak sengaja
export function installScopedGlobalDbProxies(targetGlobalDb, fallbackStore = { users: {}, groups: {}, chats: {} }) {
  const collections = ['users', 'groups', 'chats'];

  for (const colName of collections) {
    const fallbackObj = isPlainObject(fallbackStore[colName]) ? fallbackStore[colName] : {};
    const scopedProxy = createScopedCollectionProxy(colName, fallbackObj);

    Object.defineProperty(targetGlobalDb, colName, {
      enumerable: true,
      configurable: true,
      get() {
        return scopedProxy;
      },
      set(nextVal) {
        if (!nextVal || nextVal === scopedProxy || !isPlainObject(nextVal)) return;
        const activeUid = getCurrentTenantId();
        if (activeUid) {
          const bucket = getTenantBucket(activeUid);
          if (bucket) {
            bucket[colName] = nextVal;
            scheduleTenantRuntimeSave(activeUid);
          }
          return;
        }
        Object.keys(fallbackObj).forEach((k) => delete fallbackObj[k]);
        Object.assign(fallbackObj, nextVal);
      }
    });
  }

  return targetGlobalDb;
}
