import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  ADMIN_EMAILS,
  ADMIN_GOOGLE_IDS,
  CONFIG,
  DEFAULT_TRIAL_DAYS,
  MAIN_DATABASE_FILE_PATH,
  SESSIONS_ROOT_FOLDER_PATH,
  SESSIONS_VOLUME_ROOT
} from './config.js';
import { GLOBAL_MESSAGES, formatMsg } from './messages.js';
import {
  scheduleDatabaseVaultSync,
  syncDatabaseToVaultImmediate
} from './supabase-vault.js';
import {
  deleteTenantRecordPermanently,
  flushAllDirtyTenantsToDiskSync,
  flushDirtyTenantsToVaultImmediate,
  getTenantStorageMetrics,
  invalidateAllTenantRamCaches,
  listTenantIdsOnDisk,
  readRawTenantRecord,
  writeRawTenantRecordAtomic
} from './tenant-db.js';
import models from '../system/models.js';
import {
  clearTenantRuntimeBucket,
  compactEntityAgainstTemplate,
  flushTenantRuntimeNow,
  getCurrentTenantId,
  getTenantBucket,
  hydrateEntityWithTemplate,
  scheduleTenantRuntimeSave
} from '../system/tenant-context.js';

const ALLOWED_ANNOUNCEMENT_CATEGORIES = ['INFO', 'SUCCESS', 'WARN', 'DANGER'];
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const MAX_PUBLIC_CHAT_HISTORY = 120;
const MAX_STICKERS_PER_USER = 60;
const MAX_PINNED_MESSAGES = 10;
const MEDIA_DELETE_GRACE_PERIOD_MS = 12 * 60 * 60 * 1000;
const DEFAULT_MAX_BOT_USERS = Math.max(0, parseInt(process.env.MAX_BOT_USERS || '50', 10) || 50);

// memformat ukuran byte ke satuan mudah dibaca
export function formatBytesReadable(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// menormalisasi kategori pengumuman ke format baku
function normalizeAnnouncementCategory(rawCategory) {
  const upper = String(rawCategory || 'INFO').trim().toUpperCase();
  return ALLOWED_ANNOUNCEMENT_CATEGORIES.includes(upper) ? upper : 'INFO';
}

// mengonversi item pengumuman terbaru ke format tunggal kompatibilitas lama
function buildLegacyAnnouncementFromList(announcementsList = []) {
  const latest = Array.isArray(announcementsList) && announcementsList.length > 0 ? announcementsList[0] : null;
  if (!latest) {
    return { text: '', level: 'info', updatedAt: Date.now() };
  }
  return {
    text: latest.text,
    level: normalizeAnnouncementCategory(latest.category).toLowerCase(),
    updatedAt: Number(latest.createdAt || Date.now())
  };
}

// membuat hash kata sandi atau otp aman menggunakan scrypt dan random salt
function createScryptHashRecord(plainSecret) {
  const saltHex = crypto.randomBytes(16).toString('hex');
  const hashHex = crypto.scryptSync(String(plainSecret), saltHex, 64).toString('hex');
  return { saltHex, hashHex };
}

// memverifikasi kata sandi atau otp terhadap hash tersimpan dengan timing-safe comparison
function verifyScryptHashRecord(plainSecret, storedSaltHex, storedHashHex) {
  if (!storedSaltHex || !storedHashHex) return false;
  const computedBuffer = crypto.scryptSync(String(plainSecret), storedSaltHex, 64);
  const storedBuffer = Buffer.from(storedHashHex, 'hex');
  if (computedBuffer.length !== storedBuffer.length) return false;
  return crypto.timingSafeEqual(computedBuffer, storedBuffer);
}

// memformat kunci tanggal YYYY-MM-DD zona waktu Asia/Jakarta
export function getJakartaDateKey(dateObj = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dateObj);
}

