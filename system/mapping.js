// cache memori bersama dan penyimpanan konfigurasi dinamis per sesi bot xu core
import { CONFIG } from '../core/config.js';

// pembersih cache otomatis berbasis ttl dengan satu interval global hemat ram
class SweepCache {
  static instances = [];
  static sweeperStarted = false;

  constructor(ttlMs = 60000) {
    this.cache = new Map();
    this.ttl = ttlMs;
    SweepCache.instances.push(this);

    if (!SweepCache.sweeperStarted) {
      SweepCache.sweeperStarted = true;
      setInterval(() => {
        const now = Date.now();
        for (const instance of SweepCache.instances) {
          for (const [key, time] of instance.cache.entries()) {
            if (now - time > instance.ttl) {
              instance.cache.delete(key);
            } else {
              break;
            }
          }
        }
      }, 10000).unref();
    }
  }

  add(key) {
    this.cache.set(key, Date.now());
    return this;
  }

  has(key) {
    return this.cache.has(key);
  }

  delete(key) {
    return this.cache.delete(key);
  }

  get size() {
    return this.cache.size;
  }

  clear() {
    this.cache.clear();
  }

  forEach(callbackFn, thisArg) {
    this.cache.forEach((_, key) => {
      callbackFn.call(thisArg, key, key, this);
    });
  }

  keys() {
    return this.cache.keys();
  }

  values() {
    return this.cache.keys();
  }

  entries() {
    const keys = this.cache.keys();
    function* generator() {
      for (const key of keys) {
        yield [key, key];
      }
    }
    return generator();
  }

  [Symbol.iterator]() {
    return this.values();
  }
}

// pengelola cache bersama, konfigurasi sesi, dan penerus error runtime ke inspector website
let runtimeErrorReporter = null;

// mendaftarkan fungsi pengirim error ke inspector website saat server aktif
export function setRuntimeErrorReporter(reporterFn) {
  runtimeErrorReporter = typeof reporterFn === 'function' ? reporterFn : null;
}

// meneruskan error runtime modul mana pun ke real-time syntax & runtime inspector
export function reportRuntimeError(sourceLabel = 'System', errorObj = null) {
  if (typeof runtimeErrorReporter !== 'function' || !errorObj) return;
  try {
    runtimeErrorReporter(sourceLabel, errorObj);
  } catch {
    // abaikan kegagalan pelaporan error agar tidak memicu loop
  }
}

class Mapping {
  constructor() {
    this.retry = new Map();
    this.sessions = new Map();
    this.sessionConfigs = new Map();

    this.processedMessages = new SweepCache(300000);
    this.processedMsgs = this.processedMessages;
    this.processedRevoke = new SweepCache(300000);
    this.statusReactionCache = new SweepCache(300000);
    this.gfMediaCache = new SweepCache(300000);

    this.cfg = CONFIG;
    this.plugins = {};

    this.detects = new Set();
    this.approvalData = new Map();
    this.timeoutApproval = null;

    this.processedAlarms = new Map();
    this.alarmLogs = new Map();
    this.sentAdzans = new Map();
    this.adzanLogs = new Map();
    this.siderLogs = new Map();

    this.anniversaryUnique = new Set();
    this.siderUnique = new Set();
    this.birthdayUnique = new Set();
    this.activeBotUsers = new Set();

    this.unoPacks = {};
    this.timeoutData = {};
  }
}

const mapping = new Mapping();

