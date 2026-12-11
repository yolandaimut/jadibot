// agregasi statistik gateway global persisten lintas sesi xu bot dan private bot
import fs from 'fs';
import path from 'path';
import { SESSIONS_VOLUME_ROOT } from './config.js';
import {
  getAllUsersGlobalMonitorSnapshot,
  getAllWhatsappUsersCrossBotSnapshot
} from './database.js';
import { getFeatureCatalogList } from './plugin-manager.js';
import { scheduleVaultExtrasSync } from './supabase-vault.js';

const GATEWAY_STATS_FILE_PATH = path.join(SESSIONS_VOLUME_ROOT, 'gateway-stats.json');
const DISK_FLUSH_DEBOUNCE_MS = 2500;
const FEATURE_COUNT_CACHE_TTL_MS = 60000;

let gatewayStatsState = null;
let isStatsDirty = false;
let flushTimer = null;
let cachedFeaturesTotal = 0;
let lastFeaturesScanAtMs = 0;

// menyusun struktur awal penyimpanan statistik gateway global
function createDefaultGatewayStatsState() {
  return {
    version: 1,
    totalMessagesReceived: 0,
    totalMessagesSent: 0,
    lastKnownUsersCount: 0,
    lastKnownFeaturesCount: 0,
    accountWatermarks: {},
    updatedAt: Date.now()
  };
}

// memuat file gateway-stats.json ke memori secara lazy
function ensureGatewayStatsLoaded() {
  if (gatewayStatsState) return gatewayStatsState;

  const fallback = createDefaultGatewayStatsState();
  try {
    if (fs.existsSync(GATEWAY_STATS_FILE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(GATEWAY_STATS_FILE_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        gatewayStatsState = {
          version: 1,
          totalMessagesReceived: Math.max(0, Number(parsed.totalMessagesReceived || 0)),
          totalMessagesSent: Math.max(0, Number(parsed.totalMessagesSent || 0)),
          lastKnownUsersCount: Math.max(0, Number(parsed.lastKnownUsersCount || 0)),
          lastKnownFeaturesCount: Math.max(0, Number(parsed.lastKnownFeaturesCount || 0)),
          accountWatermarks: parsed.accountWatermarks && typeof parsed.accountWatermarks === 'object'
            ? parsed.accountWatermarks
            : {},
          updatedAt: Number(parsed.updatedAt || Date.now())
        };
        return gatewayStatsState;
      }
    }
  } catch (readErr) {
    console.error(`[GATEWAY STATS WARN] Gagal membaca cache lokal: ${readErr.message}`);
  }

  gatewayStatsState = fallback;
  return gatewayStatsState;
}

// menulis state statistik gateway global ke disk secara atomic dan menjadwalkan sync vault
export function flushGlobalGatewayStatsSync() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!gatewayStatsState || !isStatsDirty) return false;

  try {
    fs.mkdirSync(SESSIONS_VOLUME_ROOT, { recursive: true });
    const tempPath = `${GATEWAY_STATS_FILE_PATH}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(gatewayStatsState, null, 2), 'utf-8');
    fs.renameSync(tempPath, GATEWAY_STATS_FILE_PATH);
    isStatsDirty = false;
    scheduleVaultExtrasSync();
    return true;
  } catch (writeErr) {
    console.error(`[GATEWAY STATS WARN] Gagal menulis statistik ke disk: ${writeErr.message}`);
    return false;
  }
}

// menjadwalkan penulisan debounced ke disk agar tidak membebani io saat trafik tinggi
function scheduleGatewayStatsFlush() {
  isStatsDirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushGlobalGatewayStatsSync();
  }, DISK_FLUSH_DEBOUNCE_MS);
  flushTimer.unref();
}

// menghitung total command private bot secara dinamis dari adapter atau file private/client.js
async function countPrivateBotCommandsDynamic() {
  try {
    const adapterMod = await import('./private-bot-adapter.js').catch(() => null);
    const catalogFn = adapterMod?.getPrivateBotFeatureCatalog || adapterMod?.getPrivateBotCatalog;
    if (typeof catalogFn === 'function') {
      const list = await catalogFn();
      if (Array.isArray(list)) {
        let total = 0;
        for (const item of list) {
          total += Array.isArray(item?.commands) ? item.commands.length : 1;
        }
        return total;
      }
    }
  } catch {
    // lanjut ke pemindaian fallback berkas private/client.js
  }

  try {
    const clientFilePath = path.resolve(process.cwd(), 'private', 'client.js');
    if (!fs.existsSync(clientFilePath)) return 0;
    const sourceText = fs.readFileSync(clientFilePath, 'utf-8');
    const caseMatches = sourceText.match(/\bcase\s+['"`][^'"`]+['"`]\s*:/g);
    return Array.isArray(caseMatches) ? caseMatches.length : 0;
  } catch {
    return 0;
  }
}