// menormalisasi daftar pengumuman agar kompatibel dengan format lama dan baru
function normalizeAnnouncementsList(parsedContent) {
  if (Array.isArray(parsedContent?.announcements)) {
    return parsedContent.announcements
      .filter((item) => item && String(item.text || '').trim())
      .map((item) => ({
        id: String(item.id || `ann_${item.createdAt || Date.now()}`),
        title: String(item.title || GLOBAL_MESSAGES.community.defaultAnnouncementTitle).trim().slice(0, 100),
        category: normalizeAnnouncementCategory(item.category),
        text: String(item.text || '').trim().slice(0, 1200),
        createdAt: Number(item.createdAt || Date.now())
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  const legacyText = String(parsedContent?.announcement?.text || '').trim();
  if (legacyText) {
    return [{
      id: `ann_${parsedContent.announcement.updatedAt || Date.now()}`,
      title: GLOBAL_MESSAGES.community.defaultAnnouncementTitle,
      category: normalizeAnnouncementCategory(parsedContent.announcement.level),
      text: legacyText,
      createdAt: Number(parsedContent.announcement.updatedAt || Date.now())
    }];
  }

  return [];
}

// cache master database di ram beserta status antrean tulis async non-blocking
let masterDatabaseRamCache = null;
let isMasterDbDirty = false;
let masterDbFlushTimer = null;
let masterDbMaxWaitTimer = null;
let activeAsyncFlushPromise = Promise.resolve();
let lastMasterDbDiskWriteAt = 0;

const MASTER_DB_DEBOUNCE_MS = 1500;
const MASTER_DB_MAX_WAIT_MS = 5000;

// membersihkan cache ram database agar pembacaan berikutnya memuat ulang langsung dari disk
export function invalidateMasterDatabaseCache() {
  masterDatabaseRamCache = null;
  isMasterDbDirty = false;
  if (masterDbFlushTimer) {
    clearTimeout(masterDbFlushTimer);
    masterDbFlushTimer = null;
  }
  if (masterDbMaxWaitTimer) {
    clearTimeout(masterDbMaxWaitTimer);
    masterDbMaxWaitTimer = null;
  }
}

// mengeksekusi penulisan sinkron atomic ke disk untuk transaksi kritis dan graceful shutdown
export function flushMasterDatabaseToDiskSync() {
  if (masterDbFlushTimer) {
    clearTimeout(masterDbFlushTimer);
    masterDbFlushTimer = null;
  }
  if (masterDbMaxWaitTimer) {
    clearTimeout(masterDbMaxWaitTimer);
    masterDbMaxWaitTimer = null;
  }
  if (!masterDatabaseRamCache || !isMasterDbDirty) return false;

  fs.mkdirSync(SESSIONS_VOLUME_ROOT, { recursive: true });
  const tempFilePath = `${MAIN_DATABASE_FILE_PATH}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tempFilePath, JSON.stringify(masterDatabaseRamCache), 'utf-8');
    fs.renameSync(tempFilePath, MAIN_DATABASE_FILE_PATH);
    isMasterDbDirty = false;
    lastMasterDbDiskWriteAt = Date.now();
    return true;
  } catch (writeErr) {
    try {
      if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    } catch {
      // abaikan error pembersihan berkas sementara
    }
    throw writeErr;
  }
}

// menjalankan penulisan atomic secara async berurutan tanpa memblokir event loop
function executeAsyncMasterDatabaseFlush() {
  if (masterDbFlushTimer) {
    clearTimeout(masterDbFlushTimer);
    masterDbFlushTimer = null;
  }
  if (masterDbMaxWaitTimer) {
    clearTimeout(masterDbMaxWaitTimer);
    masterDbMaxWaitTimer = null;
  }

  activeAsyncFlushPromise = activeAsyncFlushPromise
    .then(async () => {
      if (!masterDatabaseRamCache || !isMasterDbDirty) return;
      const serializedPayload = JSON.stringify(masterDatabaseRamCache);
      isMasterDbDirty = false;

      await fs.promises.mkdir(SESSIONS_VOLUME_ROOT, { recursive: true });
      const tempFilePath = `${MAIN_DATABASE_FILE_PATH}.${process.pid}.${Date.now()}.tmp`;
      try {
        await fs.promises.writeFile(tempFilePath, serializedPayload, 'utf-8');
        await fs.promises.rename(tempFilePath, MAIN_DATABASE_FILE_PATH);
        lastMasterDbDiskWriteAt = Date.now();
      } catch (asyncWriteErr) {
        isMasterDbDirty = true;
        await fs.promises.unlink(tempFilePath).catch(() => {});
        console.error('[DATABASE ASYNC FLUSH ERROR]', asyncWriteErr.message);
      }
    })
    .catch(() => {});

  return activeAsyncFlushPromise;
}

// menjadwalkan penulisan debounced ke disk dengan batas tunggu maksimal
function scheduleAsyncMasterDatabaseFlush() {
  if (masterDbFlushTimer) clearTimeout(masterDbFlushTimer);
  masterDbFlushTimer = setTimeout(() => {
    executeAsyncMasterDatabaseFlush();
  }, MASTER_DB_DEBOUNCE_MS);
  if (typeof masterDbFlushTimer.unref === 'function') masterDbFlushTimer.unref();

  if (!masterDbMaxWaitTimer) {
    masterDbMaxWaitTimer = setTimeout(() => {
      executeAsyncMasterDatabaseFlush();
    }, MASTER_DB_MAX_WAIT_MS);
    if (typeof masterDbMaxWaitTimer.unref === 'function') masterDbMaxWaitTimer.unref();
  }
}

// mengambil ringkasan status cache memori dan kesehatan penulisan database.json
export function getMasterDatabaseCacheStatus() {
  let fileSizeBytes = 0;
  try {
    if (fs.existsSync(MAIN_DATABASE_FILE_PATH)) {
      fileSizeBytes = fs.statSync(MAIN_DATABASE_FILE_PATH).size;
    }
  } catch {
    fileSizeBytes = 0;
  }

  return {
    isLoadedInRam: Boolean(masterDatabaseRamCache),
    isDirty: isMasterDbDirty,
    lastDiskWriteAt: lastMasterDbDiskWriteAt,
    fileSizeBytes,
    fileSizeLabel: formatBytesReadable(fileSizeBytes)
  };
}

// membaca master database dari cache ram dengan auto-migrasi akun lama ke tenants dan perapian ukuran
export function readMasterDatabaseFile() {
  if (masterDatabaseRamCache && typeof masterDatabaseRamCache === 'object') {
    return masterDatabaseRamCache;
  }

  const defaultMaster = {
    users: {},
    groups: {},
    setting: {},
    metadata: {},
    authAccounts: {},
    platformAdmins: [],
    platformSettings: {
      maxBotUsers: DEFAULT_MAX_BOT_USERS
    },
    vouchers: {},
    passwordOtps: {},
    pushSubscriptions: {},
    publicChatMessages: [],
    pinnedMessages: [],
    pendingMediaDeletions: [],
    userProfiles: {},
    directMessages: {},
    communityWelcomedIds: [],
    communityBlockedUsers: [],
    featureSuggestions: [],
    auditLogs: [],
    dbSnapshots: [],
    announcement: { text: '', level: 'info', updatedAt: 0 },
    announcements: []
  };

  if (!fs.existsSync(MAIN_DATABASE_FILE_PATH)) {
    masterDatabaseRamCache = defaultMaster;
    return masterDatabaseRamCache;
  }

  try {
    const parsedContent = JSON.parse(fs.readFileSync(MAIN_DATABASE_FILE_PATH, 'utf-8'));
    if (!parsedContent || typeof parsedContent.users !== 'object') {
      masterDatabaseRamCache = defaultMaster;
      return masterDatabaseRamCache;
    }

    const normalizedAnnouncements = normalizeAnnouncementsList(parsedContent);
    const rawMaxBots = parsedContent.platformSettings?.maxBotUsers;
    const resolvedMaxBotUsers =
      rawMaxBots !== undefined && rawMaxBots !== null && Number.isFinite(Number(rawMaxBots))
        ? Math.max(0, Math.floor(Number(rawMaxBots)))
        : DEFAULT_MAX_BOT_USERS;

    const cleanedUsersMap = {};
    let hasMigratedAnyLegacyUser = false;

    for (const [userKey, rawVal] of Object.entries(parsedContent.users || {})) {
      if (!userKey || !rawVal || typeof rawVal !== 'object') continue;

      if (/(@s\.whatsapp\.net|@lid)$/i.test(userKey)) {
        hasMigratedAnyLegacyUser = true;
        continue;
      }

      const isLegacyBloatedRecord = Boolean(
        rawVal.settings ||
        rawVal.privateSettings ||
        rawVal.trafficHistory ||
        rawVal.scheduledMessages ||
        rawVal.webhookLogs ||
        rawVal.apiKey
      );

      if (isLegacyBloatedRecord) {
        const existingTenant = readRawTenantRecord(userKey);
        if (!existingTenant) {
          writeRawTenantRecordAtomic(userKey, { ...rawVal, googleUserId: userKey }, { immediate: false });
        }
        cleanedUsersMap[userKey] = buildCompactMasterUserPointer(userKey, existingTenant || rawVal);
        hasMigratedAnyLegacyUser = true;
      } else {
        cleanedUsersMap[userKey] = buildCompactMasterUserPointer(userKey, rawVal);
      }
    }

    masterDatabaseRamCache = {
      ...defaultMaster,
      ...parsedContent,
      users: cleanedUsersMap,
      groups: parsedContent.groups && typeof parsedContent.groups === 'object' ? parsedContent.groups : {},
      setting: parsedContent.setting && typeof parsedContent.setting === 'object' ? parsedContent.setting : {},
      metadata: parsedContent.metadata && typeof parsedContent.metadata === 'object' ? parsedContent.metadata : {},
      authAccounts: parsedContent.authAccounts && typeof parsedContent.authAccounts === 'object'
        ? parsedContent.authAccounts
        : {},
      platformAdmins: Array.isArray(parsedContent.platformAdmins) ? parsedContent.platformAdmins : [],
      platformSettings: {
        ...(parsedContent.platformSettings && typeof parsedContent.platformSettings === 'object' ? parsedContent.platformSettings : {}),
        maxBotUsers: resolvedMaxBotUsers
      },
      vouchers: parsedContent.vouchers && typeof parsedContent.vouchers === 'object'
        ? parsedContent.vouchers
        : {},
      passwordOtps: parsedContent.passwordOtps && typeof parsedContent.passwordOtps === 'object'
        ? parsedContent.passwordOtps
        : {},
      pushSubscriptions: parsedContent.pushSubscriptions && typeof parsedContent.pushSubscriptions === 'object'
        ? parsedContent.pushSubscriptions
        : {},
      publicChatMessages: Array.isArray(parsedContent.publicChatMessages)
        ? parsedContent.publicChatMessages.slice(-MAX_PUBLIC_CHAT_HISTORY)
        : [],
      pinnedMessages: Array.isArray(parsedContent.pinnedMessages)
        ? parsedContent.pinnedMessages.slice(0, MAX_PINNED_MESSAGES)
        : [],
      pendingMediaDeletions: Array.isArray(parsedContent.pendingMediaDeletions)
        ? parsedContent.pendingMediaDeletions
        : [],
      userProfiles: parsedContent.userProfiles && typeof parsedContent.userProfiles === 'object'
        ? parsedContent.userProfiles
        : {},
      communityWelcomedIds: Array.isArray(parsedContent.communityWelcomedIds)
        ? parsedContent.communityWelcomedIds
        : [],
      communityBlockedUsers: Array.isArray(parsedContent.communityBlockedUsers)
        ? parsedContent.communityBlockedUsers
        : [],
      announcement: parsedContent.announcement && typeof parsedContent.announcement === 'object'
        ? parsedContent.announcement
        : defaultMaster.announcement,
      announcements: normalizedAnnouncements,
      directMessages: parsedContent.directMessages && typeof parsedContent.directMessages === 'object'
        ? parsedContent.directMessages
        : {},
      featureSuggestions: Array.isArray(parsedContent.featureSuggestions)
        ? parsedContent.featureSuggestions
        : [],
      auditLogs: Array.isArray(parsedContent.auditLogs)
        ? parsedContent.auditLogs
        : [],
      dbSnapshots: Array.isArray(parsedContent.dbSnapshots)
        ? parsedContent.dbSnapshots
        : []
    };

    if (hasMigratedAnyLegacyUser) {
      isMasterDbDirty = true;
      scheduleAsyncMasterDatabaseFlush();
      scheduleDatabaseVaultSync();
    }

    return masterDatabaseRamCache;
  } catch {
    masterDatabaseRamCache = defaultMaster;
    return masterDatabaseRamCache;
  }
}

// memperbarui cache ram dan menjadwalkan tulis async atomic atau flush instan untuk transaksi kritis
export function writeMasterDatabaseFileAtomic(masterDatabaseObject, { immediate = false } = {}) {
  masterDatabaseRamCache = masterDatabaseObject;
  isMasterDbDirty = true;

  if (immediate) {
    flushMasterDatabaseToDiskSync();
    syncDatabaseToVaultImmediate().catch(() => {});
  } else {
    scheduleAsyncMasterDatabaseFlush();
    scheduleDatabaseVaultSync();
  }
}

// memastikan perubahan master database dan tenant dirty tertulis ke disk lalu sinkron instan ke vault
export async function flushDatabaseToVaultImmediate() {
  if (isMasterDbDirty) {
    await executeAsyncMasterDatabaseFlush();
  }
  await activeAsyncFlushPromise;
  await flushDirtyTenantsToVaultImmediate();
  return syncDatabaseToVaultImmediate();
}

// menyinkronkan avatar, nama, dan handle terbaru dari userProfiles ke daftar pesan chat
function hydrateChatMessagesWithLiveProfiles(messagesList, profilesMap = {}) {
  if (!Array.isArray(messagesList) || messagesList.length === 0) return [];
  const safeProfiles = profilesMap && typeof profilesMap === 'object' ? profilesMap : {};

  return messagesList.map((msg) => {
    if (!msg || typeof msg !== 'object') return msg;
    const ownerProfile = msg.userId ? safeProfiles[msg.userId] : null;
    const welcomeProfile = msg.welcomeTargetUserId ? safeProfiles[msg.welcomeTargetUserId] : null;
    const nextMsg = { ...msg };

    if (ownerProfile) {
      if (ownerProfile.avatarUrl) nextMsg.avatarUrl = ownerProfile.avatarUrl;
      if (ownerProfile.displayName) nextMsg.name = ownerProfile.displayName;
      if (typeof ownerProfile.handle === 'string') nextMsg.handle = ownerProfile.handle;
    }

    if (welcomeProfile) {
      if (welcomeProfile.avatarUrl) nextMsg.welcomeTargetAvatar = welcomeProfile.avatarUrl;
      if (welcomeProfile.displayName) nextMsg.welcomeTargetName = welcomeProfile.displayName;
    }

    if (Array.isArray(msg.reactions) && msg.reactions.length > 0) {
      nextMsg.reactions = msg.reactions.map((reaction) => {
        const reactorProfile = reaction?.userId ? safeProfiles[reaction.userId] : null;
        if (!reactorProfile) return reaction;
        return {
          ...reaction,
          name: reactorProfile.displayName || reaction.name,
          avatarUrl: reactorProfile.avatarUrl || reaction.avatarUrl
        };
      });
    }

    return nextMsg;
  });
}

// mengambil daftar riwayat pesan ruang obrolan komunitas dengan foto profil dan identitas terbaru
export function getPublicChatMessages() {
  const masterDb = readMasterDatabaseFile();
  const rawList = Array.isArray(masterDb.publicChatMessages)
    ? masterDb.publicChatMessages.slice(-MAX_PUBLIC_CHAT_HISTORY)
    : [];
  return hydrateChatMessagesWithLiveProfiles(rawList, masterDb.userProfiles);
}

// menambahkan pesan teks sederhana ke ruang obrolan publik
export function appendPublicChatMessage({
  userId = '',
  name = 'User',
  avatarUrl = '',
  isAdmin = false,
  text = ''
} = {}) {
  const cleanText = String(text || '').trim().slice(0, 600);
  if (!cleanText || !userId) return null;

  const masterDb = readMasterDatabaseFile();
  const list = Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [];

  const chatEntry = {
    id: `pub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    userId: String(userId).trim(),
    name: String(name || 'User').trim().slice(0, 48),
    handle: '',
    avatarUrl: String(avatarUrl || '').trim().slice(0, 400),
    role: isAdmin ? 'DEVELOPER' : 'MEMBER',
    isAdmin: Boolean(isAdmin),
    type: 'text',
    text: cleanText,
    mediaUrl: '',
    replyTo: null,
    reactions: [],
    timestamp: Date.now()
  };

  masterDb.publicChatMessages = [...list, chatEntry].slice(-MAX_PUBLIC_CHAT_HISTORY);
  writeMasterDatabaseFileAtomic(masterDb);
  return { item: chatEntry, list: masterDb.publicChatMessages };
}

// menghapus satu pesan dari ruang obrolan publik berdasarkan id
export function deletePublicChatMessage(messageId) {
  const targetId = String(messageId || '').trim();
  if (!targetId) return null;

  const masterDb = readMasterDatabaseFile();
  const list = Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [];
  const nextList = list.filter((item) => item.id !== targetId);
  if (nextList.length === list.length) return null;

  masterDb.publicChatMessages = nextList;
  writeMasterDatabaseFileAtomic(masterDb);
  return nextList;
}

// mengosongkan seluruh riwayat pesan ruang obrolan publik
export function clearPublicChatMessages() {
  const masterDb = readMasterDatabaseFile();
  masterDb.publicChatMessages = [];
  writeMasterDatabaseFileAtomic(masterDb);
  return [];
}

// menyinkronkan profil akun user untuk settings profile dan komunitas
export function getOrSyncUserProfile(sessionUser, isAdmin = false) {
  const userId = String(sessionUser?.googleId || '').trim();
  if (!userId) return null;

  const masterDb = readMasterDatabaseFile();
  masterDb.userProfiles = masterDb.userProfiles && typeof masterDb.userProfiles === 'object'
    ? masterDb.userProfiles
    : {};

  const existingProfile = masterDb.userProfiles[userId];
  const resolvedRole = isAdmin ? 'DEVELOPER' : 'MEMBER';
  const sessionEmail = String(sessionUser?.email || '').trim().toLowerCase();
  const sessionFullName = String(sessionUser?.fullName || sessionUser?.givenName || 'Member').trim().slice(0, 60);
  const defaultDisplayName = String(sessionUser?.givenName || sessionFullName || 'Member').trim().slice(0, 20);
  const sessionAvatar = String(sessionUser?.pictureUrl || '').trim().slice(0, 400);

  if (!existingProfile) {
    const newProfile = {
      userId,
      email: sessionEmail,
      fullName: sessionFullName,
      displayName: defaultDisplayName,
      handle: '',
      avatarUrl: sessionAvatar,
      role: resolvedRole,
      isAdmin: Boolean(isAdmin),
      stickers: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    masterDb.userProfiles[userId] = newProfile;
    writeMasterDatabaseFileAtomic(masterDb);
    return newProfile;
  }

  let hasProfileChanges = false;
  const nextProfile = {
    ...existingProfile,
    userId,
    stickers: Array.isArray(existingProfile.stickers) ? existingProfile.stickers : []
  };

  if (nextProfile.isAdmin !== Boolean(isAdmin) || nextProfile.role !== resolvedRole) {
    nextProfile.isAdmin = Boolean(isAdmin);
    nextProfile.role = resolvedRole;
    hasProfileChanges = true;
  }
  if (!nextProfile.email && sessionEmail) {
    nextProfile.email = sessionEmail;
    hasProfileChanges = true;
  }
  if (!nextProfile.fullName && sessionFullName) {
    nextProfile.fullName = sessionFullName;
    hasProfileChanges = true;
  }
  if (!nextProfile.displayName) {
    nextProfile.displayName = defaultDisplayName;
    hasProfileChanges = true;
  }
  if (!nextProfile.avatarUrl && sessionAvatar) {
    nextProfile.avatarUrl = sessionAvatar;
    hasProfileChanges = true;
  }

  if (hasProfileChanges) {
    nextProfile.updatedAt = Date.now();
    masterDb.userProfiles[userId] = nextProfile;
    writeMasterDatabaseFileAtomic(masterDb);
  }

  return nextProfile;
}

// memperbarui profil akun, menyinkronkan avatar ke seluruh pesan chat, dan mengantrekan avatar lama
export function updateUserProfileAtomic(userId, { displayName, handle, avatarUrl } = {}) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) {
    throw new Error(GLOBAL_MESSAGES.errors.invalidUserId);
  }

  const masterDb = readMasterDatabaseFile();
  masterDb.userProfiles = masterDb.userProfiles && typeof masterDb.userProfiles === 'object'
    ? masterDb.userProfiles
    : {};

  const existingProfile = masterDb.userProfiles[cleanUserId] || {
    userId: cleanUserId,
    email: '',
    fullName: 'Member',
    displayName: 'Member',
    handle: '',
    avatarUrl: '',
    role: isPlatformAdminById(cleanUserId) ? 'DEVELOPER' : 'MEMBER',
    isAdmin: isPlatformAdminById(cleanUserId),
    stickers: [],
    createdAt: Date.now()
  };

  const previousAvatarUrl = String(existingProfile.avatarUrl || '').trim();
  const nextProfile = {
    ...existingProfile,
    stickers: Array.isArray(existingProfile.stickers) ? existingProfile.stickers : []
  };

  if (typeof displayName === 'string' && displayName.trim()) {
    const cleanDisplayName = displayName.trim();
    if (cleanDisplayName.length > 20) {
      throw new Error(GLOBAL_MESSAGES.errors.displayNameTooLong);
    }
    nextProfile.displayName = cleanDisplayName;
    nextProfile.fullName = cleanDisplayName;
  }

  if (typeof handle === 'string') {
    const sanitizedHandle = handle.trim().replace(/\s+/g, '').slice(0, 32);
    nextProfile.handle = sanitizedHandle;
  }

  if (typeof avatarUrl === 'string' && avatarUrl.trim()) {
    nextProfile.avatarUrl = avatarUrl.trim().slice(0, 450);
  }

  nextProfile.updatedAt = Date.now();
  masterDb.userProfiles[cleanUserId] = nextProfile;

  // menyinkronkan nama terbaru ke akun lokal jika terdaftar di authAccounts
  if (nextProfile.email && masterDb.authAccounts?.[nextProfile.email]) {
    masterDb.authAccounts[nextProfile.email] = {
      ...masterDb.authAccounts[nextProfile.email],
      fullName: nextProfile.displayName,
      givenName: nextProfile.displayName
    };
  }

  // menyinkronkan foto profil dan nama terbaru ke riwayat pesan komunitas dan reaksi
  if (Array.isArray(masterDb.publicChatMessages)) {
    masterDb.publicChatMessages = masterDb.publicChatMessages.map((msg) => {
      if (!msg || typeof msg !== 'object') return msg;
      let changed = false;
      const nextMsg = { ...msg };

      if (msg.userId === cleanUserId) {
        nextMsg.name = nextProfile.displayName;
        nextMsg.handle = nextProfile.handle;
        if (nextProfile.avatarUrl) nextMsg.avatarUrl = nextProfile.avatarUrl;
        changed = true;
      }

      if (msg.welcomeTargetUserId === cleanUserId) {
        nextMsg.welcomeTargetName = nextProfile.displayName;
        if (nextProfile.avatarUrl) nextMsg.welcomeTargetAvatar = nextProfile.avatarUrl;
        changed = true;
      }

      if (Array.isArray(msg.reactions) && msg.reactions.some((r) => r?.userId === cleanUserId)) {
        nextMsg.reactions = msg.reactions.map((r) =>
          r?.userId === cleanUserId
            ? {
                ...r,
                name: nextProfile.displayName,
                avatarUrl: nextProfile.avatarUrl || r.avatarUrl
              }
            : r
        );
        changed = true;
      }

      return changed ? nextMsg : msg;
    });
  }

  // menyinkronkan foto profil dan nama terbaru ke riwayat pesan dm
  if (masterDb.directMessages && typeof masterDb.directMessages === 'object') {
    for (const [roomKey, roomData] of Object.entries(masterDb.directMessages)) {
      if (!roomData || !Array.isArray(roomData.messages)) continue;
      if (!roomData.messages.some((m) => m?.userId === cleanUserId)) continue;
      masterDb.directMessages[roomKey] = {
        ...roomData,
        messages: roomData.messages.map((m) =>
          m?.userId === cleanUserId
            ? {
                ...m,
                name: nextProfile.displayName,
                handle: nextProfile.handle,
                avatarUrl: nextProfile.avatarUrl || m.avatarUrl
              }
            : m
        )
      };
    }
  }

  if (previousAvatarUrl && previousAvatarUrl !== nextProfile.avatarUrl) {
    enqueuePendingMediaDeletion([previousAvatarUrl], MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  }

  writeMasterDatabaseFileAtomic(masterDb);
  return nextProfile;
}

// menghapus seluruh data akun user beserta file tenant terpisah secara permanen dan membebaskan slot bot
export function deleteUserAccountPermanently(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return false;

  const masterDb = readMasterDatabaseFile();
  const candidateUrls = [];

  const targetProfile = masterDb.userProfiles?.[cleanUserId];
  if (targetProfile) {
    if (targetProfile.avatarUrl) candidateUrls.push(targetProfile.avatarUrl);
    for (const stk of Array.isArray(targetProfile.stickers) ? targetProfile.stickers : []) {
      if (stk?.url) candidateUrls.push(stk.url);
    }
  }

  if (masterDb.users && masterDb.users[cleanUserId]) {
    delete masterDb.users[cleanUserId];
  }
  if (masterDb.userProfiles && masterDb.userProfiles[cleanUserId]) {
    delete masterDb.userProfiles[cleanUserId];
  }
  if (masterDb.pushSubscriptions && masterDb.pushSubscriptions[cleanUserId]) {
    delete masterDb.pushSubscriptions[cleanUserId];
  }

  if (masterDb.authAccounts && typeof masterDb.authAccounts === 'object') {
    for (const [emailKey, accountObj] of Object.entries(masterDb.authAccounts)) {
      if (accountObj?.userId === cleanUserId) {
        delete masterDb.authAccounts[emailKey];
      }
    }
  }

  if (masterDb.passwordOtps && typeof masterDb.passwordOtps === 'object') {
    for (const [emailKey, otpObj] of Object.entries(masterDb.passwordOtps)) {
      if (otpObj?.userId === cleanUserId) {
        delete masterDb.passwordOtps[emailKey];
      }
    }
  }

  if (Array.isArray(masterDb.platformAdmins)) {
    masterDb.platformAdmins = masterDb.platformAdmins.filter((id) => id !== cleanUserId);
  }
  if (Array.isArray(masterDb.communityWelcomedIds)) {
    masterDb.communityWelcomedIds = masterDb.communityWelcomedIds.filter((id) => id !== cleanUserId);
  }

  if (Array.isArray(masterDb.publicChatMessages)) {
    masterDb.publicChatMessages = masterDb.publicChatMessages.map((msg) => {
      if (!Array.isArray(msg?.reactions)) return msg;
      return {
        ...msg,
        reactions: msg.reactions.filter((reaction) => reaction.userId !== cleanUserId)
      };
    });
  }

  deleteTenantRecordPermanently(cleanUserId);
  enqueuePendingMediaDeletion(candidateUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return true;
}

// mengambil koleksi url stiker milik user
export function getUserStickerUrls(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return [];
  const masterDb = readMasterDatabaseFile();
  const stickers = masterDb.userProfiles?.[cleanUserId]?.stickers;
  return Array.isArray(stickers) ? stickers : [];
}

// menambahkan url stiker baru ke koleksi favorit user
export function appendUserStickerUrls(userId, newStickersList = []) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return [];

  const masterDb = readMasterDatabaseFile();
  masterDb.userProfiles = masterDb.userProfiles && typeof masterDb.userProfiles === 'object'
    ? masterDb.userProfiles
    : {};

  const existingProfile = masterDb.userProfiles[cleanUserId] || {
    userId: cleanUserId,
    displayName: 'Member',
    fullName: 'Member',
    role: isPlatformAdminById(cleanUserId) ? 'DEVELOPER' : 'MEMBER',
    isAdmin: isPlatformAdminById(cleanUserId),
    stickers: []
  };

  const currentStickers = Array.isArray(existingProfile.stickers) ? existingProfile.stickers : [];
  const existingUrlsSet = new Set(currentStickers.map((entry) => entry.url));

  const validIncoming = (Array.isArray(newStickersList) ? newStickersList : [])
    .filter((item) => item && typeof item.url === 'string' && item.url.trim() && !existingUrlsSet.has(item.url.trim()))
    .map((item) => ({
      id: String(item.id || `stk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
      url: item.url.trim().slice(0, 500),
      createdAt: Number(item.createdAt || Date.now())
    }));

  const mergedStickers = [...validIncoming, ...currentStickers].slice(0, MAX_STICKERS_PER_USER);
  masterDb.userProfiles[cleanUserId] = {
    ...existingProfile,
    stickers: mergedStickers,
    updatedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb);
  return mergedStickers;
}

// menghapus stiker dari koleksi user berdasarkan id
export function removeUserStickerUrl(userId, stickerId) {
  const cleanUserId = String(userId || '').trim();
  const targetStickerId = String(stickerId || '').trim();
  if (!cleanUserId) return [];

  const masterDb = readMasterDatabaseFile();
  const existingProfile = masterDb.userProfiles?.[cleanUserId];
  if (!existingProfile || !Array.isArray(existingProfile.stickers)) return [];

  const nextStickers = existingProfile.stickers.filter((item) => item.id !== targetStickerId);
  masterDb.userProfiles[cleanUserId] = {
    ...existingProfile,
    stickers: nextStickers,
    updatedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb);
  return nextStickers;
}

// menghapus stiker dari koleksi favorit user berdasarkan url
export function removeUserStickerByUrl(userId, stickerUrl) {
  const cleanUserId = String(userId || '').trim();
  const cleanUrl = String(stickerUrl || '').trim();
  if (!cleanUserId || !cleanUrl) return [];

  const masterDb = readMasterDatabaseFile();
  const existingProfile = masterDb.userProfiles?.[cleanUserId];
  if (!existingProfile || !Array.isArray(existingProfile.stickers)) return [];

  const nextStickers = existingProfile.stickers.filter((item) => item?.url !== cleanUrl);
  masterDb.userProfiles[cleanUserId] = {
    ...existingProfile,
    stickers: nextStickers,
    updatedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb);
  return nextStickers;
}

// menyusun daftar anggota komunitas lengkap dengan status online dan peran
export function getCommunityMembersList(onlineUserIdsSet = new Set()) {
  const masterDb = readMasterDatabaseFile();
  const profilesMap = masterDb.userProfiles && typeof masterDb.userProfiles === 'object'
    ? masterDb.userProfiles
    : {};

  const members = Object.values(profilesMap)
    .filter((profile) => profile && profile.userId)
    .map((profile) => ({
      userId: profile.userId,
      displayName: profile.displayName || profile.fullName || 'Member',
      handle: profile.handle || '',
      avatarUrl: profile.avatarUrl || '',
      role: profile.isAdmin || String(profile.role || '').toUpperCase() === 'DEVELOPER' ? 'DEVELOPER' : 'MEMBER',
      isAdmin: Boolean(profile.isAdmin || String(profile.role || '').toUpperCase() === 'DEVELOPER'),
      isOnline: onlineUserIdsSet instanceof Set ? onlineUserIdsSet.has(profile.userId) : false
    }));

  members.sort((a, b) => {
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
    return String(a.displayName).localeCompare(String(b.displayName));
  });

  return members;
}

// membuat kartu ucapan selamat datang otomatis saat anggota pertama kali mengunjungi komunitas
export function createAutoWelcomeIfFirstVisit(userProfile) {
  const userId = String(userProfile?.userId || '').trim();
  if (!userId) return null;

  const masterDb = readMasterDatabaseFile();
  const welcomedList = Array.isArray(masterDb.communityWelcomedIds) ? masterDb.communityWelcomedIds : [];
  if (welcomedList.includes(userId)) {
    return null;
  }

  const totalMembers = Math.max(1, Object.keys(masterDb.userProfiles || {}).length);
  const targetName = String(userProfile.displayName || userProfile.fullName || 'Anggota Baru').trim().slice(0, 48);
  const nowMs = Date.now();

  const welcomeEntry = {
    id: `wlc_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
    userId: 'system_xucore_bot',
    name: 'Xu Core Bot',
    handle: '@xucore',
    avatarUrl: '',
    role: 'BOT',
    isAdmin: true,
    type: 'welcome',
    isWelcome: true,
    welcomeTargetUserId: userId,
    welcomeTargetName: targetName,
    welcomeTargetAvatar: String(userProfile.avatarUrl || '').trim().slice(0, 450),
    text: formatMsg(GLOBAL_MESSAGES.community.welcomeMessage, {
      name: targetName,
      total: totalMembers
    }),
    mediaUrl: '',
    replyTo: null,
    reactions: [],
    timestamp: nowMs
  };

  masterDb.communityWelcomedIds = [...welcomedList, userId];
  const currentMessages = Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [];
  masterDb.publicChatMessages = [...currentMessages, welcomeEntry].slice(-MAX_PUBLIC_CHAT_HISTORY);
  writeMasterDatabaseFileAtomic(masterDb);

  return welcomeEntry;
}

// mengumpulkan seluruh url media termasuk dari array album dan kutipan balasan
function extractMessageMediaUrls(messageObj) {
  if (!messageObj || typeof messageObj !== 'object') return [];
  const albumUrls = Array.isArray(messageObj.mediaItems)
    ? messageObj.mediaItems.flatMap((it) => [it?.url, it?.posterUrl])
    : [];
  return [
    messageObj.mediaUrl,
    messageObj.posterUrl,
    messageObj.replyTo?.mediaUrl,
    messageObj.replyTo?.posterUrl,
    ...albumUrls
  ].filter(Boolean);
}

// menyimpan pesan komunitas baru termasuk album multi-media dan pesan suara
export function appendCommunityChatMessage({
  userId = '',
  name = 'Member',
  handle = '',
  avatarUrl = '',
  role = 'MEMBER',
  isAdmin = false,
  type = 'text',
  text = '',
  mediaUrl = '',
  posterUrl = '',
  mediaItems = [],
  replyTo = null
} = {}) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return null;

  const allowedTypes = ['text', 'image', 'video', 'sticker', 'audio', 'album', 'announcement'];
  const normalizedType = allowedTypes.includes(String(type || 'text').toLowerCase())
    ? String(type).toLowerCase()
    : 'text';

  const cleanText = String(text || '').trim().slice(0, 600);
  const cleanMediaItems = Array.isArray(mediaItems)
    ? mediaItems
        .filter((it) => it && String(it.url || '').trim())
        .slice(0, 12)
        .map((it) => ({
          type: String(it.type || 'image').toLowerCase() === 'video' ? 'video' : 'image',
          url: String(it.url).trim().slice(0, 500),
          posterUrl: String(it.posterUrl || '').trim().slice(0, 500)
        }))
    : [];
  const cleanMediaUrl = String(mediaUrl || cleanMediaItems[0]?.url || '').trim().slice(0, 500);
  const cleanPosterUrl = String(posterUrl || cleanMediaItems[0]?.posterUrl || '').trim().slice(0, 500);

  if ((normalizedType === 'text' || normalizedType === 'announcement') && !cleanText) return null;
  if (normalizedType === 'album' && cleanMediaItems.length === 0) return null;
  if (normalizedType !== 'text' && normalizedType !== 'announcement' && normalizedType !== 'album' && !cleanMediaUrl) return null;

  const fallbackLabel = GLOBAL_MESSAGES.community.fallbackMessageLabel;
  const allowedReplyTypes = ['text', 'image', 'video', 'sticker', 'audio', 'album', 'document', 'announcement', 'welcome'];
  const rawReplyType = String(replyTo?.type || 'text').trim().toLowerCase();
  const cleanReplyTo = replyTo && typeof replyTo === 'object' && String(replyTo.id || '').trim()
    ? {
        id: String(replyTo.id).trim().slice(0, 80),
        userId: String(replyTo.userId || '').trim().slice(0, 80),
        name: String(replyTo.name || 'Member').trim().slice(0, 48),
        type: allowedReplyTypes.includes(rawReplyType) ? rawReplyType : 'text',
        mediaUrl: String(replyTo.mediaUrl || '').trim().slice(0, 500),
        posterUrl: String(replyTo.posterUrl || '').trim().slice(0, 500),
        text: String(replyTo.text || fallbackLabel).trim().slice(0, 140) || fallbackLabel
      }
    : null;

  const masterDb = readMasterDatabaseFile();
  const currentList = Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [];

  const chatEntry = {
    id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    userId: cleanUserId,
    name: String(name || 'Member').trim().slice(0, 48),
    handle: String(handle || '').trim().slice(0, 32),
    avatarUrl: String(avatarUrl || '').trim().slice(0, 450),
    role: isAdmin || String(role || '').toUpperCase() === 'DEVELOPER' ? 'DEVELOPER' : 'MEMBER',
    isAdmin: Boolean(isAdmin),
    type: normalizedType,
    text: cleanText,
    mediaUrl: cleanMediaUrl,
    posterUrl: cleanPosterUrl,
    mediaItems: cleanMediaItems,
    replyTo: cleanReplyTo,
    reactions: [],
    viewedBy: [cleanUserId],
    viewCount: 1,
    timestamp: Date.now()
  };

  const combinedList = [...currentList, chatEntry];
  const overflowCount = combinedList.length - MAX_PUBLIC_CHAT_HISTORY;
  const trimmedCandidateUrls = [];

  if (overflowCount > 0) {
    for (const droppedMsg of combinedList.slice(0, overflowCount)) {
      trimmedCandidateUrls.push(...extractMessageMediaUrls(droppedMsg));
    }
  }

  masterDb.publicChatMessages = combinedList.slice(-MAX_PUBLIC_CHAT_HISTORY);
  const pinPruneResult = pruneOrphanPinnedMessages(masterDb);

  if (trimmedCandidateUrls.length > 0) {
    enqueuePendingMediaDeletion(trimmedCandidateUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  }

  writeMasterDatabaseFileAtomic(masterDb);
  return {
    item: chatEntry,
    list: masterDb.publicChatMessages,
    pinsChanged: pinPruneResult.changed,
    pinnedMessages: pinPruneResult.pins
  };
}

// menyimpan pesan dm baru termasuk album multi-media dan pesan suara
export function appendDmMessage({
  fromUserId = '',
  toUserId = '',
  senderProfile = null,
  isAdmin = false,
  type = 'text',
  text = '',
  mediaUrl = '',
  posterUrl = '',
  mediaItems = [],
  replyTo = null
} = {}) {
  const roomKey = buildDmRoomKey(fromUserId, toUserId);
  if (!roomKey) return null;

  const allowedTypes = ['text', 'image', 'video', 'sticker', 'audio', 'album'];
  const normalizedType = allowedTypes.includes(String(type || 'text').toLowerCase())
    ? String(type).toLowerCase()
    : 'text';
  const cleanText = String(text || '').trim().slice(0, 600);
  const cleanMediaItems = Array.isArray(mediaItems)
    ? mediaItems
        .filter((it) => it && String(it.url || '').trim())
        .slice(0, 12)
        .map((it) => ({
          type: String(it.type || 'image').toLowerCase() === 'video' ? 'video' : 'image',
          url: String(it.url).trim().slice(0, 500),
          posterUrl: String(it.posterUrl || '').trim().slice(0, 500)
        }))
    : [];
  const cleanMediaUrl = String(mediaUrl || cleanMediaItems[0]?.url || '').trim().slice(0, 500);
  const cleanPosterUrl = String(posterUrl || cleanMediaItems[0]?.posterUrl || '').trim().slice(0, 500);

  if (normalizedType === 'text' && !cleanText) return null;
  if (normalizedType === 'album' && cleanMediaItems.length === 0) return null;
  if (normalizedType !== 'text' && normalizedType !== 'album' && !cleanMediaUrl) return null;

  const fallbackLabel = GLOBAL_MESSAGES.community.fallbackMessageLabel;
  const allowedReplyTypes = ['text', 'image', 'video', 'sticker', 'audio', 'album', 'document'];
  const rawReplyType = String(replyTo?.type || 'text').trim().toLowerCase();
  const cleanReplyTo = replyTo && typeof replyTo === 'object' && String(replyTo.id || '').trim()
    ? {
        id: String(replyTo.id).trim().slice(0, 80),
        userId: String(replyTo.userId || '').trim().slice(0, 80),
        name: String(replyTo.name || 'Member').trim().slice(0, 48),
        type: allowedReplyTypes.includes(rawReplyType) ? rawReplyType : 'text',
        mediaUrl: String(replyTo.mediaUrl || '').trim().slice(0, 500),
        posterUrl: String(replyTo.posterUrl || '').trim().slice(0, 500),
        text: String(replyTo.text || fallbackLabel).trim().slice(0, 140) || fallbackLabel
      }
    : null;

  const masterDb = readMasterDatabaseFile();
  masterDb.directMessages = masterDb.directMessages && typeof masterDb.directMessages === 'object'
    ? masterDb.directMessages
    : {};

  const cleanFromId = String(fromUserId).trim();
  const cleanToId = String(toUserId).trim();

  const existingRoom = masterDb.directMessages[roomKey] || {
    roomKey,
    participants: [cleanFromId, cleanToId],
    unreadBy: {},
    hiddenBy: {},
    clearedAtBy: {},
    messages: [],
    updatedAt: Date.now()
  };

  const dmEntry = {
    id: `dm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    roomKey,
    userId: cleanFromId,
    toUserId: cleanToId,
    name: String(senderProfile?.displayName || senderProfile?.fullName || 'Member').trim().slice(0, 48),
    handle: String(senderProfile?.handle || '').trim().slice(0, 32),
    avatarUrl: String(senderProfile?.avatarUrl || '').trim().slice(0, 450),
    role: isAdmin || String(senderProfile?.role || '').toUpperCase() === 'DEVELOPER' ? 'DEVELOPER' : 'MEMBER',
    isAdmin: Boolean(isAdmin),
    type: normalizedType,
    text: cleanText,
    mediaUrl: cleanMediaUrl,
    posterUrl: cleanPosterUrl,
    mediaItems: cleanMediaItems,
    replyTo: cleanReplyTo,
    reactions: [],
    timestamp: Date.now()
  };

  const unreadBy = { ...(existingRoom.unreadBy || {}) };
  unreadBy[cleanToId] = Number(unreadBy[cleanToId] || 0) + 1;
  unreadBy[cleanFromId] = 0;

  const hiddenBy = { ...(existingRoom.hiddenBy || {}), [cleanFromId]: false, [cleanToId]: false };

  const combinedDmMessages = [...(Array.isArray(existingRoom.messages) ? existingRoom.messages : []), dmEntry];
  const dmOverflowCount = combinedDmMessages.length - 80;
  const trimmedDmUrls = [];

  if (dmOverflowCount > 0) {
    for (const droppedDm of combinedDmMessages.slice(0, dmOverflowCount)) {
      trimmedDmUrls.push(...extractMessageMediaUrls(droppedDm));
    }
  }

  masterDb.directMessages[roomKey] = {
    ...existingRoom,
    participants: [cleanFromId, cleanToId],
    unreadBy,
    hiddenBy,
    messages: combinedDmMessages.slice(-80),
    updatedAt: dmEntry.timestamp
  };

  if (trimmedDmUrls.length > 0) {
    enqueuePendingMediaDeletion(trimmedDmUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  }

  writeMasterDatabaseFileAtomic(masterDb);
  return { roomKey, item: dmEntry };
}

// mencatat daftar user unik yang telah melihat pesan komunitas
export function markCommunityMessagesViewed(userId, messageIds = []) {
  const cleanUserId = String(userId || '').trim();
  const targetIdSet = new Set(
    (Array.isArray(messageIds) ? messageIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean)
  );
  if (!cleanUserId || targetIdSet.size === 0) return [];

  const masterDb = readMasterDatabaseFile();
  const messagesList = Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [];
  const updatedViews = [];
  let hasChanges = false;

  for (let idx = 0; idx < messagesList.length; idx += 1) {
    const msg = messagesList[idx];
    if (!msg?.id || !targetIdSet.has(msg.id)) continue;

    const existingViewers = Array.isArray(msg.viewedBy)
      ? msg.viewedBy.filter(Boolean)
      : (msg.userId ? [msg.userId] : []);

    if (!existingViewers.includes(cleanUserId)) {
      const nextViewers = [...existingViewers, cleanUserId];
      messagesList[idx] = {
        ...msg,
        viewedBy: nextViewers,
        viewCount: nextViewers.length
      };
      updatedViews.push({
        messageId: msg.id,
        viewedBy: nextViewers,
        viewCount: nextViewers.length
      });
      hasChanges = true;
    }
  }

  if (hasChanges) {
    masterDb.publicChatMessages = messagesList;
    writeMasterDatabaseFileAtomic(masterDb);
  }

  return updatedViews;
}

// mengubah emoji reaction pada pesan komunitas
export function toggleCommunityMessageReaction(messageId, emojiChar, actorProfile) {
  const targetMessageId = String(messageId || '').trim();
  const cleanEmoji = String(emojiChar || '').trim().slice(0, 16);
  const actorUserId = String(actorProfile?.userId || '').trim();

  if (!targetMessageId || !cleanEmoji || !actorUserId) return null;

  const masterDb = readMasterDatabaseFile();
  const messagesList = Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [];
  const targetIndex = messagesList.findIndex((msg) => msg?.id === targetMessageId);
  if (targetIndex === -1) return null;

  const targetMsg = messagesList[targetIndex];
  const existingReactions = Array.isArray(targetMsg.reactions) ? [...targetMsg.reactions] : [];
  const existingUserIndex = existingReactions.findIndex((r) => r.userId === actorUserId);

  if (existingUserIndex !== -1 && existingReactions[existingUserIndex].emoji === cleanEmoji) {
    existingReactions.splice(existingUserIndex, 1);
  } else {
    const newReaction = {
      userId: actorUserId,
      name: String(actorProfile.displayName || actorProfile.fullName || 'Member').trim().slice(0, 48),
      avatarUrl: String(actorProfile.avatarUrl || '').trim().slice(0, 450),
      emoji: cleanEmoji,
      reactedAt: Date.now()
    };

    if (existingUserIndex !== -1) {
      existingReactions[existingUserIndex] = newReaction;
    } else {
      existingReactions.push(newReaction);
    }
  }

  const updatedMsg = {
    ...targetMsg,
    reactions: existingReactions
  };
  messagesList[targetIndex] = updatedMsg;
  masterDb.publicChatMessages = messagesList;
  writeMasterDatabaseFileAtomic(masterDb);

  return updatedMsg;
}

// memeriksa apakah url merupakan aset milik supabase storage atau volume lokal xu core
function isManagedStorageMediaUrl(rawUrl) {
  const cleanUrl = String(rawUrl || '').trim();
  if (!cleanUrl) return false;
  return cleanUrl.startsWith('/api/uploads/') || cleanUrl.includes('/storage/v1/object/public/');
}

// memindai seluruh struktur database.json secara rekursif untuk mengumpulkan semua url aktif
function collectAllReferencedUrlsInMasterDb(masterDb) {
  const referencedSet = new Set();
  const skipRootKeys = new Set(['pendingMediaDeletions', 'pinnedCommunityMessages']);

  function walkNode(currentNode, isRootLevel = false) {
    if (typeof currentNode === 'string') {
      const trimmed = currentNode.trim();
      if (isManagedStorageMediaUrl(trimmed)) {
        referencedSet.add(trimmed);
        referencedSet.add(trimmed.split('?')[0]);
      }
      return;
    }

    if (Array.isArray(currentNode)) {
      for (const item of currentNode) {
        walkNode(item, false);
      }
      return;
    }

    if (currentNode && typeof currentNode === 'object') {
      for (const [key, value] of Object.entries(currentNode)) {
        if (isRootLevel && skipRootKeys.has(key)) continue;
        walkNode(value, false);
      }
    }
  }

  walkNode(masterDb || {}, true);
  return referencedSet;
}

// menyaring url media milik storage yang benar-benar nol referensi di seluruh database
export function getUnreferencedMediaUrls(candidateUrls = [], existingMasterDb = null) {
  const uniqueCandidates = Array.from(
    new Set(
      (Array.isArray(candidateUrls) ? candidateUrls : [candidateUrls])
        .map((url) => String(url || '').trim())
        .filter((url) => isManagedStorageMediaUrl(url))
    )
  );
  if (uniqueCandidates.length === 0) return [];

  const masterDb = existingMasterDb || readMasterDatabaseFile();
  const referencedSet = collectAllReferencedUrlsInMasterDb(masterDb);

  return uniqueCandidates.filter((url) => {
    const baseUrl = url.split('?')[0];
    return !referencedSet.has(url) && !referencedSet.has(baseUrl);
  });
}

// memasukkan url yatim ke antrean hapus tertunda untuk mencegah race condition cache
export function enqueuePendingMediaDeletion(
  candidateUrls = [],
  gracePeriodMs = MEDIA_DELETE_GRACE_PERIOD_MS,
  existingMasterDb = null
) {
  const shouldPersistDirectly = !existingMasterDb;
  const masterDb = existingMasterDb || readMasterDatabaseFile();
  const unreferencedUrls = getUnreferencedMediaUrls(candidateUrls, masterDb);
  if (unreferencedUrls.length === 0) return [];

  const currentQueue = Array.isArray(masterDb.pendingMediaDeletions)
    ? [...masterDb.pendingMediaDeletions]
    : [];
  const existingQueueUrlSet = new Set(currentQueue.map((entry) => String(entry?.url || '').trim()));

  const nowMs = Date.now();
  const safeGraceMs = Math.max(0, Number(gracePeriodMs) || 0);
  const newlyQueued = [];

  for (const mediaUrl of unreferencedUrls) {
    if (existingQueueUrlSet.has(mediaUrl)) continue;
    const queueEntry = {
      url: mediaUrl,
      queuedAt: nowMs,
      deleteAfter: nowMs + safeGraceMs
    };
    currentQueue.push(queueEntry);
    existingQueueUrlSet.add(mediaUrl);
    newlyQueued.push(mediaUrl);
  }

  masterDb.pendingMediaDeletions = currentQueue.slice(-500);
  if (shouldPersistDirectly && newlyQueued.length > 0) {
    writeMasterDatabaseFileAtomic(masterDb);
  }
  return newlyQueued;
}

// memverifikasi ulang seluruh database sebelum mengeluarkan url jatuh tempo untuk dihapus di supabase
export function popExpiredUnreferencedMediaUrls(nowMs = Date.now()) {
  const masterDb = readMasterDatabaseFile();
  const currentQueue = Array.isArray(masterDb.pendingMediaDeletions)
    ? masterDb.pendingMediaDeletions
    : [];
  if (currentQueue.length === 0) return [];

  const referencedSet = collectAllReferencedUrlsInMasterDb(masterDb);
  const readyToDelete = [];
  const remainingQueue = [];
  let hasQueueChanged = false;

  for (const entry of currentQueue) {
    const cleanUrl = String(entry?.url || '').trim();
    if (!isManagedStorageMediaUrl(cleanUrl)) {
      hasQueueChanged = true;
      continue;
    }

    const baseUrl = cleanUrl.split('?')[0];
    const isStillReferenced = referencedSet.has(cleanUrl) || referencedSet.has(baseUrl);
    if (isStillReferenced) {
      hasQueueChanged = true;
      continue;
    }

    if (Number(entry.deleteAfter || 0) <= nowMs) {
      readyToDelete.push(cleanUrl);
      hasQueueChanged = true;
    } else {
      remainingQueue.push(entry);
    }
  }

  if (hasQueueChanged) {
    masterDb.pendingMediaDeletions = remainingQueue;
    writeMasterDatabaseFileAtomic(masterDb);
  }

  return Array.from(new Set(readyToDelete));
}

// menghapus pesan live chat berbasis peran dan mengantrekan media yatim termasuk kutipan balasan
export function deleteCommunityMessageAuthorized(messageId, actorUserId, isAdmin = false) {
  const targetId = String(messageId || '').trim();
  const cleanActorId = String(actorUserId || '').trim();
  if (!targetId || !cleanActorId) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidMessageId };
  }

  const masterDb = readMasterDatabaseFile();
  const messagesList = Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [];
  const targetMsg = messagesList.find((msg) => msg?.id === targetId);

  if (!targetMsg) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.messageNotFound };
  }

  const isOwnerOfMessage = targetMsg.userId === cleanActorId;
  if (!isAdmin && !isOwnerOfMessage) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.deleteOwnMessageOnly };
  }

  const candidateUrls = extractMessageMediaUrls(targetMsg);

  masterDb.publicChatMessages = messagesList.filter((msg) => msg?.id !== targetId);
  masterDb.pinnedMessages = (Array.isArray(masterDb.pinnedMessages) ? masterDb.pinnedMessages : []).filter(
    (pin) => pin?.messageId !== targetId
  );

  enqueuePendingMediaDeletion(candidateUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  writeMasterDatabaseFileAtomic(masterDb);

  return {
    isSuccess: true,
    deletedId: targetId,
    pinnedMessages: masterDb.pinnedMessages
  };
}

// membersihkan otomatis sematan yang pesan aslinya sudah dihapus atau hilang dari riwayat
function pruneOrphanPinnedMessages(masterDb) {
  const currentPins = Array.isArray(masterDb.pinnedMessages) ? masterDb.pinnedMessages : [];
  if (currentPins.length === 0) return { changed: false, pins: [] };

  const activeMsgIds = new Set(
    (Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [])
      .map((msg) => msg?.id)
      .filter(Boolean)
  );

  const validPins = [];
  const orphanUrls = [];

  for (const pin of currentPins) {
    if (pin?.messageId && activeMsgIds.has(pin.messageId)) {
      validPins.push(pin);
    } else {
      if (pin?.mediaUrl) orphanUrls.push(pin.mediaUrl);
      if (pin?.posterUrl) orphanUrls.push(pin.posterUrl);
    }
  }

  const changed = validPins.length !== currentPins.length;
  if (changed) {
    masterDb.pinnedMessages = validPins;
    if (orphanUrls.length > 0) {
      enqueuePendingMediaDeletion(orphanUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
    }
  }

  return { changed, pins: validPins };
}

// membaca daftar chat beranda yang disematkan oleh akun user
export function getUserPinnedHomeChats(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return [];
  const masterDb = readMasterDatabaseFile();
  const pinnedList = masterDb.userProfiles?.[cleanUserId]?.pinnedHomeChats;
  return Array.isArray(pinnedList) ? pinnedList : [];
}

// menyematkan atau melepas sematan chat di beranda milik akun user
export function toggleUserPinnedHomeChat(userId, rawChatKey) {
  const cleanUserId = String(userId || '').trim();
  const cleanChatKey = String(rawChatKey || '').trim().slice(0, 120);
  if (!cleanUserId || !cleanChatKey) return [];

  const masterDb = readMasterDatabaseFile();
  masterDb.userProfiles = masterDb.userProfiles && typeof masterDb.userProfiles === 'object'
    ? masterDb.userProfiles
    : {};

  const existingProfile = masterDb.userProfiles[cleanUserId] || { userId: cleanUserId };
  const currentPins = Array.isArray(existingProfile.pinnedHomeChats)
    ? existingProfile.pinnedHomeChats.filter(Boolean)
    : [];

  const nextPins = currentPins.includes(cleanChatKey)
    ? currentPins.filter((key) => key !== cleanChatKey)
    : [cleanChatKey, ...currentPins].slice(0, 10);

  masterDb.userProfiles[cleanUserId] = {
    ...existingProfile,
    pinnedHomeChats: nextPins,
    updatedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb);
  return nextPins;
}

// membaca daftar chat bot wa yang disembunyikan dari beranda user
export function getUserHiddenWaChats(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return {};
  const masterDb = readMasterDatabaseFile();
  const hiddenMap = masterDb.userProfiles?.[cleanUserId]?.hiddenWaChats;
  return hiddenMap && typeof hiddenMap === 'object' ? hiddenMap : {};
}

// menyembunyikan percakapan bot wa tertentu dari beranda akun user
export function hideWaChatForUser(userId, chatJid) {
  const cleanUserId = String(userId || '').trim();
  const cleanJid = String(chatJid || '').trim().slice(0, 120);
  if (!cleanUserId || !cleanJid) return { hiddenWaChats: {}, pinnedHomeChats: [] };

  const masterDb = readMasterDatabaseFile();
  masterDb.userProfiles = masterDb.userProfiles && typeof masterDb.userProfiles === 'object'
    ? masterDb.userProfiles
    : {};

  const existingProfile = masterDb.userProfiles[cleanUserId] || { userId: cleanUserId };
  const nextHiddenMap = {
    ...(existingProfile.hiddenWaChats && typeof existingProfile.hiddenWaChats === 'object' ? existingProfile.hiddenWaChats : {}),
    [cleanJid]: Date.now()
  };
  const nextPinnedHome = (Array.isArray(existingProfile.pinnedHomeChats) ? existingProfile.pinnedHomeChats : []).filter(
    (key) => key !== `wa:${cleanJid}`
  );

  masterDb.userProfiles[cleanUserId] = {
    ...existingProfile,
    hiddenWaChats: nextHiddenMap,
    pinnedHomeChats: nextPinnedHome,
    updatedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb);
  return { hiddenWaChats: nextHiddenMap, pinnedHomeChats: nextPinnedHome };
}

// menghapus percakapan dm dari beranda akun sendiri tanpa merusak riwayat lawan bicara
export function deleteDmRoomForUser(userId, peerUserId) {
  const cleanUserId = String(userId || '').trim();
  const cleanPeerId = String(peerUserId || '').trim();
  const roomKey = buildDmRoomKey(cleanUserId, cleanPeerId);
  if (!cleanUserId || !cleanPeerId || !roomKey) {
    return { isSuccess: false, pinnedHomeChats: [] };
  }

  const masterDb = readMasterDatabaseFile();
  const nowMs = Date.now();
  const existingRoom = masterDb.directMessages?.[roomKey];

  if (existingRoom) {
    const nextHiddenBy = { ...(existingRoom.hiddenBy || {}), [cleanUserId]: true };
    const nextClearedAtBy = { ...(existingRoom.clearedAtBy || {}), [cleanUserId]: nowMs };
    const nextUnreadBy = { ...(existingRoom.unreadBy || {}), [cleanUserId]: 0 };

    const participants = Array.isArray(existingRoom.participants)
      ? existingRoom.participants
      : [cleanUserId, cleanPeerId];
    const minClearedAll = participants.every((pid) => Number(nextClearedAtBy[pid] || 0) > 0)
      ? Math.min(...participants.map((pid) => Number(nextClearedAtBy[pid] || 0)))
      : 0;

    const existingMessages = Array.isArray(existingRoom.messages) ? existingRoom.messages : [];
    let nextMessages = existingMessages;
    const droppedMediaUrls = [];

    if (minClearedAll > 0) {
      nextMessages = existingMessages.filter((msg) => {
        const isKeep = Number(msg?.timestamp || 0) > minClearedAll;
        if (!isKeep) {
          droppedMediaUrls.push(...extractMessageMediaUrls(msg));
        }
        return isKeep;
      });
    }

    masterDb.directMessages[roomKey] = {
      ...existingRoom,
      hiddenBy: nextHiddenBy,
      clearedAtBy: nextClearedAtBy,
      unreadBy: nextUnreadBy,
      messages: nextMessages
    };

    if (droppedMediaUrls.length > 0) {
      enqueuePendingMediaDeletion(droppedMediaUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
    }
  }

  masterDb.userProfiles = masterDb.userProfiles && typeof masterDb.userProfiles === 'object'
    ? masterDb.userProfiles
    : {};
  const existingProfile = masterDb.userProfiles[cleanUserId] || { userId: cleanUserId };
  const nextPinnedHome = (Array.isArray(existingProfile.pinnedHomeChats) ? existingProfile.pinnedHomeChats : []).filter(
    (key) => key !== `dm:${cleanPeerId}`
  );
  masterDb.userProfiles[cleanUserId] = {
    ...existingProfile,
    pinnedHomeChats: nextPinnedHome,
    updatedAt: nowMs
  };

  writeMasterDatabaseFileAtomic(masterDb);
  return { isSuccess: true, pinnedHomeChats: nextPinnedHome };
}

// mengambil daftar pesan disematkan valid dan otomatis melepas pin yang pesannya sudah hilang
export function getPinnedCommunityMessages(minTimestamp = 0) {
  const masterDb = readMasterDatabaseFile();
  const { changed, pins } = pruneOrphanPinnedMessages(masterDb);
  if (changed) {
    writeMasterDatabaseFileAtomic(masterDb);
  }

  const cleanMinTs = Math.max(0, Number(minTimestamp) || 0);
  if (cleanMinTs <= 0) {
    return pins.slice(0, MAX_PINNED_MESSAGES);
  }

  const messageMap = new Map(
    (Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [])
      .filter((msg) => msg?.id)
      .map((msg) => [msg.id, msg])
  );

  return pins
    .filter((pin) => {
      const originMsg = messageMap.get(pin.messageId);
      return originMsg && Number(originMsg.timestamp || 0) > cleanMinTs;
    })
    .slice(0, MAX_PINNED_MESSAGES);
}

// menyimpan pesan disematkan ke pinnedMessages lengkap dengan metadata thumbnail media
export function addPinnedCommunityMessage({
  messageId = '',
  text = '',
  pinnedBy = 'Developer',
  mediaType = 'text',
  mediaUrl = '',
  posterUrl = ''
} = {}) {
  const cleanMessageId = String(messageId || '').trim().slice(0, 80);
  const cleanText = String(text || '').trim().slice(0, 400);
  if (!cleanMessageId || !cleanText) return getPinnedCommunityMessages();

  const masterDb = readMasterDatabaseFile();
  const currentPins = Array.isArray(masterDb.pinnedMessages)
    ? masterDb.pinnedMessages
    : [];

  const filteredPins = currentPins.filter((pinItem) => pinItem?.messageId !== cleanMessageId);
  const newPinEntry = {
    id: `pin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    messageId: cleanMessageId,
    text: cleanText,
    mediaType: String(mediaType || 'text').trim().toLowerCase().slice(0, 24),
    mediaUrl: String(mediaUrl || '').trim().slice(0, 500),
    posterUrl: String(posterUrl || '').trim().slice(0, 500),
    pinnedBy: String(pinnedBy || 'Developer').trim().slice(0, 48),
    pinnedAt: Date.now()
  };

  masterDb.pinnedMessages = [newPinEntry, ...filteredPins].slice(0, MAX_PINNED_MESSAGES);
  delete masterDb.pinnedCommunityMessages;
  writeMasterDatabaseFileAtomic(masterDb);
  return masterDb.pinnedMessages;
}

// melepas sematan pesan dan mengantrekan media terkait jika pesan aslinya sudah tidak ada
export function removePinnedCommunityMessage(pinId) {
  const targetPinId = String(pinId || '').trim();
  const masterDb = readMasterDatabaseFile();
  const currentPins = Array.isArray(masterDb.pinnedMessages) ? masterDb.pinnedMessages : [];
  const removedPin = currentPins.find((pin) => pin?.id === targetPinId);
  const nextPins = currentPins.filter((pin) => pin?.id !== targetPinId);

  masterDb.pinnedMessages = nextPins;
  if (removedPin) {
    enqueuePendingMediaDeletion(
      [removedPin.mediaUrl, removedPin.posterUrl].filter(Boolean),
      MEDIA_DELETE_GRACE_PERIOD_MS,
      masterDb
    );
  }

  writeMasterDatabaseFileAtomic(masterDb);
  return nextPins;
}

// membentuk kunci unik ruang dm antara dua akun xu core
export function buildDmRoomKey(userIdA, userIdB) {
  const sortedIds = [String(userIdA || '').trim(), String(userIdB || '').trim()].filter(Boolean).sort();
  if (sortedIds.length !== 2 || sortedIds[0] === sortedIds[1]) return '';
  return `dm_${sortedIds[0]}__${sortedIds[1]}`;
}

// mengambil daftar percakapan dm aktif milik satu akun
export function getUserDmRoomsList(userId, onlineUserIdsSet = new Set()) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return [];

  const masterDb = readMasterDatabaseFile();
  const dmStore = masterDb.directMessages || {};
  const profilesMap = masterDb.userProfiles || {};
  const rooms = [];

  for (const [roomKey, roomData] of Object.entries(dmStore)) {
    if (!roomData || !Array.isArray(roomData.participants) || !roomData.participants.includes(cleanUserId)) {
      continue;
    }
    if (roomData.hiddenBy?.[cleanUserId] === true) {
      continue;
    }

    const peerUserId = roomData.participants.find((participantId) => participantId !== cleanUserId);
    if (!peerUserId) continue;

    const clearedAtMs = Number(roomData.clearedAtBy?.[cleanUserId] || 0);
    const peerProfile = profilesMap[peerUserId] || {};
    const messages = (Array.isArray(roomData.messages) ? roomData.messages : []).filter(
      (msg) => Number(msg?.timestamp || 0) > clearedAtMs
    );
    const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
    const unreadCount = Number(roomData.unreadBy?.[cleanUserId] || 0);

    rooms.push({
      roomKey,
      peerUserId,
      name: peerProfile.displayName || peerProfile.fullName || 'Member',
      handle: peerProfile.handle || '',
      avatarUrl: peerProfile.avatarUrl || '',
      role: peerProfile.isAdmin || String(peerProfile.role || '').toUpperCase() === 'DEVELOPER' ? 'DEVELOPER' : 'MEMBER',
      isAdmin: Boolean(peerProfile.isAdmin),
      isOnline: onlineUserIdsSet instanceof Set ? onlineUserIdsSet.has(peerUserId) : false,
      lastMessage: lastMsg
        ? (lastMsg.text || (lastMsg.type === 'sticker' ? GLOBAL_MESSAGES.community.fallbackStickerLabel : `[${String(lastMsg.type || 'Media').toUpperCase()}]`))
        : '',
      lastSenderName: lastMsg?.name || '',
      lastTimestamp: Number(lastMsg?.timestamp || roomData.updatedAt || 0),
      unreadCount
    });
  }

  return rooms.sort((a, b) => Number(b.lastTimestamp || 0) - Number(a.lastTimestamp || 0));
}

// mengambil riwayat pesan dm antara dua akun dengan foto profil terbaru dan batas hapus viewer
export function getDmRoomMessages(userIdA, userIdB) {
  const roomKey = buildDmRoomKey(userIdA, userIdB);
  if (!roomKey) return [];
  const masterDb = readMasterDatabaseFile();
  const roomData = masterDb.directMessages?.[roomKey];
  const clearedAtMs = Number(roomData?.clearedAtBy?.[String(userIdA || '').trim()] || 0);
  const messages = Array.isArray(roomData?.messages) ? roomData.messages : [];
  const visible = messages.filter((msg) => Number(msg?.timestamp || 0) > clearedAtMs).slice(-80);
  return hydrateChatMessagesWithLiveProfiles(visible, masterDb.userProfiles);
}

// menandai ruang dm sebagai sudah dibaca oleh user
export function markDmRoomRead(userId, peerUserId) {
  const roomKey = buildDmRoomKey(userId, peerUserId);
  if (!roomKey) return false;

  const masterDb = readMasterDatabaseFile();
  const existingRoom = masterDb.directMessages?.[roomKey];
  if (!existingRoom) return false;

  existingRoom.unreadBy = { ...(existingRoom.unreadBy || {}), [String(userId).trim()]: 0 };
  masterDb.directMessages[roomKey] = existingRoom;
  writeMasterDatabaseFileAtomic(masterDb);
  return true;
}

// menghapus pesan dm jika pemilik pesan atau admin lalu mengantrekan media yatim secara atomic
export function deleteDmMessageAuthorized(userIdA, userIdB, messageId, actorUserId, isAdmin = false) {
  const roomKey = buildDmRoomKey(userIdA, userIdB);
  const targetId = String(messageId || '').trim();
  if (!roomKey || !targetId) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidDmMessageId };
  }

  const masterDb = readMasterDatabaseFile();
  const existingRoom = masterDb.directMessages?.[roomKey];
  if (!existingRoom || !Array.isArray(existingRoom.messages)) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.messageNotFoundShort };
  }

  const targetMsg = existingRoom.messages.find((msg) => msg?.id === targetId);
  if (!targetMsg) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.messageNotFoundShort };
  }

  if (!isAdmin && targetMsg.userId !== String(actorUserId || '').trim()) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.deleteOwnMessageOnlyShort };
  }

  const candidateUrls = extractMessageMediaUrls(targetMsg);

  existingRoom.messages = existingRoom.messages.filter((msg) => msg?.id !== targetId);
  masterDb.directMessages[roomKey] = existingRoom;

  enqueuePendingMediaDeletion(candidateUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  writeMasterDatabaseFileAtomic(masterDb);
  return { isSuccess: true, roomKey, deletedId: targetId };
}