// menyimpan atau memperbarui konfigurasi dinamis per sesi bot secara real-time
export function setSessionConfig(ownerUserId, userDatabase = {}) {
  const cleanId = String(ownerUserId || '').trim();
  if (!cleanId) return null;

  const settings = userDatabase.settings && typeof userDatabase.settings === 'object' ? userDatabase.settings : {};
  const privateSettings = userDatabase.privateSettings && typeof userDatabase.privateSettings === 'object'
    ? userDatabase.privateSettings
    : {};

  const dynamicEntry = {
    ownerUserId: cleanId,
    botType: userDatabase.botType === 'private_bot' ? 'private_bot' : 'xu_bot',
    botName: settings.botName || CONFIG.botName,
    packname: settings.packname || CONFIG.platformName,
    author: settings.author || 'Surya Core',
    header: settings.menuConfig?.header || CONFIG.header,
    footer: settings.menuConfig?.footer || CONFIG.footer,
    thumbnailUrl: settings.menuConfig?.thumbnailUrl || '',
    autoRead: Boolean(settings.autoRead ?? true),
    publicMode: Boolean(settings.publicMode ?? true),
    isNoPrefix: Boolean(settings.isNoPrefix ?? true),
    allowedPc: Boolean(settings.allowedPc ?? true),
    isAiEnabled: Boolean(settings.isAiEnabled),
    aiGroupAutoReply: Boolean(settings.aiGroupAutoReply),
    aiSystemPrompt: String(settings.aiSystemPrompt || ''),
    prefixConfig: settings.prefixConfig || {
      prefixes: '.!/#',
      cooldownSeconds: 3,
      spamLimit: CONFIG.spam?.limit || 3,
      spamCooldownSeconds: CONFIG.spam?.cooldown || 10
    },
    limitConfig: settings.limitConfig || {
      defaultLimit: 25,
      resetHourWib: 0,
      autoResetEnabled: true
    },
    customMessages: settings.customMessages || {},
    owners: Array.isArray(settings.owners) ? [...settings.owners] : [],
    toxic: Array.isArray(settings.toxic) ? [...settings.toxic] : [],
    bannedGroups: Array.isArray(settings.bannedGroups) ? [...settings.bannedGroups] : [],
    groupConfigs: settings.groupConfigs && typeof settings.groupConfigs === 'object' ? { ...settings.groupConfigs } : {},
    privateSettings: { ...privateSettings },
    updatedAt: Date.now()
  };

  mapping.sessionConfigs.set(cleanId, dynamicEntry);
  return dynamicEntry;
}

// membaca konfigurasi dinamis milik satu sesi bot berdasarkan ownerUserId
export function getSessionConfig(ownerUserId) {
  const cleanId = String(ownerUserId || '').trim();
  if (!cleanId) return null;
  return mapping.sessionConfigs.get(cleanId) || null;
}

// menggabungkan config statis core dengan override dinamis sesi tanpa memutasi objek global
export function getEffectiveSessionConfig(ownerUserId) {
  const dynamic = getSessionConfig(ownerUserId);
  if (!dynamic) return CONFIG;

  return {
    ...CONFIG,
    botName: dynamic.botName || CONFIG.botName,
    header: dynamic.header || CONFIG.header,
    footer: dynamic.footer || CONFIG.footer,
    isNoPrefix: dynamic.isNoPrefix,
    allowedPc: dynamic.allowedPc,
    cooldown: {
      ...CONFIG.cooldown,
      command: Math.max(0, Number(dynamic.prefixConfig?.cooldownSeconds ?? 3) * 1000)
    },
    spam: {
      ...CONFIG.spam,
      limit: Number(dynamic.prefixConfig?.spamLimit ?? CONFIG.spam.limit),
      cooldown: Number(dynamic.prefixConfig?.spamCooldownSeconds ?? CONFIG.spam.cooldown)
    },
    mess: {
      ...CONFIG.mess,
      ...dynamic.customMessages
    }
  };
}

// menghapus cache konfigurasi dinamis saat sesi bot dihentikan permanen
export function deleteSessionConfig(ownerUserId) {
  const cleanId = String(ownerUserId || '').trim();
  if (!cleanId) return false;
  return mapping.sessionConfigs.delete(cleanId);
}

export default mapping;

const cfg = mapping.cfg;
const plugins = mapping.plugins;
const retry = mapping.retry;
const sessions = mapping.sessions;
const sessionConfigs = mapping.sessionConfigs;
const processedMessages = mapping.processedMessages;
const processedMsgs = mapping.processedMsgs;
const processedRevoke = mapping.processedRevoke;
const statusReactionCache = mapping.statusReactionCache;
const gfMediaCache = mapping.gfMediaCache;

const detects = mapping.detects;
const approvalData = mapping.approvalData;
const timeoutApproval = mapping.timeoutApproval;

const processedAlarms = mapping.processedAlarms;
const alarmLogs = mapping.alarmLogs;
const sentAdzans = mapping.sentAdzans;
const adzanLogs = mapping.adzanLogs;
const siderLogs = mapping.siderLogs;

const anniversaryUnique = mapping.anniversaryUnique;
const siderUnique = mapping.siderUnique;
const birthdayUnique = mapping.birthdayUnique;
const activeBotUsers = mapping.activeBotUsers;

const unoPacks = mapping.unoPacks;
const timeoutData = mapping.timeoutData;

export {
  cfg,
  plugins,
  retry,
  sessions,
  sessionConfigs,
  processedMessages,
  processedMsgs,
  processedRevoke,
  statusReactionCache,
  gfMediaCache,
  detects,
  approvalData,
  timeoutApproval,
  processedAlarms,
  alarmLogs,
  sentAdzans,
  adzanLogs,
  siderLogs,
  anniversaryUnique,
  siderUnique,
  birthdayUnique,
  activeBotUsers,
  unoPacks,
  timeoutData,
  SweepCache
};