// menghitung total fitur aktif lintas xu bot plugins dan private bot dengan cache berkala
export async function resolveTotalActiveFeaturesCount(forceRefresh = false) {
  const nowMs = Date.now();
  if (!forceRefresh && cachedFeaturesTotal > 0 && nowMs - lastFeaturesScanAtMs < FEATURE_COUNT_CACHE_TTL_MS) {
    return cachedFeaturesTotal;
  }

  let xuCommandsCount = 0;
  try {
    const catalogList = await getFeatureCatalogList();
    if (Array.isArray(catalogList)) {
      for (const entry of catalogList) {
        const cmds = Array.isArray(entry?.commands) ? entry.commands.length : 0;
        const aliases = Array.isArray(entry?.aliases) ? entry.aliases.length : 0;
        xuCommandsCount += cmds + aliases;
      }
    }
  } catch {
    xuCommandsCount = 0;
  }

  const privateCommandsCount = await countPrivateBotCommandsDynamic();
  const combinedTotal = Math.max(0, xuCommandsCount + privateCommandsCount);

  if (combinedTotal > 0 || forceRefresh) {
    cachedFeaturesTotal = combinedTotal;
    lastFeaturesScanAtMs = nowMs;
  }

  return cachedFeaturesTotal;
}

// menyinkronkan delta pesan masuk/keluar dari semua sesi aktif tanpa pernah mereset total
function reconcileMessagesFromMonitor(activeBotSessions) {
  const state = ensureGatewayStatsLoaded();
  let monitorSnapshot = null;

  try {
    monitorSnapshot = getAllUsersGlobalMonitorSnapshot(activeBotSessions);
  } catch {
    return { activeBotsCount: 0, totalAccountsCount: 0 };
  }

  const sessions = Array.isArray(monitorSnapshot?.sessions) ? monitorSnapshot.sessions : [];
  const watermarks = state.accountWatermarks;
  const isFreshInitialization =
    state.totalMessagesReceived === 0 &&
    state.totalMessagesSent === 0 &&
    Object.keys(watermarks).length === 0;

  let changed = false;
  let sumAllAccountsIn = 0;
  let sumAllAccountsOut = 0;

  for (const row of sessions) {
    const uid = String(row?.googleUserId || '').trim();
    if (!uid) continue;

    const currentIn = Math.max(0, Number(row.totalMessagesReceived || 0));
    const currentOut = Math.max(0, Number(row.totalMessagesSent || 0));
    sumAllAccountsIn += currentIn;
    sumAllAccountsOut += currentOut;

    const prevMark = watermarks[uid];
    if (!prevMark) {
      watermarks[uid] = { in: currentIn, out: currentOut };
      if (!isFreshInitialization && (currentIn > 0 || currentOut > 0)) {
        state.totalMessagesReceived += currentIn;
        state.totalMessagesSent += currentOut;
      }
      changed = true;
      continue;
    }

    const prevIn = Math.max(0, Number(prevMark.in || 0));
    const prevOut = Math.max(0, Number(prevMark.out || 0));

    if (currentIn > prevIn) {
      state.totalMessagesReceived += currentIn - prevIn;
      prevMark.in = currentIn;
      changed = true;
    } else if (currentIn < prevIn) {
      // akun direset atau sesi baru: perbarui watermark tanpa mengurangi total global
      prevMark.in = currentIn;
      changed = true;
    }

    if (currentOut > prevOut) {
      state.totalMessagesSent += currentOut - prevOut;
      prevMark.out = currentOut;
      changed = true;
    } else if (currentOut < prevOut) {
      prevMark.out = currentOut;
      changed = true;
    }
  }

  if (isFreshInitialization && (sumAllAccountsIn > 0 || sumAllAccountsOut > 0)) {
    state.totalMessagesReceived = sumAllAccountsIn;
    state.totalMessagesSent = sumAllAccountsOut;
    changed = true;
  }

  // pastikan total global tidak pernah lebih kecil dari akumulasi live saat ini
  if (sumAllAccountsIn > state.totalMessagesReceived) {
    state.totalMessagesReceived = sumAllAccountsIn;
    changed = true;
  }
  if (sumAllAccountsOut > state.totalMessagesSent) {
    state.totalMessagesSent = sumAllAccountsOut;
    changed = true;
  }

  if (changed) {
    state.updatedAt = Date.now();
    scheduleGatewayStatsFlush();
  }

  return {
    activeBotsCount: Number(monitorSnapshot?.summary?.onlineCount || 0),
    totalAccountsCount: Number(monitorSnapshot?.summary?.totalUsers || sessions.length)
  };
}