// mengambil halaman riwayat pesan komunitas dengan cursor pagination
export function getCommunityMessagesPage({ beforeId = '', beforeTimestamp = 0, limit = 30, minTimestamp = 0 } = {}) {
  const safeLimit = Math.max(10, Math.min(60, Number(limit) || 30));
  const cleanMinTs = Math.max(0, Number(minTimestamp) || 0);
  const allMessages = getPublicChatMessages().filter((msgItem) => Number(msgItem?.timestamp || 0) > cleanMinTs);

  let endSliceIndex = allMessages.length;
  const cleanBeforeId = String(beforeId || '').trim();
  const cleanBeforeTs = Number(beforeTimestamp) || 0;

  if (cleanBeforeId) {
    const foundIdx = allMessages.findIndex((msgItem) => msgItem?.id === cleanBeforeId);
    if (foundIdx !== -1) {
      endSliceIndex = foundIdx;
    } else if (cleanBeforeTs > 0) {
      endSliceIndex = allMessages.filter((msgItem) => Number(msgItem?.timestamp || 0) < cleanBeforeTs).length;
    }
  } else if (cleanBeforeTs > 0) {
    endSliceIndex = allMessages.filter((msgItem) => Number(msgItem?.timestamp || 0) < cleanBeforeTs).length;
  }

  const startSliceIndex = Math.max(0, endSliceIndex - safeLimit);
  return {
    messages: allMessages.slice(startSliceIndex, endSliceIndex),
    hasMore: startSliceIndex > 0
  };
}

