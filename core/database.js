// Manajemen database.json persisten dengan atomic write dan 3-tier priority sync ke supabase vault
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
import {
  scheduleDatabaseVaultSync,
  syncDatabaseToVaultImmediate
} from './supabase-vault.js';

const ALLOWED_ANNOUNCEMENT_CATEGORIES = ['INFO', 'SUCCESS', 'WARN', 'DANGER'];
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const MAX_PUBLIC_CHAT_HISTORY = 120;
const MAX_STICKERS_PER_USER = 60;
const MAX_PINNED_MESSAGES = 10;
const MEDIA_DELETE_GRACE_PERIOD_MS = 12 * 60 * 60 * 1000;

// Format ukuran byte ke satuan mudah dibaca
export function formatBytesReadable(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Normalisasi kategori pengumuman ke format baku
function normalizeAnnouncementCategory(rawCategory) {
  const upper = String(rawCategory || 'INFO').trim().toUpperCase();
  return ALLOWED_ANNOUNCEMENT_CATEGORIES.includes(upper) ? upper : 'INFO';
}

// Konversi item pengumuman terbaru ke format tunggal kompatibilitas lama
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

// Buat hash kata sandi atau otp aman menggunakan scrypt dan random salt
function createScryptHashRecord(plainSecret) {
  const saltHex = crypto.randomBytes(16).toString('hex');
  const hashHex = crypto.scryptSync(String(plainSecret), saltHex, 64).toString('hex');
  return { saltHex, hashHex };
}

// Verifikasi kata sandi atau otp terhadap hash tersimpan dengan timing-safe comparison
function verifyScryptHashRecord(plainSecret, storedSaltHex, storedHashHex) {
  if (!storedSaltHex || !storedHashHex) return false;
  const computedBuffer = crypto.scryptSync(String(plainSecret), storedSaltHex, 64);
  const storedBuffer = Buffer.from(storedHashHex, 'hex');
  if (computedBuffer.length !== storedBuffer.length) return false;
  return crypto.timingSafeEqual(computedBuffer, storedBuffer);
}

// Format kunci tanggal YYYY-MM-DD zona waktu Asia/Jakarta
export function getJakartaDateKey(dateObj = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dateObj);
}