// menghitung total pengguna unik lintas seluruh sesi bot xu bot dan private bot
function resolveTotalGlobalUsersCount(activeBotSessions) {
  const state = ensureGatewayStatsLoaded();
  try {
    const crossBotSnap = getAllWhatsappUsersCrossBotSnapshot(activeBotSessions);
    const liveUsersCount = Math.max(0, Number(crossBotSnap?.summary?.totalWaUsers || 0));
    if (liveUsersCount > 0 || Object.keys(global.db?.users || {}).length === 0) {
      if (state.lastKnownUsersCount !== liveUsersCount) {
        state.lastKnownUsersCount = liveUsersCount;
        state.updatedAt = Date.now();
        scheduleGatewayStatsFlush();
      }
      return liveUsersCount;
    }
  } catch {
    // gunakan nilai tersimpan jika snapshot sementara belum siap
  }

  const globalDbCount = Object.keys(global.db?.users || {}).length;
  return globalDbCount > 0 ? globalDbCount : state.lastKnownUsersCount;
}

// menambahkan kenaikan manual langsung bila dipanggil dari handler pesan instan
export function incrementGlobalGatewayCounter({ receivedDelta = 0, sentDelta = 0 } = {}) {
  const state = ensureGatewayStatsLoaded();
  const addIn = Math.max(0, Number(receivedDelta || 0));
  const addOut = Math.max(0, Number(sentDelta || 0));
  if (addIn === 0 && addOut === 0) return state;

  state.totalMessagesReceived += addIn;
  state.totalMessagesSent += addOut;
  state.updatedAt = Date.now();
  scheduleGatewayStatsFlush();
  return state;
}

// memaksa pembaruan cache jumlah fitur setelah perubahan plugin ide
export async function refreshGlobalFeaturesCount() {
  return resolveTotalActiveFeaturesCount(true);
}

// menyusun payload lengkap statistik gateway global untuk dikirim ke frontend
export async function getGlobalGatewayStatsSnapshot(activeBotSessions, { forceRefreshFeatures = false } = {}) {
  const state = ensureGatewayStatsLoaded();
  const { activeBotsCount, totalAccountsCount } = reconcileMessagesFromMonitor(activeBotSessions);
  const totalUsers = resolveTotalGlobalUsersCount(activeBotSessions);
  const totalFeatures = await resolveTotalActiveFeaturesCount(forceRefreshFeatures);

  if (totalFeatures > 0 && state.lastKnownFeaturesCount !== totalFeatures) {
    state.lastKnownFeaturesCount = totalFeatures;
    state.updatedAt = Date.now();
    scheduleGatewayStatsFlush();
  }

  return {
    totalMessagesReceived: state.totalMessagesReceived,
    totalMessagesSent: state.totalMessagesSent,
    totalUsers,
    totalFeatures: totalFeatures || state.lastKnownFeaturesCount,
    activeBotsCount,
    totalAccountsCount,
    serverTimestamp: Date.now()
  };
}