// mengambil halaman riwayat pesan dm dengan cursor pagination
export function getDmMessagesPage(userIdA, userIdB, { beforeId = '', beforeTimestamp = 0, limit = 30 } = {}) {
  const safeLimit = Math.max(10, Math.min(60, Number(limit) || 30));
  const allMessages = getDmRoomMessages(userIdA, userIdB);

  let endSliceIndex = allMessages.length;
  const cleanBeforeId = String(beforeId || '').trim();
  const cleanBeforeTs = Number(beforeTimestamp) || 0;

  if (cleanBeforeId) {
    const foundIdx = allMessages.findIndex((msgItem) => msgItem?.id === cleanBeforeId);
    if (foundIdx !== -1) {
      endSliceIndex = foundIdx;
    } else if (cleanBeforeTs > 0) {
      endSliceIndex = allMessages.filter((msgItem) => Number(msgItem?.timestamp || 0) < cleanBeforeTs).length;
    }
  } else if (cleanBeforeTs > 0) {
    endSliceIndex = allMessages.filter((msgItem) => Number(msgItem?.timestamp || 0) < cleanBeforeTs).length;
  }

  const startSliceIndex = Math.max(0, endSliceIndex - safeLimit);
  return {
    messages: allMessages.slice(startSliceIndex, endSliceIndex),
    hasMore: startSliceIndex > 0
  };
}

// membaca penanda waktu bersihkan chat komunitas milik akun user tertentu
export function getUserCommunityClearedAt(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return 0;
  const masterDb = readMasterDatabaseFile();
  return Number(masterDb.userProfiles?.[cleanUserId]?.communityClearedAt || 0);
}

// menyimpan penanda waktu bersihkan chat komunitas khusus akun user tersebut
export function setUserCommunityClearedAt(userId, clearedAtMs = Date.now()) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return 0;
  const normalizedTs = Math.max(0, Number(clearedAtMs) || Date.now());

  const masterDb = readMasterDatabaseFile();
  masterDb.userProfiles = masterDb.userProfiles && typeof masterDb.userProfiles === 'object'
    ? masterDb.userProfiles
    : {};

  const existingProfile = masterDb.userProfiles[cleanUserId] || { userId: cleanUserId };
  masterDb.userProfiles[cleanUserId] = {
    ...existingProfile,
    communityClearedAt: normalizedTs,
    updatedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb);
  return normalizedTs;
}

// menghapus seluruh riwayat pesan dan sematan forum global lalu mengantrekan seluruh media yatim
export function clearCommunityMessagesGlobal() {
  const masterDb = readMasterDatabaseFile();
  const candidateUrls = [];

  for (const msg of Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : []) {
    candidateUrls.push(...extractMessageMediaUrls(msg));
  }
  for (const pin of Array.isArray(masterDb.pinnedMessages) ? masterDb.pinnedMessages : []) {
    if (pin?.mediaUrl) candidateUrls.push(pin.mediaUrl);
    if (pin?.posterUrl) candidateUrls.push(pin.posterUrl);
  }

  masterDb.publicChatMessages = [];
  masterDb.pinnedMessages = [];
  delete masterDb.pinnedCommunityMessages;

  enqueuePendingMediaDeletion(candidateUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  writeMasterDatabaseFileAtomic(masterDb);
  return { isSuccess: true, clearedAt: Date.now() };
}

// mencari akun login lokal berdasarkan alamat email
export function findAuthAccountByEmail(rawEmail) {
  const normalizedEmail = String(rawEmail || '').trim().toLowerCase();
  if (!normalizedEmail) return null;
  const masterDb = readMasterDatabaseFile();
  return masterDb.authAccounts?.[normalizedEmail] || null;
}

// mencari akun login lokal berdasarkan userId
export function findAuthAccountByUserId(userId) {
  const cleanId = String(userId || '').trim();
  if (!cleanId) return null;
  const masterDb = readMasterDatabaseFile();
  for (const account of Object.values(masterDb.authAccounts || {})) {
    if (account && account.userId === cleanId) {
      return account;
    }
  }
  return null;
}

// menyimpan akun login lokal baru ke database.json dengan tier 1 immediate sync
export function saveAuthAccountAtomic(accountRecord) {
  const normalizedEmail = String(accountRecord?.email || '').trim().toLowerCase();
  if (!normalizedEmail) return null;

  const masterDb = readMasterDatabaseFile();
  masterDb.authAccounts = masterDb.authAccounts && typeof masterDb.authAccounts === 'object'
    ? masterDb.authAccounts
    : {};

  masterDb.authAccounts[normalizedEmail] = {
    ...accountRecord,
    email: normalizedEmail
  };

  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return masterDb.authAccounts[normalizedEmail];
}

// mengubah kata sandi akun lokal dengan tier 1 immediate sync
export function changeLocalAccountPassword({ userId = '', email = '', currentPassword = '', newPassword = '' } = {}) {
  const cleanCurrent = String(currentPassword || '');
  const cleanNew = String(newPassword || '');

  if (!cleanCurrent || cleanNew.length < 6) {
    throw new Error(GLOBAL_MESSAGES.errors.passwordChangeInvalid);
  }

  const masterDb = readMasterDatabaseFile();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  let targetAccount = normalizedEmail ? masterDb.authAccounts?.[normalizedEmail] : null;

  if (!targetAccount && userId) {
    targetAccount = Object.values(masterDb.authAccounts || {}).find((acc) => acc?.userId === userId) || null;
  }

  if (!targetAccount) {
    throw new Error(GLOBAL_MESSAGES.errors.oauthNoLocalPassword);
  }

  const isMatched = verifyScryptHashRecord(cleanCurrent, targetAccount.passwordSalt, targetAccount.passwordHash);
  if (!isMatched) {
    throw new Error(GLOBAL_MESSAGES.errors.currentPasswordMismatch);
  }

  const { saltHex, hashHex } = createScryptHashRecord(cleanNew);
  masterDb.authAccounts[targetAccount.email] = {
    ...targetAccount,
    passwordSalt: saltHex,
    passwordHash: hashHex,
    passwordUpdatedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return { email: targetAccount.email, userId: targetAccount.userId };
}

// membuat dan menyimpan kode otp reset password ke database.json
export function createPasswordResetOtp({ email = '', userId = '', targetPhone = '' } = {}) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const cleanPhone = String(targetPhone || '').replace(/\D/g, '');

  if (!normalizedEmail || !userId) {
    throw new Error(GLOBAL_MESSAGES.errors.otpAccountIncomplete);
  }
  if (cleanPhone.length < 8) {
    throw new Error(GLOBAL_MESSAGES.errors.otpOwnerPhoneMissing);
  }

  const otpCode = String(crypto.randomInt(100000, 1000000));
  const { saltHex, hashHex } = createScryptHashRecord(otpCode);
  const nowMs = Date.now();
  const expiresAt = nowMs + OTP_TTL_MS;

  const masterDb = readMasterDatabaseFile();
  masterDb.passwordOtps = masterDb.passwordOtps && typeof masterDb.passwordOtps === 'object'
    ? masterDb.passwordOtps
    : {};

  // membersihkan otp kedaluwarsa agar database.json tetap ramping
  for (const [key, entry] of Object.entries(masterDb.passwordOtps)) {
    if (!entry || Number(entry.expiresAt || 0) <= nowMs) {
      delete masterDb.passwordOtps[key];
    }
  }

  masterDb.passwordOtps[normalizedEmail] = {
    email: normalizedEmail,
    userId,
    targetPhone: cleanPhone,
    otpSalt: saltHex,
    otpHash: hashHex,
    attempts: 0,
    createdAt: nowMs,
    expiresAt
  };

  writeMasterDatabaseFileAtomic(masterDb);
  return { otpCode, targetPhone: cleanPhone, expiresAt };
}

// memverifikasi kode otp dan memperbarui kata sandi akun lokal dengan tier 1 immediate sync
export function verifyAndResetPasswordWithOtp({ email = '', otpCode = '', newPassword = '' } = {}) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const cleanOtp = String(otpCode || '').trim();
  const cleanNewPassword = String(newPassword || '');

  if (!normalizedEmail || !/^\d{6}$/.test(cleanOtp)) {
    throw new Error(GLOBAL_MESSAGES.errors.otpFormatInvalid);
  }
  if (cleanNewPassword.length < 6) {
    throw new Error(GLOBAL_MESSAGES.errors.newPasswordTooShort);
  }

  const masterDb = readMasterDatabaseFile();
  const otpRecord = masterDb.passwordOtps?.[normalizedEmail];
  const accountRecord = masterDb.authAccounts?.[normalizedEmail];

  if (!accountRecord) {
    throw new Error(GLOBAL_MESSAGES.errors.localEmailNotFound);
  }
  if (!otpRecord) {
    throw new Error(GLOBAL_MESSAGES.errors.otpNotFound);
  }
  if (Date.now() > Number(otpRecord.expiresAt || 0)) {
    delete masterDb.passwordOtps[normalizedEmail];
    writeMasterDatabaseFileAtomic(masterDb);
    throw new Error(GLOBAL_MESSAGES.errors.otpExpired);
  }
  if (Number(otpRecord.attempts || 0) >= OTP_MAX_ATTEMPTS) {
    delete masterDb.passwordOtps[normalizedEmail];
    writeMasterDatabaseFileAtomic(masterDb);
    throw new Error(GLOBAL_MESSAGES.errors.otpMaxAttempts);
  }

  const isOtpValid = verifyScryptHashRecord(cleanOtp, otpRecord.otpSalt, otpRecord.otpHash);
  if (!isOtpValid) {
    masterDb.passwordOtps[normalizedEmail] = {
      ...otpRecord,
      attempts: Number(otpRecord.attempts || 0) + 1
    };
    writeMasterDatabaseFileAtomic(masterDb);
    throw new Error(GLOBAL_MESSAGES.errors.otpMismatch);
  }

  const { saltHex, hashHex } = createScryptHashRecord(cleanNewPassword);
  masterDb.authAccounts[normalizedEmail] = {
    ...accountRecord,
    passwordSalt: saltHex,
    passwordHash: hashHex,
    passwordUpdatedAt: Date.now()
  };
  delete masterDb.passwordOtps[normalizedEmail];

  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return { email: normalizedEmail, userId: accountRecord.userId };
}

// mengambil daftar voucher aktif maupun nonaktif terurut dari terbaru
export function listVouchers() {
  const masterDb = readMasterDatabaseFile();
  return Object.values(masterDb.vouchers || {}).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

// membuat kode voucher baru di dalam database.json dengan tier 1 immediate sync
export function createVoucher({
  code = '',
  durationDays = 7,
  planName = '',
  maxUses = 10,
  expiresAt = 0
} = {}) {
  const normalizedCode = String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);

  if (!normalizedCode || normalizedCode.length < 3) {
    throw new Error(GLOBAL_MESSAGES.errors.voucherCodeMinLength);
  }

  const parsedDays = Math.max(1, Math.min(365, parseInt(durationDays, 10) || 7));
  const parsedMaxUses = Math.max(1, Math.min(100000, parseInt(maxUses, 10) || 1));
  const parsedExpiresAt = Number(expiresAt || 0);

  const masterDb = readMasterDatabaseFile();
  masterDb.vouchers = masterDb.vouchers && typeof masterDb.vouchers === 'object' ? masterDb.vouchers : {};

  if (masterDb.vouchers[normalizedCode]) {
    throw new Error(formatMsg(GLOBAL_MESSAGES.errors.voucherAlreadyExists, { code: normalizedCode }));
  }

  const newVoucher = {
    code: normalizedCode,
    durationDays: parsedDays,
    planName: String(planName || '').trim().slice(0, 50) || `Voucher ${parsedDays} Hari`,
    maxUses: parsedMaxUses,
    usedCount: 0,
    usedBy: [],
    isActive: true,
    expiresAt: parsedExpiresAt > 0 ? parsedExpiresAt : 0,
    createdAt: Date.now()
  };

  masterDb.vouchers[normalizedCode] = newVoucher;
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return newVoucher;
}

// memperbarui konfigurasi atau status aktif voucher berdasarkan kode
export function updateVoucher(rawCode, updates = {}) {
  const normalizedCode = String(rawCode || '').trim().toUpperCase();
  const masterDb = readMasterDatabaseFile();
  const existing = masterDb.vouchers?.[normalizedCode];

  if (!existing) {
    throw new Error(formatMsg(GLOBAL_MESSAGES.errors.voucherNotFoundWithCode, { code: normalizedCode }));
  }

  const nextVoucher = { ...existing };
  if (typeof updates.isActive === 'boolean') nextVoucher.isActive = updates.isActive;
  if (updates.durationDays !== undefined) {
    nextVoucher.durationDays = Math.max(1, Math.min(365, parseInt(updates.durationDays, 10) || existing.durationDays));
  }
  if (updates.maxUses !== undefined) {
    nextVoucher.maxUses = Math.max(1, Math.min(100000, parseInt(updates.maxUses, 10) || existing.maxUses));
  }
  if (typeof updates.planName === 'string' && updates.planName.trim()) {
    nextVoucher.planName = updates.planName.trim().slice(0, 50);
  }
  if (updates.expiresAt !== undefined) {
    nextVoucher.expiresAt = Math.max(0, Number(updates.expiresAt) || 0);
  }

  masterDb.vouchers[normalizedCode] = nextVoucher;
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return nextVoucher;
}

// menghapus kode voucher dari database.json
export function deleteVoucher(rawCode) {
  const normalizedCode = String(rawCode || '').trim().toUpperCase();
  const masterDb = readMasterDatabaseFile();
  if (!masterDb.vouchers?.[normalizedCode]) {
    return false;
  }
  delete masterDb.vouchers[normalizedCode];
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return true;
}