// Normalisasi daftar pengumuman agar kompatibel dengan format lama dan baru
function normalizeAnnouncementsList(parsedContent) {
  if (Array.isArray(parsedContent?.announcements)) {
    return parsedContent.announcements
      .filter((item) => item && String(item.text || '').trim())
      .map((item) => ({
        id: String(item.id || `ann_${item.createdAt || Date.now()}`),
        title: String(item.title || 'Pengumuman / Update API').trim().slice(0, 100),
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
      title: 'Pengumuman / Update API',
      category: normalizeAnnouncementCategory(parsedContent.announcement.level),
      text: legacyText,
      createdAt: Number(parsedContent.announcement.updatedAt || Date.now())
    }];
  }

  return [];
}

// membaca berkas master database.json secara aman beserta langganan web push
export function readMasterDatabaseFile() {
  const defaultMaster = {
    users: {},
    groups: {},
    setting: {},
    metadata: {},
    authAccounts: {},
    platformAdmins: [],
    vouchers: {},
    passwordOtps: {},
    pushSubscriptions: {},
    publicChatMessages: [],
    pinnedMessages: [],
    pendingMediaDeletions: [],
    userProfiles: {},
    directMessages: {},
    communityWelcomedIds: [],
    announcement: { text: '', level: 'info', updatedAt: 0 },
    announcements: []
  };

  if (!fs.existsSync(MAIN_DATABASE_FILE_PATH)) {
    return defaultMaster;
  }

  try {
    const parsedContent = JSON.parse(fs.readFileSync(MAIN_DATABASE_FILE_PATH, 'utf-8'));
    if (!parsedContent || typeof parsedContent.users !== 'object') {
      return defaultMaster;
    }
    const normalizedAnnouncements = normalizeAnnouncementsList(parsedContent);
    return {
      ...defaultMaster,
      ...parsedContent,
      users: parsedContent.users && typeof parsedContent.users === 'object' ? parsedContent.users : {},
      groups: parsedContent.groups && typeof parsedContent.groups === 'object' ? parsedContent.groups : {},
      setting: parsedContent.setting && typeof parsedContent.setting === 'object' ? parsedContent.setting : {},
      metadata: parsedContent.metadata && typeof parsedContent.metadata === 'object' ? parsedContent.metadata : {},
      authAccounts: parsedContent.authAccounts && typeof parsedContent.authAccounts === 'object'
        ? parsedContent.authAccounts
        : {},
      platformAdmins: Array.isArray(parsedContent.platformAdmins) ? parsedContent.platformAdmins : [],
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
      announcement: parsedContent.announcement && typeof parsedContent.announcement === 'object'
        ? parsedContent.announcement
        : defaultMaster.announcement,
      announcements: normalizedAnnouncements,
      directMessages: parsedContent.directMessages && typeof parsedContent.directMessages === 'object'
        ? parsedContent.directMessages
        : {}
    };
  } catch {
    return defaultMaster;
  }
}

// Tulis master database.json secara atomic lalu picu tier 1 immediate atau tier 2 debounced sync
export function writeMasterDatabaseFileAtomic(masterDatabaseObject, { immediate = false } = {}) {
  fs.mkdirSync(SESSIONS_VOLUME_ROOT, { recursive: true });
  const tempFilePath = `${MAIN_DATABASE_FILE_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempFilePath, JSON.stringify(masterDatabaseObject), 'utf-8');
  fs.renameSync(tempFilePath, MAIN_DATABASE_FILE_PATH);

  if (immediate) {
    syncDatabaseToVaultImmediate().catch(() => {});
  } else {
    scheduleDatabaseVaultSync();
  }
}

// Paksa sinkronisasi instan database.json ke supabase vault dengan await untuk transaksi kritis
export async function flushDatabaseToVaultImmediate() {
  return syncDatabaseToVaultImmediate();
}

// Manajemen ruang public live chat dan komunitas xu core
export function getPublicChatMessages() {
  const masterDb = readMasterDatabaseFile();
  return Array.isArray(masterDb.publicChatMessages)
    ? masterDb.publicChatMessages.slice(-MAX_PUBLIC_CHAT_HISTORY)
    : [];
}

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

export function clearPublicChatMessages() {
  const masterDb = readMasterDatabaseFile();
  masterDb.publicChatMessages = [];
  writeMasterDatabaseFileAtomic(masterDb);
  return [];
}

// Sinkronisasi dan manajemen profil akun user untuk settings profile dan komunitas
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

// Perbarui profil akun dan antrekan foto avatar lama bila diganti
export function updateUserProfileAtomic(userId, { displayName, handle, avatarUrl } = {}) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) {
    throw new Error('User ID tidak valid.');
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
      throw new Error('Nama akun maksimal 20 karakter.');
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

  // Sinkronkan juga nama terbaru ke akun lokal jika terdaftar di authAccounts
  if (nextProfile.email && masterDb.authAccounts?.[nextProfile.email]) {
    masterDb.authAccounts[nextProfile.email] = {
      ...masterDb.authAccounts[nextProfile.email],
      fullName: nextProfile.displayName,
      givenName: nextProfile.displayName
    };
  }

  if (previousAvatarUrl && previousAvatarUrl !== nextProfile.avatarUrl) {
    enqueuePendingMediaDeletion([previousAvatarUrl], MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  }

  writeMasterDatabaseFileAtomic(masterDb);
  return nextProfile;
}

// Hapus seluruh data akun user permanen dengan tier 1 immediate sync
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

  enqueuePendingMediaDeletion(candidateUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  writeMasterDatabaseFileAtomic(masterDb, { immediate: true });
  return true;
}

// Manajemen koleksi url stiker hibrida per user
export function getUserStickerUrls(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return [];
  const masterDb = readMasterDatabaseFile();
  const stickers = masterDb.userProfiles?.[cleanUserId]?.stickers;
  return Array.isArray(stickers) ? stickers : [];
}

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

// Hapus stiker dari koleksi favorit user berdasarkan url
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

// Susun daftar anggota komunitas lengkap dengan status online dan peran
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

// Buat kartu ucapan selamat datang otomatis saat anggota pertama kali mengunjungi komunitas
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
    text: `Halo ${targetName}, selamat bergabung di Xu Core Community! Sekarang kita ${totalMembers} anggota.`,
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
        text: String(replyTo.text || '[Pesan]').trim().slice(0, 140) || '[Pesan]'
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
        text: String(replyTo.text || '[Pesan]').trim().slice(0, 140) || '[Pesan]'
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

// Toggle emoji reaction pada pesan komunitas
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

// Periksa apakah url merupakan aset milik supabase storage atau volume lokal xu core
function isManagedStorageMediaUrl(rawUrl) {
  const cleanUrl = String(rawUrl || '').trim();
  if (!cleanUrl) return false;
  return cleanUrl.startsWith('/api/uploads/') || cleanUrl.includes('/storage/v1/object/public/');
}

// Pindai seluruh struktur database.json secara rekursif untuk mengumpulkan semua url aktif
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

// Saring url media milik storage yang benar-benar nol referensi di seluruh database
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

// Masukkan url yatim ke antrean hapus tertunda untuk mencegah race condition cache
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

// Verifikasi ulang seluruh database sebelum mengeluarkan url jatuh tempo untuk dihapus di supabase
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

// Hapus pesan live chat berbasis peran dan antrekan media yatim termasuk kutipan balasan
export function deleteCommunityMessageAuthorized(messageId, actorUserId, isAdmin = false) {
  const targetId = String(messageId || '').trim();
  const cleanActorId = String(actorUserId || '').trim();
  if (!targetId || !cleanActorId) {
    return { isSuccess: false, errorMessage: 'ID pesan tidak valid.' };
  }

  const masterDb = readMasterDatabaseFile();
  const messagesList = Array.isArray(masterDb.publicChatMessages) ? masterDb.publicChatMessages : [];
  const targetMsg = messagesList.find((msg) => msg?.id === targetId);

  if (!targetMsg) {
    return { isSuccess: false, errorMessage: 'Pesan tidak ditemukan atau sudah dihapus.' };
  }

  const isOwnerOfMessage = targetMsg.userId === cleanActorId;
  if (!isAdmin && !isOwnerOfMessage) {
    return { isSuccess: false, errorMessage: 'Akses ditolak: Anda hanya dapat menghapus pesan Anda sendiri.' };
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

// Bersihkan otomatis sematan yang pesan aslinya sudah dihapus atau hilang dari riwayat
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

// Baca daftar chat beranda yang disematkan oleh akun user
export function getUserPinnedHomeChats(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return [];
  const masterDb = readMasterDatabaseFile();
  const pinnedList = masterDb.userProfiles?.[cleanUserId]?.pinnedHomeChats;
  return Array.isArray(pinnedList) ? pinnedList : [];
}

// Sematkan atau lepas sematan chat di beranda milik akun user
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

// Baca dan simpan daftar chat bot wa yang disembunyikan dari beranda user
export function getUserHiddenWaChats(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return {};
  const masterDb = readMasterDatabaseFile();
  const hiddenMap = masterDb.userProfiles?.[cleanUserId]?.hiddenWaChats;
  return hiddenMap && typeof hiddenMap === 'object' ? hiddenMap : {};
}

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

// Hapus percakapan dm dari beranda akun sendiri tanpa merusak riwayat lawan bicara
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

// Ambil daftar pesan disematkan valid dan otomatis lepas pin yang pesannya sudah hilang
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

// Simpan pesan disematkan ke pinnedMessages lengkap dengan metadata thumbnail media
export function addPinnedCommunityMessage({
  messageId = '',
  text = '',
  pinnedBy = 'Admin',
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
    pinnedBy: String(pinnedBy || 'Admin').trim().slice(0, 48),
    pinnedAt: Date.now()
  };

  masterDb.pinnedMessages = [newPinEntry, ...filteredPins].slice(0, MAX_PINNED_MESSAGES);
  delete masterDb.pinnedCommunityMessages;
  writeMasterDatabaseFileAtomic(masterDb);
  return masterDb.pinnedMessages;
}

// Lepas sematan pesan dan antrekan media terkait jika pesan aslinya sudah tidak ada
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

// Bentuk kunci unik ruang dm antara dua akun xu core
export function buildDmRoomKey(userIdA, userIdB) {
  const sortedIds = [String(userIdA || '').trim(), String(userIdB || '').trim()].filter(Boolean).sort();
  if (sortedIds.length !== 2 || sortedIds[0] === sortedIds[1]) return '';
  return `dm_${sortedIds[0]}__${sortedIds[1]}`;
}

// Ambil daftar percakapan dm aktif milik satu akun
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
        ? (lastMsg.text || (lastMsg.type === 'sticker' ? '[Stiker]' : `[${String(lastMsg.type || 'Media').toUpperCase()}]`))
        : '',
      lastSenderName: lastMsg?.name || '',
      lastTimestamp: Number(lastMsg?.timestamp || roomData.updatedAt || 0),
      unreadCount
    });
  }

  return rooms.sort((a, b) => Number(b.lastTimestamp || 0) - Number(a.lastTimestamp || 0));
}

// Ambil riwayat pesan dm antara dua akun dengan menghormati batas hapus milik viewer
export function getDmRoomMessages(userIdA, userIdB) {
  const roomKey = buildDmRoomKey(userIdA, userIdB);
  if (!roomKey) return [];
  const masterDb = readMasterDatabaseFile();
  const roomData = masterDb.directMessages?.[roomKey];
  const clearedAtMs = Number(roomData?.clearedAtBy?.[String(userIdA || '').trim()] || 0);
  const messages = Array.isArray(roomData?.messages) ? roomData.messages : [];
  return messages.filter((msg) => Number(msg?.timestamp || 0) > clearedAtMs).slice(-80);
}

// Tandai ruang dm sebagai sudah dibaca oleh user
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

// Hapus pesan dm jika pemilik pesan atau admin lalu antrekan media yatim secara atomic
export function deleteDmMessageAuthorized(userIdA, userIdB, messageId, actorUserId, isAdmin = false) {
  const roomKey = buildDmRoomKey(userIdA, userIdB);
  const targetId = String(messageId || '').trim();
  if (!roomKey || !targetId) {
    return { isSuccess: false, errorMessage: 'ID pesan DM tidak valid.' };
  }

  const masterDb = readMasterDatabaseFile();
  const existingRoom = masterDb.directMessages?.[roomKey];
  if (!existingRoom || !Array.isArray(existingRoom.messages)) {
    return { isSuccess: false, errorMessage: 'Pesan tidak ditemukan.' };
  }

  const targetMsg = existingRoom.messages.find((msg) => msg?.id === targetId);
  if (!targetMsg) {
    return { isSuccess: false, errorMessage: 'Pesan tidak ditemukan.' };
  }

  if (!isAdmin && targetMsg.userId !== String(actorUserId || '').trim()) {
    return { isSuccess: false, errorMessage: 'Anda hanya dapat menghapus pesan Anda sendiri.' };
  }

  const candidateUrls = extractMessageMediaUrls(targetMsg);

  existingRoom.messages = existingRoom.messages.filter((msg) => msg?.id !== targetId);
  masterDb.directMessages[roomKey] = existingRoom;

  enqueuePendingMediaDeletion(candidateUrls, MEDIA_DELETE_GRACE_PERIOD_MS, masterDb);
  writeMasterDatabaseFileAtomic(masterDb);
  return { isSuccess: true, roomKey, deletedId: targetId };
}

// Ambil halaman riwayat pesan komunitas dengan cursor pagination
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

// Ambil halaman riwayat pesan dm dengan cursor pagination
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

// Baca penanda waktu bersihkan chat komunitas milik akun user tertentu
export function getUserCommunityClearedAt(userId) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) return 0;
  const masterDb = readMasterDatabaseFile();
  return Number(masterDb.userProfiles?.[cleanUserId]?.communityClearedAt || 0);
}

// Simpan penanda waktu bersihkan chat komunitas khusus akun user tersebut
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

// Hapus seluruh riwayat pesan dan sematan forum global lalu antrekan seluruh media yatim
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

// Cari akun login lokal berdasarkan alamat email
export function findAuthAccountByEmail(rawEmail) {
  const normalizedEmail = String(rawEmail || '').trim().toLowerCase();
  if (!normalizedEmail) return null;
  const masterDb = readMasterDatabaseFile();
  return masterDb.authAccounts?.[normalizedEmail] || null;
}

// Cari akun login lokal berdasarkan userId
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

// Simpan akun login lokal baru ke database.json dengan tier 1 immediate sync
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

// Ubah kata sandi akun lokal dengan tier 1 immediate sync
export function changeLocalAccountPassword({ userId = '', email = '', currentPassword = '', newPassword = '' } = {}) {
  const cleanCurrent = String(currentPassword || '');
  const cleanNew = String(newPassword || '');

  if (!cleanCurrent || cleanNew.length < 6) {
    throw new Error('Kata sandi lama wajib diisi dan kata sandi baru minimal 6 karakter.');
  }

  const masterDb = readMasterDatabaseFile();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  let targetAccount = normalizedEmail ? masterDb.authAccounts?.[normalizedEmail] : null;

  if (!targetAccount && userId) {
    targetAccount = Object.values(masterDb.authAccounts || {}).find((acc) => acc?.userId === userId) || null;
  }

  if (!targetAccount) {
    throw new Error('Akun ini login melalui Google OAuth dan tidak memiliki kata sandi lokal.');
  }

  const isMatched = verifyScryptHashRecord(cleanCurrent, targetAccount.passwordSalt, targetAccount.passwordHash);
  if (!isMatched) {
    throw new Error('Kata sandi lama tidak sesuai.');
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

// Buat dan simpan kode otp reset password ke database.json
export function createPasswordResetOtp({ email = '', userId = '', targetPhone = '' } = {}) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const cleanPhone = String(targetPhone || '').replace(/\D/g, '');

  if (!normalizedEmail || !userId) {
    throw new Error('Data akun untuk pembuatan OTP tidak lengkap.');
  }
  if (cleanPhone.length < 8) {
    throw new Error('Nomor WhatsApp owner terdaftar tidak ditemukan untuk akun ini.');
  }

  const otpCode = String(crypto.randomInt(100000, 1000000));
  const { saltHex, hashHex } = createScryptHashRecord(otpCode);
  const nowMs = Date.now();
  const expiresAt = nowMs + OTP_TTL_MS;

  const masterDb = readMasterDatabaseFile();
  masterDb.passwordOtps = masterDb.passwordOtps && typeof masterDb.passwordOtps === 'object'
    ? masterDb.passwordOtps
    : {};

  // Bersihkan otp kadaluarsa agar database.json tetap ramping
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

// Verifikasi kode otp dan perbarui kata sandi akun lokal dengan tier 1 immediate sync
export function verifyAndResetPasswordWithOtp({ email = '', otpCode = '', newPassword = '' } = {}) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const cleanOtp = String(otpCode || '').trim();
  const cleanNewPassword = String(newPassword || '');

  if (!normalizedEmail || !/^\d{6}$/.test(cleanOtp)) {
    throw new Error('Email dan kode OTP 6 digit wajib diisi dengan benar.');
  }
  if (cleanNewPassword.length < 6) {
    throw new Error('Kata sandi baru minimal terdiri dari 6 karakter.');
  }

  const masterDb = readMasterDatabaseFile();
  const otpRecord = masterDb.passwordOtps?.[normalizedEmail];
  const accountRecord = masterDb.authAccounts?.[normalizedEmail];

  if (!accountRecord) {
    throw new Error('Akun email lokal tidak ditemukan.');
  }
  if (!otpRecord) {
    throw new Error('Kode OTP tidak ditemukan atau sudah digunakan. Silakan minta kode baru.');
  }
  if (Date.now() > Number(otpRecord.expiresAt || 0)) {
    delete masterDb.passwordOtps[normalizedEmail];
    writeMasterDatabaseFileAtomic(masterDb);
    throw new Error('Kode OTP telah kedaluwarsa. Silakan minta kode OTP baru.');
  }
  if (Number(otpRecord.attempts || 0) >= OTP_MAX_ATTEMPTS) {
    delete masterDb.passwordOtps[normalizedEmail];
    writeMasterDatabaseFileAtomic(masterDb);
    throw new Error('Terlalu banyak percobaan gagal. Silakan minta kode OTP baru.');
  }

  const isOtpValid = verifyScryptHashRecord(cleanOtp, otpRecord.otpSalt, otpRecord.otpHash);
  if (!isOtpValid) {
    masterDb.passwordOtps[normalizedEmail] = {
      ...otpRecord,
      attempts: Number(otpRecord.attempts || 0) + 1
    };
    writeMasterDatabaseFileAtomic(masterDb);
    throw new Error('Kode OTP tidak cocok.');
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

// Crud sistem voucher dan redeem trial di dalam database.json dengan tier 1 immediate sync
export function listVouchers() {
  const masterDb = readMasterDatabaseFile();
  return Object.values(masterDb.vouchers || {}).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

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
    throw new Error('Kode voucher minimal 3 karakter (huruf, angka, - atau _).');
  }

  const parsedDays = Math.max(1, Math.min(365, parseInt(durationDays, 10) || 7));
  const parsedMaxUses = Math.max(1, Math.min(100000, parseInt(maxUses, 10) || 1));
  const parsedExpiresAt = Number(expiresAt || 0);

  const masterDb = readMasterDatabaseFile();
  masterDb.vouchers = masterDb.vouchers && typeof masterDb.vouchers === 'object' ? masterDb.vouchers : {};

  if (masterDb.vouchers[normalizedCode]) {
    throw new Error(`Kode voucher [${normalizedCode}] sudah ada.`);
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

export function updateVoucher(rawCode, updates = {}) {
  const normalizedCode = String(rawCode || '').trim().toUpperCase();
  const masterDb = readMasterDatabaseFile();
  const existing = masterDb.vouchers?.[normalizedCode];

  if (!existing) {
    throw new Error(`Voucher [${normalizedCode}] tidak ditemukan.`);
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

export function redeemVoucherForUser(googleUserId, rawCode) {
  const cleanUserId = String(googleUserId || '').trim();
  const normalizedCode = String(rawCode || '').trim().toUpperCase();

  if (!cleanUserId) throw new Error('User ID tidak valid.');
  if (!normalizedCode) throw new Error('Masukkan kode voucher terlebih dahulu.');

  const masterDb = readMasterDatabaseFile();
  const voucher = masterDb.vouchers?.[normalizedCode];

  if (!voucher) {
    throw new Error('Kode voucher tidak ditemukan.');
  }
  if (!voucher.isActive) {
    throw new Error('Kode voucher sedang dinonaktifkan.');
  }
  if (voucher.expiresAt > 0 && Date.now() > Number(voucher.expiresAt)) {
    throw new Error('Masa berlaku kode voucher ini sudah habis.');
  }

  const usedByList = Array.isArray(voucher.usedBy) ? voucher.usedBy : [];
  if (usedByList.includes(cleanUserId)) {
    throw new Error('Anda sudah pernah mengklaim kode voucher ini.');
  }
  if (Number(voucher.usedCount || 0) >= Number(voucher.maxUses || 1)) {
    throw new Error('Kuota klaim kode voucher ini sudah habis.');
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

  masterDb.users[cleanUserId] = userRecord;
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

// Perpanjang masa aktif langganan user dengan tier 1 immediate sync
export function extendUserSubscriptionAtomic(googleUserId, durationDays, customPlanName = '') {
  const cleanUserId = String(googleUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const parsedDays = Math.max(1, parseInt(durationDays, 10) || 0);
  if (!cleanUserId || parsedDays <= 0) {
    throw new Error('User ID atau durasi perpanjangan tidak valid.');
  }

  const targetDatabase = readBotDatabase(cleanUserId);
  const baseTimestamp = Math.max(Date.now(), Number(targetDatabase.subscription?.expiresAt || 0));
  const nextExpiresAt = baseTimestamp + parsedDays * 24 * 60 * 60 * 1000;

  const resolvedPlan = customPlanName
    ? String(customPlanName).trim().slice(0, 50)
    : (parsedDays >= 90 ? 'Pro 90 Hari' : (parsedDays >= 30 ? 'Pro 30 Hari' : `Starter ${parsedDays} Hari`));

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

// Manajemen api key whatsapp gateway per user dengan tier 1 immediate sync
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

export function findUserByApiKey(rawApiKey) {
  const cleanKey = String(rawApiKey || '').trim();
  if (!cleanKey || !cleanKey.startsWith('xuc_')) return null;

  const masterDb = readMasterDatabaseFile();
  const incomingBuffer = Buffer.from(cleanKey, 'utf-8');

  for (const [googleUserId, userRecord] of Object.entries(masterDb.users || {})) {
    const storedKey = String(userRecord?.apiKey || '');
    if (!storedKey) continue;
    const storedBuffer = Buffer.from(storedKey, 'utf-8');
    if (
      storedBuffer.length === incomingBuffer.length &&
      crypto.timingSafeEqual(storedBuffer, incomingBuffer)
    ) {
      return {
        googleUserId,
        userDatabase: readBotDatabase(googleUserId)
      };
    }
  }
  return null;
}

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

// Simpan riwayat pengiriman webhook terbaru per user maksimal 15 entri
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

// Bersihkan seluruh riwayat pengiriman webhook milik user
export function clearWebhookDeliveryLogs(googleUserId) {
  const userDb = readBotDatabase(googleUserId);
  userDb.webhookLogs = [];
  writeBotDatabaseAtomic(googleUserId, userDb);
  return [];
}

// Ekspor konfigurasi bot milik user ke objek json portabel
export function exportUserBotConfig(googleUserId) {
  const userDb = readBotDatabase(googleUserId);
  return {
    schemaVersion: 'xu-core-config-v2',
    exportedAt: new Date().toISOString(),
    settings: userDb.settings
  };
}

// Impor dan sanitasi konfigurasi bot dari file json milik user dengan tier 1 immediate sync
export function importUserBotConfig(googleUserId, rawConfigObj) {
  if (!rawConfigObj || typeof rawConfigObj !== 'object') {
    throw new Error('Format file JSON konfigurasi tidak valid.');
  }

  const sourceSettings = rawConfigObj.settings && typeof rawConfigObj.settings === 'object'
    ? rawConfigObj.settings
    : rawConfigObj;

  const currentDb = readBotDatabase(googleUserId);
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

  if (sourceSettings.groupConfigs && typeof sourceSettings.groupConfigs === 'object') {
    merged.groupConfigs = sourceSettings.groupConfigs;
  }

  currentDb.settings = merged;
  writeBotDatabaseAtomic(googleUserId, currentDb, { immediate: true });
  return currentDb;
}

// Baca seluruh daftar pengumuman global terbaru
export function getGlobalAnnouncements() {
  return readMasterDatabaseFile().announcements || [];
}

// Baca pengumuman terbaru tunggal untuk kompatibilitas lama
export function getGlobalAnnouncement() {
  const list = getGlobalAnnouncements();
  if (list.length === 0) {
    return { text: '', level: 'info', updatedAt: 0 };
  }
  return buildLegacyAnnouncementFromList(list);
}

// Tambahkan pengumuman baru ke database.json
export function addGlobalAnnouncement({ title = '', category = 'INFO', text = '' } = {}) {
  const cleanText = String(text || '').trim().slice(0, 1200);
  if (!cleanText) return null;

  const masterDb = readMasterDatabaseFile();
  const normalizedCategory = normalizeAnnouncementCategory(category);
  const cleanTitle = String(title || '').trim().slice(0, 100) || 'Pengumuman / Update API';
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

// Hapus satu pengumuman berdasarkan id dari database.json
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

// Hapus seluruh daftar pengumuman lama di database.json
export function clearAllGlobalAnnouncements() {
  const masterDb = readMasterDatabaseFile();
  masterDb.announcements = [];
  masterDb.announcement = buildLegacyAnnouncementFromList([]);
  writeMasterDatabaseFileAtomic(masterDb);
  return [];
}

// Setter pengumuman kompatibilitas lama
export function setGlobalAnnouncement(text, level = 'info', title = 'Pengumuman / Update API') {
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

// Cek apakah akun google memiliki hak akses admin platform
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

// Cek hak admin berdasarkan googleUserId saja untuk proses latar belakang
export function isPlatformAdminById(googleUserId) {
  if (!googleUserId) return false;
  const normalizedId = String(googleUserId).toLowerCase();
  if (ADMIN_GOOGLE_IDS.includes(normalizedId)) return true;
  const masterDb = readMasterDatabaseFile();
  return masterDb.platformAdmins.some((id) => String(id).toLowerCase() === normalizedId);
}

// membaca data statistik, langganan, dan pengaturan lengkap termasuk tipe bot multifungsi
export function readBotDatabase(googleUserId) {
  const masterDatabase = readMasterDatabaseFile();
  const existingUserRecord = masterDatabase.users[googleUserId];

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

  const defaultPrivateConfig = {
    prefix: '#',
    self: false,
    online: true,
    antidelete: false,
    anticall: false,
    autoreadsw: false,
    autoreact: false,
    antivirtex: false,
    forward: false,
    target: '',
    storename: 'XU STORE',
    paymentText: ''
  };

  const defaultSettings = {
    botType: 'xu_bot',
    autoRead: true,
    publicMode: true,
    botName: CONFIG.platformName,
    packname: CONFIG.platformName,
    author: 'Surya Core',
    isNoPrefix: true,
    allowedPc: true,
    isAiEnabled: false,
    aiGroupAutoReply: false,
    aiSystemPrompt: 'Kamu adalah asisten WhatsApp profesional yang ramah, informatif, dan menjawab singkat dalam Bahasa Indonesia.',
    webhookUrl: '',
    webhookSecret: '',
    groupConfigs: {},
    customMessages: defaultCustomMessages,
    prefixConfig: defaultPrefixConfig,
    menuConfig: defaultMenuConfig,
    limitConfig: defaultLimitConfig,
    privateConfig: defaultPrivateConfig,
    toxic: [],
    owners: [],
    disabledCategories: [],
    autoReplies: []
  };

  const defaultSubscription = {
    plan: 'Starter Trial',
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

  const defaultUserRecord = {
    googleUserId,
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
    settings: defaultSettings
  };

  if (!existingUserRecord) {
    masterDatabase.users[googleUserId] = defaultUserRecord;
    writeMasterDatabaseFileAtomic(masterDatabase);
    return defaultUserRecord;
  }

  const mergedSettings = {
    ...defaultSettings,
    ...(existingUserRecord.settings || {})
  };
  mergedSettings.botType = mergedSettings.botType === 'private_bot' ? 'private_bot' : 'xu_bot';
  mergedSettings.toxic = Array.isArray(mergedSettings.toxic) ? mergedSettings.toxic : [];
  mergedSettings.owners = Array.isArray(mergedSettings.owners) ? mergedSettings.owners : [];
  mergedSettings.disabledCategories = Array.isArray(mergedSettings.disabledCategories)
    ? mergedSettings.disabledCategories
    : [];
  mergedSettings.autoReplies = Array.isArray(mergedSettings.autoReplies)
    ? mergedSettings.autoReplies
    : [];
  mergedSettings.isAiEnabled = Boolean(mergedSettings.isAiEnabled);
  mergedSettings.aiGroupAutoReply = Boolean(mergedSettings.aiGroupAutoReply);
  mergedSettings.aiSystemPrompt = String(mergedSettings.aiSystemPrompt || defaultSettings.aiSystemPrompt).slice(0, 2000);
  mergedSettings.webhookUrl = String(mergedSettings.webhookUrl || '').trim().slice(0, 300);
  mergedSettings.webhookSecret = String(mergedSettings.webhookSecret || '').trim().slice(0, 120);
  mergedSettings.groupConfigs =
    mergedSettings.groupConfigs && typeof mergedSettings.groupConfigs === 'object'
      ? mergedSettings.groupConfigs
      : {};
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
  mergedSettings.privateConfig = {
    ...defaultPrivateConfig,
    ...(mergedSettings.privateConfig && typeof mergedSettings.privateConfig === 'object' ? mergedSettings.privateConfig : {})
  };

  const mergedSubscription = {
    ...defaultSubscription,
    ...(existingUserRecord.subscription || {})
  };

  const mergedApiKeyStats = {
    ...defaultApiKeyStats,
    ...(existingUserRecord.apiKeyStats || {})
  };

  return {
    ...defaultUserRecord,
    ...existingUserRecord,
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
    settings: mergedSettings
  };
}

// Simpan perubahan data akun google secara atomic
export function writeBotDatabaseAtomic(googleUserId, updatedUserDatabase, options = {}) {
  const masterDatabase = readMasterDatabaseFile();
  const currentRecord = masterDatabase.users[googleUserId] || {};

  masterDatabase.users[googleUserId] = {
    ...currentRecord,
    ...updatedUserDatabase,
    googleUserId
  };

  writeMasterDatabaseFileAtomic(masterDatabase, options);
}

// Catat trafik pesan harian dan simpan 14 hari terakhir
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

// Bangun deret data grafik trafik 7 hari terakhir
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

// Resolusi path folder sesi baileys di dalam volume
export function getUserSessionFolderPath(googleUserId, explicitSessionName = null) {
  const userDatabase = readBotDatabase(googleUserId);
  const resolvedSessionName = explicitSessionName || userDatabase.sessionName || `qr_${googleUserId}`;
  const safeFolderName = String(resolvedSessionName).replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(SESSIONS_ROOT_FOLDER_PATH, safeFolderName);
}

// Kalkulasi statistik trafik global lintas akun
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

  for (const userIdKey of Object.keys(masterDatabase.users)) {
    const userStats = masterDatabase.users[userIdKey];
    globalMessagesReceived += Number(userStats?.totalMessagesReceived || 0);
    globalMessagesSent += Number(userStats?.totalMessagesSent || 0);
  }

  return {
    totalActiveBots,
    globalMessagesReceived,
    globalMessagesSent
  };
}

// Hitung total ukuran direktori volume secara rekursif dalam byte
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
        // Lewati file sementara yang sudah terhapus
      }
    }
  } catch {
    return 0;
  }

  return totalBytes;
}

// Query monitor global seluruh user dan sesi aktif untuk panel admin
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
    ...Object.keys(masterDb.users || {}),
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
        plan: userDb.subscription?.plan || 'Starter Trial',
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
      timestamp: nowMs
    },
    sessions: rows
  };
}