// menukarkan kode voucher untuk menambah masa aktif langganan user pada file tenant akun tersebut
export function redeemVoucherForUser(googleUserId, rawCode) {
  const cleanUserId = String(googleUserId || '').trim();
  const normalizedCode = String(rawCode || '').trim().toUpperCase();

  if (!cleanUserId) throw new Error(GLOBAL_MESSAGES.errors.invalidUserId);
  if (!normalizedCode) throw new Error(GLOBAL_MESSAGES.errors.voucherCodeRequired);

  const masterDb = readMasterDatabaseFile();
  const voucher = masterDb.vouchers?.[normalizedCode];

  if (!voucher) {
    throw new Error(GLOBAL_MESSAGES.errors.voucherNotFound);
  }
  if (!voucher.isActive) {
    throw new Error(GLOBAL_MESSAGES.errors.voucherInactive);
  }
  if (voucher.expiresAt > 0 && Date.now() > Number(voucher.expiresAt)) {
    throw new Error(GLOBAL_MESSAGES.errors.voucherExpired);
  }

  const usedByList = Array.isArray(voucher.usedBy) ? voucher.usedBy : [];
  if (usedByList.includes(cleanUserId)) {
    throw new Error(GLOBAL_MESSAGES.errors.voucherAlreadyClaimed);
  }
  if (Number(voucher.usedCount || 0) >= Number(voucher.maxUses || 1)) {
    throw new Error(GLOBAL_MESSAGES.errors.voucherQuotaExceeded);
  }

  const userRecord = readBotDatabase(cleanUserId);
  const baseTimestamp = Math.max(Date.now(), Number(userRecord.subscription?.expiresAt || 0));
  const durationDays = Math.max(1, Number(voucher.durationDays || 1));
  const nextExpiresAt = baseTimestamp + durationDays * 24 * 60 * 60 * 1000;

  userRecord.subscription = {
    ...(userRecord.subscription || {}),
    plan: voucher.planName || `Voucher ${durationDays} Hari`,
    expiresAt: nextExpiresAt,
    notifiedH3: false,
    notifiedH1: false,
    lastNotifiedExpiresAt: 0
  };

  writeBotDatabaseAtomic(cleanUserId, userRecord, { immediate: true });
  masterDb.vouchers[normalizedCode] = {
    ...voucher,
    usedCount: Number(voucher.usedCount || 0) + 1,
    usedBy: [...usedByList, cleanUserId],
    lastRedeemedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return {
    voucher: masterDb.vouchers[normalizedCode],
    userDatabase: userRecord,
    addedDays: durationDays,
    expiresAt: nextExpiresAt
  };
}

// memperpanjang masa aktif langganan user dengan tier 1 immediate sync
export function extendUserSubscriptionAtomic(googleUserId, durationDays, customPlanName = '') {
  const cleanUserId = String(googleUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const parsedDays = Math.max(1, parseInt(durationDays, 10) || 0);
  if (!cleanUserId || parsedDays <= 0) {
    throw new Error(GLOBAL_MESSAGES.errors.invalidExtendParams);
  }

  const targetDatabase = readBotDatabase(cleanUserId);
  const baseTimestamp = Math.max(Date.now(), Number(targetDatabase.subscription?.expiresAt || 0));
  const nextExpiresAt = baseTimestamp + parsedDays * 24 * 60 * 60 * 1000;

  const resolvedPlan = customPlanName
    ? String(customPlanName).trim().slice(0, 50)
    : (parsedDays >= 90 ? 'Elite 90 Hari' : (parsedDays >= 30 ? 'Pro 30 Hari' : `Plus ${parsedDays} Hari`));

  targetDatabase.subscription = {
    ...(targetDatabase.subscription || {}),
    plan: resolvedPlan,
    expiresAt: nextExpiresAt,
    notifiedH3: false,
    notifiedH1: false,
    lastNotifiedExpiresAt: 0
  };

  writeBotDatabaseAtomic(cleanUserId, targetDatabase, { immediate: true });
  return targetDatabase;
}

// menerbitkan api key whatsapp gateway baru per user dengan tier 1 immediate sync
export function generateUserApiKey(googleUserId) {
  const userDatabase = readBotDatabase(googleUserId);
  const generatedKey = `xuc_${crypto.randomBytes(24).toString('hex')}`;
  userDatabase.apiKey = generatedKey;
  userDatabase.apiKeyStats = {
    createdAt: Date.now(),
    lastUsedAt: 0,
    totalCalls: 0
  };
  writeBotDatabaseAtomic(googleUserId, userDatabase, { immediate: true });
  return {
    apiKey: generatedKey,
    apiKeyStats: userDatabase.apiKeyStats
  };
}

// mencabut api key whatsapp gateway milik user
export function revokeUserApiKey(googleUserId) {
  const userDatabase = readBotDatabase(googleUserId);
  userDatabase.apiKey = null;
  userDatabase.apiKeyStats = {
    createdAt: 0,
    lastUsedAt: 0,
    totalCalls: 0
  };
  writeBotDatabaseAtomic(googleUserId, userDatabase, { immediate: true });
  return true;
}

// mencari pemilik akun berdasarkan api key lintas seluruh tenant dengan perbandingan timing-safe
export function findUserByApiKey(rawApiKey) {
  const cleanKey = String(rawApiKey || '').trim();
  if (!cleanKey || !cleanKey.startsWith('xuc_')) return null;

  const masterDb = readMasterDatabaseFile();
  const incomingBuffer = Buffer.from(cleanKey, 'utf-8');
  const knownIds = new Set([
    ...Object.keys(masterDb.users || {}).filter((k) => !/(@s\.whatsapp\.net|@lid)$/i.test(k)),
    ...listTenantIdsOnDisk()
  ]);

  for (const googleUserId of knownIds) {
    const userDatabase = readBotDatabase(googleUserId);
    const storedKey = String(userDatabase?.apiKey || '');
    if (!storedKey) continue;
    const storedBuffer = Buffer.from(storedKey, 'utf-8');
    if (
      storedBuffer.length === incomingBuffer.length &&
      crypto.timingSafeEqual(storedBuffer, incomingBuffer)
    ) {
      return {
        googleUserId,
        userDatabase
      };
    }
  }
  return null;
}

// mencatat statistik pemakaian api key per user
export function recordApiKeyUsage(googleUserId) {
  const userDatabase = readBotDatabase(googleUserId);
  userDatabase.apiKeyStats = {
    createdAt: Number(userDatabase.apiKeyStats?.createdAt || Date.now()),
    lastUsedAt: Date.now(),
    totalCalls: Number(userDatabase.apiKeyStats?.totalCalls || 0) + 1
  };
  writeBotDatabaseAtomic(googleUserId, userDatabase);
  return userDatabase.apiKeyStats;
}

// menyimpan riwayat pengiriman webhook terbaru per user maksimal 15 entri
export function appendWebhookDeliveryLog(googleUserId, entry = {}) {
  const userDb = readBotDatabase(googleUserId);
  const existingLogs = Array.isArray(userDb.webhookLogs) ? userDb.webhookLogs : [];

  const deliveryItem = {
    id: `whl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    event: String(entry.event || 'message.received').slice(0, 40),
    url: String(entry.url || '').slice(0, 220),
    statusCode: Number(entry.statusCode || 0),
    isSuccess: Boolean(entry.isSuccess),
    durationMs: Math.max(0, Math.round(Number(entry.durationMs || 0))),
    errorMessage: entry.errorMessage ? String(entry.errorMessage).slice(0, 180) : '',
    timestamp: Number(entry.timestamp || Date.now())
  };

  userDb.webhookLogs = [deliveryItem, ...existingLogs].slice(0, 15);
  writeBotDatabaseAtomic(googleUserId, userDb);
  return userDb.webhookLogs;
}

// membersihkan seluruh riwayat pengiriman webhook milik user
export function clearWebhookDeliveryLogs(googleUserId) {
  const userDb = readBotDatabase(googleUserId);
  userDb.webhookLogs = [];
  writeBotDatabaseAtomic(googleUserId, userDb);
  return [];
}

// nilai default konfigurasi grup untuk perbandingan penyimpanan sparse agar database tetap ramping
const GROUP_CONFIG_DEFAULTS = {
  welcomeEnabled: false,
  welcomeMessage: GLOBAL_MESSAGES.whatsapp.defaultWelcomeGroup,
  goodbyeEnabled: false,
  goodbyeMessage: GLOBAL_MESSAGES.whatsapp.defaultGoodbyeGroup,
  antiLink: false,
  antiToxic: false,
  antidelete: false,
  antihacked: false,
  antibot: false,
  antiluar: false,
  detect: false,
  verification: false,
  autosholat: false,
  autokicksider: false,
  mute: false,
  city: 'semarang'
};

// pemetaan kunci ringkas untuk skema penyimpanan hemat ruang pada file tenant
const COMPACT_GROUP_KEY_MAP = {
  welcomeEnabled: 'w',
  welcomeMessage: 'wt',
  goodbyeEnabled: 'g',
  goodbyeMessage: 'gt',
  antiLink: 'al',
  antiToxic: 'at',
  antidelete: 'ad',
  antihacked: 'ah',
  antibot: 'ab',
  antiluar: 'ao',
  detect: 'dt',
  verification: 'vf',
  autosholat: 'as',
  autokicksider: 'ak',
  mute: 'mt',
  city: 'ct'
};

// mengubah objek konfigurasi grup penuh menjadi format sparse ringkas tanpa menyimpan nilai default
export function compactGroupConfig(rawCfg = {}, keepExplicitMarker = false) {
  const src = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
  const compact = {};

  for (const [fullKey, shortKey] of Object.entries(COMPACT_GROUP_KEY_MAP)) {
    const defaultVal = GROUP_CONFIG_DEFAULTS[fullKey];
    const incomingVal = src[fullKey] !== undefined ? src[fullKey] : src[shortKey];
    if (incomingVal === undefined || incomingVal === null) continue;

    if (typeof defaultVal === 'boolean') {
      const boolVal = Boolean(incomingVal);
      if (boolVal !== defaultVal) compact[shortKey] = boolVal ? 1 : 0;
    } else if (fullKey === 'city') {
      const cleanCity = String(incomingVal).trim().slice(0, 48) || 'semarang';
      if (cleanCity.toLowerCase() !== defaultVal) compact[shortKey] = cleanCity;
    } else {
      const cleanText = String(incomingVal).trim().slice(0, 600);
      if (cleanText && cleanText !== defaultVal) compact[shortKey] = cleanText;
    }
  }

  if (keepExplicitMarker && Object.keys(compact).length === 0) {
    compact._s = 1;
  }

  return compact;
}

// mengembangkan objek konfigurasi grup sparse atau format lama menjadi objek lengkap untuk ui dan bot
export function expandGroupConfig(storedCfg = {}) {
  const src = storedCfg && typeof storedCfg === 'object' ? storedCfg : {};
  const expanded = {};

  for (const [fullKey, shortKey] of Object.entries(COMPACT_GROUP_KEY_MAP)) {
    const defaultVal = GROUP_CONFIG_DEFAULTS[fullKey];
    const rawVal = src[fullKey] !== undefined ? src[fullKey] : src[shortKey];

    if (typeof defaultVal === 'boolean') {
      expanded[fullKey] = rawVal !== undefined ? Boolean(rawVal) : defaultVal;
    } else if (fullKey === 'city') {
      expanded[fullKey] = String(rawVal || defaultVal).trim().slice(0, 48) || defaultVal;
    } else {
      expanded[fullKey] = typeof rawVal === 'string' && rawVal.trim()
        ? rawVal.trim().slice(0, 600)
        : defaultVal;
    }
  }

  return expanded;
}

// memadatkan seluruh peta groupConfigs ke format sparse sebelum ditulis ke file tenant
function compactAllGroupConfigsMap(groupConfigsObj = {}) {
  const result = {};
  if (!groupConfigsObj || typeof groupConfigsObj !== 'object') return result;

  for (const [jidKey, cfgVal] of Object.entries(groupConfigsObj)) {
    if (!String(jidKey || '').endsWith('@g.us') || !cfgVal || typeof cfgVal !== 'object') continue;
    result[jidKey] = compactGroupConfig(cfgVal, true);
  }
  return result;
}

// mengembangkan seluruh peta groupConfigs ke format lengkap untuk pemakaian di ram dan dashboard
function expandAllGroupConfigsMap(groupConfigsObj = {}) {
  const result = {};
  if (!groupConfigsObj || typeof groupConfigsObj !== 'object') return result;

  for (const [jidKey, cfgVal] of Object.entries(groupConfigsObj)) {
    if (!String(jidKey || '').endsWith('@g.us') || !cfgVal || typeof cfgVal !== 'object') continue;
    result[jidKey] = expandGroupConfig(cfgVal);
  }
  return result;
}

// mengubah objek grup runtime milik tenant menjadi format ui modal group control
function mapTenantRuntimeGroupToUiConfig(runtimeGroupObj = null) {
  if (!runtimeGroupObj || typeof runtimeGroupObj !== 'object') {
    return { ...GROUP_CONFIG_DEFAULTS };
  }

  const toUiPlaceholder = (rawText, fallbackText) => {
    const clean = String(rawText || '').trim();
    if (!clean) return fallbackText;
    return clean.replaceAll('+user', '@user').replaceAll('+group', '@group').slice(0, 600);
  };

  return expandGroupConfig({
    welcomeEnabled: Boolean(runtimeGroupObj.welcome),
    welcomeMessage: toUiPlaceholder(runtimeGroupObj.welcomeText, GROUP_CONFIG_DEFAULTS.welcomeMessage),
    goodbyeEnabled: Boolean(runtimeGroupObj.goodbye),
    goodbyeMessage: toUiPlaceholder(runtimeGroupObj.goodbyeText, GROUP_CONFIG_DEFAULTS.goodbyeMessage),
    antiLink: Boolean(runtimeGroupObj.antilink),
    antiToxic: Boolean(runtimeGroupObj.antitoxic),
    antidelete: Boolean(runtimeGroupObj.antidelete),
    antihacked: Boolean(runtimeGroupObj.antihacked),
    antibot: Boolean(runtimeGroupObj.antibot),
    antiluar: Boolean(runtimeGroupObj.antiluar),
    detect: Boolean(runtimeGroupObj.detect),
    verification: Boolean(runtimeGroupObj.verification),
    autosholat: Boolean(runtimeGroupObj.autosholat),
    autokicksider: Boolean(runtimeGroupObj.autokicksider),
    mute: Boolean(runtimeGroupObj.mute),
    city: String(runtimeGroupObj.city || 'semarang').trim().slice(0, 48) || 'semarang'
  });
}

// menerapkan konfigurasi grup langsung ke bucket runtime terisolasi milik googleUserId tanpa menyentuh bot lain
function applyGroupConfigToTenantBucket(googleUserId, groupJid, expandedCfg) {
  const bucket = getTenantBucket(googleUserId);
  if (!bucket || !groupJid || !groupJid.endsWith('@g.us') || !expandedCfg) return null;

  const existingGrp = bucket.groups[groupJid] && typeof bucket.groups[groupJid] === 'object'
    ? bucket.groups[groupJid]
    : hydrateEntityWithTemplate({ jid: groupJid }, models.groups);

  delete existingGrp.status_per_bot;

  const updatedGrp = {
    ...existingGrp,
    jid: groupJid,
    welcome: Boolean(expandedCfg.welcomeEnabled),
    welcomeText: String(expandedCfg.welcomeMessage || GROUP_CONFIG_DEFAULTS.welcomeMessage)
      .replaceAll('@user', '+user')
      .replaceAll('@group', '+group'),
    goodbye: Boolean(expandedCfg.goodbyeEnabled),
    goodbyeText: String(expandedCfg.goodbyeMessage || GROUP_CONFIG_DEFAULTS.goodbyeMessage)
      .replaceAll('@user', '+user')
      .replaceAll('@group', '+group'),
    antilink: Boolean(expandedCfg.antiLink),
    antitoxic: Boolean(expandedCfg.antiToxic),
    antidelete: Boolean(expandedCfg.antidelete),
    antihacked: Boolean(expandedCfg.antihacked),
    antibot: Boolean(expandedCfg.antibot),
    antiluar: Boolean(expandedCfg.antiluar),
    detect: Boolean(expandedCfg.detect),
    verification: Boolean(expandedCfg.verification),
    autosholat: Boolean(expandedCfg.autosholat),
    autokicksider: Boolean(expandedCfg.autokicksider),
    mute: Boolean(expandedCfg.mute),
    city: String(expandedCfg.city || 'semarang').trim().slice(0, 48) || 'semarang'
  };

  bucket.groups[groupJid] = updatedGrp;
  return updatedGrp;
}

// mengambil konfigurasi grup terbaru langsung dari bucket terisolasi milik googleUserId
export function getScopedGroupConfigForBot(googleUserId, groupJid) {
  const cleanUid = String(googleUserId || '').trim();
  const cleanJid = String(groupJid || '').trim();
  if (!cleanUid || !cleanJid.endsWith('@g.us')) {
    return { ...GROUP_CONFIG_DEFAULTS };
  }

  const bucket = getTenantBucket(cleanUid);
  if (bucket?.groups?.[cleanJid] && typeof bucket.groups[cleanJid] === 'object') {
    return mapTenantRuntimeGroupToUiConfig(bucket.groups[cleanJid]);
  }

  const userDb = readBotDatabase(cleanUid);
  const storedEntry = userDb.settings?.groupConfigs?.[cleanJid];
  if (storedEntry && typeof storedEntry === 'object') {
    return expandGroupConfig(storedEntry);
  }

  return mapTenantRuntimeGroupToUiConfig(models.groups);
}

// menyimpan konfigurasi grup langsung ke bucket terisolasi googleUserId dan file tenants/<id>.json tanpa restart
export function saveScopedGroupConfigForBot(googleUserId, groupJid, incomingPayload = {}) {
  const cleanUid = String(googleUserId || '').trim();
  const cleanJid = String(groupJid || '').trim();
  if (!cleanUid || !cleanJid.endsWith('@g.us')) return null;

  const userDb = readBotDatabase(cleanUid);
  const currentExpanded = getScopedGroupConfigForBot(cleanUid, cleanJid);
  const mergedExpanded = expandGroupConfig({
    ...currentExpanded,
    ...(incomingPayload && typeof incomingPayload === 'object' ? incomingPayload : {})
  });

  const compactEntry = compactGroupConfig(mergedExpanded, true);
  userDb.settings.groupConfigs = userDb.settings.groupConfigs && typeof userDb.settings.groupConfigs === 'object'
    ? { ...userDb.settings.groupConfigs }
    : {};
  userDb.settings.groupConfigs[cleanJid] = mergedExpanded;

  applyGroupConfigToTenantBucket(cleanUid, cleanJid, mergedExpanded);
  writeBotDatabaseAtomic(cleanUid, userDb, { immediate: false });
  flushTenantRuntimeNow(cleanUid, { immediate: true });

  return {
    expanded: mergedExpanded,
    compact: compactEntry,
    userDatabase: readBotDatabase(cleanUid)
  };
}

// mengumpulkan seluruh jid grup yang terikat pada satu akun bot dari bucket tenant, config, dan partisipasi aktif
function collectBotOwnedGroupJids(googleUserId, userDb, activeBotSessions = null) {
  const groupJidsSet = new Set();
  const bucket = getTenantBucket(googleUserId);

  for (const jidKey of Object.keys(bucket?.groups || {})) {
    if (String(jidKey || '').endsWith('@g.us')) groupJidsSet.add(jidKey);
  }
  for (const jidKey of Object.keys(userDb.settings?.groupConfigs || {})) {
    if (String(jidKey || '').endsWith('@g.us')) groupJidsSet.add(jidKey);
  }
  for (const jidKey of Array.isArray(userDb.settings?.bannedGroups) ? userDb.settings.bannedGroups : []) {
    if (String(jidKey || '').endsWith('@g.us')) groupJidsSet.add(jidKey);
  }
  for (const jidKey of Array.isArray(userDb.privateSettings?.bannedGroups) ? userDb.privateSettings.bannedGroups : []) {
    if (String(jidKey || '').endsWith('@g.us')) groupJidsSet.add(jidKey);
  }

  const liveSession = activeBotSessions ? activeBotSessions.get(googleUserId) : null;
  if (liveSession?.participatingGroupsCache && typeof liveSession.participatingGroupsCache === 'object') {
    for (const jidKey of Object.keys(liveSession.participatingGroupsCache)) {
      if (String(jidKey || '').endsWith('@g.us')) groupJidsSet.add(jidKey);
    }
  }

  const botPhoneDigits = String(
    liveSession?.profile?.number ||
    liveSession?.botJid ||
    userDb.phoneNumber ||
    userDb.setupMeta?.botNumber ||
    ''
  ).split('@')[0].split(':')[0].replace(/\D/g, '');
  const botLidDigits = String(liveSession?.socketInstance?.user?.lid || '').split('@')[0].split(':')[0].replace(/\D/g, '');

  if (botPhoneDigits && global.db?.metadata && typeof global.db.metadata === 'object') {
    for (const [jidKey, metaEntry] of Object.entries(global.db.metadata)) {
      if (!String(jidKey || '').endsWith('@g.us')) continue;
      const participants = Array.isArray(metaEntry?.participants) ? metaEntry.participants : [];
      const isMember = participants.some((participant) => {
        const digits = String(participant?.id || participant?.jid || participant?.phoneNumber || '')
          .split('@')[0]
          .split(':')[0]
          .replace(/\D/g, '');
        return Boolean(digits) && (digits === botPhoneDigits || (botLidDigits && digits === botLidDigits));
      });
      if (isMember) groupJidsSet.add(jidKey);
    }
  }

  return Array.from(groupJidsSet);
}

// mengekspor database terisolasi milik akun bot aktif mencakup pengaturan, grup sparse, jadwal, dan user terkait
export function exportUserBotConfig(googleUserId, activeBotSessions = null) {
  const cleanUid = String(googleUserId || '').trim();
  const userDb = readBotDatabase(cleanUid);
  const bucket = getTenantBucket(cleanUid);

  const ownedGroupJids = collectBotOwnedGroupJids(cleanUid, userDb, activeBotSessions);
  const xuBannedSet = new Set(Array.isArray(userDb.settings?.bannedGroups) ? userDb.settings.bannedGroups : []);
  const liveSession = activeBotSessions ? activeBotSessions.get(cleanUid) : null;

  const compactGroupConfigs = {};
  const scopedGroups = {};

  for (const jidKey of ownedGroupJids) {
    const expandedCfg = getScopedGroupConfigForBot(cleanUid, jidKey);
    const compactedCfg = compactGroupConfig(expandedCfg, true);
    compactGroupConfigs[jidKey] = compactedCfg;

    const runtimeGrp = bucket?.groups?.[jidKey] || null;
    const metaObj = liveSession?.participatingGroupsCache?.[jidKey] || global.db?.metadata?.[jidKey] || {};
    const compactRuntimeData = runtimeGrp
      ? compactEntityAgainstTemplate(runtimeGrp, models.groups, ['jid'])
      : { jid: jidKey };

    const groupRecord = {
      c: compactedCfg,
      d: compactRuntimeData
    };
    const subjectName = String(metaObj?.subject || runtimeGrp?.name || '').trim().slice(0, 80);
    if (subjectName) groupRecord.n = subjectName;
    if (xuBannedSet.has(jidKey)) groupRecord.bn = 1;
    scopedGroups[jidKey] = groupRecord;
  }

  const scopedUsers = {};
  for (const [jidKey, entry] of Object.entries(bucket?.users || {})) {
    if (!/(@s\.whatsapp\.net|@lid)$/i.test(jidKey) || !entry || typeof entry !== 'object') continue;
    const keys = Object.keys(entry);
    const isMinimalPrivateUser = keys.length > 0 && keys.every((k) => k === 'id' || k === 'jid' || k === 'name');
    scopedUsers[jidKey] = isMinimalPrivateUser
      ? { id: entry.id || jidKey, name: String(entry.name || jidKey.split('@')[0]).slice(0, 80) }
      : compactEntityAgainstTemplate(entry, models.users, ['id', 'jid', 'name']);
  }

  return {
    schemaVersion: 'xu-core-user-backup-v6',
    exportedAt: new Date().toISOString(),
    ownerUserId: cleanUid,
    botType: userDb.botType || 'xu_bot',
    setupMeta: userDb.setupMeta || {},
    settings: {
      ...(userDb.settings || {}),
      groupConfigs: compactGroupConfigs
    },
    privateSettings: userDb.privateSettings || {},
    scheduledMessages: Array.isArray(userDb.scheduledMessages) ? userDb.scheduledMessages : [],
    scopedGroups,
    scopedUsers
  };
}

// memvalidasi dan memulihkan backup database secara ketat hanya ke bucket googleUserId milik pengguna ini
export function importUserBotConfig(googleUserId, rawConfigObj) {
  const cleanUid = String(googleUserId || '').trim();
  if (!cleanUid || !rawConfigObj || typeof rawConfigObj !== 'object' || Array.isArray(rawConfigObj)) {
    throw new Error(GLOBAL_MESSAGES.errors.invalidConfigJson);
  }

  const forbiddenCoreKeys = ['authAccounts', 'platformAdmins', 'vouchers', 'passwordOtps', 'dbSnapshots'];
  if (forbiddenCoreKeys.some((key) => Object.prototype.hasOwnProperty.call(rawConfigObj, key))) {
    throw new Error('File backup tidak valid: hanya mendukung file backup terisolasi milik akun bot.');
  }

  const hasRecognizedSection = Boolean(
    (rawConfigObj.settings && typeof rawConfigObj.settings === 'object') ||
    (rawConfigObj.privateSettings && typeof rawConfigObj.privateSettings === 'object') ||
    (rawConfigObj.scopedGroups && typeof rawConfigObj.scopedGroups === 'object') ||
    (rawConfigObj.scopedUsers && typeof rawConfigObj.scopedUsers === 'object') ||
    typeof rawConfigObj.botName === 'string'
  );
  if (!hasRecognizedSection) {
    throw new Error(GLOBAL_MESSAGES.errors.invalidConfigJson);
  }

  const sourceSettings = rawConfigObj.settings && typeof rawConfigObj.settings === 'object'
    ? rawConfigObj.settings
    : rawConfigObj;

  const currentDb = readBotDatabase(cleanUid);
  const bucket = getTenantBucket(cleanUid);
  const merged = { ...currentDb.settings };

  if (typeof sourceSettings.botName === 'string' && sourceSettings.botName.trim()) {
    merged.botName = sourceSettings.botName.trim().slice(0, 60);
  }
  if (typeof sourceSettings.packname === 'string') merged.packname = sourceSettings.packname.trim().slice(0, 60);
  if (typeof sourceSettings.author === 'string') merged.author = sourceSettings.author.trim().slice(0, 60);
  if (typeof sourceSettings.autoRead === 'boolean') merged.autoRead = sourceSettings.autoRead;
  if (typeof sourceSettings.publicMode === 'boolean') merged.publicMode = sourceSettings.publicMode;
  if (typeof sourceSettings.isNoPrefix === 'boolean') merged.isNoPrefix = sourceSettings.isNoPrefix;
  if (typeof sourceSettings.allowedPc === 'boolean') merged.allowedPc = sourceSettings.allowedPc;
  if (typeof sourceSettings.antispam === 'boolean') merged.antispam = sourceSettings.antispam;
  if (typeof sourceSettings.autoblockcmd === 'boolean') merged.autoblockcmd = sourceSettings.autoblockcmd;
  if (typeof sourceSettings.maintenance === 'boolean') merged.maintenance = sourceSettings.maintenance;
  if (typeof sourceSettings.groupmode === 'boolean') merged.groupmode = sourceSettings.groupmode;
  if (typeof sourceSettings.verify === 'boolean') merged.verify = sourceSettings.verify;
  if (typeof sourceSettings.multiprefix === 'boolean') merged.multiprefix = sourceSettings.multiprefix;
  if (typeof sourceSettings.button === 'boolean') merged.button = sourceSettings.button;
  if (typeof sourceSettings.autoreadsw === 'boolean') merged.autoreadsw = sourceSettings.autoreadsw;
  if (typeof sourceSettings.autoreact === 'boolean') merged.autoreact = sourceSettings.autoreact;
  if (typeof sourceSettings.autolevelup === 'boolean') merged.autolevelup = sourceSettings.autolevelup;
  if (typeof sourceSettings.isAiEnabled === 'boolean') merged.isAiEnabled = sourceSettings.isAiEnabled;
  if (typeof sourceSettings.aiGroupAutoReply === 'boolean') merged.aiGroupAutoReply = sourceSettings.aiGroupAutoReply;
  if (typeof sourceSettings.aiSystemPrompt === 'string') {
    merged.aiSystemPrompt = sourceSettings.aiSystemPrompt.trim().slice(0, 2000);
  }
  if (typeof sourceSettings.webhookUrl === 'string') merged.webhookUrl = sourceSettings.webhookUrl.trim().slice(0, 300);
  if (typeof sourceSettings.webhookSecret === 'string') merged.webhookSecret = sourceSettings.webhookSecret.trim().slice(0, 120);

  if (Array.isArray(sourceSettings.owners)) {
    merged.owners = Array.from(
      new Set(
        sourceSettings.owners
          .map((n) => String(n).replace(/\D/g, ''))
          .filter((n) => n.length >= 6 && n.length <= 18)
      )
    ).slice(0, 20);
  }
  if (Array.isArray(sourceSettings.toxic)) {
    merged.toxic = sourceSettings.toxic.map((w) => String(w).trim().toLowerCase()).filter(Boolean).slice(0, 100);
  }
  if (Array.isArray(sourceSettings.disabledCategories)) {
    merged.disabledCategories = Array.from(
      new Set(sourceSettings.disabledCategories.map((c) => String(c).trim().toLowerCase()).filter(Boolean))
    );
  }
  if (Array.isArray(sourceSettings.bannedGroups)) {
    merged.bannedGroups = Array.from(
      new Set(sourceSettings.bannedGroups.filter((jid) => String(jid || '').endsWith('@g.us')))
    ).slice(0, 100);
  }
  if (Array.isArray(sourceSettings.autoReplies)) {
    merged.autoReplies = sourceSettings.autoReplies
      .filter((item) => item && String(item.trigger || '').trim())
      .map((item) => ({
        trigger: String(item.trigger).trim().slice(0, 80),
        response: String(item.response || '').trim().slice(0, 500),
        matchType: ['exact', 'contains', 'starts'].includes(String(item.matchType || 'exact').toLowerCase())
          ? String(item.matchType).toLowerCase()
          : 'exact',
        mediaType: ['text', 'image', 'sticker', 'document'].includes(String(item.mediaType || 'text').toLowerCase())
          ? String(item.mediaType).toLowerCase()
          : 'text',
        mediaUrl: String(item.mediaUrl || '').trim().slice(0, 400)
      }))
      .slice(0, 30);
  }

  if (sourceSettings.customMessages && typeof sourceSettings.customMessages === 'object') {
    const allowedMsgKeys = ['wait', 'limit', 'premium', 'owner', 'group', 'private', 'admin', 'botAdmin'];
    merged.customMessages = { ...(merged.customMessages || {}) };
    for (const key of allowedMsgKeys) {
      if (typeof sourceSettings.customMessages[key] === 'string') {
        merged.customMessages[key] = sourceSettings.customMessages[key].trim().slice(0, 300);
      }
    }
  }

  if (sourceSettings.prefixConfig && typeof sourceSettings.prefixConfig === 'object') {
    const rawPrefixes = String(sourceSettings.prefixConfig.prefixes ?? merged.prefixConfig.prefixes ?? '.!/#').trim().slice(0, 20);
    merged.prefixConfig = {
      prefixes: rawPrefixes || '.!/#',
      cooldownSeconds: Math.max(0, Math.min(60, Number(sourceSettings.prefixConfig.cooldownSeconds ?? 3) || 0)),
      spamLimit: Math.max(2, Math.min(30, Number(sourceSettings.prefixConfig.spamLimit ?? 5) || 5)),
      spamCooldownSeconds: Math.max(5, Math.min(300, Number(sourceSettings.prefixConfig.spamCooldownSeconds ?? 15) || 15))
    };
  }

  if (sourceSettings.menuConfig && typeof sourceSettings.menuConfig === 'object') {
    merged.menuConfig = {
      header: String(sourceSettings.menuConfig.header || '').trim().slice(0, 200),
      footer: String(sourceSettings.menuConfig.footer || '').trim().slice(0, 200),
      thumbnailUrl: String(sourceSettings.menuConfig.thumbnailUrl || '').trim().slice(0, 400)
    };
  }

  if (sourceSettings.limitConfig && typeof sourceSettings.limitConfig === 'object') {
    merged.limitConfig = {
      ...(merged.limitConfig || {}),
      defaultLimit: Math.max(1, Math.min(10000, parseInt(sourceSettings.limitConfig.defaultLimit ?? 25, 10) || 25)),
      resetHourWib: Math.max(0, Math.min(23, parseInt(sourceSettings.limitConfig.resetHourWib ?? 0, 10) || 0)),
      autoResetEnabled: Boolean(sourceSettings.limitConfig.autoResetEnabled ?? true)
    };
  }

  const restoredExpandedGroupConfigs = {};
  const bannedGroupsSet = new Set(Array.isArray(merged.bannedGroups) ? merged.bannedGroups : []);

  if (sourceSettings.groupConfigs && typeof sourceSettings.groupConfigs === 'object') {
    for (const [jidKey, cfgVal] of Object.entries(sourceSettings.groupConfigs)) {
      if (!String(jidKey || '').endsWith('@g.us') || !cfgVal || typeof cfgVal !== 'object') continue;
      restoredExpandedGroupConfigs[jidKey] = expandGroupConfig(cfgVal);
    }
  }

  if (rawConfigObj.scopedGroups && typeof rawConfigObj.scopedGroups === 'object') {
    for (const [jidKey, grpItem] of Object.entries(rawConfigObj.scopedGroups)) {
      if (!String(jidKey || '').endsWith('@g.us') || !grpItem || typeof grpItem !== 'object') continue;

      if (grpItem.d && typeof grpItem.d === 'object' && bucket) {
        const hydratedGrp = hydrateEntityWithTemplate({ ...grpItem.d, jid: jidKey }, models.groups);
        delete hydratedGrp.status_per_bot;
        bucket.groups[jidKey] = hydratedGrp;
      }

      const rawCfg = grpItem.c && typeof grpItem.c === 'object' ? grpItem.c : grpItem;
      restoredExpandedGroupConfigs[jidKey] = expandGroupConfig(rawCfg);
      if (grpItem.bn) bannedGroupsSet.add(jidKey);
    }
  }

  if (Object.keys(restoredExpandedGroupConfigs).length > 0) {
    merged.groupConfigs = restoredExpandedGroupConfigs;
    merged.bannedGroups = Array.from(bannedGroupsSet).slice(0, 100);
    for (const [jidKey, expandedCfg] of Object.entries(restoredExpandedGroupConfigs)) {
      applyGroupConfigToTenantBucket(cleanUid, jidKey, expandedCfg);
    }
  }

  currentDb.settings = merged;

  if (rawConfigObj.botType === 'private_bot' || rawConfigObj.botType === 'xu_bot') {
    currentDb.botType = rawConfigObj.botType;
  }

  if (rawConfigObj.privateSettings && typeof rawConfigObj.privateSettings === 'object') {
    const srcPriv = rawConfigObj.privateSettings;
    const prevPriv = currentDb.privateSettings || {};
    currentDb.privateSettings = {
      ...prevPriv,
      botName: typeof srcPriv.botName === 'string' && srcPriv.botName.trim() ? srcPriv.botName.trim().slice(0, 60) : prevPriv.botName,
      packname: typeof srcPriv.packname === 'string' ? srcPriv.packname.trim().slice(0, 60) : prevPriv.packname,
      author: typeof srcPriv.author === 'string' ? srcPriv.author.trim().slice(0, 60) : prevPriv.author,
      prefix: typeof srcPriv.prefix === 'string' && srcPriv.prefix.trim() ? srcPriv.prefix.trim().slice(0, 5) : prevPriv.prefix,
      self: typeof srcPriv.self === 'boolean' ? srcPriv.self : prevPriv.self,
      online: typeof srcPriv.online === 'boolean' ? srcPriv.online : prevPriv.online,
      antidelete: typeof srcPriv.antidelete === 'boolean' ? srcPriv.antidelete : prevPriv.antidelete,
      anticall: typeof srcPriv.anticall === 'boolean' ? srcPriv.anticall : prevPriv.anticall,
      autoreadsw: typeof srcPriv.autoreadsw === 'boolean' ? srcPriv.autoreadsw : prevPriv.autoreadsw,
      autoreact: typeof srcPriv.autoreact === 'boolean' ? srcPriv.autoreact : prevPriv.autoreact,
      antivirtex: typeof srcPriv.antivirtex === 'boolean' ? srcPriv.antivirtex : prevPriv.antivirtex,
      forward: typeof srcPriv.forward === 'boolean' ? srcPriv.forward : prevPriv.forward,
      target: typeof srcPriv.target === 'string' ? srcPriv.target.trim().slice(0, 80) : prevPriv.target,
      storename: typeof srcPriv.storename === 'string' ? srcPriv.storename.trim().slice(0, 40) : prevPriv.storename,
      paymentText: typeof srcPriv.paymentText === 'string' ? srcPriv.paymentText.trim().slice(0, 1200) : prevPriv.paymentText,
      bannedGroups: Array.isArray(srcPriv.bannedGroups)
        ? Array.from(new Set(srcPriv.bannedGroups.filter((jid) => String(jid || '').endsWith('@g.us')))).slice(0, 100)
        : prevPriv.bannedGroups,
      aiEnabled: typeof srcPriv.aiEnabled === 'boolean' ? srcPriv.aiEnabled : prevPriv.aiEnabled,
      aiOnlyOffline: typeof srcPriv.aiOnlyOffline === 'boolean' ? srcPriv.aiOnlyOffline : prevPriv.aiOnlyOffline,
      aiName: typeof srcPriv.aiName === 'string' && srcPriv.aiName.trim() ? srcPriv.aiName.trim().slice(0, 40) : prevPriv.aiName,
      aiOwnerName: typeof srcPriv.aiOwnerName === 'string' && srcPriv.aiOwnerName.trim() ? srcPriv.aiOwnerName.trim().slice(0, 40) : prevPriv.aiOwnerName,
      aiPrompt: typeof srcPriv.aiPrompt === 'string' ? srcPriv.aiPrompt.trim().slice(0, 3000) : prevPriv.aiPrompt,
      aiExcept: Array.isArray(srcPriv.aiExcept)
        ? Array.from(new Set(srcPriv.aiExcept.map((v) => String(v || '').trim()).filter(Boolean))).slice(0, 50)
        : prevPriv.aiExcept
    };
  }

  if (Array.isArray(rawConfigObj.scheduledMessages)) {
    currentDb.scheduledMessages = rawConfigObj.scheduledMessages
      .filter((item) => item && String(item.targetJid || '').trim() && String(item.message || '').trim())
      .slice(0, 25)
      .map((item) => ({
        id: String(item.id || `sch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
        botType: item.botType === 'private_bot' ? 'private_bot' : 'xu_bot',
        title: String(item.title || '').trim().slice(0, 60) || String(item.targetJid).split('@')[0],
        targetJid: String(item.targetJid).trim().slice(0, 80),
        targetLabel: String(item.targetLabel || item.targetJid).trim().slice(0, 80),
        message: String(item.message).trim().slice(0, 1500),
        mentionAll: Boolean(item.mentionAll),
        repeatType: ['once', 'daily', 'interval'].includes(item.repeatType) ? item.repeatType : 'once',
        dailyTime: String(item.dailyTime || '08:00').trim().slice(0, 10),
        intervalMinutes: Math.max(1, Math.min(10080, parseInt(item.intervalMinutes || '60', 10) || 60)),
        nextRunAt: Number(item.nextRunAt || 0),
        lastRunAt: Number(item.lastRunAt || 0),
        runCount: Number(item.runCount || 0),
        isActive: Boolean(item.isActive),
        lastStatus: String(item.lastStatus || 'SCHEDULED').slice(0, 32),
        createdAt: Number(item.createdAt || Date.now())
      }));
  }

  if (rawConfigObj.setupMeta && typeof rawConfigObj.setupMeta === 'object') {
    const srcMeta = rawConfigObj.setupMeta;
    const prevMeta = currentDb.setupMeta || {};
    currentDb.setupMeta = {
      ...prevMeta,
      completed: Boolean(prevMeta.completed || srcMeta.completed),
      ownerName: typeof srcMeta.ownerName === 'string' ? srcMeta.ownerName.trim().slice(0, 60) : (prevMeta.ownerName || ''),
      ownerNumber: typeof srcMeta.ownerNumber === 'string' ? srcMeta.ownerNumber.replace(/\D/g, '').slice(0, 18) : (prevMeta.ownerNumber || ''),
      botNumber: typeof srcMeta.botNumber === 'string' ? srcMeta.botNumber.replace(/\D/g, '').slice(0, 18) : (prevMeta.botNumber || ''),
      connectMethod: srcMeta.connectMethod === 'qr' ? 'qr' : 'pairing',
      updatedAt: Date.now()
    };
  }

  if (rawConfigObj.scopedUsers && typeof rawConfigObj.scopedUsers === 'object' && bucket) {
    const defaultLimit = Number(merged.limitConfig?.defaultLimit ?? 25);
    const uniqueNumsSet = new Set(Array.isArray(currentDb.uniqueUsers) ? currentDb.uniqueUsers : []);

    for (const [jidKey, rawUserVal] of Object.entries(rawConfigObj.scopedUsers)) {
      if (!/(@s\.whatsapp\.net|@lid)$/i.test(jidKey) || !rawUserVal || typeof rawUserVal !== 'object') continue;
      const cleanNum = jidKey.split('@')[0].split(':')[0].replace(/\D/g, '');
      if (!cleanNum) continue;

      const isLegacyShortUser = rawUserVal.l !== undefined || rawUserVal.p !== undefined || rawUserVal.b !== undefined;
      if (isLegacyShortUser) {
        const hydratedLegacy = hydrateEntityWithTemplate(
          {
            id: jidKey,
            jid: jidKey,
            name: String(rawUserVal.n || rawUserVal.name || cleanNum).slice(0, 60),
            limit: rawUserVal.l !== undefined ? Math.max(0, parseInt(rawUserVal.l, 10) || 0) : defaultLimit,
            premium: Boolean(rawUserVal.p ?? rawUserVal.premium),
            banned: Boolean(rawUserVal.b ?? rawUserVal.banned)
          },
          models.users
        );
        delete hydratedLegacy.status_per_bot;
        bucket.users[jidKey] = hydratedLegacy;
      } else {
        const keys = Object.keys(rawUserVal);
        const isMinimalPrivate = keys.length > 0 && keys.every((k) => k === 'id' || k === 'jid' || k === 'name');
        if (isMinimalPrivate) {
          bucket.users[jidKey] = {
            id: rawUserVal.id || jidKey,
            name: String(rawUserVal.name || cleanNum).slice(0, 60)
          };
        } else {
          const hydratedFull = hydrateEntityWithTemplate({ ...rawUserVal, id: jidKey, jid: jidKey }, models.users);
          delete hydratedFull.status_per_bot;
          bucket.users[jidKey] = hydratedFull;
        }
      }
      uniqueNumsSet.add(cleanNum);
    }

    currentDb.uniqueUsers = Array.from(uniqueNumsSet);
  }

  writeBotDatabaseAtomic(cleanUid, currentDb, { immediate: false });
  flushTenantRuntimeNow(cleanUid, { immediate: true });
  return readBotDatabase(cleanUid);
}

// membaca seluruh daftar pengumuman global terbaru
export function getGlobalAnnouncements() {
  return readMasterDatabaseFile().announcements || [];
}

// membaca pengumuman terbaru tunggal untuk kompatibilitas lama
export function getGlobalAnnouncement() {
  const list = getGlobalAnnouncements();
  if (list.length === 0) {
    return { text: '', level: 'info', updatedAt: 0 };
  }
  return buildLegacyAnnouncementFromList(list);
}

// menambahkan pengumuman baru ke database.json
export function addGlobalAnnouncement({ title = '', category = 'INFO', text = '' } = {}) {
  const cleanText = String(text || '').trim().slice(0, 1200);
  if (!cleanText) return null;

  const masterDb = readMasterDatabaseFile();
  const normalizedCategory = normalizeAnnouncementCategory(category);
  const cleanTitle = String(title || '').trim().slice(0, 100) || GLOBAL_MESSAGES.community.defaultAnnouncementTitle;
  const nowMs = Date.now();

  const newEntry = {
    id: `ann_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
    title: cleanTitle,
    category: normalizedCategory,
    text: cleanText,
    createdAt: nowMs
  };

  masterDb.announcements = [newEntry, ...(masterDb.announcements || [])].slice(0, 50);
  masterDb.announcement = buildLegacyAnnouncementFromList(masterDb.announcements);
  writeMasterDatabaseFileAtomic(masterDb);

  return {
    item: newEntry,
    list: masterDb.announcements
  };
}

// menghapus satu pengumuman berdasarkan id dari database.json
export function deleteGlobalAnnouncementById(announcementId) {
  const targetId = String(announcementId || '').trim();
  if (!targetId) return null;

  const masterDb = readMasterDatabaseFile();
  const prevLength = (masterDb.announcements || []).length;
  masterDb.announcements = (masterDb.announcements || []).filter((item) => item.id !== targetId);

  if (masterDb.announcements.length === prevLength) {
    return null;
  }

  masterDb.announcement = buildLegacyAnnouncementFromList(masterDb.announcements);
  writeMasterDatabaseFileAtomic(masterDb);
  return masterDb.announcements;
}

// menghapus seluruh daftar pengumuman lama di database.json
export function clearAllGlobalAnnouncements() {
  const masterDb = readMasterDatabaseFile();
  masterDb.announcements = [];
  masterDb.announcement = buildLegacyAnnouncementFromList([]);
  writeMasterDatabaseFileAtomic(masterDb);
  return [];
}

// mengatur pengumuman untuk kompatibilitas endpoint lama
export function setGlobalAnnouncement(text, level = 'info', title = GLOBAL_MESSAGES.community.defaultAnnouncementTitle) {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    clearAllGlobalAnnouncements();
    return { text: '', level: 'info', updatedAt: Date.now() };
  }
  const added = addGlobalAnnouncement({
    title,
    category: normalizeAnnouncementCategory(level),
    text: cleanText
  });
  return buildLegacyAnnouncementFromList(added ? added.list : []);
}

// memeriksa apakah akun google memiliki hak akses admin platform
export function isPlatformAdminUser(sessionUser) {
  if (!sessionUser?.googleId) return false;

  const normalizedId = String(sessionUser.googleId).toLowerCase();
  const normalizedEmail = String(sessionUser.email || '').toLowerCase();

  if (ADMIN_EMAILS.length > 0 || ADMIN_GOOGLE_IDS.length > 0) {
    return (
      ADMIN_GOOGLE_IDS.includes(normalizedId) ||
      (normalizedEmail && ADMIN_EMAILS.includes(normalizedEmail))
    );
  }

  const masterDb = readMasterDatabaseFile();
  if (masterDb.platformAdmins.length === 0) {
    masterDb.platformAdmins.push(sessionUser.googleId);
    writeMasterDatabaseFileAtomic(masterDb);
    return true;
  }

  return masterDb.platformAdmins.some((id) => String(id).toLowerCase() === normalizedId);
}

// memeriksa hak admin berdasarkan googleUserId saja untuk proses latar belakang
export function isPlatformAdminById(googleUserId) {
  if (!googleUserId) return false;
  const normalizedId = String(googleUserId).toLowerCase();
  if (ADMIN_GOOGLE_IDS.includes(normalizedId)) return true;
  const masterDb = readMasterDatabaseFile();
  return masterDb.platformAdmins.some((id) => String(id).toLowerCase() === normalizedId);
}

// membentuk pointer ringkas untuk indeks master database.json agar file utama tetap ringan
function buildCompactMasterUserPointer(googleUserId, recordObj = {}) {
  return {
    googleUserId: String(googleUserId || '').trim(),
    phoneNumber: recordObj.phoneNumber || null,
    sessionName: recordObj.sessionName || null,
    hasEverConnected: Boolean(recordObj.hasEverConnected),
    isStoppedByUser: Boolean(recordObj.isStoppedByUser),
    setupCompleted: Boolean(recordObj.setupMeta?.completed)
  };
}

// memeriksa apakah pointer indeks master mengalami perubahan dibanding data terbaru
function hasMasterPointerChanged(existingPointer, nextPointer) {
  if (!existingPointer || typeof existingPointer !== 'object') return true;
  if (existingPointer.settings || existingPointer.privateSettings || existingPointer.trafficHistory) return true;
  return (
    existingPointer.phoneNumber !== nextPointer.phoneNumber ||
    existingPointer.sessionName !== nextPointer.sessionName ||
    Boolean(existingPointer.hasEverConnected) !== Boolean(nextPointer.hasEverConnected) ||
    Boolean(existingPointer.isStoppedByUser) !== Boolean(nextPointer.isStoppedByUser) ||
    Boolean(existingPointer.setupCompleted) !== Boolean(nextPointer.setupCompleted)
  );
}

// mengumpulkan seluruh id akun bot terdaftar dari indeks master maupun folder tenants
function listAllKnownBotUserIds(masterDb = null) {
  const db = masterDb || readMasterDatabaseFile();
  const idSet = new Set(listTenantIdsOnDisk());
  for (const key of Object.keys(db.users || {})) {
    if (!/(@s\.whatsapp\.net|@lid)$/i.test(key)) {
      idSet.add(key);
    }
  }
  return Array.from(idSet);
}

// memeriksa apakah satu akun sudah menempati slot bot aktif atau pernah menghubungkan bot
export function hasUserOccupiedBotSlot(googleUserId, activeBotSessions = null) {
  const cleanId = String(googleUserId || '').trim();
  if (!cleanId) return false;
  if (activeBotSessions && activeBotSessions.has(cleanId)) return true;

  const masterDb = readMasterDatabaseFile();
  const ptr = masterDb.users?.[cleanId];
  if (ptr && typeof ptr === 'object') {
    if (ptr.hasEverConnected || ptr.sessionName || ptr.setupCompleted || ptr.setupMeta?.completed) {
      return true;
    }
  }

  const tenantData = readRawTenantRecord(cleanId);
  if (tenantData && typeof tenantData === 'object') {
    return Boolean(tenantData.hasEverConnected || tenantData.sessionName || tenantData.setupMeta?.completed);
  }

  return false;
}

// membaca batas maksimal slot bot server dari master database
export function getPlatformMaxBotUsers() {
  const masterDb = readMasterDatabaseFile();
  const val = masterDb.platformSettings?.maxBotUsers;
  if (val === undefined || val === null || !Number.isFinite(Number(val))) {
    return DEFAULT_MAX_BOT_USERS;
  }
  return Math.max(0, Math.floor(Number(val)));
}

// memperbarui batas maksimal slot bot server (0 berarti tanpa batas)
export function setPlatformMaxBotUsers(newLimit) {
  const parsed = Number(newLimit);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
    throw new Error('Nilai batas maksimal slot bot tidak valid (0 - 100000).');
  }

  const normalizedLimit = Math.floor(parsed);
  const masterDb = readMasterDatabaseFile();
  masterDb.platformSettings = {
    ...(masterDb.platformSettings && typeof masterDb.platformSettings === 'object' ? masterDb.platformSettings : {}),
    maxBotUsers: normalizedLimit,
    updatedAt: Date.now()
  };

  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return normalizedLimit;
}

// menghitung kapasitas slot bot terpakai dan sisa slot server secara real-time
export function getBotSlotCapacityStatus(activeBotSessions = null, checkGoogleUserId = '') {
  const masterDb = readMasterDatabaseFile();
  const maxBotUsers = getPlatformMaxBotUsers();
  const allIds = new Set([
    ...listAllKnownBotUserIds(masterDb),
    ...Array.from(activeBotSessions ? activeBotSessions.keys() : [])
  ]);

  let usedSlots = 0;
  for (const uid of allIds) {
    if (isPlatformAdminById(uid)) continue;
    if (hasUserOccupiedBotSlot(uid, activeBotSessions)) {
      usedSlots += 1;
    }
  }

  const isUnlimited = maxBotUsers <= 0;
  const availableSlots = isUnlimited ? null : Math.max(0, maxBotUsers - usedSlots);
  const isFull = !isUnlimited && usedSlots >= maxBotUsers;
  const cleanCheckId = String(checkGoogleUserId || '').trim();
  const userHasSlot = cleanCheckId ? hasUserOccupiedBotSlot(cleanCheckId, activeBotSessions) : false;

  return {
    maxBotUsers,
    usedSlots,
    availableSlots,
    isUnlimited,
    isFull,
    userHasSlot
  };
}

// memvalidasi apakah user diizinkan membuat atau menyambungkan bot baru berdasarkan batas slot server
export function canUserCreateOrStartBot(googleUserId, activeBotSessions = null) {
  const cleanId = String(googleUserId || '').trim();
  const capacity = getBotSlotCapacityStatus(activeBotSessions, cleanId);

  if (!cleanId) {
    return {
      ...capacity,
      allowed: false,
      reason: 'INVALID_USER',
      errorMessage: 'Akun pengguna tidak valid.'
    };
  }

  if (isPlatformAdminById(cleanId)) {
    return {
      ...capacity,
      allowed: true,
      reason: 'ADMIN_BYPASS',
      errorMessage: ''
    };
  }

  if (capacity.userHasSlot) {
    return {
      ...capacity,
      allowed: true,
      reason: 'EXISTING_BOT_OWNER',
      errorMessage: ''
    };
  }

  if (capacity.isUnlimited || !capacity.isFull) {
    return {
      ...capacity,
      allowed: true,
      reason: capacity.isUnlimited ? 'UNLIMITED' : 'OK',
      errorMessage: ''
    };
  }

  return {
    ...capacity,
    allowed: false,
    reason: 'SERVER_SLOTS_FULL',
    errorMessage: `Maaf, slot bot server sudah penuh (${capacity.usedSlots}/${capacity.maxBotUsers}). Pembuatan bot baru ditutup sementara, silakan hubungi admin.`
  };
}

// membaca database terisolasi milik akun dari tenants/<id>.json dengan ekspansi groupConfigs di ram
export function readBotDatabase(googleUserId) {
  const masterDatabase = readMasterDatabaseFile();
  let existingUserRecord = readRawTenantRecord(googleUserId);
  let migratedFromLegacyMaster = false;

  if (!existingUserRecord) {
    const legacyMasterRecord = masterDatabase.users[googleUserId];
    if (legacyMasterRecord && typeof legacyMasterRecord === 'object') {
      existingUserRecord = legacyMasterRecord;
      migratedFromLegacyMaster = true;
    }
  }

  const defaultCustomMessages = {
    wait: CONFIG.mess.wait,
    limit: CONFIG.mess.limit,
    premium: CONFIG.mess.premium,
    owner: CONFIG.mess.owner,
    group: CONFIG.mess.group,
    private: CONFIG.mess.private,
    admin: CONFIG.mess.admin,
    botAdmin: CONFIG.mess.botAdmin
  };

  const defaultPrefixConfig = {
    prefixes: '.!/#',
    cooldownSeconds: 3,
    spamLimit: 5,
    spamCooldownSeconds: 15
  };

  const defaultMenuConfig = {
    header: CONFIG.header,
    footer: CONFIG.footer,
    thumbnailUrl: ''
  };

  const defaultLimitConfig = {
    defaultLimit: 25,
    resetHourWib: 0,
    autoResetEnabled: true,
    lastResetDate: ''
  };

  const defaultSettings = {
    autoRead: true,
    publicMode: true,
    botName: CONFIG.platformName,
    packname: CONFIG.platformName,
    author: 'Surya Core',
    isNoPrefix: true,
    allowedPc: true,
    antispam: true,
    autoblockcmd: false,
    maintenance: false,
    groupmode: false,
    verify: false,
    multiprefix: true,
    button: true,
    autoreadsw: false,
    autoreact: false,
    autolevelup: true,
    isAiEnabled: false,
    aiGroupAutoReply: false,
    aiSystemPrompt: GLOBAL_MESSAGES.community.defaultAiPrompt,
    webhookUrl: '',
    webhookSecret: '',
    bannedGroups: [],
    groupConfigs: {},
    customMessages: defaultCustomMessages,
    prefixConfig: defaultPrefixConfig,
    menuConfig: defaultMenuConfig,
    limitConfig: defaultLimitConfig,
    toxic: [],
    owners: [],
    disabledCategories: [],
    autoReplies: []
  };

  const defaultPrivateSettings = {
    botName: CONFIG.botname || 'Surya-AI',
    packname: CONFIG.platformName,
    author: CONFIG.ownername || 'SuryaDev',
    prefix: CONFIG.privateDefaults?.prefix || '#',
    self: false,
    online: true,
    antidelete: false,
    anticall: false,
    autoreadsw: false,
    autoreact: false,
    antivirtex: false,
    forward: false,
    target: '',
    storename: CONFIG.privateDefaults?.storename || 'XU STORE',
    paymentText: '',
    bannedGroups: [],
    aiEnabled: true,
    aiOnlyOffline: true,
    aiName: CONFIG.botname || 'Surya',
    aiOwnerName: CONFIG.ownername || 'Owner',
    aiPrompt: '',
    aiExcept: []
  };

  const defaultSubscription = {
    plan: 'Free',
    expiresAt: Date.now() + DEFAULT_TRIAL_DAYS * 24 * 60 * 60 * 1000,
    isReseller: false,
    maxSlots: 1,
    notifiedH3: false,
    notifiedH1: false,
    lastNotifiedExpiresAt: 0
  };

  const defaultApiKeyStats = {
    createdAt: 0,
    lastUsedAt: 0,
    totalCalls: 0
  };

  const defaultSetupMeta = {
    completed: false,
    ownerName: '',
    ownerNumber: '',
    botNumber: '',
    connectMethod: 'pairing',
    updatedAt: 0
  };

  const defaultUserRecord = {
    googleUserId,
    botType: 'xu_bot',
    hasEverConnected: false,
    phoneNumber: null,
    sessionName: null,
    apiKey: null,
    apiKeyStats: defaultApiKeyStats,
    totalMessagesReceived: 0,
    totalMessagesSent: 0,
    uniqueUsers: [],
    trafficHistory: {},
    scheduledMessages: [],
    webhookLogs: [],
    startTime: Date.now(),
    subscription: defaultSubscription,
    setupMeta: defaultSetupMeta,
    settings: defaultSettings,
    privateSettings: defaultPrivateSettings
  };

  if (!existingUserRecord) {
    writeRawTenantRecordAtomic(googleUserId, defaultUserRecord, { immediate: false });
    masterDatabase.users[googleUserId] = buildCompactMasterUserPointer(googleUserId, defaultUserRecord);
    writeMasterDatabaseFileAtomic(masterDatabase);
    return defaultUserRecord;
  }

  const rawSettings = existingUserRecord.settings && typeof existingUserRecord.settings === 'object'
    ? { ...existingUserRecord.settings }
    : {};
  const legacyPrivateConfig = rawSettings.privateConfig && typeof rawSettings.privateConfig === 'object'
    ? rawSettings.privateConfig
    : {};
  const resolvedBotType = (existingUserRecord.botType || rawSettings.botType) === 'private_bot'
    ? 'private_bot'
    : 'xu_bot';

  delete rawSettings.privateConfig;
  delete rawSettings.botType;

  const mergedSettings = {
    ...defaultSettings,
    ...rawSettings
  };
  mergedSettings.toxic = Array.isArray(mergedSettings.toxic) ? mergedSettings.toxic : [];
  mergedSettings.owners = Array.isArray(mergedSettings.owners) ? mergedSettings.owners : [];
  mergedSettings.disabledCategories = Array.isArray(mergedSettings.disabledCategories)
    ? mergedSettings.disabledCategories
    : [];
  mergedSettings.autoReplies = Array.isArray(mergedSettings.autoReplies)
    ? mergedSettings.autoReplies
    : [];
  mergedSettings.bannedGroups = Array.isArray(mergedSettings.bannedGroups)
    ? Array.from(new Set(mergedSettings.bannedGroups.filter((jid) => String(jid || '').endsWith('@g.us'))))
    : [];
  mergedSettings.antispam = Boolean(mergedSettings.antispam ?? true);
  mergedSettings.autoblockcmd = Boolean(mergedSettings.autoblockcmd);
  mergedSettings.maintenance = Boolean(mergedSettings.maintenance);
  mergedSettings.groupmode = Boolean(mergedSettings.groupmode);
  mergedSettings.verify = Boolean(mergedSettings.verify);
  mergedSettings.multiprefix = Boolean(mergedSettings.multiprefix ?? true);
  mergedSettings.button = Boolean(mergedSettings.button ?? true);
  mergedSettings.autoreadsw = Boolean(mergedSettings.autoreadsw);
  mergedSettings.autoreact = Boolean(mergedSettings.autoreact);
  mergedSettings.autolevelup = Boolean(mergedSettings.autolevelup ?? true);
  mergedSettings.isAiEnabled = Boolean(mergedSettings.isAiEnabled);
  mergedSettings.aiGroupAutoReply = Boolean(mergedSettings.aiGroupAutoReply);
  mergedSettings.aiSystemPrompt = String(mergedSettings.aiSystemPrompt || defaultSettings.aiSystemPrompt).slice(0, 2000);
  mergedSettings.webhookUrl = String(mergedSettings.webhookUrl || '').trim().slice(0, 300);
  mergedSettings.webhookSecret = String(mergedSettings.webhookSecret || '').trim().slice(0, 120);
  mergedSettings.groupConfigs = expandAllGroupConfigsMap(mergedSettings.groupConfigs);
  mergedSettings.customMessages = {
    ...defaultCustomMessages,
    ...(mergedSettings.customMessages && typeof mergedSettings.customMessages === 'object' ? mergedSettings.customMessages : {})
  };
  mergedSettings.prefixConfig = {
    ...defaultPrefixConfig,
    ...(mergedSettings.prefixConfig && typeof mergedSettings.prefixConfig === 'object' ? mergedSettings.prefixConfig : {})
  };
  mergedSettings.menuConfig = {
    ...defaultMenuConfig,
    ...(mergedSettings.menuConfig && typeof mergedSettings.menuConfig === 'object' ? mergedSettings.menuConfig : {})
  };
  mergedSettings.limitConfig = {
    ...defaultLimitConfig,
    ...(mergedSettings.limitConfig && typeof mergedSettings.limitConfig === 'object' ? mergedSettings.limitConfig : {})
  };

  const rawPrivateSettings = existingUserRecord.privateSettings && typeof existingUserRecord.privateSettings === 'object'
    ? existingUserRecord.privateSettings
    : {};
  const mergedPrivateSettings = {
    ...defaultPrivateSettings,
    ...legacyPrivateConfig,
    ...rawPrivateSettings
  };
  mergedPrivateSettings.prefix = String(mergedPrivateSettings.prefix || '#').trim().slice(0, 5) || '#';
  mergedPrivateSettings.bannedGroups = Array.isArray(mergedPrivateSettings.bannedGroups)
    ? Array.from(new Set(mergedPrivateSettings.bannedGroups.filter((jid) => String(jid || '').endsWith('@g.us'))))
    : [];
  mergedPrivateSettings.aiExcept = Array.isArray(mergedPrivateSettings.aiExcept)
    ? mergedPrivateSettings.aiExcept
    : [];

  const mergedSubscription = {
    ...defaultSubscription,
    ...(existingUserRecord.subscription || {})
  };

  const mergedApiKeyStats = {
    ...defaultApiKeyStats,
    ...(existingUserRecord.apiKeyStats || {})
  };

  const rawSetupMeta = existingUserRecord.setupMeta && typeof existingUserRecord.setupMeta === 'object'
    ? existingUserRecord.setupMeta
    : {};
  const mergedSetupMeta = {
    ...defaultSetupMeta,
    ...rawSetupMeta,
    completed: Boolean(rawSetupMeta.completed || existingUserRecord.setupCompleted),
    ownerName: String(rawSetupMeta.ownerName || mergedPrivateSettings.aiOwnerName || '').trim().slice(0, 60),
    ownerNumber: String(rawSetupMeta.ownerNumber || mergedSettings.owners[0] || '').replace(/\D/g, '').slice(0, 18),
    botNumber: String(rawSetupMeta.botNumber || existingUserRecord.phoneNumber || '').replace(/\D/g, '').slice(0, 18),
    connectMethod: rawSetupMeta.connectMethod === 'qr' ? 'qr' : 'pairing',
    updatedAt: Number(rawSetupMeta.updatedAt || 0)
  };

  const normalizedRecord = {
    ...defaultUserRecord,
    ...existingUserRecord,
    botType: resolvedBotType,
    hasEverConnected: Boolean(existingUserRecord.hasEverConnected),
    apiKey: existingUserRecord.apiKey || null,
    apiKeyStats: mergedApiKeyStats,
    uniqueUsers: Array.isArray(existingUserRecord.uniqueUsers) ? existingUserRecord.uniqueUsers : [],
    trafficHistory: existingUserRecord.trafficHistory && typeof existingUserRecord.trafficHistory === 'object'
      ? existingUserRecord.trafficHistory
      : {},
    scheduledMessages: Array.isArray(existingUserRecord.scheduledMessages)
      ? existingUserRecord.scheduledMessages
      : [],
    webhookLogs: Array.isArray(existingUserRecord.webhookLogs)
      ? existingUserRecord.webhookLogs.slice(0, 15)
      : [],
    subscription: mergedSubscription,
    setupMeta: mergedSetupMeta,
    settings: mergedSettings,
    privateSettings: mergedPrivateSettings
  };

  if (migratedFromLegacyMaster) {
    writeBotDatabaseAtomic(googleUserId, normalizedRecord, { immediate: false });
  }

  return normalizedRecord;
}

// menyimpan perubahan data akun ke file tenant terpisah sambil mempertahankan waUsers, waGroups, dan waChats terbaru
export function writeBotDatabaseAtomic(googleUserId, updatedUserDatabase, options = {}) {
  const currentRecord = readRawTenantRecord(googleUserId) || {};
  const {
    waUsers: _skipUsers,
    waGroups: _skipGroups,
    waChats: _skipChats,
    ...safeUpdatedFields
  } = updatedUserDatabase && typeof updatedUserDatabase === 'object' ? updatedUserDatabase : {};

  const incomingSettings = safeUpdatedFields.settings && typeof safeUpdatedFields.settings === 'object'
    ? {
        ...safeUpdatedFields.settings,
        groupConfigs: compactAllGroupConfigsMap(safeUpdatedFields.settings.groupConfigs)
      }
    : currentRecord.settings;

  const mergedRecord = {
    ...currentRecord,
    ...safeUpdatedFields,
    settings: incomingSettings,
    googleUserId
  };

  writeRawTenantRecordAtomic(googleUserId, mergedRecord, options);

  const masterDatabase = readMasterDatabaseFile();
  const nextPointer = buildCompactMasterUserPointer(googleUserId, mergedRecord);
  if (hasMasterPointerChanged(masterDatabase.users[googleUserId], nextPointer)) {
    masterDatabase.users[googleUserId] = nextPointer;
    writeMasterDatabaseFileAtomic(masterDatabase, options);
  }
}

// mencatat trafik pesan harian dan menyimpan 14 hari terakhir
export function incrementDailyTrafficRecord(userDatabase, direction = 'in') {
  const todayKey = getJakartaDateKey(new Date());
  const history = userDatabase.trafficHistory && typeof userDatabase.trafficHistory === 'object'
    ? { ...userDatabase.trafficHistory }
    : {};

  if (!history[todayKey]) {
    history[todayKey] = { in: 0, out: 0 };
  }

  if (direction === 'out') {
    history[todayKey].out += 1;
  } else {
    history[todayKey].in += 1;
  }

  const sortedKeys = Object.keys(history).sort();
  while (sortedKeys.length > 14) {
    const oldestKey = sortedKeys.shift();
    delete history[oldestKey];
  }

  userDatabase.trafficHistory = history;
  return userDatabase;
}

// membangun deret data grafik trafik 7 hari terakhir
export function buildLast7DaysTrafficSeries(trafficHistory = {}) {
  const result = [];
  const now = new Date();

  for (let offset = 6; offset >= 0; offset -= 1) {
    const targetDate = new Date(now.getTime() - offset * 24 * 60 * 60 * 1000);
    const dateKey = getJakartaDateKey(targetDate);
    const dayLabel = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short'
    }).format(targetDate);

    const record = trafficHistory?.[dateKey] || { in: 0, out: 0 };
    result.push({
      date: dateKey,
      label: dayLabel,
      in: Number(record.in || 0),
      out: Number(record.out || 0)
    });
  }

  return result;
}

// meresolusi path folder sesi baileys di dalam volume
export function getUserSessionFolderPath(googleUserId, explicitSessionName = null) {
  const userDatabase = readBotDatabase(googleUserId);
  const resolvedSessionName = explicitSessionName || userDatabase.sessionName || `qr_${googleUserId}`;
  const safeFolderName = String(resolvedSessionName).replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(SESSIONS_ROOT_FOLDER_PATH, safeFolderName);
}

// menghitung statistik trafik global lintas seluruh tenant akun
export function getGlobalPlatformStatistics(activeBotSessions) {
  const masterDatabase = readMasterDatabaseFile();
  let globalMessagesReceived = 0;
  let globalMessagesSent = 0;
  let totalActiveBots = 0;

  for (const [, sessionInfo] of activeBotSessions.entries()) {
    if (sessionInfo.status === 'CONNECTED') {
      totalActiveBots += 1;
    }
  }

  for (const userIdKey of listAllKnownBotUserIds(masterDatabase)) {
    const userStats = readBotDatabase(userIdKey);
    globalMessagesReceived += Number(userStats?.totalMessagesReceived || 0);
    globalMessagesSent += Number(userStats?.totalMessagesSent || 0);
  }

  return {
    totalActiveBots,
    globalMessagesReceived,
    globalMessagesSent
  };
}

// menghitung total ukuran direktori volume secara rekursif dalam byte
export function calculateDirectorySizeBytes(targetDirPath) {
  if (!fs.existsSync(targetDirPath)) return 0;

  let totalBytes = 0;
  try {
    const entries = fs.readdirSync(targetDirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(targetDirPath, entry.name);
      try {
        if (entry.isDirectory()) {
          totalBytes += calculateDirectorySizeBytes(fullPath);
        } else if (entry.isFile()) {
          totalBytes += fs.statSync(fullPath).size;
        }
      } catch {
        // lewati file sementara yang sudah terhapus
      }
    }
  } catch {
    return 0;
  }

  return totalBytes;
}

// menyusun snapshot monitor global seluruh user, sesi aktif, dan status kapasitas slot bot untuk developer
export function getAllUsersGlobalMonitorSnapshot(activeBotSessions) {
  const masterDb = readMasterDatabaseFile();
  const nowMs = Date.now();

  const localAccountByUserId = new Map();
  for (const acc of Object.values(masterDb.authAccounts || {})) {
    if (acc?.userId) {
      localAccountByUserId.set(acc.userId, acc);
    }
  }

  const allUserIds = new Set([
    ...listAllKnownBotUserIds(masterDb),
    ...Array.from(activeBotSessions ? activeBotSessions.keys() : [])
  ]);

  const rows = [];
  let onlineCount = 0;
  let connectingCount = 0;
  let offlineCount = 0;
  let totalSessionsBytes = 0;

  for (const userId of allUserIds) {
    const userDb = readBotDatabase(userId);
    const liveSession = activeBotSessions ? activeBotSessions.get(userId) : null;
    const localAccount = localAccountByUserId.get(userId) || null;

    let connectionStatus = 'OFFLINE';
    if (liveSession?.status === 'CONNECTED') {
      connectionStatus = 'ONLINE';
      onlineCount += 1;
    } else if (liveSession?.status === 'CONNECTING') {
      connectionStatus = 'CONNECTING';
      connectingCount += 1;
    } else {
      offlineCount += 1;
    }

    const sessionFolder = userDb.sessionName
      ? getUserSessionFolderPath(userId, userDb.sessionName)
      : getUserSessionFolderPath(userId, `qr_${userId}`);
    const sessionSizeBytes = fs.existsSync(sessionFolder) ? calculateDirectorySizeBytes(sessionFolder) : 0;
    totalSessionsBytes += sessionSizeBytes;

    const expiresAt = Number(userDb.subscription?.expiresAt || 0);
    const remainingMs = expiresAt > 0 ? Math.max(0, expiresAt - nowMs) : 0;
    const remainingDays = expiresAt > 0 ? Math.ceil(remainingMs / (24 * 60 * 60 * 1000)) : 0;
    const isExpired = !isPlatformAdminById(userId) && expiresAt > 0 && nowMs > expiresAt;

    rows.push({
      googleUserId: userId,
      accountType: userId.startsWith('local_') ? 'LOCAL' : 'GOOGLE',
      email: localAccount?.email || null,
      displayName: liveSession?.profile?.name || localAccount?.fullName || userDb.settings?.botName || userId,
      phoneNumber: liveSession?.profile?.number || userDb.phoneNumber || null,
      ownerNumbers: Array.isArray(userDb.settings?.owners) ? userDb.settings.owners : [],
      sessionName: userDb.sessionName || null,
      status: connectionStatus,
      sessionSizeBytes,
      sessionSizeLabel: formatBytesReadable(sessionSizeBytes),
      subscription: {
        plan: userDb.subscription?.plan || 'Free',
        expiresAt,
        remainingMs,
        remainingDays,
        isExpired,
        notifiedH3: Boolean(userDb.subscription?.notifiedH3),
        notifiedH1: Boolean(userDb.subscription?.notifiedH1)
      },
      totalMessagesReceived: Number(userDb.totalMessagesReceived || 0),
      totalMessagesSent: Number(userDb.totalMessagesSent || 0),
      uniqueUsersCount: Array.isArray(userDb.uniqueUsers) ? userDb.uniqueUsers.length : 0,
      isAiEnabled: Boolean(userDb.settings?.isAiEnabled),
      hasApiKey: Boolean(userDb.apiKey),
      apiKeyCalls: Number(userDb.apiKeyStats?.totalCalls || 0)
    });
  }

  const statusPriority = { ONLINE: 0, CONNECTING: 1, OFFLINE: 2 };
  rows.sort((a, b) => {
    const diff = (statusPriority[a.status] ?? 3) - (statusPriority[b.status] ?? 3);
    if (diff !== 0) return diff;
    return Number(b.totalMessagesReceived || 0) - Number(a.totalMessagesReceived || 0);
  });

  return {
    summary: {
      totalUsers: rows.length,
      onlineCount,
      connectingCount,
      offlineCount,
      totalSessionsBytes,
      totalSessionsSizeLabel: formatBytesReadable(totalSessionsBytes),
      botSlots: getBotSlotCapacityStatus(activeBotSessions),
      timestamp: nowMs
    },
    sessions: rows
  };
}

// mengambil seluruh daftar saran fitur atau filter khusus milik satu user
export function listFeatureSuggestions(filterUserId = '') {
  const masterDb = readMasterDatabaseFile();
  const list = Array.isArray(masterDb.featureSuggestions) ? masterDb.featureSuggestions : [];
  const cleanUid = String(filterUserId || '').trim();
  const filtered = cleanUid ? list.filter((item) => item?.userId === cleanUid) : list;
  return filtered.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

// menyimpan saran fitur atau kode plugin baru dari user ke database.json
export function createFeatureSuggestion({
  userId = '',
  userName = 'Member',
  botType = 'xu_bot',
  featureName = '',
  submissionMode = 'description',
  description = '',
  pluginCode = ''
} = {}) {
  const cleanUid = String(userId || '').trim();
  const cleanName = String(featureName || '').trim().slice(0, 80);
  const cleanMode = submissionMode === 'code' ? 'code' : 'description';
  const cleanDesc = String(description || '').trim().slice(0, 2000);
  const cleanCode = String(pluginCode || '').trim().slice(0, 8000);

  if (!cleanUid) throw new Error(GLOBAL_MESSAGES.errors.invalidUserId);
  if (!cleanName || cleanName.length < 2) throw new Error(GLOBAL_MESSAGES.errors.suggestionNameTooShort);
  if (cleanMode === 'code' && !cleanCode) throw new Error(GLOBAL_MESSAGES.errors.suggestionCodeRequired);
  if (cleanMode === 'description' && !cleanDesc) throw new Error(GLOBAL_MESSAGES.errors.suggestionDescRequired);

  const masterDb = readMasterDatabaseFile();
  const currentList = Array.isArray(masterDb.featureSuggestions) ? masterDb.featureSuggestions : [];
  const entry = {
    id: `sug_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    userId: cleanUid,
    userName: String(userName || 'Member').trim().slice(0, 48),
    botType: botType === 'private_bot' ? 'private_bot' : 'xu_bot',
    featureName: cleanName,
    submissionMode: cleanMode,
    description: cleanDesc,
    pluginCode: cleanCode,
    status: 'PENDING',
    reviewReason: '',
    reviewedBy: '',
    reviewedAt: 0,
    createdAt: Date.now()
  };

  masterDb.featureSuggestions = [entry, ...currentList].slice(0, 200);
  writeMasterDatabaseFileAtomic(masterDb);
  return entry;
}

// memproses keputusan acc atau tolak saran fitur beserta alasan dari developer
export function reviewFeatureSuggestion(suggestionId, { status = 'APPROVED', reason = '', reviewerName = 'Developer' } = {}) {
  const targetId = String(suggestionId || '').trim();
  const nextStatus = String(status || '').trim().toUpperCase() === 'REJECTED' ? 'REJECTED' : 'APPROVED';
  const cleanReason = String(reason || '').trim().slice(0, 500);

  if (!targetId) throw new Error(GLOBAL_MESSAGES.errors.invalidSuggestionId);
  if (nextStatus === 'REJECTED' && !cleanReason) {
    throw new Error(GLOBAL_MESSAGES.errors.suggestionRejectReasonRequired);
  }

  const masterDb = readMasterDatabaseFile();
  const list = Array.isArray(masterDb.featureSuggestions) ? masterDb.featureSuggestions : [];
  const idx = list.findIndex((item) => item?.id === targetId);
  if (idx === -1) throw new Error(GLOBAL_MESSAGES.errors.suggestionNotFound);

  const updatedItem = {
    ...list[idx],
    status: nextStatus,
    reviewReason: cleanReason || (nextStatus === 'APPROVED' ? GLOBAL_MESSAGES.success.suggestionApprovedDefaultReason : ''),
    reviewedBy: String(reviewerName || 'Developer').trim().slice(0, 48),
    reviewedAt: Date.now()
  };

  list[idx] = updatedItem;
  masterDb.featureSuggestions = list;
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return updatedItem;
}

// menyimpan data user private bot secara minimal ke bucket googleUserId aktif tanpa skema berat xu bot
export function upsertPrivateBotMinimalUserRecord(rawJid, pushName = '', coreModules = null) {
  let cleanJid = String(rawJid || '').trim();
  if (!cleanJid) return null;

  if (cleanJid.endsWith('@lid') && coreModules?.lid && typeof coreModules.lid.get === 'function') {
    const mappedPn = coreModules.lid.get(cleanJid);
    if (mappedPn && mappedPn.endsWith('@s.whatsapp.net')) {
      cleanJid = mappedPn;
    }
  }

  if (!/^\d+@s\.whatsapp\.net$/i.test(cleanJid)) return null;

  const fallbackName = cleanJid.split('@')[0].split(':')[0];
  const resolvedName = String(pushName || '').trim().slice(0, 80) || fallbackName;
  const activeTenantId = getCurrentTenantId();
  const targetUsersMap = activeTenantId ? getTenantBucket(activeTenantId)?.users : global.db?.users;
  if (!targetUsersMap) return null;

  const existing = targetUsersMap[cleanJid];
  if (!existing || typeof existing !== 'object') {
    targetUsersMap[cleanJid] = {
      id: cleanJid,
      name: resolvedName
    };
  } else {
    existing.id = cleanJid;
    if (resolvedName && resolvedName !== fallbackName) {
      existing.name = resolvedName;
    } else if (!existing.name) {
      existing.name = resolvedName;
    }
    targetUsersMap[cleanJid] = existing;
  }

  if (activeTenantId) {
    scheduleTenantRuntimeSave(activeTenantId);
  }

  return targetUsersMap[cleanJid];
}

// menyusun snapshot seluruh user whatsapp terdaftar lintas sesi xu bot dan private bot untuk panel developer
export function getAllWhatsappUsersCrossBotSnapshot(activeBotSessions = null) {
  const masterDb = readMasterDatabaseFile();
  const globalUsers = global.db?.users && typeof global.db.users === 'object' ? global.db.users : {};
  const masterUsers = masterDb.users && typeof masterDb.users === 'object' ? masterDb.users : {};
  const profilesMap = masterDb.userProfiles && typeof masterDb.userProfiles === 'object' ? masterDb.userProfiles : {};

  const localAccountByUserId = new Map();
  for (const acc of Object.values(masterDb.authAccounts || {})) {
    if (acc?.userId) localAccountByUserId.set(acc.userId, acc);
  }

  const ownerMetaById = new Map();
  const numberToOwnersMap = new Map();

  for (const [ownerId, ownerRecord] of Object.entries(masterUsers)) {
    if (/(@s\.whatsapp\.net|@lid)$/i.test(ownerId)) continue;
    if (!ownerRecord || typeof ownerRecord !== 'object') continue;

    const liveSession = activeBotSessions ? activeBotSessions.get(ownerId) : null;
    const botType = (liveSession?.botType || ownerRecord.botType) === 'private_bot' ? 'private_bot' : 'xu_bot';
    const profile = profilesMap[ownerId] || null;
    const localAcc = localAccountByUserId.get(ownerId) || null;
    const botName = botType === 'private_bot'
      ? (ownerRecord.privateSettings?.botName || 'Private Bot')
      : (ownerRecord.settings?.botName || CONFIG.platformName);

    const ownerInfo = {
      ownerId,
      ownerName: profile?.displayName || localAcc?.fullName || liveSession?.profile?.name || botName || ownerId,
      botName,
      botPhone: liveSession?.profile?.number || ownerRecord.phoneNumber || '',
      botType,
      defaultLimit: Number(ownerRecord.settings?.limitConfig?.defaultLimit ?? 25)
    };
    ownerMetaById.set(ownerId, ownerInfo);

    const uniqueNumbers = Array.isArray(ownerRecord.uniqueUsers) ? ownerRecord.uniqueUsers : [];
    for (const rawNum of uniqueNumbers) {
      const cleanNum = String(rawNum || '').split('@')[0].split(':')[0].replace(/\D/g, '');
      if (!cleanNum) continue;
      if (!numberToOwnersMap.has(cleanNum)) numberToOwnersMap.set(cleanNum, new Set());
      numberToOwnersMap.get(cleanNum).add(ownerId);
    }
  }

  const mergedWaEntries = new Map();

  const collectWaEntry = (jid, rawEntry) => {
    if (!/(@s\.whatsapp\.net|@lid)$/i.test(jid)) return;
    const cleanNum = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (!cleanNum) return;

    const prev = mergedWaEntries.get(cleanNum);
    const isLid = jid.endsWith('@lid');
    const resolvedEntry = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};

    if (!prev || (!isLid && prev.isLid)) {
      mergedWaEntries.set(cleanNum, {
        jid,
        number: cleanNum,
        isLid,
        entry: prev ? { ...prev.entry, ...resolvedEntry } : resolvedEntry,
        allJids: Array.from(new Set([...(prev?.allJids || []), jid]))
      });
    } else {
      prev.entry = { ...resolvedEntry, ...prev.entry };
      prev.allJids = Array.from(new Set([...prev.allJids, jid]));
    }
  };

  for (const [jid, entry] of Object.entries(masterUsers)) {
    collectWaEntry(jid, entry);
  }
  for (const [jid, entry] of Object.entries(globalUsers)) {
    collectWaEntry(jid, entry);
  }

  for (const cleanNum of numberToOwnersMap.keys()) {
    if (!mergedWaEntries.has(cleanNum)) {
      const inferredLid = cleanNum.length >= 14 && !cleanNum.startsWith('62');
      const inferredJid = inferredLid ? `${cleanNum}@lid` : `${cleanNum}@s.whatsapp.net`;
      mergedWaEntries.set(cleanNum, {
        jid: inferredJid,
        number: cleanNum,
        isLid: inferredLid,
        entry: { id: inferredJid, name: cleanNum },
        allJids: [inferredJid]
      });
    }
  }

  const usersList = [];
  let xuBotUsersCount = 0;
  let privateBotUsersCount = 0;
  let bloatedPrivateUsersCount = 0;
  const activeOwnersSet = new Set();

  for (const [cleanNum, item] of mergedWaEntries.entries()) {
    const dbEntry = item.entry || {};
    const statusPerBot = dbEntry.status_per_bot && typeof dbEntry.status_per_bot === 'object'
      ? dbEntry.status_per_bot
      : {};

    const linkedOwnerIds = new Set([
      ...(numberToOwnersMap.get(cleanNum) || []),
      ...Object.keys(statusPerBot)
    ]);

    const sources = [];
    const botTypesSet = new Set();

    for (const ownerId of linkedOwnerIds) {
      const meta = ownerMetaById.get(ownerId) || {
        ownerId,
        ownerName: ownerId,
        botName: 'Bot',
        botPhone: '',
        botType: statusPerBot[ownerId] ? 'xu_bot' : 'private_bot',
        defaultLimit: 25
      };

      const scoped = statusPerBot[ownerId] || null;
      const effectiveBotType = scoped ? 'xu_bot' : meta.botType;
      botTypesSet.add(effectiveBotType);
      activeOwnersSet.add(ownerId);

      sources.push({
        ownerId: meta.ownerId,
        ownerName: meta.ownerName,
        botName: meta.botName,
        botPhone: meta.botPhone,
        botType: effectiveBotType,
        limit: scoped ? Number(scoped.limit ?? meta.defaultLimit) : Number(dbEntry.limit ?? meta.defaultLimit),
        premium: scoped ? Boolean(scoped.premium) : Boolean(dbEntry.premium),
        banned: scoped ? Boolean(scoped.banned) : Boolean(dbEntry.banned)
      });
    }

    if (sources.length === 0) {
      sources.push({
        ownerId: 'global',
        ownerName: 'Global / Legacy',
        botName: 'Database Global',
        botPhone: '',
        botType: Object.keys(dbEntry).length <= 2 ? 'private_bot' : 'xu_bot',
        limit: Number(dbEntry.limit ?? 25),
        premium: Boolean(dbEntry.premium),
        banned: Boolean(dbEntry.banned)
      });
      botTypesSet.add(sources[0].botType);
    }

    const botTypes = Array.from(botTypesSet);
    const hasXuBot = botTypes.includes('xu_bot');
    const hasPrivateBot = botTypes.includes('private_bot');
    const isPrivateOnly = hasPrivateBot && !hasXuBot;

    if (hasXuBot) xuBotUsersCount += 1;
    if (hasPrivateBot) privateBotUsersCount += 1;

    const rawPropKeys = Object.keys(dbEntry);
    const extraPrivateKeys = rawPropKeys.filter((k) => k !== 'id' && k !== 'name');
    const hasBloatedXuProps = isPrivateOnly && extraPrivateKeys.length > 0;
    if (hasBloatedXuProps) bloatedPrivateUsersCount += 1;

    usersList.push({
      jid: item.jid,
      allJids: item.allJids,
      number: cleanNum,
      name: String(dbEntry.name || cleanNum).trim().slice(0, 80),
      isLid: item.isLid,
      botTypes,
      isPrivateOnly,
      propertyCount: rawPropKeys.length,
      hasBloatedXuProps,
      sources
    });
  }

  usersList.sort((a, b) => {
    if (a.hasBloatedXuProps !== b.hasBloatedXuProps) return a.hasBloatedXuProps ? -1 : 1;
    if (b.sources.length !== a.sources.length) return b.sources.length - a.sources.length;
    return String(a.name).localeCompare(String(b.name));
  });

  return {
    summary: {
      totalWaUsers: usersList.length,
      xuBotUsersCount,
      privateBotUsersCount,
      bloatedPrivateUsersCount,
      totalBotOwners: activeOwnersSet.size,
      timestamp: Date.now()
    },
    users: usersList
  };
}

// memangkas properti berat bawaan xu bot pada seluruh user yang khusus berinteraksi dengan private bot
export function prunePrivateOnlyWhatsappUsers(activeBotSessions = null, coreModules = null) {
  const snapshot = getAllWhatsappUsersCrossBotSnapshot(activeBotSessions);
  const masterDb = readMasterDatabaseFile();
  global.db = global.db || {};
  global.db.users = global.db.users || {};

  let prunedCount = 0;
  let masterChanged = false;

  for (const userItem of snapshot.users) {
    if (!userItem.hasBloatedXuProps) continue;

    for (const jidKey of userItem.allJids) {
      const minimalRecord = {
        id: jidKey,
        name: userItem.name || userItem.number
      };

      if (global.db.users[jidKey]) {
        global.db.users[jidKey] = minimalRecord;
      }
      if (masterDb.users && masterDb.users[jidKey]) {
        masterDb.users[jidKey] = minimalRecord;
        masterChanged = true;
      }
    }
    prunedCount += 1;
  }

  if (coreModules?.multidb && typeof coreModules.multidb.save === 'function') {
    coreModules.multidb.save();
  }
  if (masterChanged) {
    writeMasterDatabaseFileAtomic(masterDb);
  }

  return { prunedCount };
}

// memperbarui limit, premium, atau banned user whatsapp pada sesi pemilik tertentu oleh developer
export function updateWhatsappUserScopedByDeveloper({
  jid = '',
  ownerId = '',
  limit,
  premium,
  banned
} = {}, coreModules = null) {
  const cleanJid = String(jid || '').trim();
  const cleanOwnerId = String(ownerId || '').trim();
  if (!/(@s\.whatsapp\.net|@lid)$/i.test(cleanJid) || !cleanOwnerId) {
    throw new Error('JID user atau Owner ID target tidak valid.');
  }

  global.db = global.db || {};
  global.db.users = global.db.users || {};

  const existing = global.db.users[cleanJid] || {
    id: cleanJid,
    name: cleanJid.split('@')[0]
  };
  if (!existing.status_per_bot || typeof existing.status_per_bot !== 'object') {
    existing.status_per_bot = {};
  }

  const prevScoped = existing.status_per_bot[cleanOwnerId] || {
    limit: Number(existing.limit ?? 25),
    premium: Boolean(existing.premium),
    banned: Boolean(existing.banned)
  };

  existing.status_per_bot[cleanOwnerId] = {
    limit: limit !== undefined && !Number.isNaN(Number(limit))
      ? Math.max(0, parseInt(limit, 10))
      : Number(prevScoped.limit ?? 25),
    premium: typeof premium === 'boolean' ? premium : Boolean(prevScoped.premium),
    banned: typeof banned === 'boolean' ? banned : Boolean(prevScoped.banned),
    updatedAt: Date.now()
  };

  global.db.users[cleanJid] = existing;
  if (coreModules?.multidb && typeof coreModules.multidb.save === 'function') {
    coreModules.multidb.save();
  }

  return existing.status_per_bot[cleanOwnerId];
}

// menghapus user whatsapp secara global dari database dan seluruh daftar uniqueUsers pemilik bot
export function deleteWhatsappUserGlobalByDeveloper(targetJid, coreModules = null) {
  const cleanJid = String(targetJid || '').trim();
  if (!/(@s\.whatsapp\.net|@lid)$/i.test(cleanJid)) {
    throw new Error('JID user target tidak valid.');
  }

  const cleanNum = cleanJid.split('@')[0].split(':')[0].replace(/\D/g, '');
  const candidateJids = Array.from(
    new Set([cleanJid, `${cleanNum}@s.whatsapp.net`, `${cleanNum}@lid`].filter(Boolean))
  );

  global.db = global.db || {};
  global.db.users = global.db.users || {};
  for (const jidKey of candidateJids) {
    if (global.db.users[jidKey]) delete global.db.users[jidKey];
  }

  const masterDb = readMasterDatabaseFile();
  let masterChanged = false;

  for (const jidKey of candidateJids) {
    if (masterDb.users && masterDb.users[jidKey]) {
      delete masterDb.users[jidKey];
      masterChanged = true;
    }
  }

  for (const [ownerId, ownerRecord] of Object.entries(masterDb.users || {})) {
    if (/(@s\.whatsapp\.net|@lid)$/i.test(ownerId)) continue;
    if (!Array.isArray(ownerRecord?.uniqueUsers)) continue;
    const filtered = ownerRecord.uniqueUsers.filter((num) => {
      const digits = String(num || '').split('@')[0].split(':')[0].replace(/\D/g, '');
      return digits !== cleanNum;
    });
    if (filtered.length !== ownerRecord.uniqueUsers.length) {
      ownerRecord.uniqueUsers = filtered;
      masterChanged = true;
    }
  }

  if (coreModules?.multidb && typeof coreModules.multidb.save === 'function') {
    coreModules.multidb.save();
  }
  if (masterChanged) {
    writeMasterDatabaseFileAtomic(masterDb);
  }

  return { deletedJid: cleanJid, number: cleanNum };
}

const MAX_PLATFORM_AUDIT_LOGS = 250;
const MAX_DATABASE_SNAPSHOTS = 5;
const DB_SNAPSHOTS_DIR = path.join(SESSIONS_VOLUME_ROOT, 'snapshots');

// mencatat riwayat aktivitas sensitif akun maupun developer ke master database
export function appendPlatformAuditLog({
  actorId = 'system',
  actorName = 'System',
  actorRole = 'SYSTEM',
  category = 'SYSTEM',
  action = 'UNKNOWN',
  target = '',
  detail = ''
} = {}) {
  const masterDb = readMasterDatabaseFile();
  const currentLogs = Array.isArray(masterDb.auditLogs) ? masterDb.auditLogs : [];

  const entry = {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    actorId: String(actorId || 'system').trim().slice(0, 80),
    actorName: String(actorName || 'System').trim().slice(0, 60),
    actorRole: String(actorRole || 'SYSTEM').trim().toUpperCase().slice(0, 20),
    category: String(category || 'SYSTEM').trim().toUpperCase().slice(0, 24),
    action: String(action || 'UNKNOWN').trim().slice(0, 64),
    target: String(target || '').trim().slice(0, 120),
    detail: String(detail || '').trim().slice(0, 320),
    timestamp: Date.now()
  };

  masterDb.auditLogs = [entry, ...currentLogs].slice(0, MAX_PLATFORM_AUDIT_LOGS);
  writeMasterDatabaseFileAtomic(masterDb);
  return entry;
}

// mengambil daftar audit log dengan dukungan filter kategori dan kata kunci pencarian
export function listPlatformAuditLogs({ category = 'ALL', query = '', limit = 100 } = {}) {
  const masterDb = readMasterDatabaseFile();
  const rawLogs = Array.isArray(masterDb.auditLogs) ? masterDb.auditLogs : [];
  const cleanCat = String(category || 'ALL').trim().toUpperCase();
  const cleanQuery = String(query || '').trim().toLowerCase();
  const safeLimit = Math.max(10, Math.min(MAX_PLATFORM_AUDIT_LOGS, Number(limit) || 100));

  return rawLogs
    .filter((item) => {
      if (!item || typeof item !== 'object') return false;
      if (cleanCat !== 'ALL' && String(item.category || '').toUpperCase() !== cleanCat) {
        return false;
      }
      if (!cleanQuery) return true;
      const hay = `${item.actorName} ${item.actorId} ${item.action} ${item.target} ${item.detail}`.toLowerCase();
      return hay.includes(cleanQuery);
    })
    .slice(0, safeLimit);
}

// mengosongkan daftar audit log lama dan mencatat penanda pembersihan oleh developer
export function clearPlatformAuditLogs({ actorId = 'developer', actorName = 'Developer' } = {}) {
  const masterDb = readMasterDatabaseFile();
  const resetEntry = {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    actorId: String(actorId || 'developer').trim().slice(0, 80),
    actorName: String(actorName || 'Developer').trim().slice(0, 60),
    actorRole: 'DEVELOPER',
    category: 'DEVELOPER',
    action: 'AUDIT_LOGS_CLEARED',
    target: 'auditLogs',
    detail: 'Riwayat audit log dibersihkan oleh developer.',
    timestamp: Date.now()
  };
  masterDb.auditLogs = [resetEntry];
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return masterDb.auditLogs;
}

// membaca ukuran berkas secara aman dalam satuan byte
function safeGetFileSizeBytes(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      return fs.statSync(filePath).size;
    }
  } catch {
    // abaikan jika berkas tidak dapat diakses
  }
  return 0;
}

// menyusun laporan kesehatan database master, tenant per akun, dan daftar snapshot
export function getDatabaseHealthAndSnapshots() {
  const masterDb = readMasterDatabaseFile();
  const cacheStatus = getMasterDatabaseCacheStatus();
  const tenantMetrics = getTenantStorageMetrics();
  const suryaDbPath = path.join(SESSIONS_VOLUME_ROOT, 'surya-db.json');
  const suryaDbBytes = safeGetFileSizeBytes(suryaDbPath);
  const totalCombinedBytes = Number(cacheStatus.fileSizeBytes || 0) + Number(tenantMetrics.totalBytes || 0) + suryaDbBytes;

  const accountIds = listAllKnownBotUserIds(masterDb);
  const waUsersKeys = Object.keys(global.db?.users || {}).filter((k) => /(@s\.whatsapp\.net|@lid)$/i.test(k));
  const groupsCount = Object.keys(global.db?.groups || {}).length;
  const auditLogsCount = Array.isArray(masterDb.auditLogs) ? masterDb.auditLogs.length : 0;

  const rawSnapshots = Array.isArray(masterDb.dbSnapshots) ? masterDb.dbSnapshots : [];
  const validSnapshots = rawSnapshots.filter((snap) => {
    if (!snap?.id) return false;
    const snapDir = path.join(DB_SNAPSHOTS_DIR, String(snap.id));
    return fs.existsSync(path.join(snapDir, 'database.json'));
  });

  if (validSnapshots.length !== rawSnapshots.length) {
    masterDb.dbSnapshots = validSnapshots;
    writeMasterDatabaseFileAtomic(masterDb);
  }

  return {
    health: {
      isLoadedInRam: cacheStatus.isLoadedInRam,
      isDirty: cacheStatus.isDirty || tenantMetrics.dirtyTenantsCount > 0,
      lastDiskWriteAt: cacheStatus.lastDiskWriteAt,
      databaseSizeBytes: cacheStatus.fileSizeBytes,
      databaseSizeLabel: cacheStatus.fileSizeLabel,
      tenantsCount: tenantMetrics.tenantsCountOnDisk,
      tenantsLoadedInRam: tenantMetrics.tenantsLoadedInRam,
      tenantsSizeBytes: tenantMetrics.totalBytes,
      tenantsSizeLabel: tenantMetrics.totalSizeLabel,
      suryaDbSizeBytes: suryaDbBytes,
      suryaDbSizeLabel: formatBytesReadable(suryaDbBytes),
      totalCombinedBytes,
      totalCombinedLabel: formatBytesReadable(totalCombinedBytes),
      totalAccounts: accountIds.length,
      totalWaUsersInMemory: waUsersKeys.length,
      totalGroupsInMemory: groupsCount,
      totalAuditLogs: auditLogsCount,
      maxBotUsers: getPlatformMaxBotUsers(),
      snapshotsCount: validSnapshots.length,
      maxSnapshots: MAX_DATABASE_SNAPSHOTS,
      timestamp: Date.now()
    },
    snapshots: validSnapshots
  };
}

// membuat snapshot baru untuk database.json dan surya-db.json serta menjaga batas maksimal 5 snapshot
export function createDatabaseSnapshot({ label = '', actorId = 'developer', actorName = 'Developer' } = {}) {
  const masterDb = readMasterDatabaseFile();
  flushMasterDatabaseToDiskSync();

  const nowMs = Date.now();
  const snapshotId = `snap_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;
  const snapDir = path.join(DB_SNAPSHOTS_DIR, snapshotId);
  fs.mkdirSync(snapDir, { recursive: true });

  const targetMasterPath = path.join(snapDir, 'database.json');
  if (fs.existsSync(MAIN_DATABASE_FILE_PATH)) {
    fs.copyFileSync(MAIN_DATABASE_FILE_PATH, targetMasterPath);
  } else {
    fs.writeFileSync(targetMasterPath, JSON.stringify(masterDb), 'utf-8');
  }

  const suryaDbPath = path.join(SESSIONS_VOLUME_ROOT, 'surya-db.json');
  const targetSuryaPath = path.join(snapDir, 'surya-db.json');
  let hasSuryaDb = false;
  if (fs.existsSync(suryaDbPath)) {
    fs.copyFileSync(suryaDbPath, targetSuryaPath);
    hasSuryaDb = true;
  }

  const databaseBytes = safeGetFileSizeBytes(targetMasterPath);
  const suryaDbBytes = hasSuryaDb ? safeGetFileSizeBytes(targetSuryaPath) : 0;
  const totalBytes = databaseBytes + suryaDbBytes;

  const cleanLabel = String(label || '').trim().slice(0, 80) || `Snapshot ${getJakartaDateKey(new Date(nowMs))}`;
  const snapshotMeta = {
    id: snapshotId,
    label: cleanLabel,
    actorId: String(actorId || 'developer').trim().slice(0, 80),
    actorName: String(actorName || 'Developer').trim().slice(0, 60),
    createdAt: nowMs,
    hasSuryaDb,
    databaseBytes,
    databaseSizeLabel: formatBytesReadable(databaseBytes),
    suryaDbBytes,
    suryaDbSizeLabel: formatBytesReadable(suryaDbBytes),
    totalBytes,
    totalSizeLabel: formatBytesReadable(totalBytes)
  };

  const existingSnapshots = Array.isArray(masterDb.dbSnapshots) ? [...masterDb.dbSnapshots] : [];
  const nextSnapshots = [snapshotMeta, ...existingSnapshots];

  while (nextSnapshots.length > MAX_DATABASE_SNAPSHOTS) {
    const removedSnap = nextSnapshots.pop();
    if (removedSnap?.id) {
      const oldDir = path.join(DB_SNAPSHOTS_DIR, String(removedSnap.id));
      try {
        if (fs.existsSync(oldDir)) fs.rmSync(oldDir, { recursive: true, force: true });
      } catch {
        // abaikan error penghapusan folder snapshot lama
      }
    }
  }

  masterDb.dbSnapshots = nextSnapshots;
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return snapshotMeta;
}

// memulihkan database.json dan surya-db.json ke titik snapshot terpilih beserta penyegaran cache ram
export async function rollbackDatabaseToSnapshot(snapshotId, coreModules = null, actorInfo = {}) {
  const cleanId = String(snapshotId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanId) {
    throw new Error('ID snapshot tidak valid.');
  }

  const snapDir = path.join(DB_SNAPSHOTS_DIR, cleanId);
  const snapMasterPath = path.join(snapDir, 'database.json');
  const snapSuryaPath = path.join(snapDir, 'surya-db.json');

  if (!fs.existsSync(snapMasterPath)) {
    throw new Error('Berkas snapshot database.json tidak ditemukan di volume.');
  }

  const currentMasterBefore = readMasterDatabaseFile();
  const preservedSnapshots = Array.isArray(currentMasterBefore.dbSnapshots) ? [...currentMasterBefore.dbSnapshots] : [];
  const preservedAuditLogs = Array.isArray(currentMasterBefore.auditLogs) ? [...currentMasterBefore.auditLogs] : [];
  const targetMeta = preservedSnapshots.find((s) => s.id === cleanId);

  const parsedSnapDb = JSON.parse(fs.readFileSync(snapMasterPath, 'utf-8'));
  if (!parsedSnapDb || typeof parsedSnapDb !== 'object') {
    throw new Error('Isi berkas snapshot database.json rusak.');
  }

  // pertahankan indeks snapshot dan audit log terbaru agar jejak rollback tetap tercatat
  parsedSnapDb.dbSnapshots = preservedSnapshots;
  parsedSnapDb.auditLogs = preservedAuditLogs;

  const tempMasterPath = `${MAIN_DATABASE_FILE_PATH}.rollback.${Date.now()}.tmp`;
  fs.writeFileSync(tempMasterPath, JSON.stringify(parsedSnapDb), 'utf-8');
  fs.renameSync(tempMasterPath, MAIN_DATABASE_FILE_PATH);
  invalidateMasterDatabaseCache();

  let restoredSuryaDb = false;
  if (fs.existsSync(snapSuryaPath)) {
    const suryaDbPath = path.join(SESSIONS_VOLUME_ROOT, 'surya-db.json');
    const tempSuryaPath = `${suryaDbPath}.rollback.${Date.now()}.tmp`;
    fs.copyFileSync(snapSuryaPath, tempSuryaPath);
    fs.renameSync(tempSuryaPath, suryaDbPath);
    restoredSuryaDb = true;

    if (coreModules?.multidb && typeof coreModules.multidb.initDatabase === 'function') {
      await coreModules.multidb.initDatabase();
    }
  }

  appendPlatformAuditLog({
    actorId: actorInfo.actorId || 'developer',
    actorName: actorInfo.actorName || 'Developer',
    actorRole: 'DEVELOPER',
    category: 'DATABASE',
    action: 'SNAPSHOT_ROLLBACK',
    target: cleanId,
    detail: `Rollback database ke "${targetMeta?.label || cleanId}"${restoredSuryaDb ? ' (+ surya-db.json)' : ''}.`
  });

  await flushDatabaseToVaultImmediate();
  return {
    rolledBackId: cleanId,
    label: targetMeta?.label || cleanId,
    restoredSuryaDb,
    ...getDatabaseHealthAndSnapshots()
  };
}

// menghapus satu snapshot dari volume dan daftar metadata database
export function deleteDatabaseSnapshotById(snapshotId) {
  const cleanId = String(snapshotId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanId) return false;

  const masterDb = readMasterDatabaseFile();
  const prevList = Array.isArray(masterDb.dbSnapshots) ? masterDb.dbSnapshots : [];
  const nextList = prevList.filter((item) => item?.id !== cleanId);

  const snapDir = path.join(DB_SNAPSHOTS_DIR, cleanId);
  try {
    if (fs.existsSync(snapDir)) fs.rmSync(snapDir, { recursive: true, force: true });
  } catch {
    // abaikan error hapus folder
  }

  if (nextList.length === prevList.length) return false;
  masterDb.dbSnapshots = nextList;
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return true;
}

// mengambil daftar id akun yang sedang diblokir dari xu core community
export function getCommunityBlockedUserIds() {
  const masterDb = readMasterDatabaseFile();
  const rawList = Array.isArray(masterDb.communityBlockedUsers) ? masterDb.communityBlockedUsers : [];
  return Array.from(
    new Set(
      rawList
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
}

// memeriksa apakah user tertentu sedang diblokir dari xu core community
export function isUserBlockedFromCommunity(googleUserId) {
  const cleanId = String(googleUserId || '').trim();
  if (!cleanId) return false;
  const masterDb = readMasterDatabaseFile();
  const profile = masterDb.userProfiles?.[cleanId];
  const isDevAccount =
    isPlatformAdminById(cleanId) ||
    Boolean(profile?.isAdmin) ||
    String(profile?.role || '').toUpperCase() === 'DEVELOPER';
  if (isDevAccount) return false;
  return getCommunityBlockedUserIds().includes(cleanId);
}

// mengatur status blokir atau buka blokir member pada xu core community secara atomik
export function setCommunityMemberBlockedStatus(targetUserId, isBlocked = true) {
  const cleanTargetId = String(targetUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanTargetId) {
    throw new Error(GLOBAL_MESSAGES.errors.invalidUserId);
  }

  const masterDb = readMasterDatabaseFile();
  const targetProfile = masterDb.userProfiles?.[cleanTargetId];
  const isTargetDev =
    isPlatformAdminById(cleanTargetId) ||
    Boolean(targetProfile?.isAdmin) ||
    String(targetProfile?.role || '').toUpperCase() === 'DEVELOPER';

  if (isTargetDev) {
    throw new Error(GLOBAL_MESSAGES.errors.communityCannotBlockSelfOrAdmin);
  }

  const currentSet = new Set(
    (Array.isArray(masterDb.communityBlockedUsers) ? masterDb.communityBlockedUsers : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean)
  );

  const nextBlockedState = Boolean(isBlocked);
  if (nextBlockedState) {
    currentSet.add(cleanTargetId);
  } else {
    currentSet.delete(cleanTargetId);
  }

  masterDb.communityBlockedUsers = Array.from(currentSet);
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });

  return {
    targetUserId: cleanTargetId,
    isBlocked: nextBlockedState,
    blockedUserIds: masterDb.communityBlockedUsers
  };
}
