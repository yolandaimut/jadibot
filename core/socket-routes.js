// registrasi route express, api gateway, musik, otp password, voucher, qris, saran fitur, dan socket.io
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import {
  GOOGLE_CLIENT_ID,
  MAIN_DATABASE_FILE_PATH,
  PLUGINS_ROOT_DIR,
  PUBLIC_ROOT_DIR,
  SESSIONS_VOLUME_ROOT,
  WEB_PUSH_VAPID
} from './config.js';
import { GLOBAL_MESSAGES, formatMsg } from './messages.js';
import {
  clearSessionCookie,
  createSignedSessionToken,
  getSessionUserFromCookieHeader,
  loginLocalEmailAccount,
  registerLocalEmailAccount,
  setSessionCookie,
  verifyGoogleCredentialToken
} from './auth.js';
import {
  addGlobalAnnouncement,
  addPinnedCommunityMessage,
  appendCommunityChatMessage,
  appendDmMessage,
  appendPlatformAuditLog,
  appendPublicChatMessage,
  appendUserStickerUrls,
  appendWebhookDeliveryLog,
  calculateDirectorySizeBytes,
  canUserCreateOrStartBot,
  changeLocalAccountPassword,
  clearAllGlobalAnnouncements,
  clearCommunityMessagesGlobal,
  clearPlatformAuditLogs,
  clearPublicChatMessages,
  clearWebhookDeliveryLogs,
  createAutoWelcomeIfFirstVisit,
  createDatabaseSnapshot,
  createFeatureSuggestion,
  createPasswordResetOtp,
  createVoucher,
  deleteCommunityMessageAuthorized,
  deleteDatabaseSnapshotById,
  deleteDmMessageAuthorized,
  deleteDmRoomForUser,
  deleteGlobalAnnouncementById,
  deletePublicChatMessage,
  deleteUserAccountPermanently,
  deleteVoucher,
  deleteWhatsappUserGlobalByDeveloper,
  enqueuePendingMediaDeletion,
  exportUserBotConfig,
  extendUserSubscriptionAtomic,
  findAuthAccountByEmail,
  findUserByApiKey,
  flushDatabaseToVaultImmediate,
  formatBytesReadable,
  generateUserApiKey,
  getAllUsersGlobalMonitorSnapshot,
  getAllWhatsappUsersCrossBotSnapshot,
  getBotSlotCapacityStatus,
  getCommunityBlockedUserIds,
  getCommunityMembersList,
  getCommunityMessagesPage,
  getDatabaseHealthAndSnapshots,
  getDmMessagesPage,
  getGlobalAnnouncement,
  getGlobalAnnouncements,
  getOrSyncUserProfile,
  getPinnedCommunityMessages,
  getPlatformMaxBotUsers,
  getPublicChatMessages,
  getScopedGroupConfigForBot,
  getUserCommunityClearedAt,
  getUserDmRoomsList,
  getUserHiddenWaChats,
  getUserPinnedHomeChats,
  getUserStickerUrls,
  hideWaChatForUser,
  importUserBotConfig,
  isPlatformAdminUser,
  isUserBlockedFromCommunity,
  listFeatureSuggestions,
  listPlatformAuditLogs,
  listVouchers,
  markCommunityMessagesViewed,
  markDmRoomRead,
  popExpiredUnreferencedMediaUrls,
  prunePrivateOnlyWhatsappUsers,
  readBotDatabase,
  recordApiKeyUsage,
  redeemVoucherForUser,
  removePinnedCommunityMessage,
  removeUserStickerByUrl,
  removeUserStickerUrl,
  reviewFeatureSuggestion,
  revokeUserApiKey,
  rollbackDatabaseToSnapshot,
  saveScopedGroupConfigForBot,
  setCommunityMemberBlockedStatus,
  setPlatformMaxBotUsers,
  setUserCommunityClearedAt,
  toggleCommunityMessageReaction,
  toggleUserPinnedHomeChat,
  updateUserProfileAtomic,
  updateVoucher,
  updateWhatsappUserScopedByDeveloper,
  verifyAndResetPasswordWithOtp,
  writeBotDatabaseAtomic
} from './database.js';
import {
  bulkImportPlugins,
  deletePluginFile,
  extractPluginLocationFromCode,
  getActivePluginsRegistry,
  getAvailablePluginsList,
  getFeatureCatalogList,
  scanPluginFilesRecursive,
  togglePluginEnabledState,
  validateAndSavePlugin
} from './plugin-manager.js';

import {
  activeBotSessions,
  advanceTrafficVelocityBucket,
  broadcastToBotGroups,
  clearRuntimeMemoryCaches,
  clearUserSessionPreKeys,
  computeNextJakartaDailyTimestamp,
  destroyBotSession,
  emitAdminGlobalSessionsSnapshot,
  emitAdminRuntimeError,
  emitTerminalLog,
  emitUserStatsSnapshot,
  findValidUserSession,
  getLiveInboxSnapshot,
  getRealtimeTrafficSnapshot,
  getRuntimeQueueAndMemoryInspectorSnapshot,
  isBotSubscriptionExpired,
  markLiveInboxChatRead,
  recordLiveInboxMessage,
  recordRealtimeActivityHit,
  resetAllUsersLimit,
  resetSessionCircuitBreaker,
  resolveTargetWhatsappJid,
  restartWhatsAppSession,
  sendDirectWhatsAppMessage,
  sendSystemOtpWhatsAppMessage,
  startMessageSchedulerWorker,
  startWhatsAppSession,
  syncBotSettingsToGlobalDb,
  syncSessionStateToSocket,
  updateBotWhatsappProfile,
  stopBotSessionTemporary
} from './session-manager.js';
import {
  PACKAGE_CATALOG,
  cancelQrisOrder,
  createQrisOrder,
  getQrisOrderStatus,
  handleTakoWebhookPayload,
  listUserQrisOrders
} from './qris-checkout.js';
import {
  deleteMediaFromSupabaseStorage,
  resolveLocalUploadFilePath,
  uploadMediaToSupabaseStorage
} from './supabase-storage.js';
import { runScheduledBackupNow } from './auto-backup.js';
import {
  extractMusicVideoId,
  getMusicAlbumOrPlaylist,
  getMusicArtistProfile,
  getMusicLyrics,
  getMusicSuggestions,
  invalidateMusicStreamCache,
  resolveMusicAudioStream,
  searchMusicCatalog,
  translateMusicLines,
  translateMusicText
} from './music-service.js';
import {
  getVaultSyncStatus,
  syncAllVaultDataNow
} from './supabase-vault.js';
import { ensurePrivateBotGlobalDb } from './private-bot-adapter.js';
import {
  broadcastWebPushToAll,
  removeUserPushSubscription,
  saveUserPushSubscription,
  sendWebPushToUser
} from './web-push.js';
import { askUnifiedAI } from './neosoft.js';
import { setSessionConfig } from '../system/mapping.js';
import {
  getGlobalGatewayStatsSnapshot,
  refreshGlobalFeaturesCount
} from './gateway-stats.js';

let systemMetricsInterval = null;
let trafficVelocityInterval = null;
let activeSocketIoServer = null;
let activeCoreModules = null;
let cachedVolumeSizeBytes = 0;
let lastVolumeScanTimestamp = 0;
let lastImmediateVelocityEmitMs = 0;
const onlineCommunityUserIds = new Set();
let isGlobalRuntimeErrorHooked = false;

// menormalisasi input nomor whatsapp lokal maupun internasional menjadi digit bersih
function normalizeIndoPhoneDigits(rawPhone) {
  let digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  return digits.slice(0, 18);
}

// memancarkan pengumuman ke semua klien dan mengirim web push saat opsi push aktif
async function broadcastAnnouncementsUpdate(ioServer, announcementsList, newlyCreatedItem = null, sendPush = true) {
  if (ioServer) {
    ioServer.emit('announcements:update', announcementsList);
    ioServer.emit('announcement:update', getGlobalAnnouncement());
  }

  if (sendPush && newlyCreatedItem && newlyCreatedItem.text) {
    return broadcastWebPushToAll({
      title: formatMsg(GLOBAL_MESSAGES.push.announcementTitle, {
        title: newlyCreatedItem.title || GLOBAL_MESSAGES.push.announcementDefaultTitle
      }),
      body: String(newlyCreatedItem.text).slice(0, 180),
      tag: `ann_${newlyCreatedItem.id || Date.now()}`,
      url: '/dashboard'
    }).catch(() => ({ sentCount: 0, removedCount: 0 }));
  }
  return { sentCount: 0, removedCount: 0 };
}

// memancarkan live velocity penuh ke admin dan tanpa topEndpoints ke user biasa
function emitTrafficVelocityByRole(ioServer, snapshot) {
  if (!ioServer || ioServer.engine.clientsCount === 0) return;
  ioServer.to('platform_admins').emit('traffic:velocity', snapshot);
  ioServer.except('platform_admins').emit('traffic:velocity', {
    ...snapshot,
    topEndpoints: []
  });
}

// memancarkan snapshot live traffic dengan throttling ringan agar tidak membanjiri socket
function emitRealtimeVelocityThrottled(ioServer) {
  if (!ioServer || ioServer.engine.clientsCount === 0) return;
  const nowMs = Date.now();
  if (nowMs - lastImmediateVelocityEmitMs < 400) return;
  lastImmediateVelocityEmitMs = nowMs;
  emitTrafficVelocityByRole(ioServer, getRealtimeTrafficSnapshot());
}

// mengambil snapshot total dan idle tick cpu dari os
function getCpuTimesSnapshot() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;

  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.idle +
      cpu.times.irq;
  }

  return { idle, total };
}

// worker latar belakang penyapu antrean media yatim di supabase storage
let mediaGarbageCollectorInterval = null;
let isMediaGcSweepRunning = false;

function startSupabaseMediaGarbageCollector() {
  if (mediaGarbageCollectorInterval) return;

  const runSafeSweep = async () => {
    if (isMediaGcSweepRunning) return;
    isMediaGcSweepRunning = true;
    try {
      const expiredUrls = popExpiredUnreferencedMediaUrls(Date.now());
      if (expiredUrls.length > 0) {
        const sweepResult = await deleteMediaFromSupabaseStorage(expiredUrls);
        console.log(
          `[MEDIA GC] Dibersihkan -> Supabase: ${sweepResult.deletedSupabase}, Lokal: ${sweepResult.deletedLocal}`
        );
      }
    } catch (gcErr) {
      console.error(`[MEDIA GC WARN] ${gcErr.message}`);
    } finally {
      isMediaGcSweepRunning = false;
    }
  };

  mediaGarbageCollectorInterval = setInterval(runSafeSweep, 30000);
  mediaGarbageCollectorInterval.unref();
  setTimeout(runSafeSweep, 8000).unref();
}

let lastGlobalGatewayStatsSignature = '';
let lastGlobalGatewayBroadcastMs = 0;

// memancarkan pembaruan statistik gateway global ke seluruh klien terhubung secara efisien
async function emitGlobalGatewayStatsUpdate(ioServer, { force = false, forceRefreshFeatures = false } = {}) {
  if (!ioServer || ioServer.engine.clientsCount === 0) return null;
  const nowMs = Date.now();
  if (!force && nowMs - lastGlobalGatewayBroadcastMs < 1500) return null;

  try {
    const snapshot = await getGlobalGatewayStatsSnapshot(activeBotSessions, { forceRefreshFeatures });
    const nextSignature = `${snapshot.totalMessagesReceived}:${snapshot.totalMessagesSent}:${snapshot.totalUsers}:${snapshot.totalFeatures}`;

    if (force || nextSignature !== lastGlobalGatewayStatsSignature) {
      lastGlobalGatewayStatsSignature = nextSignature;
      lastGlobalGatewayBroadcastMs = nowMs;
      ioServer.emit('gateway:stats:update', snapshot);
    }
    return snapshot;
  } catch {
    return null;
  }
}

// memulai broadcast utilisasi cpu, ram, volume disk, live traffic velocity, gateway stats, dan media gc
function startRealtimeSystemBroadcaster(io) {
  startSupabaseMediaGarbageCollector();

  if (!systemMetricsInterval) {
    let previousSnapshot = getCpuTimesSnapshot();

    systemMetricsInterval = setInterval(() => {
      try {
        const currentSnapshot = getCpuTimesSnapshot();
        const idleDiff = currentSnapshot.idle - previousSnapshot.idle;
        const totalDiff = currentSnapshot.total - previousSnapshot.total;
        previousSnapshot = currentSnapshot;

        if (io.engine.clientsCount === 0) return;

        const rawUsage = totalDiff > 0 ? (1 - idleDiff / totalDiff) * 100 : 0;
        const usage = Math.max(0, Math.min(100, Math.round(rawUsage * 10) / 10));

        const memUsage = process.memoryUsage();
        const ramRssMb = Math.round((memUsage.rss / (1024 * 1024)) * 10) / 10;
        const ramHeapMb = Math.round((memUsage.heapUsed / (1024 * 1024)) * 10) / 10;
        const ramTotalMb = Math.round(os.totalmem() / (1024 * 1024));

        const nowMs = Date.now();
        if (nowMs - lastVolumeScanTimestamp > 15000) {
          cachedVolumeSizeBytes = calculateDirectorySizeBytes(SESSIONS_VOLUME_ROOT);
          lastVolumeScanTimestamp = nowMs;
        }

        io.emit('cpu-update', {
          usage,
          cores: os.cpus().length,
          ramRssMb,
          ramHeapMb,
          ramTotalMb,
          volumeSizeBytes: cachedVolumeSizeBytes,
          volumeSizeLabel: formatBytesReadable(cachedVolumeSizeBytes),
          timestamp: nowMs
        });
      } catch {
        // abaikan error sementara pembacaan metrik sistem
      }
    }, 1000);

    systemMetricsInterval.unref();
  }

  if (!trafficVelocityInterval) {
    trafficVelocityInterval = setInterval(() => {
      try {
        const snapshot = advanceTrafficVelocityBucket();
        if (io.engine.clientsCount > 0) {
          emitTrafficVelocityByRole(io, snapshot);
          emitGlobalGatewayStatsUpdate(io, { force: false }).catch(() => {});
        }
      } catch {
        // abaikan error pergeseran bucket velocity dan statistik global
      }
    }, 3000);

    trafficVelocityInterval.unref();
  }
}

// mendeteksi nomor lid berdasarkan akhiran @lid, globalUsers, maupun pola panjang digit lid
function isLikelyLidNumber(cleanDigits, rawJid = '', globalUsers = {}) {
  if (String(rawJid || '').endsWith('@lid')) return true;
  if (cleanDigits && globalUsers[`${cleanDigits}@lid`]) return true;
  if (cleanDigits && cleanDigits.length >= 14 && !cleanDigits.startsWith('62')) return true;
  return false;
}

// membaca status user per bot dengan fallback aman untuk entri lama
function resolveUserBotStatus(dbEntry, ownerUserId, defaultLimit = 25) {
  const hasRelationalMap = Boolean(dbEntry?.status_per_bot && typeof dbEntry.status_per_bot === 'object');
  const scoped = hasRelationalMap ? dbEntry.status_per_bot[ownerUserId] : null;

  if (scoped && typeof scoped === 'object') {
    return {
      limit: Number(scoped.limit ?? defaultLimit),
      premium: Boolean(scoped.premium),
      banned: Boolean(scoped.banned)
    };
  }

  if (!hasRelationalMap && dbEntry && typeof dbEntry === 'object') {
    return {
      limit: Number(dbEntry.limit ?? defaultLimit),
      premium: Boolean(dbEntry.premium),
      banned: Boolean(dbEntry.banned)
    };
  }

  return {
    limit: defaultLimit,
    premium: false,
    banned: false
  };
}

// memastikan sub-dokumen status_per_bot tersedia pada entri user global tunggal
function ensureUserBotStatusMap(targetJid, ownerUserId, defaultLimit = 25) {
  global.db = global.db || {};
  global.db.users = global.db.users || {};

  const existingUser = global.db.users[targetJid] || {
    name: targetJid.split('@')[0]
  };
  const resolved = resolveUserBotStatus(existingUser, ownerUserId, defaultLimit);

  if (!existingUser.status_per_bot || typeof existingUser.status_per_bot !== 'object') {
    existingUser.status_per_bot = {};
  }
  if (!existingUser.status_per_bot[ownerUserId]) {
    existingUser.status_per_bot[ownerUserId] = {
      limit: resolved.limit,
      premium: resolved.premium,
      banned: resolved.banned,
      updatedAt: Date.now()
    };
  }

  global.db.users[targetJid] = existingUser;
  return existingUser;
}

// menyusun daftar user relasional, grup terisolasi, dan groupConfigs aktif per tipe mesin bot
async function buildManagedEntitiesPayload(googleUserId, { forceGroupRefresh = false, botType = '' } = {}) {
  const botDb = readBotDatabase(googleUserId);
  const globalUsers = global.db?.users || {};
  const globalMetadata = global.db?.metadata || {};
  const defaultLimit = botDb.settings?.limitConfig?.defaultLimit ?? 25;

  const activeSession = activeBotSessions.get(googleUserId);
  const resolvedBotType = botType === 'private_bot' || botType === 'xu_bot'
    ? botType
    : (activeSession?.botType || botDb.botType || 'xu_bot');

  const scopedBannedGroupsSet = new Set(
    resolvedBotType === 'private_bot'
      ? (Array.isArray(botDb.privateSettings?.bannedGroups) ? botDb.privateSettings.bannedGroups : [])
      : (Array.isArray(botDb.settings?.bannedGroups) ? botDb.settings.bannedGroups : [])
  );

  const activeSocket = activeSession?.status === 'CONNECTED' ? activeSession.socketInstance : null;
  const activeBotJid = String(
    activeSocket?.user?.jid ||
    activeSession?.botJid ||
    (activeSession?.profile?.number ? `${activeSession.profile.number}@s.whatsapp.net` : '') ||
    (botDb.phoneNumber ? `${botDb.phoneNumber}@s.whatsapp.net` : '')
  ).trim();
  const activeBotDigits = activeBotJid.split('@')[0].split(':')[0].replace(/\D/g, '');
  const activeBotLidDigits = String(activeSocket?.user?.lid || '').split('@')[0].split(':')[0].replace(/\D/g, '');

  const botUniqueNumbersSet = new Set(
    (botDb.uniqueUsers || [])
      .map((entry) => String(entry || '').split('@')[0].split(':')[0].replace(/\D/g, ''))
      .filter(Boolean)
  );

  const usersByNumberMap = new Map();

  for (const [jid, dbEntry] of Object.entries(globalUsers)) {
    if (!/(@s\.whatsapp\.net|@lid)$/i.test(jid)) continue;
    const cleanNum = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (!cleanNum) continue;

    const hasOwnStatus = Boolean(dbEntry?.status_per_bot?.[googleUserId]);
    if (!botUniqueNumbersSet.has(cleanNum) && !hasOwnStatus) continue;

    const isLid = isLikelyLidNumber(cleanNum, jid, globalUsers);
    const resolvedJid = isLid ? `${cleanNum}@lid` : `${cleanNum}@s.whatsapp.net`;
    const scopedStatus = resolveUserBotStatus(dbEntry, googleUserId, defaultLimit);

    usersByNumberMap.set(cleanNum, {
      jid: resolvedJid,
      rawJid: jid,
      number: cleanNum,
      name: dbEntry?.name || cleanNum,
      limit: scopedStatus.limit,
      premium: scopedStatus.premium,
      banned: scopedStatus.banned,
      status_per_bot: {
        [googleUserId]: scopedStatus
      },
      isLid
    });
  }

  for (const cleanNum of botUniqueNumbersSet) {
    if (usersByNumberMap.has(cleanNum)) continue;
    const isLid = isLikelyLidNumber(cleanNum, '', globalUsers);
    const resolvedJid = isLid ? `${cleanNum}@lid` : `${cleanNum}@s.whatsapp.net`;
    const dbEntry = globalUsers[resolvedJid] || globalUsers[`${cleanNum}@s.whatsapp.net`] || globalUsers[`${cleanNum}@lid`] || {};
    const scopedStatus = resolveUserBotStatus(dbEntry, googleUserId, defaultLimit);

    usersByNumberMap.set(cleanNum, {
      jid: resolvedJid,
      rawJid: resolvedJid,
      number: cleanNum,
      name: dbEntry?.name || cleanNum,
      limit: scopedStatus.limit,
      premium: scopedStatus.premium,
      banned: scopedStatus.banned,
      status_per_bot: {
        [googleUserId]: scopedStatus
      },
      isLid
    });
  }

  const groupsMap = new Map();
  let participatingMap = null;

  if (activeSocket && typeof activeSocket.groupFetchAllParticipating === 'function') {
    const nowMs = Date.now();
    const isCacheFresh =
      !forceGroupRefresh &&
      activeSession.participatingGroupsCache &&
      nowMs - Number(activeSession.participatingGroupsFetchedAt || 0) < 20000;

    if (isCacheFresh) {
      participatingMap = activeSession.participatingGroupsCache;
    } else {
      try {
        participatingMap = await activeSocket.groupFetchAllParticipating();
        activeSession.participatingGroupsCache = participatingMap || {};
        activeSession.participatingGroupsFetchedAt = nowMs;
      } catch {
        participatingMap = activeSession.participatingGroupsCache || null;
      }
    }
  }

  if (participatingMap && typeof participatingMap === 'object') {
    for (const [groupId, grpMeta] of Object.entries(participatingMap)) {
      if (!groupId || !groupId.endsWith('@g.us')) continue;
      const isBanned = scopedBannedGroupsSet.has(groupId);
      const participants = Array.isArray(grpMeta?.participants) ? grpMeta.participants : [];

      global.db = global.db || {};
      global.db.metadata = global.db.metadata || {};
      global.db.metadata[groupId] = {
        ...(global.db.metadata[groupId] || {}),
        ...grpMeta
      };

      groupsMap.set(groupId, {
        jid: groupId,
        ownerUserId: googleUserId,
        ownerBotJid: activeBotJid,
        botType: resolvedBotType,
        subject: grpMeta?.subject || groupId.split('@')[0],
        participantsCount: participants.length,
        banned: isBanned
      });
    }
  } else if (activeBotDigits) {
    for (const [groupId, metaEntry] of Object.entries(globalMetadata)) {
      if (!groupId.endsWith('@g.us')) continue;
      const participants = Array.isArray(metaEntry?.participants) ? metaEntry.participants : [];
      const isBotMember = participants.some((participant) => {
        const candidateDigits = String(participant?.id || participant?.jid || participant?.phoneNumber || '')
          .split('@')[0]
          .split(':')[0]
          .replace(/\D/g, '');
        if (!candidateDigits) return false;
        return candidateDigits === activeBotDigits || (activeBotLidDigits && candidateDigits === activeBotLidDigits);
      });

      if (!isBotMember) continue;

      const isBanned = scopedBannedGroupsSet.has(groupId);
      groupsMap.set(groupId, {
        jid: groupId,
        ownerUserId: googleUserId,
        ownerBotJid: activeBotJid,
        botType: resolvedBotType,
        subject: metaEntry?.subject || groupId.split('@')[0],
        participantsCount: participants.length,
        banned: isBanned
      });
    }
  }

  const expandedGroupConfigs = {};
  for (const groupId of groupsMap.keys()) {
    expandedGroupConfigs[groupId] = getScopedGroupConfigForBot(googleUserId, groupId);
  }
  for (const groupId of Object.keys(botDb.settings?.groupConfigs || {})) {
    if (!expandedGroupConfigs[groupId] && groupId.endsWith('@g.us')) {
      expandedGroupConfigs[groupId] = getScopedGroupConfigForBot(googleUserId, groupId);
    }
  }

  return {
    ownerUserId: googleUserId,
    activeBotJid,
    botType: resolvedBotType,
    users: Array.from(usersByNumberMap.values()).sort((a, b) => Number(b.premium) - Number(a.premium)),
    groups: Array.from(groupsMap.values()),
    groupConfigs: expandedGroupConfigs
  };
}

// mengeksekusi aksi admin tunggal maupun massal pada sesi user target
async function executeAdminSessionControlAction({ action = '', targetUserIds = [], durationDays = 30 } = {}) {
  const normalizedAction = String(action || '').trim().toLowerCase();
  const validActions = ['force_restart', 'force_logout', 'clear_prekeys', 'extend'];
  if (!validActions.includes(normalizedAction)) {
    throw new Error(GLOBAL_MESSAGES.errors.invalidAdminAction);
  }

  const cleanedIds = Array.from(
    new Set(
      (Array.isArray(targetUserIds) ? targetUserIds : [targetUserIds])
        .map((id) => String(id || '').trim().replace(/[^a-zA-Z0-9_-]/g, ''))
        .filter(Boolean)
    )
  );

  if (cleanedIds.length === 0) {
    throw new Error(GLOBAL_MESSAGES.errors.targetUserRequired);
  }

  const results = [];
  for (const targetUserId of cleanedIds) {
    try {
      if (normalizedAction === 'force_restart') {
        const ok = await restartWhatsAppSession(activeSocketIoServer, activeCoreModules || {}, targetUserId);
        results.push({
          userId: targetUserId,
          isSuccess: ok,
          message: ok
            ? GLOBAL_MESSAGES.success.restartTriggered
            : GLOBAL_MESSAGES.success.sessionNotFoundForRestart
        });
      } else if (normalizedAction === 'force_logout') {
        await destroyBotSession(activeSocketIoServer, activeCoreModules || {}, targetUserId, true, 'ADMIN_FORCE_LOGOUT');
        results.push({
          userId: targetUserId,
          isSuccess: true,
          message: GLOBAL_MESSAGES.success.sessionForceLoggedOut
        });
      } else if (normalizedAction === 'clear_prekeys') {
        const res = clearUserSessionPreKeys(activeSocketIoServer, targetUserId);
        results.push({
          userId: targetUserId,
          isSuccess: res.isSuccess,
          deletedCount: res.deletedCount,
          freedLabel: res.freedLabel
        });
      } else if (normalizedAction === 'extend') {
        const updatedDb = extendUserSubscriptionAtomic(targetUserId, durationDays);
        emitUserStatsSnapshot(activeSocketIoServer, targetUserId, updatedDb);
        results.push({
          userId: targetUserId,
          isSuccess: true,
          expiresAt: updatedDb.subscription?.expiresAt || 0
        });
      }
    } catch (err) {
      results.push({ userId: targetUserId, isSuccess: false, errorMessage: err.message });
    }
  }

  if (normalizedAction === 'extend') {
    await flushDatabaseToVaultImmediate();
  }

  emitAdminGlobalSessionsSnapshot(activeSocketIoServer);
  return {
    action: normalizedAction,
    processedCount: results.length,
    successCount: results.filter((r) => r.isSuccess).length,
    results,
    monitor: getAllUsersGlobalMonitorSnapshot(activeBotSessions)
  };
}

// mendaftarkan route halaman, pelacak trafik, api gateway, musik, otp, voucher, qris, saran, dan developer
export function registerHttpRoutes(app) {
  const EXCLUSIVE_ADMIN_EMAIL = 'suryadev2105@gmail.com';
  const EXCLUSIVE_ADMIN_GOOGLE_ID = '113793372874509761088';

  // mencatat hit asli non-aset untuk grafik live api traffic velocity
  app.use((request, _response, next) => {
    const cleanPath = String(request.path || '/').split('?')[0];
    const isAsset = /\.(css|js|png|jpg|jpeg|svg|ico|webp|woff2?)$/i.test(cleanPath);
    if (!isAsset && !cleanPath.startsWith('/socket.io')) {
      recordRealtimeActivityHit(request.method, cleanPath);
      emitRealtimeVelocityThrottled(activeSocketIoServer);
    }
    next();
  });

  // memverifikasi ketat hak akses eksklusif admin berdasarkan email atau google sub id
  function isExclusiveAdminSession(sessionUser) {
    if (!sessionUser) return false;
    const normalizedEmail = String(sessionUser.email || '').trim().toLowerCase();
    const normalizedGoogleId = String(sessionUser.googleId || '').trim();
    return (
      normalizedEmail === EXCLUSIVE_ADMIN_EMAIL ||
      normalizedGoogleId === EXCLUSIVE_ADMIN_GOOGLE_ID
    );
  }

  // middleware wajib login khusus untuk rute halaman html
  function requirePageAuth(request, response, next) {
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);
    if (!sessionUser) {
      response.setHeader('Cache-Control', 'no-store');
      return response.redirect(302, '/login');
    }
    request.sessionUser = sessionUser;
    return next();
  }

  // middleware memproteksi endpoint api user terautentikasi
  function requireAuthenticatedUserApi(request, response, next) {
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);
    if (!sessionUser) {
      return response.status(401).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.authRequired });
    }
    request.sessionUser = sessionUser;
    return next();
  }

  // middleware memproteksi endpoint api khusus admin utama
  function requireExclusiveAdminApi(request, response, next) {
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);
    if (!sessionUser) {
      return response.status(401).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.authRequired });
    }
    if (!isExclusiveAdminSession(sessionUser)) {
      return response.status(403).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.adminOnly });
    }
    request.adminSessionUser = sessionUser;
    return next();
  }

  // mendaftarkan semua halaman html wajib login
  const protectedHtmlPages = [
    { route: '/chat', file: 'chat.html' },
    { route: '/sewabot', file: 'sewabot.html' },
    { route: '/dokumentasi', file: 'dokumentasi.html' },
    { route: '/tutorial', file: 'tutorial.html' },
    { route: '/terms-of-service', file: 'terms-of-service.html' },
    { route: '/privacy-policy', file: 'privacy-policy.html' }
  ];

  for (const page of protectedHtmlPages) {
    app.get(page.route, requirePageAuth, (_request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      return response.sendFile(path.join(PUBLIC_ROOT_DIR, page.file));
    });
  }

  // menyisipkan tautan panel developer pada dropdown profil untuk sesi admin eksklusif
  function buildDashboardHtmlForSession(sessionUser) {
    const dashboardFilePath = path.join(PUBLIC_ROOT_DIR, 'dashboard.html');
    const rawHtml = fs.readFileSync(dashboardFilePath, 'utf-8');

    if (!isExclusiveAdminSession(sessionUser)) {
      return rawHtml;
    }

    const devNavButtonHtml = [
      '            <a id="navAdminPanelLink" href="/developer" onclick="toggleUserDropdownMenu()" class="w-full text-left px-3 py-2 flex items-center justify-between text-rose-300 hover:bg-rose-500/10 transition-colors font-semibold">',
      '              <span class="flex items-center gap-2">',
      '                <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg>',
      '                <span>Panel Developer</span>',
      '              </span>',
      '              <span class="role-hex-badge role-hex-developer shrink-0">DEVELOPER</span>',
      '            </a>'
    ].join('\n');

    return rawHtml.replace(
      /(<div[^>]*id="userDropdownMenuPopup"[\s\S]*?<div\s+class="py-1">)/,
      `$1\n${devNavButtonHtml}`
    );
  }

  app.get('/', (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);
    return response.redirect(302, sessionUser ? '/dashboard' : '/login');
  });

  app.get(['/login', '/login.html'], (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (getSessionUserFromCookieHeader(request.headers.cookie)) {
      return response.redirect(302, '/dashboard');
    }
    return response.sendFile(path.join(PUBLIC_ROOT_DIR, 'login.html'));
  });

  app.get(['/dashboard', '/dashboard.html'], (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);
    if (!sessionUser) {
      return response.redirect(302, '/login');
    }

    const renderedHtml = buildDashboardHtmlForSession(sessionUser);
    return response.status(200).type('html').send(renderedHtml);
  });

  // menyamarkan rute lama /admin dengan 404 agar rute /developer tidak terbongkar
  app.get(['/admin', '/admin/', '/admin.html'], (_request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    return response.status(404).type('text/plain').send(GLOBAL_MESSAGES.errors.pageNotFound);
  });

  // melayani halaman panel developer hanya untuk sesi eksklusif terverifikasi
  app.get(['/developer', '/developer/', '/developer.html'], (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);
    if (!sessionUser) {
      return response.redirect(302, '/login');
    }
    if (!isExclusiveAdminSession(sessionUser)) {
      return response.redirect(302, '/dashboard');
    }

    const devFilePath = path.join(PUBLIC_ROOT_DIR, 'developer.html');
    if (!fs.existsSync(devFilePath)) {
      return response.status(404).send(GLOBAL_MESSAGES.errors.pageNotFound);
    }
    return response.sendFile(devFilePath);
  });

  // memverifikasi permintaan script frontend agar hanya dapat dimuat dari halaman terautentikasi
  function verifyProtectedFrontendScriptRequest(request, allowedRefererPrefixes, requireAdmin = false) {
    const userAgent = String(request.headers['user-agent'] || '').trim();
    const secFetchDest = String(request.headers['sec-fetch-dest'] || '').toLowerCase();
    const secFetchSite = String(request.headers['sec-fetch-site'] || '').toLowerCase();
    const refererHeader = String(request.headers.referer || '').toLowerCase();
    const automatedUaRegex = /(axios|curl|wget|node-fetch|undici|got\/|python|requests|httpx|aiohttp|postman|insomnia|httpie|scrapy|okhttp|go-http-client|java\/|libwww|headless|puppeteer|playwright|phantomjs)/i;

    const isAutomatedClient = !userAgent || automatedUaRegex.test(userAgent) || !userAgent.includes('Mozilla/');
    const isValidScriptRequest = secFetchDest === 'script' && secFetchSite === 'same-origin';
    const isAllowedReferer = allowedRefererPrefixes.some((prefix) => refererHeader.includes(prefix));
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);

    if (isAutomatedClient || !isValidScriptRequest || !isAllowedReferer || !sessionUser) {
      return false;
    }
    if (requireAdmin && !isExclusiveAdminSession(sessionUser)) {
      return false;
    }
    return true;
  }

  // daftar seluruh es module frontend terproteksi beserta izin referer dan peran aksesnya
  const PROTECTED_FRONTEND_MODULES = {
    '/shared.js': { file: 'shared.js', referers: ['/dashboard', '/chat', '/developer'], adminOnly: false },
    '/charts.js': { file: 'charts.js', referers: ['/dashboard'], adminOnly: false },
    '/csai.js': { file: 'csai.js', referers: ['/dashboard'], adminOnly: false },
    '/manage.js': { file: 'manage.js', referers: ['/dashboard'], adminOnly: false },
    '/dashboard-ui.js': { file: 'dashboard-ui.js', referers: ['/dashboard'], adminOnly: false },
    '/dashboard.js': { file: 'dashboard.js', referers: ['/dashboard'], adminOnly: false },
    '/chat-state.js': { file: 'chat-state.js', referers: ['/chat'], adminOnly: false },
    '/chat-media.js': { file: 'chat-media.js', referers: ['/chat'], adminOnly: false },
    '/chat-ui.js': { file: 'chat-ui.js', referers: ['/chat'], adminOnly: false },
    '/chat.js': { file: 'chat.js', referers: ['/chat'], adminOnly: false },
    '/developer.js': { file: 'developer.js', referers: ['/developer'], adminOnly: true }
  };

  // memproteksi seluruh es module frontend agar hanya dimuat oleh halaman terautentikasi
  app.get(Object.keys(PROTECTED_FRONTEND_MODULES), (request, response) => {
    const moduleMeta = PROTECTED_FRONTEND_MODULES[request.path];
    if (!moduleMeta || !verifyProtectedFrontendScriptRequest(request, moduleMeta.referers, moduleMeta.adminOnly)) {
      return response.status(403).type('text/plain').send('403 Forbidden');
    }

    response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('Expires', '0');
    return response.sendFile(path.join(PUBLIC_ROOT_DIR, moduleMeta.file));
  });

  // memproteksi /music-player.js setara es module frontend terautentikasi
  app.get('/music-player.js', (request, response) => {
    if (!verifyProtectedFrontendScriptRequest(request, ['/dashboard', '/chat'], false)) {
      return response.status(403).type('text/plain').send('403 Forbidden');
    }

    response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('Expires', '0');
    return response.sendFile(path.join(PUBLIC_ROOT_DIR, 'music-player.js'));
  });

  // melayani stylesheet tailwind terkompilasi dengan tipe mime dan cache kontrol eksplisit
  app.get('/tailwind-compiled.css', (_request, response) => {
    response.setHeader('Content-Type', 'text/css; charset=utf-8');
    response.setHeader('Cache-Control', 'public, max-age=86400');
    return response.sendFile(path.join(PUBLIC_ROOT_DIR, 'tailwind-compiled.css'));
  });

  const IMMUTABLE_VENDOR_ASSETS = new Set(['chart.js', 'xu-splash.js']);

  app.use(express.static(PUBLIC_ROOT_DIR, {
    index: false,
    setHeaders(res, filePath) {
      if (IMMUTABLE_VENDOR_ASSETS.has(path.basename(filePath))) {
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      }
    }
  }));

  app.get('/api/auth/config', (_request, response) => {
    response.status(200).json({
      googleClientId: GOOGLE_CLIENT_ID,
      volumePath: SESSIONS_VOLUME_ROOT,
      pluginsPath: PLUGINS_ROOT_DIR
    });
  });

  app.post('/api/auth/google', async (request, response) => {
    try {
      const verifiedUser = await verifyGoogleCredentialToken(request.body?.credential);
      setSessionCookie(request, response, createSignedSessionToken(verifiedUser));
      response.status(200).json({ isAuthenticated: true, user: verifiedUser });
    } catch (authError) {
      response.status(401).json({ isAuthenticated: false, errorMessage: authError.message });
    }
  });

  // login akun lokal menggunakan email dan kata sandi
  app.post('/api/auth/login', (request, response) => {
    try {
      const verifiedUser = loginLocalEmailAccount({
        email: request.body?.email,
        password: request.body?.password
      });
      setSessionCookie(request, response, createSignedSessionToken(verifiedUser));
      return response.status(200).json({ isAuthenticated: true, user: verifiedUser });
    } catch (authError) {
      return response.status(401).json({ isAuthenticated: false, errorMessage: authError.message });
    }
  });

  // pendaftaran akun lokal baru dengan immediate vault sync
  app.post('/api/auth/register', async (request, response) => {
    try {
      const createdUser = registerLocalEmailAccount({
        email: request.body?.email,
        password: request.body?.password
      });
      await flushDatabaseToVaultImmediate();
      setSessionCookie(request, response, createSignedSessionToken(createdUser));
      return response.status(201).json({ isAuthenticated: true, user: createdUser });
    } catch (registerError) {
      return response.status(400).json({ isAuthenticated: false, errorMessage: registerError.message });
    }
  });

  app.get('/api/auth/me', (request, response) => {
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);
    if (!sessionUser) return response.status(401).json({ isAuthenticated: false });
    return response.status(200).json({
      isAuthenticated: true,
      isAdmin: isExclusiveAdminSession(sessionUser),
      user: sessionUser
    });
  });

  app.post('/api/auth/logout', (request, response) => {
    clearSessionCookie(request, response);
    response.status(200).json({ isLoggedOut: true });
  });

  // mengganti kata sandi akun lokal dengan immediate vault sync
  app.post('/api/auth/password/change', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const updated = changeLocalAccountPassword({
        userId: request.sessionUser.googleId,
        email: request.sessionUser.email,
        currentPassword: request.body?.currentPassword,
        newPassword: request.body?.newPassword
      });
      await flushDatabaseToVaultImmediate();
      return response.status(200).json({
        isSuccess: true,
        email: updated.email,
        message: GLOBAL_MESSAGES.success.passwordUpdated
      });
    } catch (changeErr) {
      return response.status(400).json({ isSuccess: false, errorMessage: changeErr.message });
    }
  });

  // meminta kode otp reset password yang dikirim ke nomor whatsapp owner terdaftar
  app.post('/api/auth/password/request-otp', async (request, response) => {
    try {
      const normalizedEmail = String(request.body?.email || '').trim().toLowerCase();
      if (!normalizedEmail) {
        return response.status(400).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.emailRequired });
      }

      const account = findAuthAccountByEmail(normalizedEmail);
      if (!account) {
        return response.status(404).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.localEmailNotRegistered });
      }

      const userDb = readBotDatabase(account.userId);
      const registeredOwners = [
        ...(Array.isArray(userDb.settings?.owners) ? userDb.settings.owners : []),
        userDb.phoneNumber
      ]
        .map((n) => String(n || '').replace(/\D/g, ''))
        .filter((n) => n.length >= 8);

      const targetPhone = registeredOwners[0];
      if (!targetPhone) {
        return response.status(400).json({
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.noPhoneForOtp
        });
      }

      const otpRecord = createPasswordResetOtp({
        email: normalizedEmail,
        userId: account.userId,
        targetPhone
      });

      const sendResult = await sendSystemOtpWhatsAppMessage(activeSocketIoServer, {
        preferredUserId: account.userId,
        targetPhone: otpRecord.targetPhone,
        email: normalizedEmail,
        otpCode: otpRecord.otpCode
      });

      if (!sendResult.isSuccess) {
        return response.status(503).json({ isSuccess: false, errorMessage: sendResult.errorMessage });
      }

      const maskedPhone = `${targetPhone.slice(0, 4)}****${targetPhone.slice(-3)}`;
      return response.status(200).json({
        isSuccess: true,
        maskedPhone,
        expiresAt: otpRecord.expiresAt,
        message: formatMsg(GLOBAL_MESSAGES.success.otpSent, { maskedPhone })
      });
    } catch (otpErr) {
      return response.status(400).json({ isSuccess: false, errorMessage: otpErr.message });
    }
  });

  // memverifikasi otp whatsapp dan menyimpan kata sandi baru
  app.post('/api/auth/password/verify-otp', async (request, response) => {
    try {
      const result = verifyAndResetPasswordWithOtp({
        email: request.body?.email,
        otpCode: request.body?.otpCode,
        newPassword: request.body?.newPassword
      });
      await flushDatabaseToVaultImmediate();
      return response.status(200).json({
        isSuccess: true,
        email: result.email,
        message: GLOBAL_MESSAGES.success.passwordReset
      });
    } catch (verifyErr) {
      return response.status(400).json({ isSuccess: false, errorMessage: verifyErr.message });
    }
  });

  // mengirim pesan whatsapp eksternal berbasis api key per user
  app.post('/api/v1/gateway/send', async (request, response) => {
    try {
      const authHeader = String(request.headers.authorization || '').trim();
      const bearerKey = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      const rawApiKey = String(request.headers['x-api-key'] || request.headers['apikey'] || bearerKey || '').trim();

      if (!rawApiKey) {
        return response.status(401).json({
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.apiKeyRequired
        });
      }

      const ownerMatch = findUserByApiKey(rawApiKey);
      if (!ownerMatch) {
        return response.status(403).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.apiKeyInvalid });
      }

      if (isBotSubscriptionExpired(ownerMatch.googleUserId, ownerMatch.userDatabase)) {
        return response.status(402).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.subscriptionExpired });
      }

      const resolvedMediaUrl = request.body?.mediaUrl || request.body?.imageUrl || '';
      const resolvedMediaBase64 = request.body?.mediaBase64 || request.body?.imageBase64 || '';
      const resolvedMediaType = String(
        request.body?.mediaType || ((resolvedMediaUrl || resolvedMediaBase64) ? 'image' : 'text')
      ).trim().toLowerCase();

      const sendResult = await sendDirectWhatsAppMessage(activeSocketIoServer, ownerMatch.googleUserId, {
        targetJid: request.body?.targetJid || request.body?.to || request.body?.number,
        mediaType: resolvedMediaType,
        message: request.body?.message || request.body?.text,
        caption: request.body?.caption,
        mediaUrl: resolvedMediaUrl,
        mediaBase64: resolvedMediaBase64,
        ptt: Boolean(request.body?.ptt),
        fileName: request.body?.fileName,
        mimetype: request.body?.mimetype,
        location: request.body?.location,
        contact: request.body?.contact,
        mentionAll: Boolean(request.body?.mentionAll),
        sourceRoute: '/api/v1/gateway/send'
      });

      if (!sendResult.isSuccess) {
        return response.status(400).json(sendResult);
      }

      const updatedStats = recordApiKeyUsage(ownerMatch.googleUserId);
      return response.status(200).json({
        isSuccess: true,
        targetJid: sendResult.targetJid,
        messageId: sendResult.messageId,
        apiKeyStats: updatedStats
      });
    } catch (gatewayErr) {
      return response.status(500).json({ isSuccess: false, errorMessage: gatewayErr.message });
    }
  });

  // memproteksi endpoint manajemen api key agar hanya aktif saat bot terhubung
  app.get('/api/gateway/key', requireAuthenticatedUserApi, (request, response) => {
    const userId = request.sessionUser.googleId;
    const activeSession = activeBotSessions.get(userId);
    const isConnected = Boolean(activeSession && activeSession.status === 'CONNECTED' && activeSession.socketInstance);
    const userDb = readBotDatabase(userId);
    return response.status(200).json({
      isSuccess: true,
      isBotConnected: isConnected,
      apiKey: isConnected ? (userDb.apiKey || null) : null,
      apiKeyStats: userDb.apiKeyStats || { createdAt: 0, lastUsedAt: 0, totalCalls: 0 }
    });
  });

  app.post('/api/gateway/key/generate', requireAuthenticatedUserApi, async (request, response) => {
    const userId = request.sessionUser.googleId;
    const activeSession = activeBotSessions.get(userId);
    if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
      return response.status(409).json({
        isSuccess: false,
        errorMessage: GLOBAL_MESSAGES.errors.botOfflineConnectFirst
      });
    }
    const generated = generateUserApiKey(userId);
    await flushDatabaseToVaultImmediate();
    return response.status(200).json({ isSuccess: true, ...generated });
  });

  app.delete('/api/gateway/key', requireAuthenticatedUserApi, async (request, response) => {
    const userId = request.sessionUser.googleId;
    const activeSession = activeBotSessions.get(userId);
    if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
      return response.status(409).json({
        isSuccess: false,
        errorMessage: GLOBAL_MESSAGES.errors.botOfflineConnectFirst
      });
    }
    revokeUserApiKey(userId);
    await flushDatabaseToVaultImmediate();
    return response.status(200).json({ isSuccess: true, apiKey: null });
  });

  // menukarkan kode voucher trial atau perpanjangan oleh user
  app.post('/api/vouchers/redeem', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const redeemed = redeemVoucherForUser(request.sessionUser.googleId, request.body?.code);
      await flushDatabaseToVaultImmediate();
      emitUserStatsSnapshot(activeSocketIoServer, request.sessionUser.googleId, redeemed.userDatabase);
      emitAdminGlobalSessionsSnapshot(activeSocketIoServer);
      if (activeSocketIoServer) {
        activeSocketIoServer.to('platform_admins').emit('admin:vouchers:data', listVouchers());
      }
      return response.status(200).json({
        isSuccess: true,
        addedDays: redeemed.addedDays,
        subscription: redeemed.userDatabase.subscription
      });
    } catch (redeemErr) {
      return response.status(400).json({ isSuccess: false, errorMessage: redeemErr.message });
    }
  });

  // membersihkan cache pre-key sesi baileys milik user tanpa menghapus creds.json
  app.post('/api/session/clear-prekeys', requireAuthenticatedUserApi, (request, response) => {
    const result = clearUserSessionPreKeys(activeSocketIoServer, request.sessionUser.googleId);
    if (!result.isSuccess) {
      return response.status(400).json(result);
    }
    return response.status(200).json(result);
  });

  // mengambil konfigurasi grup terbaru khusus milik akun bot aktif secara sinkron untuk modal group control
  app.get('/api/manage/group-config', requireAuthenticatedUserApi, (request, response) => {
    try {
      const groupJid = String(request.query?.jid || '').trim();
      if (!groupJid.endsWith('@g.us')) {
        return response.status(400).json({ isSuccess: false, errorMessage: 'JID grup tidak valid.' });
      }
      const config = getScopedGroupConfigForBot(request.sessionUser.googleId, groupJid);
      return response.status(200).json({ isSuccess: true, jid: groupJid, config });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err?.message || 'Gagal memuat kontrol grup.' });
    }
  });

  // menyimpan konfigurasi grup terisolasi per akun dan menerapkan langsung ke bot tanpa restart
  app.post('/api/manage/group-config', requireAuthenticatedUserApi, (request, response) => {
    try {
      const userId = request.sessionUser.googleId;
      const payload = request.body && typeof request.body === 'object' ? request.body : {};
      const groupJid = String(payload.jid || '').trim();
      if (!groupJid.endsWith('@g.us')) {
        return response.status(400).json({ isSuccess: false, errorMessage: 'JID grup tidak valid.' });
      }

      const saved = saveScopedGroupConfigForBot(userId, groupJid, payload, activeCoreModules);
      if (!saved) {
        return response.status(400).json({ isSuccess: false, errorMessage: 'Gagal menyimpan konfigurasi grup.' });
      }

      setSessionConfig(userId, saved.userDatabase);
      if (activeSocketIoServer) {
        emitUserStatsSnapshot(activeSocketIoServer, userId, saved.userDatabase);
        activeSocketIoServer.to(`user_${userId}`).emit('manage:group:config:saved', {
          isSuccess: true,
          jid: groupJid,
          config: saved.expanded
        });
        emitTerminalLog(
          activeSocketIoServer,
          userId,
          'SUCCESS',
          formatMsg(GLOBAL_MESSAGES.logs.groupConfigSaved, { groupId: groupJid.split('@')[0] })
        );
      }

      return response.status(200).json({
        isSuccess: true,
        jid: groupJid,
        config: saved.expanded
      });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err?.message || 'Gagal menyimpan kontrol grup.' });
    }
  });

  // memperpanjang masa aktif user target oleh admin dengan immediate vault sync dan audit log
  app.post('/api/admin/subscription/extend', requireExclusiveAdminApi, async (request, response) => {
    try {
      const targetGoogleId = String(request.body?.googleUserId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
      const durationDays = Number(request.body?.durationDays || 0);

      if (!targetGoogleId) {
        return response.status(400).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidTargetGoogleId });
      }
      if (![7, 30, 90].includes(durationDays)) {
        return response.status(400).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidExtendDuration });
      }

      const updatedDb = extendUserSubscriptionAtomic(targetGoogleId, durationDays);
      appendPlatformAuditLog({
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer',
        actorRole: 'DEVELOPER',
        category: 'SUBSCRIPTION',
        action: 'EXTEND_SUBSCRIPTION',
        target: targetGoogleId,
        detail: formatMsg(GLOBAL_MESSAGES.audit.extendSubscription, {
          days: durationDays,
          plan: updatedDb.subscription?.plan || 'Pro'
        })
      });
      await flushDatabaseToVaultImmediate();
      emitUserStatsSnapshot(activeSocketIoServer, targetGoogleId, updatedDb);
      emitAdminGlobalSessionsSnapshot(activeSocketIoServer);

      return response.status(200).json({
        isSuccess: true,
        googleUserId: targetGoogleId,
        subscription: updatedDb.subscription
      });
    } catch (extendError) {
      return response.status(500).json({ isSuccess: false, errorMessage: extendError.message });
    }
  });

  // manajemen crud kode voucher oleh admin
  app.get('/api/admin/vouchers', requireExclusiveAdminApi, (_request, response) => {
    return response.status(200).json({ isSuccess: true, vouchers: listVouchers() });
  });

  app.post('/api/admin/vouchers', requireExclusiveAdminApi, async (request, response) => {
    try {
      const created = createVoucher({
        code: request.body?.code,
        durationDays: request.body?.durationDays,
        planName: request.body?.planName,
        maxUses: request.body?.maxUses,
        expiresAt: request.body?.expiresAt
      });
      await flushDatabaseToVaultImmediate();
      const latestList = listVouchers();
      if (activeSocketIoServer) {
        activeSocketIoServer.to('platform_admins').emit('admin:vouchers:data', latestList);
      }
      return response.status(201).json({ isSuccess: true, voucher: created, vouchers: latestList });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  app.patch('/api/admin/vouchers/:code', requireExclusiveAdminApi, async (request, response) => {
    try {
      const updated = updateVoucher(request.params.code, request.body || {});
      await flushDatabaseToVaultImmediate();
      const latestList = listVouchers();
      if (activeSocketIoServer) {
        activeSocketIoServer.to('platform_admins').emit('admin:vouchers:data', latestList);
      }
      return response.status(200).json({ isSuccess: true, voucher: updated, vouchers: latestList });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  app.delete('/api/admin/vouchers/:code', requireExclusiveAdminApi, async (request, response) => {
    const deleted = deleteVoucher(request.params.code);
    if (!deleted) {
      return response.status(404).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.voucherNotFound });
    }
    await flushDatabaseToVaultImmediate();
    const latestList = listVouchers();
    if (activeSocketIoServer) {
      activeSocketIoServer.to('platform_admins').emit('admin:vouchers:data', latestList);
    }
    return response.status(200).json({ isSuccess: true, vouchers: latestList });
  });

  // menyinkronkan perpanjangan paket lunas ke supabase vault dan dashboard socket
  async function syncPaidQrisOrderRealtime(orderResult) {
    if (!orderResult?.isSuccess || !orderResult?.newlyPaid) return;
    await flushDatabaseToVaultImmediate();
    const targetUserId = orderResult.googleUserId || orderResult.order?.googleUserId;
    if (targetUserId && activeSocketIoServer) {
      const latestDb = orderResult.userDatabase || readBotDatabase(targetUserId);
      emitUserStatsSnapshot(activeSocketIoServer, targetUserId, latestDb);
      emitAdminGlobalSessionsSnapshot(activeSocketIoServer);
    }
  }

  // membuat transaksi auto-checkout qris tako
  app.post('/api/payment/qris/create', requireAuthenticatedUserApi, async (req, res) => {
    try {
      const packageId = String(req.body?.packageId || '').trim();
      const result = await createQrisOrder(req.sessionUser.googleId, packageId);
      return res.status(result.isSuccess ? 200 : (result.statusCode || 400)).json(result);
    } catch (err) {
      return res.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengecek status transaksi qris dengan fallback otomatis ke api tako
  app.get('/api/payment/qris/status/:orderId', requireAuthenticatedUserApi, async (req, res) => {
    try {
      const result = await getQrisOrderStatus(req.params.orderId, req.sessionUser.googleId);
      if (result.isSuccess && result.newlyPaid) {
        await syncPaidQrisOrderRealtime(result);
      }
      return res.status(result.isSuccess ? 200 : 404).json(result);
    } catch (err) {
      return res.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // menerima webhook callback pembayaran lunas dari tako dengan validasi hmac sha-256
  app.post('/api/payment/qris/webhook', async (req, res) => {
    try {
      const result = handleTakoWebhookPayload({
        rawBody: req.rawBody,
        body: req.body,
        signatureHeader: req.headers['x-tako-signature']
      });
      if (result.isSuccess && result.newlyPaid) {
        await syncPaidQrisOrderRealtime(result);
      }
      return res.status(result.statusCode || (result.isSuccess ? 200 : 400)).json(result);
    } catch (err) {
      return res.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengambil riwayat transaksi qris milik user
  app.get('/api/payment/qris/history', requireAuthenticatedUserApi, (req, res) => {
    const result = listUserQrisOrders(req.sessionUser.googleId);
    return res.status(200).json(result);
  });

  // membatalkan transaksi qris yang masih pending
  app.post('/api/payment/qris/cancel/:orderId', requireAuthenticatedUserApi, (req, res) => {
    const result = cancelQrisOrder(req.params.orderId, req.sessionUser.googleId);
    return res.status(result.isSuccess ? 200 : 400).json(result);
  });

  // mengambil katalog paket qris aktif
  app.get('/api/payment/qris/packages', requireAuthenticatedUserApi, (_req, res) => {
    return res.status(200).json({ isSuccess: true, packages: Object.values(PACKAGE_CATALOG) });
  });

  // monitor sesi global terpusat dan kontrol batas maksimal slot bot server
  app.get('/api/admin/sessions', requireExclusiveAdminApi, (_request, response) => {
    const monitor = getAllUsersGlobalMonitorSnapshot(activeBotSessions);
    return response.status(200).json({ isSuccess: true, ...monitor });
  });

  app.get('/api/admin/settings/max-bots', requireExclusiveAdminApi, (_request, response) => {
    const botSlots = getBotSlotCapacityStatus(activeBotSessions);
    return response.status(200).json({
      isSuccess: true,
      maxBotUsers: getPlatformMaxBotUsers(),
      botSlots
    });
  });

  app.post('/api/admin/settings/max-bots', requireExclusiveAdminApi, async (request, response) => {
    try {
      const updatedMax = setPlatformMaxBotUsers(request.body?.maxBotUsers);
      appendPlatformAuditLog({
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer',
        actorRole: 'DEVELOPER',
        category: 'SYSTEM',
        action: 'UPDATE_MAX_BOT_USERS',
        target: 'platformSettings.maxBotUsers',
        detail: `Batas maksimal slot bot server diubah menjadi ${updatedMax === 0 ? 'Tanpa Batas (0)' : updatedMax}.`
      });
      await flushDatabaseToVaultImmediate();
      const botSlots = getBotSlotCapacityStatus(activeBotSessions);
      emitAdminGlobalSessionsSnapshot(activeSocketIoServer);
      return response.status(200).json({
        isSuccess: true,
        maxBotUsers: updatedMax,
        botSlots
      });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  app.post('/api/admin/sessions/action', requireExclusiveAdminApi, async (request, response) => {
    try {
      const actionResult = await executeAdminSessionControlAction({
        action: request.body?.action,
        targetUserIds: request.body?.userIds || request.body?.userId,
        durationDays: request.body?.durationDays
      });
      return response.status(200).json({ isSuccess: true, ...actionResult });
    } catch (actionErr) {
      return response.status(400).json({ isSuccess: false, errorMessage: actionErr.message });
    }
  });

  // memicu pengiriman auto-backup zip ke whatsapp admin secara manual
  app.post('/api/admin/backup/run', requireExclusiveAdminApi, async (_request, response) => {
    const result = await runScheduledBackupNow();
    return response.status(result.isSuccess ? 200 : 500).json(result);
  });

  // memeriksa status sinkronisasi supabase private vault
  app.get('/api/admin/vault/status', requireExclusiveAdminApi, (_request, response) => {
    return response.status(200).json({ isSuccess: true, vault: getVaultSyncStatus() });
  });

  // memaksa sinkronisasi penuh database.json, plugins, dan konfigurasi ke supabase vault
  app.post('/api/admin/vault/sync', requireExclusiveAdminApi, async (_request, response) => {
    try {
      const result = await syncAllVaultDataNow('manual');
      return response.status(200).json(result);
    } catch (vaultErr) {
      return response.status(500).json({ isSuccess: false, errorMessage: vaultErr.message });
    }
  });

  // mengambil daftar pengumuman global
  app.get('/api/admin/announcements', requireExclusiveAdminApi, (_request, response) => {
    return response.status(200).json({
      isSuccess: true,
      announcements: getGlobalAnnouncements()
    });
  });

  // menerbitkan pengumuman baru sekaligus menyiarkan notifikasi web push ke semua perangkat
  app.post('/api/admin/announcements', requireExclusiveAdminApi, async (request, response) => {
    try {
      const title = String(request.body?.title || '').trim();
      const category = String(request.body?.category || 'INFO').toUpperCase();
      const text = String(request.body?.text || '').trim();
      const sendPush = request.body?.sendPush !== false;

      if (!text) {
        return response.status(400).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.announcementTextRequired });
      }

      const created = addGlobalAnnouncement({ title, category, text });
      const pushStats = await broadcastAnnouncementsUpdate(activeSocketIoServer, created.list, created.item, sendPush);

      return response.status(200).json({
        isSuccess: true,
        announcement: created.item,
        announcements: created.list,
        pushSentCount: Number(pushStats?.sentCount || 0)
      });
    } catch (createError) {
      return response.status(500).json({ isSuccess: false, errorMessage: createError.message });
    }
  });

  // mengirim notifikasi web push uji coba ke perangkat developer yang sedang login
  app.post('/api/admin/push/test', requireExclusiveAdminApi, async (request, response) => {
    try {
      const targetUid = request.adminSessionUser.googleId;
      const result = await sendWebPushToUser(targetUid, {
        title: GLOBAL_MESSAGES.push.devTestTitle,
        body: GLOBAL_MESSAGES.push.devTestBody,
        tag: `dev_push_test_${Date.now()}`,
        url: '/developer'
      });
      return response.status(200).json({ isSuccess: true, ...result });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengambil daftar seluruh user whatsapp lintas bot beserta asal pemilik dan status optimasi
  app.get('/api/admin/wa-users', requireExclusiveAdminApi, (_request, response) => {
    try {
      const snapshot = getAllWhatsappUsersCrossBotSnapshot(activeBotSessions);
      return response.status(200).json({ isSuccess: true, ...snapshot });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengelola user whatsapp lintas bot sekaligus mencatat jejak audit developer
  app.post('/api/admin/wa-users/action', requireExclusiveAdminApi, async (request, response) => {
    try {
      const action = String(request.body?.action || '').trim().toLowerCase();
      const actorId = request.adminSessionUser.googleId;
      const actorName = request.adminSessionUser.fullName || 'Developer';

      if (action === 'prune_private') {
        const pruneRes = prunePrivateOnlyWhatsappUsers(activeBotSessions, activeCoreModules);
        appendPlatformAuditLog({
          actorId,
          actorName,
          actorRole: 'DEVELOPER',
          category: 'DATABASE',
          action: 'PRUNE_PRIVATE_USERS',
          target: 'global.db.users',
          detail: formatMsg(GLOBAL_MESSAGES.audit.prunePrivateUsers, { count: pruneRes.prunedCount })
        });
        await flushDatabaseToVaultImmediate();
        const latest = getAllWhatsappUsersCrossBotSnapshot(activeBotSessions);
        return response.status(200).json({
          isSuccess: true,
          action,
          prunedCount: pruneRes.prunedCount,
          ...latest
        });
      }

      if (action === 'update_status') {
        const updated = updateWhatsappUserScopedByDeveloper(
          {
            jid: request.body?.jid,
            ownerId: request.body?.ownerId,
            limit: request.body?.limit,
            premium: request.body?.premium,
            banned: request.body?.banned
          },
          activeCoreModules
        );
        appendPlatformAuditLog({
          actorId,
          actorName,
          actorRole: 'DEVELOPER',
          category: 'USER_MOD',
          action: 'UPDATE_WA_USER',
          target: String(request.body?.jid || ''),
          detail: formatMsg(GLOBAL_MESSAGES.audit.updateWaUser, {
            limit: updated.limit,
            premium: updated.premium ? 'Ya' : 'Tidak',
            banned: updated.banned ? 'Ya' : 'Tidak'
          })
        });
        const latest = getAllWhatsappUsersCrossBotSnapshot(activeBotSessions);
        return response.status(200).json({
          isSuccess: true,
          action,
          updated,
          ...latest
        });
      }

      if (action === 'delete_user') {
        const deleted = deleteWhatsappUserGlobalByDeveloper(request.body?.jid, activeCoreModules);
        appendPlatformAuditLog({
          actorId,
          actorName,
          actorRole: 'DEVELOPER',
          category: 'USER_MOD',
          action: 'DELETE_WA_USER',
          target: deleted.deletedJid,
          detail: formatMsg(GLOBAL_MESSAGES.audit.deleteWaUser, { number: deleted.number })
        });
        await flushDatabaseToVaultImmediate();
        const latest = getAllWhatsappUsersCrossBotSnapshot(activeBotSessions);
        return response.status(200).json({
          isSuccess: true,
          action,
          deleted,
          ...latest
        });
      }

      return response.status(400).json({
        isSuccess: false,
        errorMessage: GLOBAL_MESSAGES.errors.invalidWaUserAction
      });
    } catch (actionErr) {
      return response.status(400).json({ isSuccess: false, errorMessage: actionErr.message });
    }
  });

  // mengambil snapshot live queue, memori, soket aktif, dan status circuit breaker
  app.get('/api/admin/inspector', requireExclusiveAdminApi, (_request, response) => {
    try {
      const inspector = getRuntimeQueueAndMemoryInspectorSnapshot();
      return response.status(200).json({ isSuccess: true, inspector });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // membersihkan cache ram sementara dan memicu gc secara manual dari panel developer
  app.post('/api/admin/inspector/clear-cache', requireExclusiveAdminApi, (request, response) => {
    try {
      const result = clearRuntimeMemoryCaches({
        clearInbox: request.body?.clearInbox !== false,
        clearLogs: Boolean(request.body?.clearLogs),
        clearBreakers: Boolean(request.body?.clearBreakers)
      });
      appendPlatformAuditLog({
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer',
        actorRole: 'DEVELOPER',
        category: 'SYSTEM',
        action: 'CLEAR_RUNTIME_CACHE',
        target: 'RAM',
        detail: formatMsg(GLOBAL_MESSAGES.audit.clearRuntimeCache, {
          beforeRss: result.beforeRssMb,
          afterRss: result.afterRssMb,
          inboxCount: result.clearedInboxUsers,
          cooldownCount: result.clearedCooldowns
        })
      });
      const inspector = getRuntimeQueueAndMemoryInspectorSnapshot();
      return response.status(200).json({ isSuccess: true, result, inspector });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mereset status circuit breaker pada sesi tertentu atau seluruh sesi
  app.post('/api/admin/inspector/reset-breaker', requireExclusiveAdminApi, (request, response) => {
    try {
      const targetUserId = String(request.body?.googleUserId || '').trim();
      const resetRes = resetSessionCircuitBreaker(targetUserId);
      appendPlatformAuditLog({
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer',
        actorRole: 'DEVELOPER',
        category: 'SYSTEM',
        action: 'RESET_CIRCUIT_BREAKER',
        target: targetUserId || 'ALL_SESSIONS',
        detail: formatMsg(GLOBAL_MESSAGES.audit.resetCircuitBreaker, { count: resetRes.clearedCount })
      });
      const inspector = getRuntimeQueueAndMemoryInspectorSnapshot();
      return response.status(200).json({ isSuccess: true, ...resetRes, inspector });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengambil laporan kesehatan database dan daftar snapshot tersimpan
  app.get('/api/admin/db-health', requireExclusiveAdminApi, (_request, response) => {
    try {
      const data = getDatabaseHealthAndSnapshots();
      return response.status(200).json({ isSuccess: true, ...data });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // membuat snapshot database baru secara manual dari panel developer
  app.post('/api/admin/db-snapshots/create', requireExclusiveAdminApi, async (request, response) => {
    try {
      const snapshot = createDatabaseSnapshot({
        label: request.body?.label,
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer'
      });
      appendPlatformAuditLog({
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer',
        actorRole: 'DEVELOPER',
        category: 'DATABASE',
        action: 'CREATE_SNAPSHOT',
        target: snapshot.id,
        detail: formatMsg(GLOBAL_MESSAGES.audit.createSnapshot, {
          label: snapshot.label,
          sizeLabel: snapshot.totalSizeLabel
        })
      });
      await flushDatabaseToVaultImmediate();
      const latest = getDatabaseHealthAndSnapshots();
      return response.status(201).json({ isSuccess: true, snapshot, ...latest });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // melakukan rollback database ke snapshot terpilih dengan pemulihan cache ram instan
  app.post('/api/admin/db-snapshots/:id/rollback', requireExclusiveAdminApi, async (request, response) => {
    try {
      const result = await rollbackDatabaseToSnapshot(request.params.id, activeCoreModules, {
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer'
      });
      emitAdminGlobalSessionsSnapshot(activeSocketIoServer);
      return response.status(200).json({ isSuccess: true, ...result });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // menghapus satu snapshot database berdasarkan id
  app.delete('/api/admin/db-snapshots/:id', requireExclusiveAdminApi, (request, response) => {
    try {
      const deleted = deleteDatabaseSnapshotById(request.params.id);
      if (!deleted) {
        return response.status(404).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.snapshotNotFound });
      }
      appendPlatformAuditLog({
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer',
        actorRole: 'DEVELOPER',
        category: 'DATABASE',
        action: 'DELETE_SNAPSHOT',
        target: String(request.params.id || ''),
        detail: GLOBAL_MESSAGES.audit.deleteSnapshot
      });
      const latest = getDatabaseHealthAndSnapshots();
      return response.status(200).json({ isSuccess: true, ...latest });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengambil daftar audit log aktivitas akun dan developer
  app.get('/api/admin/audit-logs', requireExclusiveAdminApi, (request, response) => {
    try {
      const logs = listPlatformAuditLogs({
        category: request.query?.category || 'ALL',
        query: request.query?.q || '',
        limit: Number(request.query?.limit || 100)
      });
      return response.status(200).json({ isSuccess: true, logs });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // membersihkan seluruh riwayat audit log lama
  app.delete('/api/admin/audit-logs', requireExclusiveAdminApi, (request, response) => {
    try {
      const logs = clearPlatformAuditLogs({
        actorId: request.adminSessionUser.googleId,
        actorName: request.adminSessionUser.fullName || 'Developer'
      });
      return response.status(200).json({ isSuccess: true, logs });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengambil daftar saran fitur milik user yang sedang login
  app.get('/api/suggestions/mine', requireAuthenticatedUserApi, (request, response) => {
    const suggestions = listFeatureSuggestions(request.sessionUser.googleId);
    return response.status(200).json({ isSuccess: true, suggestions });
  });

  // mengirim saran fitur atau kode plugin baru dari dashboard user dan memberi tahu developer
  app.post('/api/suggestions', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const userId = request.sessionUser.googleId;
      const profile = getOrSyncUserProfile(request.sessionUser, isExclusiveAdminSession(request.sessionUser));
      const created = createFeatureSuggestion({
        userId,
        userName: profile?.displayName || request.sessionUser.fullName || 'Member',
        botType: request.body?.botType,
        featureName: request.body?.featureName,
        submissionMode: request.body?.submissionMode,
        description: request.body?.description,
        pluginCode: request.body?.pluginCode
      });

      if (activeSocketIoServer) {
        activeSocketIoServer.to('platform_admins').emit('suggestions:new', created);
      }

      sendWebPushToUser(EXCLUSIVE_ADMIN_GOOGLE_ID, {
        title: formatMsg(GLOBAL_MESSAGES.push.newSuggestionTitle, { featureName: created.featureName }),
        body: formatMsg(GLOBAL_MESSAGES.push.newSuggestionBody, {
          userName: created.userName,
          botTypeLabel: created.botType === 'private_bot' ? 'Private Bot' : 'Xu Bot'
        }),
        tag: `sug_new_${created.id}`,
        url: '/developer'
      }).catch(() => {});

      return response.status(201).json({
        isSuccess: true,
        suggestion: created,
        suggestions: listFeatureSuggestions(userId)
      });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengambil seluruh saran fitur user untuk ditinjau pada halaman developer
  app.get('/api/admin/suggestions', requireExclusiveAdminApi, (_request, response) => {
    return response.status(200).json({
      isSuccess: true,
      suggestions: listFeatureSuggestions('')
    });
  });

  // menyetujui atau menolak saran fitur lalu mengirim notifikasi socket dan web push ke pengirim
  app.post('/api/admin/suggestions/:id/review', requireExclusiveAdminApi, async (request, response) => {
    try {
      const reviewerName = request.adminSessionUser.givenName || request.adminSessionUser.fullName || 'Developer';
      const updated = reviewFeatureSuggestion(request.params.id, {
        status: request.body?.status,
        reason: request.body?.reason,
        reviewerName
      });
      await flushDatabaseToVaultImmediate();

      const isApproved = updated.status === 'APPROVED';
      const statusTitle = isApproved
        ? formatMsg(GLOBAL_MESSAGES.push.suggestionApprovedTitle, { featureName: updated.featureName })
        : formatMsg(GLOBAL_MESSAGES.push.suggestionRejectedTitle, { featureName: updated.featureName });
      const statusBody = updated.reviewReason
        ? formatMsg(GLOBAL_MESSAGES.push.suggestionReviewNote, { reason: updated.reviewReason })
        : (isApproved ? GLOBAL_MESSAGES.push.suggestionApprovedDefault : GLOBAL_MESSAGES.push.suggestionRejectedDefault);

      if (activeSocketIoServer && updated.userId) {
        activeSocketIoServer.to(`user_${updated.userId}`).emit('suggestion:reviewed', updated);
      }

      const pushStats = await sendWebPushToUser(updated.userId, {
        title: statusTitle,
        body: statusBody.slice(0, 180),
        tag: `sug_rev_${updated.id}`,
        url: '/dashboard'
      }).catch(() => ({ sentCount: 0 }));

      return response.status(200).json({
        isSuccess: true,
        suggestion: updated,
        suggestions: listFeatureSuggestions(''),
        pushSentCount: Number(pushStats?.sentCount || 0)
      });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // menghapus satu pengumuman berdasarkan id
  app.delete('/api/admin/announcements/:id', requireExclusiveAdminApi, (request, response) => {
    try {
      const updatedList = deleteGlobalAnnouncementById(request.params.id);
      if (!updatedList) {
        return response.status(404).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.announcementNotFound });
      }

      broadcastAnnouncementsUpdate(activeSocketIoServer, updatedList, null, false);

      return response.status(200).json({
        isSuccess: true,
        announcements: updatedList
      });
    } catch (deleteError) {
      return response.status(500).json({ isSuccess: false, errorMessage: deleteError.message });
    }
  });

  // membersihkan seluruh pengumuman dari database.json
  app.delete('/api/admin/announcements', requireExclusiveAdminApi, (_request, response) => {
    try {
      const emptyList = clearAllGlobalAnnouncements();
      broadcastAnnouncementsUpdate(activeSocketIoServer, emptyList, null, false);

      return response.status(200).json({
        isSuccess: true,
        announcements: emptyList
      });
    } catch (clearError) {
      return response.status(500).json({ isSuccess: false, errorMessage: clearError.message });
    }
  });

  // mengunggah massal multi-file plugin .js dan arsip .zip khusus admin dengan ekstraksi location dan laporan error terpusat
  app.post(
    '/api/admin/plugins/bulk-upload',
    requireExclusiveAdminApi,
    express.json({ limit: '50mb' }),
    async (request, response) => {
      try {
        const filesPayload = Array.isArray(request.body?.files) ? request.body.files : [];
        if (filesPayload.length === 0) {
          return response.status(400).json({
            isSuccess: false,
            errorMessage: 'Pilih minimal satu file .js atau arsip .zip untuk diimpor.'
          });
        }

        const actorId = request.adminSessionUser.googleId;
        const emitLog = (uid, level, msg) => emitTerminalLog(activeSocketIoServer, uid, level, msg);

        const importResult = await bulkImportPlugins(actorId, filesPayload, emitLog);

        if (importResult.savedCount > 0) {
          const latestCatalog = await getFeatureCatalogList(true);
          await refreshGlobalFeaturesCount();
          if (activeSocketIoServer) {
            activeSocketIoServer.to('platform_admins').emit('plugin:list', getAvailablePluginsList());
            activeSocketIoServer.emit('catalog:update', latestCatalog);
            emitGlobalGatewayStatsUpdate(activeSocketIoServer, { force: true, forceRefreshFeatures: true }).catch(() => {});
          }
        }

        if (importResult.failedCount > 0 && activeSocketIoServer) {
          const summaryErrorText = importResult.failed
            .map((item, idx) => {
              const lineText = item.lineNumber ? ` (Baris ${item.lineNumber})` : '';
              return `[${idx + 1}/${importResult.failedCount}] ${item.targetPath || item.sourceName} [${item.errorType}${lineText}]\nSumber: ${item.sourceName}\nDetail: ${item.errorMessage}`;
            })
            .join('\n\n');
          emitAdminRuntimeError(
            activeSocketIoServer,
            `Bulk Import (${importResult.failedCount} Gagal / ${importResult.savedCount} Berhasil)`,
            summaryErrorText
          );
        }

        return response.status(200).json({
          ...importResult,
          plugins: getAvailablePluginsList()
        });
      } catch (err) {
        return response.status(500).json({
          isSuccess: false,
          errorMessage: err?.message || 'Failed to process plugin bulk upload.'
        });
      }
    }
  );

  // mengunduh arsip backup zip berisi database.json, tenants per-akun, dan plugins khusus admin eksklusif
  app.get('/api/backup/download', async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');

    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);
    if (!sessionUser) {
      return response.status(401).json({
        isSuccess: false,
        errorMessage: GLOBAL_MESSAGES.errors.backupAuthDenied
      });
    }

    const resolvedRole = isExclusiveAdminSession(sessionUser) ? 'admin' : 'user';
    if (resolvedRole !== 'admin') {
      return response.status(403).json({
        isSuccess: false,
        errorMessage: GLOBAL_MESSAGES.errors.backupAdminOnly
      });
    }

    try {
      const { zipSync } = await import('fflate');
      const zipEntries = {};

      if (fs.existsSync(MAIN_DATABASE_FILE_PATH)) {
        zipEntries['database.json'] = new Uint8Array(fs.readFileSync(MAIN_DATABASE_FILE_PATH));
      }

      const tenantsDirPath = path.join(SESSIONS_VOLUME_ROOT, 'tenants');
      if (fs.existsSync(tenantsDirPath)) {
        for (const tenantEntry of fs.readdirSync(tenantsDirPath, { withFileTypes: true })) {
          if (!tenantEntry.isFile() || !tenantEntry.name.endsWith('.json') || tenantEntry.name.endsWith('.tmp')) {
            continue;
          }
          const fullTenantPath = path.join(tenantsDirPath, tenantEntry.name);
          if (fs.existsSync(fullTenantPath)) {
            zipEntries[`tenants/${tenantEntry.name}`] = new Uint8Array(fs.readFileSync(fullTenantPath));
          }
        }
      }

      const pluginFiles = scanPluginFilesRecursive(PLUGINS_ROOT_DIR);
      for (const relativePath of pluginFiles) {
        const fullPluginPath = path.join(PLUGINS_ROOT_DIR, relativePath);
        if (fs.existsSync(fullPluginPath)) {
          zipEntries[`plugins/${relativePath}`] = new Uint8Array(fs.readFileSync(fullPluginPath));
        }
      }

      const archiveBuffer = Buffer.from(zipSync(zipEntries, { level: 6 }));
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

      response.setHeader('Content-Type', 'application/zip');
      response.setHeader('Content-Disposition', `attachment; filename="jadibot-backup-${stamp}.zip"`);
      return response.status(200).send(archiveBuffer);
    } catch (backupError) {
      return response.status(500).json({
        isSuccess: false,
        errorMessage: formatMsg(GLOBAL_MESSAGES.errors.backupArchiveFailed, { error: backupError.message })
      });
    }
  });

  // melayani file fallback lokal jika supabase storage tidak dikonfigurasi
  app.get('/api/uploads/:folder/:ownerId/:fileName', (request, response) => {
    const resolvedFile = resolveLocalUploadFilePath(
      request.params.folder,
      request.params.ownerId,
      request.params.fileName
    );
    if (!resolvedFile || !fs.existsSync(resolvedFile)) {
      return response.status(404).end();
    }
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return response.sendFile(resolvedFile);
  });

  // mengambil data profil akun saat ini beserta daftar url stiker user
  app.get('/api/profile/me', requireAuthenticatedUserApi, (request, response) => {
    try {
      const isAdmin = isExclusiveAdminSession(request.sessionUser);
      const profile = getOrSyncUserProfile(request.sessionUser, isAdmin);
      const stickers = getUserStickerUrls(request.sessionUser.googleId);
      return response.status(200).json({ isSuccess: true, profile, stickers, isAdmin });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // memperbarui nama akun, handle sosmed, dan avatar ke supabase
  app.post('/api/profile/update', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const userId = request.sessionUser.googleId;
      const displayName = String(request.body?.displayName || '').trim();
      const handle = request.body?.handle;
      const avatarDataUrl = String(request.body?.avatarBase64 || '').trim();

      if (displayName && displayName.length > 20) {
        return response.status(400).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.displayNameTooLong });
      }

      let uploadedAvatarUrl = undefined;
      if (avatarDataUrl) {
        const uploaded = await uploadMediaToSupabaseStorage({
          folder: 'avatars',
          ownerId: userId,
          dataUrl: avatarDataUrl,
          maxBytes: 5 * 1024 * 1024
        });
        uploadedAvatarUrl = uploaded.url;
      }

      const updatedProfile = updateUserProfileAtomic(userId, {
        displayName: displayName || undefined,
        handle: typeof handle === 'string' ? handle : undefined,
        avatarUrl: uploadedAvatarUrl
      });

      const refreshedToken = createSignedSessionToken({
        ...request.sessionUser,
        fullName: updatedProfile.displayName,
        givenName: updatedProfile.displayName,
        pictureUrl: updatedProfile.avatarUrl || request.sessionUser.pictureUrl
      });
      setSessionCookie(request, response, refreshedToken);

      if (activeSocketIoServer) {
        activeSocketIoServer.emit('community:members:update', getCommunityMembersList(onlineCommunityUserIds));
      }

      return response.status(200).json({ isSuccess: true, profile: updatedProfile });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // menghapus akun permanen dengan validasi dinamis dan immediate vault sync
  app.post('/api/account/delete', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const sessionUser = request.sessionUser;
      const isAdmin = isExclusiveAdminSession(sessionUser);
      const currentProfile = getOrSyncUserProfile(sessionUser, isAdmin);

      const expectedSessionName = String(sessionUser.fullName || sessionUser.givenName || 'User').trim();
      const expectedProfileName = String(currentProfile?.displayName || expectedSessionName).trim();
      const validExpectedPhrases = new Set([
        `confirm ${expectedSessionName}`,
        `confirm ${expectedProfileName}`
      ]);

      const providedDynamicPhrase = String(
        request.body?.verifiedDynamicPhrase || request.body?.confirmationText || ''
      ).trim();

      if (!validExpectedPhrases.has(providedDynamicPhrase)) {
        return response.status(400).json({
          isSuccess: false,
          errorMessage: formatMsg(GLOBAL_MESSAGES.errors.deleteConfirmMismatch, { name: expectedProfileName })
        });
      }

      const targetUserId = sessionUser.googleId;
      await destroyBotSession(activeSocketIoServer, activeCoreModules || {}, targetUserId, true, 'ACCOUNT_DELETED');
      deleteUserAccountPermanently(targetUserId);
      await flushDatabaseToVaultImmediate();
      onlineCommunityUserIds.delete(targetUserId);
      clearSessionCookie(request, response);

      if (activeSocketIoServer) {
        activeSocketIoServer.to(`user_${targetUserId}`).emit('auth:expired', {
          errorMessage: GLOBAL_MESSAGES.errors.accountDeletedSession
        });
        activeSocketIoServer.emit('community:members:update', getCommunityMembersList(onlineCommunityUserIds));
      }

      return response.status(200).json({ isSuccess: true, deleted: true });
    } catch (err) {
      return response.status(500).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengunggah multi-stiker ke supabase storage dan menyimpan url saja di database.json
  app.post('/api/stickers/upload', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const items = Array.isArray(request.body?.stickers) ? request.body.stickers : [];
      if (items.length === 0) {
        return response.status(400).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.stickerMinOne });
      }

      const userId = request.sessionUser.googleId;
      const uploadedStickers = [];

      for (const rawDataUrl of items.slice(0, 12)) {
        const uploaded = await uploadMediaToSupabaseStorage({
          folder: 'stickers',
          ownerId: userId,
          dataUrl: rawDataUrl,
          maxBytes: 4 * 1024 * 1024
        });
        uploadedStickers.push({ url: uploaded.url, createdAt: Date.now() });
      }

      const latestStickers = appendUserStickerUrls(userId, uploadedStickers);
      return response.status(200).json({
        isSuccess: true,
        addedCount: uploadedStickers.length,
        stickers: latestStickers
      });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // mengambil daftar url stiker milik user untuk sinkronisasi lintas perangkat
  app.get('/api/stickers/list', requireAuthenticatedUserApi, (request, response) => {
    const stickers = getUserStickerUrls(request.sessionUser.googleId);
    return response.status(200).json({ isSuccess: true, stickers });
  });

  // menghapus stiker berdasarkan id dan mengantrekan pembersihan supabase jika nol referensi
  app.delete('/api/stickers/:id', requireAuthenticatedUserApi, (request, response) => {
    const userId = request.sessionUser.googleId;
    const targetSticker = getUserStickerUrls(userId).find((item) => item?.id === request.params.id);
    const stickers = removeUserStickerUrl(userId, request.params.id);

    if (targetSticker?.url) {
      enqueuePendingMediaDeletion([targetSticker.url]);
    }

    return response.status(200).json({ isSuccess: true, stickers });
  });

  // menyimpan atau menghapus stiker dari favorit dan mengantrekan pembersihan jika nol referensi
  app.post('/api/stickers/favorite', requireAuthenticatedUserApi, (request, response) => {
    try {
      const userId = request.sessionUser.googleId;
      const stickerUrl = String(request.body?.url || '').trim();
      const action = String(request.body?.action || 'add').trim().toLowerCase();

      const isValidStickerUrl =
        /^https?:\/\/.+/i.test(stickerUrl) || stickerUrl.startsWith('/api/uploads/');
      if (!isValidStickerUrl) {
        return response.status(400).json({ isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidStickerUrl });
      }

      if (action === 'remove') {
        const updatedStickers = removeUserStickerByUrl(userId, stickerUrl);
        enqueuePendingMediaDeletion([stickerUrl]);
        return response.status(200).json({
          isSuccess: true,
          isFavorited: false,
          stickers: updatedStickers
        });
      }

      const updatedStickers = appendUserStickerUrls(userId, [
        { url: stickerUrl, createdAt: Date.now() }
      ]);
      return response.status(200).json({
        isSuccess: true,
        isFavorited: true,
        stickers: updatedStickers
      });
    } catch (favoriteErr) {
      return response.status(400).json({ isSuccess: false, errorMessage: favoriteErr.message });
    }
  });

  // mengunggah foto, video, atau pesan suara lampiran chat ke supabase storage
  app.post('/api/chat/media/upload', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const rawType = String(request.body?.mediaType || 'image').toLowerCase();
      const mediaType = rawType === 'video' ? 'video' : (rawType === 'audio' ? 'audio' : 'image');
      const folderMap = { video: 'chat-videos', audio: 'chat-audio', image: 'chat-images' };
      const limitMap = { video: 14 * 1024 * 1024, audio: 8 * 1024 * 1024, image: 6 * 1024 * 1024 };
      const uploaded = await uploadMediaToSupabaseStorage({
        folder: folderMap[mediaType],
        ownerId: request.sessionUser.googleId,
        dataUrl: request.body?.dataUrl,
        maxBytes: limitMap[mediaType]
      });
      return response.status(200).json({ isSuccess: true, mediaType, url: uploaded.url });
    } catch (err) {
      return response.status(400).json({ isSuccess: false, errorMessage: err.message });
    }
  });

  // endpoint api musik terpadu xu core
  app.get('/api/music/search', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const result = await searchMusicCatalog(request.query?.query || request.query?.q, request.query?.type || 'all');
      return response.status(200).json({ status: true, result });
    } catch (err) {
      return response.status(400).json({ status: false, message: err.message });
    }
  });

  app.get('/api/music/suggest', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const suggestions = await getMusicSuggestions(request.query?.q || request.query?.query);
      return response.status(200).json({ status: true, suggestions });
    } catch (err) {
      return response.status(500).json({ status: false, message: err.message });
    }
  });

  app.get('/api/music/album', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const result = await getMusicAlbumOrPlaylist(request.query?.id);
      return response.status(200).json({ status: true, result });
    } catch (err) {
      return response.status(400).json({ status: false, message: err.message });
    }
  });

  app.get('/api/music/artist', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const result = await getMusicArtistProfile(request.query?.id);
      return response.status(200).json({ status: true, result });
    } catch (err) {
      return response.status(400).json({ status: false, message: err.message });
    }
  });

  // menyiapkan url audio via 3 lapis fallback
  app.post('/api/music/play', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const rawTarget = String(request.body?.query || request.body?.url || request.body?.id || '').trim();
      if (!rawTarget) {
        return response.status(400).json({ status: false, message: GLOBAL_MESSAGES.errors.musicQueryRequired });
      }

      const audioMeta = await resolveMusicAudioStream(rawTarget);
      return response.status(200).json({
        status: true,
        result: {
          videoId: audioMeta.videoId,
          title: audioMeta.title || '',
          source: audioMeta.source,
          mimeType: audioMeta.mimeType || 'audio/mpeg',
          sizeBytes: audioMeta.sizeBytes || 0,
          streamUrl: `/api/music/stream?id=${encodeURIComponent(audioMeta.videoId)}`
        }
      });
    } catch (err) {
      return response.status(503).json({ status: false, message: err.message });
    }
  });

  // proxy stream audio dengan dukungan range http 206 dan fallback otomatis
  app.get('/api/music/stream', requireAuthenticatedUserApi, async (request, response) => {
    const abortController = new AbortController();
    response.on('close', () => {
      if (!response.writableEnded) abortController.abort();
    });

    try {
      const videoId = extractMusicVideoId(request.query?.id);
      if (!videoId) return response.status(400).end();

      const rangeHeader = String(request.headers.range || '').trim();
      const openUpstream = async (meta) => {
        const headers = {
          Accept: '*/*',
          ...(meta.requestHeaders || {}),
          ...(rangeHeader ? { Range: rangeHeader } : {})
        };
        return fetch(meta.downloadUrl, {
          method: 'GET',
          headers,
          redirect: 'follow',
          signal: abortController.signal
        });
      };

      const triedSources = [];
      let audioMeta = null;
      let upstreamRes = null;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (abortController.signal.aborted) return;

        try {
          audioMeta = await resolveMusicAudioStream(videoId, {
            forceRefresh: attempt > 0,
            excludeSources: triedSources
          });
        } catch {
          break;
        }

        try {
          const candidateRes = await openUpstream(audioMeta);
          const candidateType = String(candidateRes.headers.get('content-type') || '').toLowerCase();
          const isInvalidPayload = candidateType.includes('text/html') || candidateType.includes('application/json');

          if ((candidateRes.ok || candidateRes.status === 206) && candidateRes.body && !isInvalidPayload) {
            upstreamRes = candidateRes;
            break;
          }

          candidateRes.body?.cancel?.().catch(() => {});
        } catch (fetchErr) {
          if (fetchErr?.name === 'AbortError' || abortController.signal.aborted) return;
        }

        triedSources.push(audioMeta.source);
        invalidateMusicStreamCache(videoId);
      }

      if (!upstreamRes || !upstreamRes.body) {
        if (!response.headersSent) return response.status(502).end();
        return;
      }

      const contentType = upstreamRes.headers.get('content-type') || audioMeta.mimeType || 'audio/mpeg';
      const contentLength = upstreamRes.headers.get('content-length');
      const contentRange = upstreamRes.headers.get('content-range');

      response.status(upstreamRes.status === 206 ? 206 : 200);
      response.setHeader('Content-Type', contentType.includes('octet-stream') ? 'audio/mpeg' : contentType);
      response.setHeader('Accept-Ranges', 'bytes');
      response.setHeader('Cache-Control', 'private, max-age=1800');
      if (contentLength) response.setHeader('Content-Length', contentLength);
      if (contentRange) response.setHeader('Content-Range', contentRange);

      const nodeStream = Readable.fromWeb(upstreamRes.body);
      nodeStream.on('error', () => {
        if (!response.headersSent) response.status(502).end();
        else response.end();
      });
      return nodeStream.pipe(response);
    } catch (err) {
      if (err?.name === 'AbortError' || abortController.signal.aborted) return;
      if (!response.headersSent) response.status(500).end();
    }
  });

  // mengambil lirik lagu dan mendukung pembaruan paksa saat sync lyrics diklik
  app.get('/api/music/lyrics', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const allowTranscribe = request.query?.transcribe === '1' || request.query?.transcribe === 'true';
      const forceRefresh = request.query?.force === '1' || request.query?.force === 'true';
      const result = await getMusicLyrics(request.query?.id, {
        title: request.query?.title || '',
        artist: request.query?.artist || '',
        allowTranscribe,
        forceRefresh
      });
      return response.status(200).json({ status: true, result });
    } catch (err) {
      return response.status(400).json({ status: false, message: err.message });
    }
  });

  app.post('/api/music/translate', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const targetLang = String(request.body?.targetLang || 'id').trim();
      if (Array.isArray(request.body?.lines)) {
        const lines = await translateMusicLines(request.body.lines, targetLang);
        return response.status(200).json({ status: true, result: { lines } });
      }
      const translated = await translateMusicText(request.body?.text || '', targetLang);
      return response.status(200).json({ status: true, result: { translated } });
    } catch (err) {
      return response.status(500).json({ status: false, message: err.message });
    }
  });

  // menyediakan kunci publik vapid dan mendaftarkan perangkat untuk web push
  app.get('/api/push/public-key', requireAuthenticatedUserApi, (_request, response) => {
    return response.status(200).json({
      isSuccess: true,
      publicKey: WEB_PUSH_VAPID.publicKey
    });
  });

  app.post('/api/push/subscribe', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const userId = request.sessionUser.googleId;
      const totalDevices = saveUserPushSubscription(userId, request.body?.subscription);
      if (request.body?.sendWelcomePush === true) {
        sendWebPushToUser(userId, {
          title: GLOBAL_MESSAGES.push.welcomeTitle,
          body: GLOBAL_MESSAGES.push.welcomeBody,
          tag: 'xucore_push_ready',
          url: '/dashboard'
        }).catch(() => {});
      }
      return response.status(200).json({ isSuccess: true, totalDevices });
    } catch (subErr) {
      return response.status(400).json({ isSuccess: false, errorMessage: subErr.message });
    }
  });

  app.post('/api/push/unsubscribe', requireAuthenticatedUserApi, (request, response) => {
    removeUserPushSubscription(request.sessionUser.googleId, request.body?.endpoint);
    return response.status(200).json({ isSuccess: true });
  });

  // endpoint cs ai dashboard terpusat menggunakan mesin neosoft.js
  app.post('/api/ai/cs', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const promptText = String(request.body?.prompt || '').trim().slice(0, 6000);
      const sessionId = request.body?.sessionId ? String(request.body.sessionId).trim().slice(0, 120) : null;

      if (!promptText) {
        return response.status(400).json({
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.csAiPromptRequired
        });
      }

      const aiResult = await askUnifiedAI({
        prompt: promptText,
        sessionId
      });

      if (!aiResult?.reply) {
        return response.status(503).json({
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.csAiUnavailable
        });
      }

      return response.status(200).json({
        isSuccess: true,
        reply: aiResult.reply,
        sessionId: aiResult.sessionId
      });
    } catch (csErr) {
      return response.status(500).json({ isSuccess: false, errorMessage: csErr.message });
    }
  });

  // menyediakan snapshot statistik gateway global untuk initial load dashboard dan landing page
  app.get('/api/gateway/stats', async (_request, response) => {
    try {
      const stats = await getGlobalGatewayStatsSnapshot(activeBotSessions);
      response.setHeader('Cache-Control', 'no-store');
      return response.status(200).json({ isSuccess: true, stats });
    } catch (statsErr) {
      return response.status(500).json({ isSuccess: false, errorMessage: statsErr.message });
    }
  });

  app.get('/health', (_request, response) => {
    response.status(200).json({
      status: 'ok',
      volumeRoot: SESSIONS_VOLUME_ROOT,
      pluginsRoot: PLUGINS_ROOT_DIR,
      uptime: process.uptime()
    });
  });
}

// memasang event listener socket.io terproteksi cookie sesi dan peran admin
export function registerSocketHandlers(io, coreModules) {
  activeSocketIoServer = io;
  activeCoreModules = coreModules;
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);

  startRealtimeSystemBroadcaster(io);
  startMessageSchedulerWorker(io, coreModules);

  // menangkap error async dan exception global agar tampil di inspector ide developer
  if (!isGlobalRuntimeErrorHooked) {
    isGlobalRuntimeErrorHooked = true;
    process.on('unhandledRejection', (reason) => {
      emitAdminRuntimeError(io, 'Node Process (unhandledRejection)', reason);
    });
    process.on('uncaughtExceptionMonitor', (err) => {
      emitAdminRuntimeError(io, 'Node Process (uncaughtException)', err);
    });
  }

  io.on('connection', (clientSocket) => {
    const sessionUser = getSessionUserFromCookieHeader(clientSocket.handshake.headers.cookie);

    if (!sessionUser) {
      clientSocket.emit('auth:expired', { errorMessage: GLOBAL_MESSAGES.errors.sessionExpired });
      clientSocket.disconnect(true);
      return;
    }

    const authenticatedGoogleId = sessionUser.googleId;
    const isAdmin = isPlatformAdminUser(sessionUser);

    clientSocket.join(`user_${authenticatedGoogleId}`);
    if (isAdmin) {
      clientSocket.join('platform_admins');
    }

    syncSessionStateToSocket(io, coreModules, clientSocket, sessionUser);

    // mengirim snapshot awal statistik gateway global segera setelah klien terhubung
    getGlobalGatewayStatsSnapshot(activeBotSessions)
      .then((gatewayStats) => {
        clientSocket.emit('gateway:stats:update', gatewayStats);
      })
      .catch(() => {});

    // melayani permintaan sinkronisasi manual statistik gateway global dari klien
    clientSocket.on('gateway:stats:request', async () => {
      try {
        const gatewayStats = await getGlobalGatewayStatsSnapshot(activeBotSessions);
        clientSocket.emit('gateway:stats:update', gatewayStats);
      } catch {
        // abaikan gangguan sementara saat mengambil statistik global
      }
    });

    // menyinkronkan profil komunitas dan status online anggota
    try {
      getOrSyncUserProfile(sessionUser, isAdmin);
      onlineCommunityUserIds.add(authenticatedGoogleId);
      io.emit('community:members:update', getCommunityMembersList(onlineCommunityUserIds));
    } catch (communityInitErr) {
      console.error('[COMMUNITY SYNC ERROR]', communityInitErr.message);
    }

    clientSocket.on('disconnect', () => {
      try {
        const roomSockets = io.sockets.adapter.rooms.get(`user_${authenticatedGoogleId}`);
        if (!roomSockets || roomSockets.size === 0) {
          onlineCommunityUserIds.delete(authenticatedGoogleId);
          io.emit('community:members:update', getCommunityMembersList(onlineCommunityUserIds));
        }
      } catch {
        // abaikan error pembersihan status online
      }
    });

    // mengirim payload inisialisasi beranda chat beserta status blokir dan daftar blokir developer
    clientSocket.on('community:init', () => {
      try {
        clientSocket.join('community_room');
        const latestProfile = getOrSyncUserProfile(sessionUser, isAdmin);
        const welcomeMessage = createAutoWelcomeIfFirstVisit(latestProfile);
        const latestMembers = getCommunityMembersList(onlineCommunityUserIds);
        const userClearedAt = getUserCommunityClearedAt(authenticatedGoogleId);

        if (welcomeMessage) {
          clientSocket.broadcast.emit('community:message:new', welcomeMessage);
          io.emit('community:members:update', latestMembers);
        }

        const initialPage = getCommunityMessagesPage({
          limit: 30,
          minTimestamp: userClearedAt
        });

        clientSocket.emit('community:ready', {
          profile: latestProfile,
          isAdmin,
          isCommunityBlocked: !isAdmin && isUserBlockedFromCommunity(authenticatedGoogleId),
          blockedUserIds: isAdmin ? getCommunityBlockedUserIds() : [],
          messages: initialPage.messages,
          hasMoreMessages: initialPage.hasMore,
          communityClearedAt: userClearedAt,
          pinnedMessages: getPinnedCommunityMessages(userClearedAt),
          pinnedHomeChats: getUserPinnedHomeChats(authenticatedGoogleId),
          hiddenWaChats: getUserHiddenWaChats(authenticatedGoogleId),
          members: latestMembers,
          dmRooms: getUserDmRoomsList(authenticatedGoogleId, onlineCommunityUserIds),
          waInbox: getLiveInboxSnapshot(authenticatedGoogleId),
          stickers: getUserStickerUrls(authenticatedGoogleId)
        });
      } catch (initErr) {
        clientSocket.emit('community:error', {
          errorMessage: initErr.message || GLOBAL_MESSAGES.errors.communityInitFailed
        });
      }
    });

    // menyematkan atau melepas sematan percakapan pada beranda chat milik user
    clientSocket.on('chat:home:pin:toggle', (payload) => {
      try {
        const chatKey = String(payload?.chatKey || '').trim();
        if (!chatKey) return;
        const nextPinnedHome = toggleUserPinnedHomeChat(authenticatedGoogleId, chatKey);
        io.to(`user_${authenticatedGoogleId}`).emit('chat:home:pins:update', nextPinnedHome);
      } catch (homePinErr) {
        clientSocket.emit('community:error', {
          errorMessage: homePinErr.message || GLOBAL_MESSAGES.errors.homePinFailed
        });
      }
    });

    // menghapus percakapan dm atau menyembunyikan chat bot wa dari beranda milik user
    clientSocket.on('chat:home:delete', (payload) => {
      try {
        const roomType = String(payload?.roomType || '').trim().toLowerCase();
        const targetId = String(payload?.targetId || '').trim();
        if (!targetId) return;

        if (roomType === 'dm') {
          const result = deleteDmRoomForUser(authenticatedGoogleId, targetId);
          io.to(`user_${authenticatedGoogleId}`).emit('dm:list:data', getUserDmRoomsList(authenticatedGoogleId, onlineCommunityUserIds));
          io.to(`user_${authenticatedGoogleId}`).emit('chat:home:pins:update', result.pinnedHomeChats);
          return;
        }

        if (roomType === 'wa') {
          const result = hideWaChatForUser(authenticatedGoogleId, targetId);
          io.to(`user_${authenticatedGoogleId}`).emit('chat:home:hiddenWa:update', result.hiddenWaChats);
          io.to(`user_${authenticatedGoogleId}`).emit('chat:home:pins:update', result.pinnedHomeChats);
        }
      } catch (homeDelErr) {
        clientSocket.emit('community:error', {
          errorMessage: homeDelErr.message || GLOBAL_MESSAGES.errors.homeDeleteFailed
        });
      }
    });

    // memuat halaman pesan komunitas lebih lama saat user menggulir ke atas
    clientSocket.on('community:history:older', (payload) => {
      try {
        const userClearedAt = getUserCommunityClearedAt(authenticatedGoogleId);
        const olderPage = getCommunityMessagesPage({
          beforeId: payload?.beforeId || '',
          beforeTimestamp: payload?.beforeTimestamp || 0,
          limit: payload?.limit || 30,
          minTimestamp: userClearedAt
        });
        clientSocket.emit('community:history:older:data', {
          messages: olderPage.messages,
          hasMore: olderPage.hasMore
        });
      } catch (olderErr) {
        clientSocket.emit('community:error', {
          errorMessage: olderErr.message || GLOBAL_MESSAGES.errors.olderHistoryFailed
        });
      }
    });

    // membersihkan riwayat forum komunitas khusus di akun user ini saja
    clientSocket.on('community:clear:me', () => {
      try {
        const clearedAt = setUserCommunityClearedAt(authenticatedGoogleId, Date.now());
        clientSocket.emit('community:cleared:me', { clearedAt });
      } catch (clearSelfErr) {
        clientSocket.emit('community:error', {
          errorMessage: clearSelfErr.message || GLOBAL_MESSAGES.errors.clearSelfChatFailed
        });
      }
    });

    // menghapus seluruh riwayat pesan dan pin forum komunitas secara global khusus admin
    clientSocket.on('community:clear:global', () => {
      if (!isAdmin) {
        clientSocket.emit('community:error', {
          errorMessage: GLOBAL_MESSAGES.errors.clearGlobalAdminOnly
        });
        return;
      }
      try {
        const latestProfile = getOrSyncUserProfile(sessionUser, isAdmin);
        const result = clearCommunityMessagesGlobal();
        io.emit('community:cleared:global', {
          clearedBy: latestProfile?.displayName || 'Developer',
          clearedAt: result.clearedAt
        });
      } catch (clearGlobalErr) {
        clientSocket.emit('community:error', {
          errorMessage: clearGlobalErr.message || GLOBAL_MESSAGES.errors.clearGlobalFailed
        });
      }
    });

    // mengambil daftar dm sesama user xu core
    clientSocket.on('dm:list', () => {
      try {
        clientSocket.emit('dm:list:data', getUserDmRoomsList(authenticatedGoogleId, onlineCommunityUserIds));
      } catch {
        // abaikan error pembacaan daftar dm
      }
    });

    // membuka ruang dm dengan 30 pesan terbaru dan status pagination
    clientSocket.on('dm:open', (payload) => {
      try {
        const peerUserId = String(payload?.peerUserId || '').trim();
        if (!peerUserId || peerUserId === authenticatedGoogleId) return;
        markDmRoomRead(authenticatedGoogleId, peerUserId);
        const dmPage = getDmMessagesPage(authenticatedGoogleId, peerUserId, { limit: 30 });
        clientSocket.emit('dm:messages', {
          peerUserId,
          messages: dmPage.messages,
          hasMore: dmPage.hasMore
        });
        clientSocket.emit('dm:list:data', getUserDmRoomsList(authenticatedGoogleId, onlineCommunityUserIds));
      } catch (dmOpenErr) {
        clientSocket.emit('community:error', {
          errorMessage: dmOpenErr.message || GLOBAL_MESSAGES.errors.dmOpenFailed
        });
      }
    });

    // memuat halaman pesan dm lebih lama saat user menggulir ke atas
    clientSocket.on('dm:history:older', (payload) => {
      try {
        const peerUserId = String(payload?.peerUserId || '').trim();
        if (!peerUserId || peerUserId === authenticatedGoogleId) return;
        const olderDmPage = getDmMessagesPage(authenticatedGoogleId, peerUserId, {
          beforeId: payload?.beforeId || '',
          beforeTimestamp: payload?.beforeTimestamp || 0,
          limit: payload?.limit || 30
        });
        clientSocket.emit('dm:history:older:data', {
          peerUserId,
          messages: olderDmPage.messages,
          hasMore: olderDmPage.hasMore
        });
      } catch (dmOlderErr) {
        clientSocket.emit('community:error', {
          errorMessage: dmOlderErr.message || GLOBAL_MESSAGES.errors.dmOlderFailed
        });
      }
    });

    // mengirim pesan dm beserta dukungan album multi-media dan voice note
    clientSocket.on('dm:send', (payload) => {
      try {
        const peerUserId = String(payload?.peerUserId || '').trim();
        if (!peerUserId || peerUserId === authenticatedGoogleId) return;

        const latestProfile = getOrSyncUserProfile(sessionUser, isAdmin);
        const saved = appendDmMessage({
          fromUserId: authenticatedGoogleId,
          toUserId: peerUserId,
          senderProfile: latestProfile,
          isAdmin,
          type: payload?.type || 'text',
          text: payload?.text || '',
          mediaUrl: payload?.mediaUrl || '',
          posterUrl: payload?.posterUrl || '',
          mediaItems: Array.isArray(payload?.mediaItems) ? payload.mediaItems : [],
          replyTo: payload?.replyTo || null
        });

        if (saved?.item) {
          io.to(`user_${authenticatedGoogleId}`).emit('dm:message:new', saved.item);
          io.to(`user_${peerUserId}`).emit('dm:message:new', saved.item);
          io.to(`user_${authenticatedGoogleId}`).emit('dm:list:data', getUserDmRoomsList(authenticatedGoogleId, onlineCommunityUserIds));
          io.to(`user_${peerUserId}`).emit('dm:list:data', getUserDmRoomsList(peerUserId, onlineCommunityUserIds));
        }
      } catch (dmSendErr) {
        clientSocket.emit('community:error', {
          errorMessage: dmSendErr.message || GLOBAL_MESSAGES.errors.dmSendFailed
        });
      }
    });

    // menghapus pesan dm secara real-time untuk kedua peserta
    clientSocket.on('dm:delete', (payload) => {
      try {
        const peerUserId = String(payload?.peerUserId || '').trim();
        const result = deleteDmMessageAuthorized(
          authenticatedGoogleId,
          peerUserId,
          payload?.messageId,
          authenticatedGoogleId,
          isAdmin
        );
        if (!result.isSuccess) {
          clientSocket.emit('community:error', { errorMessage: result.errorMessage });
          return;
        }
        io.to(`user_${authenticatedGoogleId}`).emit('dm:message:deleted', {
          peerUserId,
          messageId: result.deletedId
        });
        io.to(`user_${peerUserId}`).emit('dm:message:deleted', {
          peerUserId: authenticatedGoogleId,
          messageId: result.deletedId
        });
      } catch (dmDelErr) {
        clientSocket.emit('community:error', {
          errorMessage: dmDelErr.message || GLOBAL_MESSAGES.errors.dmDeleteFailed
        });
      }
    });

    // mengirim pesan komunitas termasuk album multi-media dan voice note dengan proteksi blokir member
    clientSocket.on('community:message:send', (payload) => {
      if (!isAdmin && isUserBlockedFromCommunity(authenticatedGoogleId)) {
        clientSocket.emit('community:block:status', {
          isBlocked: true,
          isAdmin: false,
          blockedUserIds: []
        });
        clientSocket.emit('community:error', {
          errorMessage: GLOBAL_MESSAGES.errors.communityBlockedSendDenied
        });
        return;
      }

      try {
        const latestProfile = getOrSyncUserProfile(sessionUser, isAdmin);
        const savedResult = appendCommunityChatMessage({
          userId: authenticatedGoogleId,
          name: latestProfile?.displayName || sessionUser.givenName || 'Member',
          handle: latestProfile?.handle || '',
          avatarUrl: latestProfile?.avatarUrl || sessionUser.pictureUrl || '',
          role: latestProfile?.role || (isAdmin ? 'DEVELOPER' : 'MEMBER'),
          isAdmin,
          type: payload?.type || 'text',
          text: payload?.text || '',
          mediaUrl: payload?.mediaUrl || '',
          posterUrl: payload?.posterUrl || '',
          mediaItems: Array.isArray(payload?.mediaItems) ? payload.mediaItems : [],
          replyTo: payload?.replyTo || null
        });

        if (savedResult?.item) {
          io.emit('community:message:new', savedResult.item);
        }
        if (savedResult?.pinsChanged) {
          io.emit('community:pins:update', savedResult.pinnedMessages);
        }
      } catch (sendError) {
        clientSocket.emit('community:error', {
          errorMessage: sendError.message || GLOBAL_MESSAGES.errors.communitySendFailed
        });
      }
    });

    // mengubah emoji reaction pada pesan komunitas secara real-time
    clientSocket.on('community:message:react', (payload) => {
      try {
        const latestProfile = getOrSyncUserProfile(sessionUser, isAdmin);
        const updatedMsg = toggleCommunityMessageReaction(
          String(payload?.messageId || '').trim(),
          String(payload?.emoji || '').trim(),
          latestProfile
        );
        if (updatedMsg) {
          io.emit('community:message:reacted', {
            messageId: updatedMsg.id,
            reactions: updatedMsg.reactions
          });
        }
      } catch (reactErr) {
        clientSocket.emit('community:error', {
          errorMessage: reactErr.message || GLOBAL_MESSAGES.errors.reactionUpdateFailed
        });
      }
    });

    // mencatat pembacaan pesan komunitas dan menyiarkan total dilihat secara real-time
    clientSocket.on('community:messages:view', (payload) => {
      try {
        const messageIds = Array.isArray(payload?.messageIds) ? payload.messageIds : [];
        if (messageIds.length === 0) return;
        const updatedViews = markCommunityMessagesViewed(authenticatedGoogleId, messageIds);
        if (updatedViews.length > 0) {
          io.emit('community:messages:viewed', updatedViews);
        }
      } catch {
        // abaikan error sementara pembaruan jumlah dilihat
      }
    });

    // menghapus pesan live chat secara real-time
    clientSocket.on('community:message:delete', (payload) => {
      try {
        const result = deleteCommunityMessageAuthorized(
          payload?.messageId,
          authenticatedGoogleId,
          isAdmin
        );
        if (!result.isSuccess) {
          clientSocket.emit('community:error', { errorMessage: result.errorMessage });
          return;
        }
        io.emit('community:message:deleted', {
          messageId: result.deletedId,
          pinnedMessages: result.pinnedMessages
        });
      } catch (delErr) {
        clientSocket.emit('community:error', {
          errorMessage: delErr.message || GLOBAL_MESSAGES.errors.messageDeleteFailed
        });
      }
    });

    // menyematkan pesan wajib berasal dari pesan chat asli lengkap dengan thumbnail media
    clientSocket.on('community:pin:add', (payload) => {
      if (!isAdmin) {
        clientSocket.emit('community:error', { errorMessage: GLOBAL_MESSAGES.errors.pinAdminOnly });
        return;
      }
      try {
        const latestProfile = getOrSyncUserProfile(sessionUser, isAdmin);
        const targetMessageId = String(payload?.messageId || '').trim();
        if (!targetMessageId) {
          clientSocket.emit('community:error', {
            errorMessage: GLOBAL_MESSAGES.errors.pinMustExistFirst
          });
          return;
        }

        const allMessages = getPublicChatMessages();
        const targetMessage = allMessages.find((messageItem) => messageItem?.id === targetMessageId);
        if (!targetMessage) {
          clientSocket.emit('community:error', { errorMessage: GLOBAL_MESSAGES.errors.pinMessageNotFound });
          return;
        }

        const pinnableTypes = ['image', 'video', 'sticker', 'audio', 'document', 'announcement', 'welcome'];
        const normalizedType = String(targetMessage.type || '').trim().toLowerCase();
        const isPinnableObject =
          pinnableTypes.includes(normalizedType) ||
          Boolean(targetMessage.mediaUrl) ||
          Boolean(targetMessage.isAnnouncement) ||
          Boolean(targetMessage.isWelcome);

        if (!isPinnableObject) {
          clientSocket.emit('community:error', {
            errorMessage: GLOBAL_MESSAGES.errors.pinNotEligible
          });
          return;
        }

        const pinnedMessages = addPinnedCommunityMessage({
          messageId: targetMessageId,
          text: payload?.text || '',
          pinnedBy: latestProfile?.displayName || 'Developer',
          mediaType: normalizedType,
          mediaUrl: targetMessage.mediaUrl || '',
          posterUrl: targetMessage.posterUrl || ''
        });
        io.emit('community:pins:update', pinnedMessages);
      } catch (pinError) {
        clientSocket.emit('community:error', { errorMessage: pinError.message });
      }
    });

    clientSocket.on('community:pin:remove', (payload) => {
      if (!isAdmin) {
        clientSocket.emit('community:error', { errorMessage: GLOBAL_MESSAGES.errors.unpinAdminOnly });
        return;
      }
      try {
        const pinnedMessages = removePinnedCommunityMessage(String(payload?.pinId || '').trim());
        io.emit('community:pins:update', pinnedMessages);
      } catch (err) {
        clientSocket.emit('community:error', { errorMessage: err.message });
      }
    });

    // mengirim status blokir komunitas user aktif dan daftar blokir khusus developer
    clientSocket.on('community:block:check', () => {
      clientSocket.emit('community:block:status', {
        isBlocked: !isAdmin && isUserBlockedFromCommunity(authenticatedGoogleId),
        isAdmin: Boolean(isAdmin),
        blockedUserIds: isAdmin ? getCommunityBlockedUserIds() : []
      });
    });

    // memblokir atau membuka blokir member xu core community khusus developer
    clientSocket.on('community:member:block', async (payload = {}) => {
      if (!isAdmin) {
        clientSocket.emit('community:member:block:result', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.communityBlockAdminOnly
        });
        return;
      }

      try {
        const targetUserId = String(payload?.targetUserId || '').trim();
        const shouldBlock = Boolean(payload?.block);

        if (!targetUserId || targetUserId === authenticatedGoogleId) {
          clientSocket.emit('community:member:block:result', {
            isSuccess: false,
            errorMessage: GLOBAL_MESSAGES.errors.communityCannotBlockSelfOrAdmin
          });
          return;
        }

        const result = setCommunityMemberBlockedStatus(targetUserId, shouldBlock);

        appendPlatformAuditLog({
          actorId: authenticatedGoogleId,
          actorName: sessionUser.fullName || sessionUser.givenName || 'Developer',
          actorRole: 'DEVELOPER',
          category: 'USER_MOD',
          action: result.isBlocked ? 'COMMUNITY_BLOCK_MEMBER' : 'COMMUNITY_UNBLOCK_MEMBER',
          target: result.targetUserId,
          detail: result.isBlocked
            ? GLOBAL_MESSAGES.audit.communityMemberBlocked
            : GLOBAL_MESSAGES.audit.communityMemberUnblocked
        });

        await flushDatabaseToVaultImmediate();

        io.to(`user_${result.targetUserId}`).emit('community:block:status', {
          isBlocked: result.isBlocked,
          isAdmin: false,
          blockedUserIds: []
        });

        io.to('platform_admins').emit('community:block:status', {
          isBlocked: false,
          isAdmin: true,
          blockedUserIds: result.blockedUserIds
        });

        clientSocket.emit('community:member:block:result', {
          isSuccess: true,
          targetUserId: result.targetUserId,
          isBlocked: result.isBlocked,
          blockedUserIds: result.blockedUserIds
        });
      } catch (blockErr) {
        clientSocket.emit('community:member:block:result', {
          isSuccess: false,
          errorMessage: blockErr?.message || GLOBAL_MESSAGES.errors.communityBlockFailed
        });
      }
    });

    clientSocket.on('session:sync', () => {
      recordRealtimeActivityHit('WS', '/socket/session-sync');
      emitRealtimeVelocityThrottled(io);
      syncSessionStateToSocket(io, coreModules, clientSocket, sessionUser);
    });

    clientSocket.on('session:connect', async (payload) => {
      const slotCheck = canUserCreateOrStartBot(authenticatedGoogleId, activeBotSessions);
      if (!slotCheck.allowed) {
        emitLog(authenticatedGoogleId, 'ERROR', slotCheck.errorMessage);
        clientSocket.emit('bot:slots:full', slotCheck);
        clientSocket.emit('pairing:error', slotCheck.errorMessage);
        clientSocket.emit('connection:status', {
          status: 'DISCONNECTED',
          profile: null,
          isAutoReconnect: false,
          reason: 'SERVER_SLOTS_FULL',
          errorMessage: slotCheck.errorMessage
        });
        return;
      }

      const method = payload?.method === 'pairing' ? 'pairing' : 'qr';
      const phoneNumber = normalizeIndoPhoneDigits(payload?.phoneNumber || '');
      const currentDb = readBotDatabase(authenticatedGoogleId);
      currentDb.setupMeta = {
        ...(currentDb.setupMeta || {}),
        completed: true,
        connectMethod: method,
        botNumber: phoneNumber || currentDb.setupMeta?.botNumber || currentDb.phoneNumber || '',
        updatedAt: Date.now()
      };
      if (phoneNumber) currentDb.phoneNumber = phoneNumber;
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDb);
      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDb);
      emitAdminGlobalSessionsSnapshot(io);
      await startWhatsAppSession(io, coreModules, authenticatedGoogleId, method, phoneNumber, 1, true);
    });

    // memulai atau menyambungkan ulang sesi bot sesuai kredensial tersimpan dengan pengecekan slot server
    clientSocket.on('session:start', async (payload = {}) => {
      const slotCheck = canUserCreateOrStartBot(authenticatedGoogleId, activeBotSessions);
      if (!slotCheck.allowed) {
        emitLog(authenticatedGoogleId, 'ERROR', slotCheck.errorMessage);
        clientSocket.emit('bot:slots:full', slotCheck);
        clientSocket.emit('pairing:error', slotCheck.errorMessage);
        clientSocket.emit('connection:status', {
          status: 'DISCONNECTED',
          profile: null,
          isAutoReconnect: false,
          reason: 'SERVER_SLOTS_FULL',
          errorMessage: slotCheck.errorMessage
        });
        return;
      }

      const currentDb = readBotDatabase(authenticatedGoogleId);
      currentDb.isStoppedByUser = false;
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDb);

      const validSession = findValidUserSession(authenticatedGoogleId);
      const forceNewAuth = Boolean(payload?.forceNewAuth);

      if (!forceNewAuth && validSession) {
        await startWhatsAppSession(
          io,
          coreModules,
          authenticatedGoogleId,
          'reconnect',
          currentDb.phoneNumber || currentDb.setupMeta?.botNumber || '',
          1,
          true
        );
        return;
      }

      const method = payload?.method === 'qr' || payload?.method === 'pairing'
        ? payload.method
        : (currentDb.setupMeta?.connectMethod === 'qr' ? 'qr' : 'pairing');
      const phoneNumber = normalizeIndoPhoneDigits(
        payload?.phoneNumber || currentDb.setupMeta?.botNumber || currentDb.phoneNumber || ''
      );

      if (method === 'pairing' && phoneNumber.length < 8) {
        clientSocket.emit('pairing:error', 'Nomor WhatsApp bot belum diatur. Atur di menu Nomor terlebih dahulu.');
        return;
      }

      await startWhatsAppSession(io, coreModules, authenticatedGoogleId, method, phoneNumber, 1, true);
    });

    // menghentikan koneksi bot sementara tanpa menghapus kredensial sesi maupun sessionName
    clientSocket.on('session:stop', async () => {
      await stopBotSessionTemporary(io, authenticatedGoogleId);
    });

    clientSocket.on('session:restart', async () => {
      await restartWhatsAppSession(io, coreModules, authenticatedGoogleId);
    });

    clientSocket.on('session:logout', async () => {
      await destroyBotSession(io, coreModules, authenticatedGoogleId, true);
    });

    // menyimpan konfigurasi lengkap dari wizard 4 langkah buat bot dengan validasi kapasitas slot server
    clientSocket.on('bot:setup:save', async (payload = {}) => {
      try {
        const slotCheck = canUserCreateOrStartBot(authenticatedGoogleId, activeBotSessions);
        if (!slotCheck.allowed) {
          emitLog(authenticatedGoogleId, 'ERROR', slotCheck.errorMessage);
          clientSocket.emit('bot:setup:saved', {
            isSuccess: false,
            reason: 'SERVER_SLOTS_FULL',
            errorMessage: slotCheck.errorMessage,
            botSlots: slotCheck
          });
          clientSocket.emit('bot:slots:full', slotCheck);
          return;
        }

        const ownerName = String(payload?.ownerName || '').trim().slice(0, 60);
        const ownerNumber = normalizeIndoPhoneDigits(payload?.ownerNumber || '');
        const botNumber = normalizeIndoPhoneDigits(payload?.botNumber || '');
        const connectMethod = payload?.connectMethod === 'qr' ? 'qr' : 'pairing';
        const botType = payload?.botType === 'private_bot' ? 'private_bot' : 'xu_bot';

        if (!ownerName) {
          clientSocket.emit('bot:setup:saved', { isSuccess: false, errorMessage: 'Nama owner wajib diisi.' });
          return;
        }
        if (ownerNumber.length < 8) {
          clientSocket.emit('bot:setup:saved', { isSuccess: false, errorMessage: 'Nomor WhatsApp owner tidak valid.' });
          return;
        }
        if (connectMethod === 'pairing' && botNumber.length < 8) {
          clientSocket.emit('bot:setup:saved', { isSuccess: false, errorMessage: 'Nomor WhatsApp bot wajib diisi untuk Kode Pairing.' });
          return;
        }

        const currentDb = readBotDatabase(authenticatedGoogleId);
        const existingOwners = Array.isArray(currentDb.settings?.owners) ? currentDb.settings.owners : [];
        const mergedOwners = Array.from(new Set([ownerNumber, ...existingOwners].filter((n) => String(n).length >= 6))).slice(0, 20);

        currentDb.botType = botType;
        if (botNumber) currentDb.phoneNumber = botNumber;
        currentDb.settings = {
          ...(currentDb.settings || {}),
          owners: mergedOwners
        };
        currentDb.privateSettings = {
          ...(currentDb.privateSettings || {}),
          aiOwnerName: ownerName
        };
        currentDb.setupMeta = {
          completed: true,
          ownerName,
          ownerNumber,
          botNumber: botNumber || currentDb.phoneNumber || '',
          connectMethod,
          updatedAt: Date.now()
        };

        writeBotDatabaseAtomic(authenticatedGoogleId, currentDb, { immediate: true });
        setSessionConfig(authenticatedGoogleId, currentDb);

        const activeSession = activeBotSessions.get(authenticatedGoogleId);
        const activeBotJid = activeSession?.socketInstance?.user?.jid;
        if (activeBotJid) {
          if (botType === 'private_bot') ensurePrivateBotGlobalDb(activeBotJid, currentDb);
          else syncBotSettingsToGlobalDb(activeBotJid, currentDb.settings);
        }

        emitUserStatsSnapshot(io, authenticatedGoogleId, currentDb);
        emitAdminGlobalSessionsSnapshot(io);
        clientSocket.emit('bot:setup:saved', {
          isSuccess: true,
          setupMeta: currentDb.setupMeta,
          botType: currentDb.botType,
          database: currentDb
        });
        emitLog(
          authenticatedGoogleId,
          'SUCCESS',
          `Setup awal bot tersimpan (${botType === 'private_bot' ? 'Private Bot' : 'Xu Bot'} • ${connectMethod.toUpperCase()}).`
        );

        if (payload?.startConnection !== false) {
          await startWhatsAppSession(
            io,
            coreModules,
            authenticatedGoogleId,
            connectMethod,
            botNumber,
            1,
            true
          );
        }
      } catch (setupErr) {
        clientSocket.emit('bot:setup:saved', {
          isSuccess: false,
          errorMessage: setupErr?.message || 'Gagal menyimpan setup bot.'
        });
      }
    });

    // memperbarui detail pemilik bot (nama & nomor whatsapp owner) dari modal pengaturan cepat
    clientSocket.on('bot:owner:update', (payload = {}) => {
      const ownerName = String(payload?.ownerName || '').trim().slice(0, 60);
      const ownerNumber = normalizeIndoPhoneDigits(payload?.ownerNumber || '');

      if (!ownerName) {
        clientSocket.emit('bot:owner:updated', { isSuccess: false, errorMessage: 'Nama pemilik tidak boleh kosong.' });
        return;
      }
      if (ownerNumber.length < 8) {
        clientSocket.emit('bot:owner:updated', { isSuccess: false, errorMessage: 'Nomor WhatsApp pemilik tidak valid.' });
        return;
      }

      const currentDb = readBotDatabase(authenticatedGoogleId);
      const prevPrimary = currentDb.setupMeta?.ownerNumber || '';
      const otherOwners = (Array.isArray(currentDb.settings?.owners) ? currentDb.settings.owners : [])
        .filter((num) => num && num !== prevPrimary && num !== ownerNumber);
      currentDb.settings.owners = [ownerNumber, ...otherOwners].slice(0, 20);
      currentDb.privateSettings = {
        ...(currentDb.privateSettings || {}),
        aiOwnerName: ownerName
      };
      currentDb.setupMeta = {
        ...(currentDb.setupMeta || {}),
        completed: true,
        ownerName,
        ownerNumber,
        updatedAt: Date.now()
      };

      writeBotDatabaseAtomic(authenticatedGoogleId, currentDb);
      setSessionConfig(authenticatedGoogleId, currentDb);

      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeBotJid = activeSession?.socketInstance?.user?.jid;
      if (activeBotJid) {
        syncBotSettingsToGlobalDb(activeBotJid, currentDb.settings);
        ensurePrivateBotGlobalDb(activeBotJid, currentDb);
      }

      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDb);
      clientSocket.emit('bot:owner:updated', { isSuccess: true, setupMeta: currentDb.setupMeta });
      emitLog(authenticatedGoogleId, 'SUCCESS', `Detail pemilik bot diperbarui (${ownerName} • +${ownerNumber}).`);
    });

    // mengganti nomor whatsapp bot dan metode koneksi dari modal pengaturan cepat
    clientSocket.on('bot:number:update', async (payload = {}) => {
      const botNumber = normalizeIndoPhoneDigits(payload?.botNumber || '');
      const connectMethod = payload?.connectMethod === 'qr' ? 'qr' : 'pairing';

      if (botNumber.length < 8) {
        clientSocket.emit('bot:number:updated', { isSuccess: false, errorMessage: 'Masukkan nomor WhatsApp bot yang valid (contoh: 62812xxxx).' });
        return;
      }

      const currentDb = readBotDatabase(authenticatedGoogleId);
      currentDb.phoneNumber = botNumber;
      currentDb.setupMeta = {
        ...(currentDb.setupMeta || {}),
        completed: true,
        botNumber,
        connectMethod,
        updatedAt: Date.now()
      };

      writeBotDatabaseAtomic(authenticatedGoogleId, currentDb);
      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDb);
      clientSocket.emit('bot:number:updated', { isSuccess: true, setupMeta: currentDb.setupMeta });
      emitLog(authenticatedGoogleId, 'INFO', `Nomor bot diubah ke +${botNumber} (metode: ${connectMethod.toUpperCase()}).`);

      if (payload?.startConnection) {
        await startWhatsAppSession(io, coreModules, authenticatedGoogleId, connectMethod, botNumber, 1, true);
      }
    });

    // mengganti metode koneksi default (scan qr atau pairing code) dari modal pengaturan cepat
    clientSocket.on('bot:method:update', (payload = {}) => {
      const connectMethod = payload?.connectMethod === 'qr' ? 'qr' : 'pairing';
      const currentDb = readBotDatabase(authenticatedGoogleId);
      currentDb.setupMeta = {
        ...(currentDb.setupMeta || {}),
        connectMethod,
        updatedAt: Date.now()
      };

      writeBotDatabaseAtomic(authenticatedGoogleId, currentDb);
      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDb);
      clientSocket.emit('bot:method:updated', { isSuccess: true, connectMethod, setupMeta: currentDb.setupMeta });
      emitLog(authenticatedGoogleId, 'INFO', `Metode koneksi diubah ke ${connectMethod === 'qr' ? 'Scan QR Code' : 'Pairing Code'}.`);
    });

    // membersihkan cache pre-key sesi user tanpa menghapus creds.json
    clientSocket.on('session:clear-prekeys', () => {
      const result = clearUserSessionPreKeys(io, authenticatedGoogleId);
      clientSocket.emit('session:clear-prekeys:result', result);
    });

    // mengganti saklar cepat pengaturan xu bot termasuk fitur moderasi dan sinkronisasi real-time ke mapping.js
    clientSocket.on('settings:toggle', (payload) => {
      const settingKey = payload?.key;
      const allowedBooleanKeys = [
        'autoRead',
        'publicMode',
        'isNoPrefix',
        'allowedPc',
        'antispam',
        'autoblockcmd',
        'maintenance',
        'groupmode',
        'verify',
        'multiprefix',
        'button',
        'autoreadsw',
        'autoreact',
        'autolevelup',
        'isAiEnabled',
        'aiGroupAutoReply'
      ];
      if (!allowedBooleanKeys.includes(settingKey)) return;

      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      currentDatabase.settings[settingKey] = !currentDatabase.settings[settingKey];
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);
      setSessionConfig(authenticatedGoogleId, currentDatabase);

      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeBotJid = activeSession?.socketInstance?.user?.jid;
      if (activeBotJid) {
        syncBotSettingsToGlobalDb(activeBotJid, currentDatabase.settings);
      }

      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDatabase);
      emitLog(
        authenticatedGoogleId,
        'INFO',
        formatMsg(GLOBAL_MESSAGES.logs.settingToggled, {
          key: settingKey,
          state: currentDatabase.settings[settingKey] ? 'AKTIF' : 'NONAKTIF'
        })
      );
    });

    // mengganti status dan konfigurasi persona ai per bot
    clientSocket.on('ai:toggle', (payload) => {
      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const nextValue = typeof payload?.enabled === 'boolean'
        ? payload.enabled
        : !Boolean(currentDatabase.settings.isAiEnabled);

      currentDatabase.settings.isAiEnabled = nextValue;
      if (typeof payload?.aiGroupAutoReply === 'boolean') {
        currentDatabase.settings.aiGroupAutoReply = payload.aiGroupAutoReply;
      }
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);

      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeBotJid = activeSession?.socketInstance?.user?.jid;
      if (activeBotJid) {
        syncBotSettingsToGlobalDb(activeBotJid, currentDatabase.settings);
      }

      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDatabase);
      clientSocket.emit('ai:updated', {
        isSuccess: true,
        isAiEnabled: currentDatabase.settings.isAiEnabled,
        aiGroupAutoReply: currentDatabase.settings.aiGroupAutoReply,
        aiSystemPrompt: currentDatabase.settings.aiSystemPrompt
      });
      emitLog(
        authenticatedGoogleId,
        'INFO',
        formatMsg(GLOBAL_MESSAGES.logs.aiToggled, { state: nextValue ? 'AKTIF' : 'NONAKTIF' })
      );
    });

    clientSocket.on('ai:update', (payload) => {
      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      if (typeof payload?.isAiEnabled === 'boolean') {
        currentDatabase.settings.isAiEnabled = payload.isAiEnabled;
      }
      if (typeof payload?.aiGroupAutoReply === 'boolean') {
        currentDatabase.settings.aiGroupAutoReply = payload.aiGroupAutoReply;
      }
      if (typeof payload?.aiSystemPrompt === 'string') {
        currentDatabase.settings.aiSystemPrompt = payload.aiSystemPrompt.trim().slice(0, 2000);
      }

      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeBotJid = activeSession?.socketInstance?.user?.jid;
      if (activeBotJid) {
        syncBotSettingsToGlobalDb(activeBotJid, currentDatabase.settings);
      }

      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDatabase);
      clientSocket.emit('ai:updated', {
        isSuccess: true,
        isAiEnabled: currentDatabase.settings.isAiEnabled,
        aiGroupAutoReply: currentDatabase.settings.aiGroupAutoReply,
        aiSystemPrompt: currentDatabase.settings.aiSystemPrompt
      });
      emitLog(authenticatedGoogleId, 'SUCCESS', GLOBAL_MESSAGES.logs.aiSaved);
    });

    // membatasi generate dan cabut api key hanya saat bot terhubung disertai pencatatan audit log
    clientSocket.on('gateway:key:generate', async () => {
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
        clientSocket.emit('gateway:key:updated', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.botOfflineConnectFirst
        });
        return;
      }
      const generated = generateUserApiKey(authenticatedGoogleId);
      appendPlatformAuditLog({
        actorId: authenticatedGoogleId,
        actorName: sessionUser.fullName || sessionUser.givenName || 'Member',
        actorRole: isAdmin ? 'DEVELOPER' : 'MEMBER',
        category: 'SECURITY',
        action: 'API_KEY_GENERATED',
        target: authenticatedGoogleId,
        detail: GLOBAL_MESSAGES.audit.apiKeyGenerated
      });
      await flushDatabaseToVaultImmediate();
      const latestDb = readBotDatabase(authenticatedGoogleId);
      emitUserStatsSnapshot(io, authenticatedGoogleId, latestDb);
      clientSocket.emit('gateway:key:updated', { isSuccess: true, ...generated });
      emitLog(authenticatedGoogleId, 'SUCCESS', GLOBAL_MESSAGES.logs.apiKeyGenerated);
    });

    clientSocket.on('gateway:key:revoke', async () => {
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
        clientSocket.emit('gateway:key:updated', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.botOfflineConnectFirst
        });
        return;
      }
      revokeUserApiKey(authenticatedGoogleId);
      appendPlatformAuditLog({
        actorId: authenticatedGoogleId,
        actorName: sessionUser.fullName || sessionUser.givenName || 'Member',
        actorRole: isAdmin ? 'DEVELOPER' : 'MEMBER',
        category: 'SECURITY',
        action: 'API_KEY_REVOKED',
        target: authenticatedGoogleId,
        detail: GLOBAL_MESSAGES.audit.apiKeyRevoked
      });
      await flushDatabaseToVaultImmediate();
      const latestDb = readBotDatabase(authenticatedGoogleId);
      emitUserStatsSnapshot(io, authenticatedGoogleId, latestDb);
      clientSocket.emit('gateway:key:updated', {
        isSuccess: true,
        apiKey: null,
        apiKeyStats: { createdAt: 0, lastUsedAt: 0, totalCalls: 0 }
      });
      emitLog(authenticatedGoogleId, 'WARN', GLOBAL_MESSAGES.logs.apiKeyRevoked);
    });

    // menukarkan voucher trial atau perpanjangan dari dashboard user
    clientSocket.on('voucher:redeem', async (payload) => {
      try {
        const redeemed = redeemVoucherForUser(authenticatedGoogleId, payload?.code);
        await flushDatabaseToVaultImmediate();
        emitUserStatsSnapshot(io, authenticatedGoogleId, redeemed.userDatabase);
        emitAdminGlobalSessionsSnapshot(io);
        io.to('platform_admins').emit('admin:vouchers:data', listVouchers());
        clientSocket.emit('voucher:redeem:result', {
          isSuccess: true,
          addedDays: redeemed.addedDays,
          subscription: redeemed.userDatabase.subscription
        });
        emitLog(
          authenticatedGoogleId,
          'SUCCESS',
          formatMsg(GLOBAL_MESSAGES.logs.voucherRedeemed, {
            code: redeemed.voucher.code,
            days: redeemed.addedDays
          })
        );
      } catch (err) {
        clientSocket.emit('voucher:redeem:result', { isSuccess: false, errorMessage: err.message });
      }
    });

    // mengganti tipe bot tanpa menghapus sesi dan menyegarkan data grup serta jadwal per mode
    clientSocket.on('bot:type:update', async (payload) => {
      const nextBotType = payload?.botType === 'private_bot' ? 'private_bot' : 'xu_bot';
      const shouldAutoRestart = payload?.autoRestart !== false;

      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const previousType = currentDatabase.botType || 'xu_bot';
      currentDatabase.botType = nextBotType;
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);

      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeBotJid = activeSession?.socketInstance?.user?.jid;
      if (activeSession?.socketInstance) {
        activeSession.botType = nextBotType;
        activeSession.socketInstance._xuBotType = nextBotType;
      }
      if (activeBotJid) {
        if (nextBotType === 'private_bot') {
          ensurePrivateBotGlobalDb(activeBotJid, currentDatabase);
        } else {
          syncBotSettingsToGlobalDb(activeBotJid, currentDatabase.settings);
        }
      }

      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDatabase);

      const scopedSchedules = (currentDatabase.scheduledMessages || []).filter(
        (item) => (item?.botType === 'private_bot' ? 'private_bot' : 'xu_bot') === nextBotType
      );
      io.to(`user_${authenticatedGoogleId}`).emit('schedule:list', scopedSchedules);

      const managedPayload = await buildManagedEntitiesPayload(authenticatedGoogleId, { botType: nextBotType });
      io.to(`user_${authenticatedGoogleId}`).emit('manage:data', managedPayload);

      clientSocket.emit('bot:type:updated', {
        isSuccess: true,
        botType: nextBotType,
        privateSettings: currentDatabase.privateSettings,
        restarted: false
      });

      const labelType = nextBotType === 'private_bot' ? 'PRIVATE BOT' : 'XU BOT';
      emitLog(
        authenticatedGoogleId,
        'INFO',
        formatMsg(GLOBAL_MESSAGES.logs.botTypeChanged, { botTypeLabel: labelType })
      );

      if (shouldAutoRestart && previousType !== nextBotType && activeSession && activeSession.status === 'CONNECTED') {
        await restartWhatsAppSession(io, coreModules, authenticatedGoogleId);
      }
    });

    // memperbarui konfigurasi xu bot atau private bot pada penyimpanan yang terpisah penuh
    clientSocket.on('settings:update', (payload) => {
      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeBotJid = activeSession?.socketInstance?.user?.jid;

      const incomingPrivatePayload = payload?.privateSettings || payload?.privateConfig || null;
      if (incomingPrivatePayload && typeof incomingPrivatePayload === 'object') {
        const prevPriv = currentDatabase.privateSettings || {};
        const parsedAiExcept = Array.isArray(incomingPrivatePayload.aiExcept)
          ? Array.from(
              new Set(
                incomingPrivatePayload.aiExcept
                  .map((entry) => {
                    const digits = String(entry || '').replace(/\D/g, '');
                    return digits.length >= 6 && digits.length <= 18 ? `${digits}@s.whatsapp.net` : '';
                  })
                  .filter(Boolean)
              )
            ).slice(0, 50)
          : (Array.isArray(prevPriv.aiExcept) ? [...prevPriv.aiExcept] : []);

        const nextPrivateSettings = {
          ...prevPriv,
          botName: typeof incomingPrivatePayload.botName === 'string' && incomingPrivatePayload.botName.trim()
            ? incomingPrivatePayload.botName.trim().slice(0, 60)
            : (prevPriv.botName || 'Surya-AI'),
          packname: typeof incomingPrivatePayload.packname === 'string'
            ? incomingPrivatePayload.packname.trim().slice(0, 60)
            : (prevPriv.packname || 'XU CORE'),
          author: typeof incomingPrivatePayload.author === 'string'
            ? incomingPrivatePayload.author.trim().slice(0, 60)
            : (prevPriv.author || 'SuryaDev'),
          prefix: String(incomingPrivatePayload.prefix ?? prevPriv.prefix ?? '#').trim().slice(0, 5) || '#',
          self: Boolean(incomingPrivatePayload.self ?? prevPriv.self ?? false),
          online: Boolean(incomingPrivatePayload.online ?? prevPriv.online ?? true),
          antidelete: Boolean(incomingPrivatePayload.antidelete ?? prevPriv.antidelete ?? false),
          anticall: Boolean(incomingPrivatePayload.anticall ?? prevPriv.anticall ?? false),
          autoreadsw: Boolean(incomingPrivatePayload.autoreadsw ?? prevPriv.autoreadsw ?? false),
          autoreact: Boolean(incomingPrivatePayload.autoreact ?? prevPriv.autoreact ?? false),
          antivirtex: Boolean(incomingPrivatePayload.antivirtex ?? prevPriv.antivirtex ?? false),
          forward: Boolean(incomingPrivatePayload.forward ?? prevPriv.forward ?? false),
          target: String(incomingPrivatePayload.target ?? prevPriv.target ?? '').trim().slice(0, 80),
          storename: String(incomingPrivatePayload.storename ?? prevPriv.storename ?? 'XU STORE').trim().slice(0, 40),
          paymentText: String(incomingPrivatePayload.paymentText ?? prevPriv.paymentText ?? '').trim().slice(0, 1200),
          bannedGroups: Array.isArray(prevPriv.bannedGroups) ? [...prevPriv.bannedGroups] : [],
          aiEnabled: incomingPrivatePayload.aiEnabled !== undefined
            ? Boolean(incomingPrivatePayload.aiEnabled)
            : Boolean(prevPriv.aiEnabled ?? true),
          aiOnlyOffline: incomingPrivatePayload.aiOnlyOffline !== undefined
            ? Boolean(incomingPrivatePayload.aiOnlyOffline)
            : Boolean(prevPriv.aiOnlyOffline ?? true),
          aiName: typeof incomingPrivatePayload.aiName === 'string' && incomingPrivatePayload.aiName.trim()
            ? incomingPrivatePayload.aiName.trim().slice(0, 40)
            : (prevPriv.aiName || 'Surya'),
          aiOwnerName: typeof incomingPrivatePayload.aiOwnerName === 'string' && incomingPrivatePayload.aiOwnerName.trim()
            ? incomingPrivatePayload.aiOwnerName.trim().slice(0, 40)
            : (prevPriv.aiOwnerName || 'Owner'),
          aiPrompt: typeof incomingPrivatePayload.aiPrompt === 'string'
            ? incomingPrivatePayload.aiPrompt.trim().slice(0, 3000)
            : String(prevPriv.aiPrompt || ''),
          aiExcept: parsedAiExcept
        };

        currentDatabase.privateSettings = nextPrivateSettings;
        writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);

        if (activeBotJid) {
          ensurePrivateBotGlobalDb(activeBotJid, currentDatabase);
        }

        emitUserStatsSnapshot(io, authenticatedGoogleId, currentDatabase);
        clientSocket.emit('settings:saved', { isSuccess: true, botType: 'private_bot', privateSettings: nextPrivateSettings });
        emitLog(authenticatedGoogleId, 'SUCCESS', GLOBAL_MESSAGES.logs.settingsUpdated);
        return;
      }

      const nextSettings = { ...currentDatabase.settings };

      const isUpdatingWebhook = typeof payload?.webhookUrl === 'string' || typeof payload?.webhookSecret === 'string';
      const isBotConnectedNow = Boolean(
        activeSession &&
        activeSession.status === 'CONNECTED' &&
        activeSession.socketInstance
      );
      if (isUpdatingWebhook && !isBotConnectedNow) {
        clientSocket.emit('settings:saved', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.botOfflineConnectFirst
        });
        return;
      }

      if (typeof payload?.botName === 'string' && payload.botName.trim()) {
        nextSettings.botName = payload.botName.trim().slice(0, 60);
      }
      if (typeof payload?.packname === 'string') {
        nextSettings.packname = payload.packname.trim().slice(0, 60);
      }
      if (typeof payload?.author === 'string') {
        nextSettings.author = payload.author.trim().slice(0, 60);
      }
      if (typeof payload?.isNoPrefix === 'boolean') {
        nextSettings.isNoPrefix = payload.isNoPrefix;
      }
      if (typeof payload?.allowedPc === 'boolean') {
        nextSettings.allowedPc = payload.allowedPc;
      }
      if (typeof payload?.multiprefix === 'boolean') {
        nextSettings.multiprefix = payload.multiprefix;
      }
      if (typeof payload?.button === 'boolean') {
        nextSettings.button = payload.button;
      }
      if (typeof payload?.antispam === 'boolean') {
        nextSettings.antispam = payload.antispam;
      }
      if (typeof payload?.autoblockcmd === 'boolean') {
        nextSettings.autoblockcmd = payload.autoblockcmd;
      }
      if (typeof payload?.verify === 'boolean') {
        nextSettings.verify = payload.verify;
      }
      if (typeof payload?.groupmode === 'boolean') {
        nextSettings.groupmode = payload.groupmode;
      }
      if (typeof payload?.autoreadsw === 'boolean') {
        nextSettings.autoreadsw = payload.autoreadsw;
      }
      if (typeof payload?.autoreact === 'boolean') {
        nextSettings.autoreact = payload.autoreact;
      }
      if (typeof payload?.autolevelup === 'boolean') {
        nextSettings.autolevelup = payload.autolevelup;
      }
      if (typeof payload?.maintenance === 'boolean') {
        nextSettings.maintenance = payload.maintenance;
      }
      if (typeof payload?.isAiEnabled === 'boolean') {
        nextSettings.isAiEnabled = payload.isAiEnabled;
      }
      if (typeof payload?.aiGroupAutoReply === 'boolean') {
        nextSettings.aiGroupAutoReply = payload.aiGroupAutoReply;
      }
      if (typeof payload?.aiSystemPrompt === 'string') {
        nextSettings.aiSystemPrompt = payload.aiSystemPrompt.trim().slice(0, 2000);
      }
      if (typeof payload?.webhookUrl === 'string') {
        nextSettings.webhookUrl = payload.webhookUrl.trim().slice(0, 300);
      }
      if (typeof payload?.webhookSecret === 'string') {
        nextSettings.webhookSecret = payload.webhookSecret.trim().slice(0, 120);
      }
      if (Array.isArray(payload?.toxic)) {
        nextSettings.toxic = payload.toxic
          .map((w) => String(w).trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 100);
      }
      if (Array.isArray(payload?.owners)) {
        nextSettings.owners = Array.from(
          new Set(
            payload.owners
              .map((num) => String(num).replace(/\D/g, ''))
              .filter((num) => num.length >= 6 && num.length <= 18)
          )
        ).slice(0, 20);
      }
      if (Array.isArray(payload?.disabledCategories)) {
        nextSettings.disabledCategories = Array.from(
          new Set(
            payload.disabledCategories
              .map((cat) => String(cat).trim().toLowerCase())
              .filter(Boolean)
          )
        );
      }
      if (Array.isArray(payload?.autoReplies)) {
        nextSettings.autoReplies = payload.autoReplies
          .filter((item) => item && String(item.trigger || '').trim() && (String(item.response || '').trim() || String(item.mediaUrl || '').trim()))
          .map((item) => {
            const rawMode = String(item.matchType || 'exact').trim().toLowerCase();
            const matchType = ['exact', 'contains', 'starts'].includes(rawMode) ? rawMode : 'exact';
            const rawMedia = String(item.mediaType || 'text').trim().toLowerCase();
            const mediaType = ['text', 'image', 'sticker', 'document'].includes(rawMedia) ? rawMedia : 'text';
            return {
              trigger: String(item.trigger).trim().slice(0, 80),
              response: String(item.response || '').trim().slice(0, 500),
              matchType,
              mediaType,
              mediaUrl: String(item.mediaUrl || '').trim().slice(0, 400)
            };
          })
          .slice(0, 30);
      }

      if (payload?.customMessages && typeof payload.customMessages === 'object') {
        const allowedKeys = ['wait', 'limit', 'premium', 'owner', 'group', 'private', 'admin', 'botAdmin'];
        nextSettings.customMessages = { ...(nextSettings.customMessages || {}) };
        for (const key of allowedKeys) {
          if (typeof payload.customMessages[key] === 'string') {
            nextSettings.customMessages[key] = payload.customMessages[key].trim().slice(0, 300);
          }
        }
      }

      if (payload?.prefixConfig && typeof payload.prefixConfig === 'object') {
        const rawPrefixes = String(payload.prefixConfig.prefixes ?? nextSettings.prefixConfig?.prefixes ?? '.!/#').trim().slice(0, 20);
        nextSettings.prefixConfig = {
          prefixes: rawPrefixes || '.!/#',
          cooldownSeconds: Math.max(0, Math.min(60, Number(payload.prefixConfig.cooldownSeconds ?? 3) || 0)),
          spamLimit: Math.max(2, Math.min(30, Number(payload.prefixConfig.spamLimit ?? 5) || 5)),
          spamCooldownSeconds: Math.max(5, Math.min(300, Number(payload.prefixConfig.spamCooldownSeconds ?? 15) || 15))
        };
      }

      if (payload?.menuConfig && typeof payload.menuConfig === 'object') {
        nextSettings.menuConfig = {
          header: String(payload.menuConfig.header ?? nextSettings.menuConfig?.header ?? '').trim().slice(0, 200),
          footer: String(payload.menuConfig.footer ?? nextSettings.menuConfig?.footer ?? '').trim().slice(0, 200),
          thumbnailUrl: String(payload.menuConfig.thumbnailUrl ?? nextSettings.menuConfig?.thumbnailUrl ?? '').trim().slice(0, 400)
        };
      }

      if (payload?.limitConfig && typeof payload.limitConfig === 'object') {
        nextSettings.limitConfig = {
          ...(nextSettings.limitConfig || {}),
          defaultLimit: Math.max(1, Math.min(10000, parseInt(payload.limitConfig.defaultLimit ?? 25, 10) || 25)),
          resetHourWib: Math.max(0, Math.min(23, parseInt(payload.limitConfig.resetHourWib ?? 0, 10) || 0)),
          autoResetEnabled: Boolean(payload.limitConfig.autoResetEnabled ?? true)
        };
      }

      currentDatabase.settings = nextSettings;
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);
      setSessionConfig(authenticatedGoogleId, currentDatabase);

      if (activeBotJid) {
        syncBotSettingsToGlobalDb(activeBotJid, nextSettings);
      }

      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDatabase);
      clientSocket.emit('settings:saved', { isSuccess: true, botType: 'xu_bot', settings: nextSettings });
      emitLog(authenticatedGoogleId, 'SUCCESS', GLOBAL_MESSAGES.logs.settingsUpdated);
    });

    // mengekspor database konfigurasi, data grup, dan data user terisolasi khusus milik akun bot ini
    clientSocket.on('config:export', () => {
      const exported = exportUserBotConfig(authenticatedGoogleId, activeBotSessions);
      const serialized = JSON.stringify(exported, null, 2);
      const sizeBytes = Buffer.byteLength(serialized, 'utf-8');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const botDigits = String(exported.setupMeta?.botNumber || authenticatedGoogleId).replace(/[^a-zA-Z0-9_-]/g, '');
      clientSocket.emit('config:export:result', {
        isSuccess: true,
        data: exported,
        fileName: `backup-${botDigits}-${stamp}.json`,
        sizeBytes,
        sizeLabel: formatBytesReadable(sizeBytes)
      });
    });

    clientSocket.on('config:import', async (payload) => {
      try {
        const updatedDb = importUserBotConfig(authenticatedGoogleId, payload?.config || payload, coreModules);
        await flushDatabaseToVaultImmediate();
        setSessionConfig(authenticatedGoogleId, updatedDb);

        const activeSession = activeBotSessions.get(authenticatedGoogleId);
        const activeBotJid = activeSession?.socketInstance?.user?.jid;
        if (activeBotJid) {
          syncBotSettingsToGlobalDb(activeBotJid, updatedDb.settings);
          ensurePrivateBotGlobalDb(activeBotJid, updatedDb);
        }

        const activeType = activeSession?.botType || updatedDb.botType || 'xu_bot';
        const scopedSchedules = (updatedDb.scheduledMessages || []).filter(
          (item) => (item?.botType === 'private_bot' ? 'private_bot' : 'xu_bot') === activeType
        );
        io.to(`user_${authenticatedGoogleId}`).emit('schedule:list', scopedSchedules);
        const managedPayload = await buildManagedEntitiesPayload(authenticatedGoogleId, { botType: activeType });
        io.to(`user_${authenticatedGoogleId}`).emit('manage:data', managedPayload);
        emitUserStatsSnapshot(io, authenticatedGoogleId, updatedDb);
        clientSocket.emit('config:import:result', {
          isSuccess: true,
          botType: updatedDb.botType,
          settings: updatedDb.settings,
          privateSettings: updatedDb.privateSettings,
          setupMeta: updatedDb.setupMeta
        });
        emitLog(authenticatedGoogleId, 'SUCCESS', GLOBAL_MESSAGES.logs.configImported);
      } catch (err) {
        clientSocket.emit('config:import:result', { isSuccess: false, errorMessage: err.message });
      }
    });

    // mereset limit massal hanya pada relasi status_per_bot milik akun ini
    clientSocket.on('manage:users:resetLimit', async (payload) => {
      const result = resetAllUsersLimit(io, authenticatedGoogleId, coreModules, payload?.defaultLimit);
      const managedPayload = await buildManagedEntitiesPayload(authenticatedGoogleId);
      io.to(`user_${authenticatedGoogleId}`).emit('manage:data', managedPayload);
      clientSocket.emit('manage:users:resetLimit:result', result);
    });

    // memuat daftar chat, menandai baca, dan membalas langsung dari browser
    clientSocket.on('inbox:list', () => {
      clientSocket.emit('inbox:update', getLiveInboxSnapshot(authenticatedGoogleId));
    });

    clientSocket.on('inbox:read', (payload) => {
      if (payload?.chatJid) {
        markLiveInboxChatRead(io, authenticatedGoogleId, String(payload.chatJid));
      }
    });

    // membalas pesan whatsapp untuk xu_bot dan private_bot termasuk teks, media, dan album
    clientSocket.on('inbox:reply', async (payload) => {
      const targetJid = String(payload?.chatJid || '').trim();
      const rawType = String(payload?.type || payload?.mediaType || 'text').trim().toLowerCase();
      const mediaType = ['text', 'image', 'video', 'sticker', 'audio', 'album', 'document'].includes(rawType)
        ? rawType
        : 'text';
      const text = String(payload?.message || payload?.text || '').trim();
      const mediaUrl = String(payload?.mediaUrl || '').trim();
      const posterUrl = String(payload?.posterUrl || '').trim();
      const mediaItems = Array.isArray(payload?.mediaItems) ? payload.mediaItems.filter((it) => it?.url) : [];

      if (!targetJid) {
        clientSocket.emit('inbox:reply:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.waTargetRequired });
        return;
      }

      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
        clientSocket.emit('inbox:reply:result', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.botOfflineShort
        });
        return;
      }

      const resolveLocalBase64 = (rawUrl) => {
        const cleanUrl = String(rawUrl || '').split('?')[0].trim();
        if (!cleanUrl.startsWith('/api/uploads/')) return '';
        const parts = cleanUrl.replace(/^\/api\/uploads\//, '').split('/');
        if (parts.length !== 3) return '';
        const localPath = resolveLocalUploadFilePath(parts[0], parts[1], parts[2]);
        return localPath && fs.existsSync(localPath) ? fs.readFileSync(localPath).toString('base64') : '';
      };

      if (mediaType === 'album' && mediaItems.length > 0) {
        let lastResult = { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.waAlbumSendFailed };
        for (let idx = 0; idx < mediaItems.length; idx += 1) {
          const item = mediaItems[idx];
          lastResult = await sendDirectWhatsAppMessage(io, authenticatedGoogleId, {
            targetJid,
            mediaType: item.type === 'video' ? 'video' : 'image',
            message: idx === 0 ? text : '',
            caption: idx === 0 ? text : '',
            mediaUrl: item.url,
            mediaBase64: resolveLocalBase64(item.url),
            posterUrl: item.posterUrl || '',
            skipInboxRecord: true,
            sourceRoute: '/api/whatsapp/live-inbox'
          });
        }
        if (lastResult.isSuccess) {
          const botDb = readBotDatabase(authenticatedGoogleId);
          recordLiveInboxMessage(io, authenticatedGoogleId, {
            chatJid: targetJid,
            chatName: global.db?.metadata?.[targetJid]?.subject || global.db?.users?.[targetJid]?.name || targetJid.split('@')[0],
            senderName: botDb?.settings?.botName || 'Bot',
            fromMe: true,
            type: 'album',
            text,
            mediaUrl: mediaItems[0].url,
            posterUrl: mediaItems[0].posterUrl || '',
            mediaItems,
            timestamp: Date.now()
          });
        }
        clientSocket.emit('inbox:reply:result', lastResult);
        return;
      }

      if (mediaType === 'text' && !text) {
        clientSocket.emit('inbox:reply:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.messageContentRequired });
        return;
      }
      if (mediaType !== 'text' && !mediaUrl) {
        clientSocket.emit('inbox:reply:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.mediaAttachmentNotFound });
        return;
      }

      const result = await sendDirectWhatsAppMessage(io, authenticatedGoogleId, {
        targetJid,
        mediaType,
        message: text,
        caption: text,
        mediaUrl,
        mediaBase64: resolveLocalBase64(mediaUrl),
        posterUrl,
        ptt: mediaType === 'audio' ? true : Boolean(payload?.ptt),
        fileName: payload?.fileName || '',
        mimetype: payload?.mimetype || '',
        sourceRoute: '/api/whatsapp/live-inbox'
      });
      clientSocket.emit('inbox:reply:result', result);
    });

    // ruang obrolan publik real-time antar seluruh user xu core
    clientSocket.on('public:chat:list', () => {
      clientSocket.emit('public:chat:history', getPublicChatMessages());
    });

    clientSocket.on('public:chat:send', (payload) => {
      if (!isAdmin && isUserBlockedFromCommunity(authenticatedGoogleId)) {
        clientSocket.emit('community:error', {
          errorMessage: GLOBAL_MESSAGES.errors.communityBlockedSendDenied
        });
        return;
      }

      const cleanText = String(payload?.text || '').trim();
      if (!cleanText) return;
      const added = appendPublicChatMessage({
        userId: authenticatedGoogleId,
        name: sessionUser.givenName || sessionUser.fullName || 'User',
        avatarUrl: sessionUser.pictureUrl || '',
        isAdmin,
        text: cleanText
      });
      if (added) {
        io.emit('public:chat:message', added.item);
      }
    });

    clientSocket.on('public:chat:delete', (payload) => {
      if (!isAdmin) return;
      const updated = deletePublicChatMessage(payload?.id);
      if (updated) {
        io.emit('public:chat:history', updated);
      }
    });

    clientSocket.on('public:chat:clear', () => {
      if (!isAdmin) return;
      const empty = clearPublicChatMessages();
      io.emit('public:chat:history', empty);
    });

    // mengganti status kategori fitur khusus untuk bot milik pengguna
    clientSocket.on('catalog:toggleCategory', (payload) => {
      const categoryName = String(payload?.category || '').trim().toLowerCase();
      if (!categoryName) return;

      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const disabledSet = new Set(
        (currentDatabase.settings.disabledCategories || []).map((c) => String(c).toLowerCase())
      );

      let isEnabledNow = true;
      if (disabledSet.has(categoryName)) {
        disabledSet.delete(categoryName);
        isEnabledNow = true;
      } else {
        disabledSet.add(categoryName);
        isEnabledNow = false;
      }

      currentDatabase.settings.disabledCategories = Array.from(disabledSet);
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);
      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDatabase);
      emitLog(
        authenticatedGoogleId,
        isEnabledNow ? 'SUCCESS' : 'WARN',
        formatMsg(GLOBAL_MESSAGES.logs.categoryToggled, {
          category: categoryName,
          state: isEnabledNow ? 'diaktifkan' : 'dinonaktifkan'
        })
      );
    });

    // operasional admin via socket: monitor sesi global, pengaturan batas slot bot, aksi massal, dan crud voucher
    clientSocket.on('admin:sessions:list', () => {
      if (!isAdmin) return;
      clientSocket.emit('admin:sessions:data', getAllUsersGlobalMonitorSnapshot(activeBotSessions));
    });

    clientSocket.on('admin:maxBots:set', async (payload = {}) => {
      if (!isAdmin) {
        clientSocket.emit('admin:maxBots:result', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.adminPlatformOnly
        });
        return;
      }
      try {
        const updatedMax = setPlatformMaxBotUsers(payload?.maxBotUsers);
        appendPlatformAuditLog({
          actorId: authenticatedGoogleId,
          actorName: sessionUser.fullName || sessionUser.givenName || 'Developer',
          actorRole: 'DEVELOPER',
          category: 'SYSTEM',
          action: 'UPDATE_MAX_BOT_USERS',
          target: 'platformSettings.maxBotUsers',
          detail: `Batas maksimal slot bot server diubah menjadi ${updatedMax === 0 ? 'Tanpa Batas (0)' : updatedMax}.`
        });
        await flushDatabaseToVaultImmediate();
        const botSlots = getBotSlotCapacityStatus(activeBotSessions);
        emitAdminGlobalSessionsSnapshot(io);
        clientSocket.emit('admin:maxBots:result', {
          isSuccess: true,
          maxBotUsers: updatedMax,
          botSlots
        });
      } catch (err) {
        clientSocket.emit('admin:maxBots:result', {
          isSuccess: false,
          errorMessage: err.message
        });
      }
    });

    clientSocket.on('admin:sessions:action', async (payload) => {
      if (!isAdmin) {
        clientSocket.emit('admin:sessions:action:result', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.adminPlatformOnly
        });
        return;
      }
      try {
        const result = await executeAdminSessionControlAction({
          action: payload?.action,
          targetUserIds: payload?.userIds || payload?.userId,
          durationDays: payload?.durationDays
        });
        clientSocket.emit('admin:sessions:action:result', { isSuccess: true, ...result });
      } catch (err) {
        clientSocket.emit('admin:sessions:action:result', { isSuccess: false, errorMessage: err.message });
      }
    });

    clientSocket.on('admin:vouchers:list', () => {
      if (!isAdmin) return;
      clientSocket.emit('admin:vouchers:data', listVouchers());
    });

    clientSocket.on('admin:voucher:create', async (payload) => {
      if (!isAdmin) return;
      try {
        const created = createVoucher(payload || {});
        await flushDatabaseToVaultImmediate();
        const latest = listVouchers();
        io.to('platform_admins').emit('admin:vouchers:data', latest);
        clientSocket.emit('admin:voucher:result', { isSuccess: true, action: 'created', voucher: created, vouchers: latest });
      } catch (err) {
        clientSocket.emit('admin:voucher:result', { isSuccess: false, errorMessage: err.message });
      }
    });

    clientSocket.on('admin:voucher:toggle', async (payload) => {
      if (!isAdmin) return;
      try {
        const existing = listVouchers().find((v) => v.code === String(payload?.code || '').trim().toUpperCase());
        if (!existing) throw new Error(GLOBAL_MESSAGES.errors.voucherNotFoundShort);
        const updated = updateVoucher(existing.code, { isActive: !existing.isActive });
        await flushDatabaseToVaultImmediate();
        const latest = listVouchers();
        io.to('platform_admins').emit('admin:vouchers:data', latest);
        clientSocket.emit('admin:voucher:result', { isSuccess: true, action: 'toggled', voucher: updated, vouchers: latest });
      } catch (err) {
        clientSocket.emit('admin:voucher:result', { isSuccess: false, errorMessage: err.message });
      }
    });

    clientSocket.on('admin:voucher:delete', async (payload) => {
      if (!isAdmin) return;
      const deleted = deleteVoucher(payload?.code);
      if (!deleted) {
        clientSocket.emit('admin:voucher:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.voucherNotFoundShort });
        return;
      }
      await flushDatabaseToVaultImmediate();
      const latest = listVouchers();
      io.to('platform_admins').emit('admin:vouchers:data', latest);
      clientSocket.emit('admin:voucher:result', { isSuccess: true, action: 'deleted', vouchers: latest });
    });

    // manajemen multi-pengumuman global via socket.io beserta siaran web push
    clientSocket.on('announcement:create', async (payload) => {
      if (!isAdmin) {
        clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.announcementCreateAdminOnly });
        return;
      }

      try {
        const cleanText = String(payload?.text || '').trim();
        if (!cleanText) {
          clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.announcementEmpty });
          return;
        }

        const created = addGlobalAnnouncement({
          title: payload?.title || GLOBAL_MESSAGES.community.defaultAnnouncementTitle,
          category: payload?.category || payload?.level || 'INFO',
          text: cleanText
        });

        await broadcastAnnouncementsUpdate(io, created.list, created.item, payload?.sendPush !== false);
        clientSocket.emit('announcement:result', { isSuccess: true, action: 'created', announcement: created.item, announcements: created.list });
        emitLog(
          authenticatedGoogleId,
          'INFO',
          formatMsg(GLOBAL_MESSAGES.logs.announcementPublished, {
            category: created.item.category,
            title: created.item.title
          })
        );
      } catch (err) {
        clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: err.message });
      }
    });

    clientSocket.on('announcement:delete', (payload) => {
      if (!isAdmin) {
        clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.announcementDeleteAdminOnly });
        return;
      }

      try {
        const updatedList = deleteGlobalAnnouncementById(payload?.id);
        if (!updatedList) {
          clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.announcementNotFound });
          return;
        }

        broadcastAnnouncementsUpdate(io, updatedList, null, false);
        clientSocket.emit('announcement:result', { isSuccess: true, action: 'deleted', announcements: updatedList });
        emitLog(
          authenticatedGoogleId,
          'WARN',
          formatMsg(GLOBAL_MESSAGES.logs.announcementDeleted, { id: payload?.id })
        );
      } catch (err) {
        clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: err.message });
      }
    });

    clientSocket.on('announcement:clear', () => {
      if (!isAdmin) {
        clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.announcementClearAdminOnly });
        return;
      }

      try {
        const emptyList = clearAllGlobalAnnouncements();
        broadcastAnnouncementsUpdate(io, emptyList, null, false);
        clientSocket.emit('announcement:result', { isSuccess: true, action: 'cleared', announcements: emptyList });
        emitLog(authenticatedGoogleId, 'WARN', GLOBAL_MESSAGES.logs.announcementsCleared);
      } catch (err) {
        clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: err.message });
      }
    });

    // kompatibilitas event announcement:set lama beserta siaran web push
    clientSocket.on('announcement:set', async (payload) => {
      if (!isAdmin) {
        clientSocket.emit('announcement:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.announcementSetAdminOnly });
        return;
      }

      const cleanText = String(payload?.text || '').trim();
      if (!cleanText) {
        const emptyList = clearAllGlobalAnnouncements();
        broadcastAnnouncementsUpdate(io, emptyList, null, false);
        clientSocket.emit('announcement:result', { isSuccess: true, action: 'cleared', announcements: emptyList });
        return;
      }

      const created = addGlobalAnnouncement({
        title: payload?.title || GLOBAL_MESSAGES.community.defaultAnnouncementTitle,
        category: payload?.level || payload?.category || 'INFO',
        text: cleanText
      });
      await broadcastAnnouncementsUpdate(io, created.list, created.item, payload?.sendPush !== false);
      clientSocket.emit('announcement:result', { isSuccess: true, action: 'created', announcement: created.item, announcements: created.list });
    });

    // mengirim pesan langsung ke satu grup atau nomor pribadi
    clientSocket.on('direct:send', async (payload) => {
      const result = await sendDirectWhatsAppMessage(io, authenticatedGoogleId, {
        targetJid: payload?.targetJid,
        message: payload?.message,
        mentionAll: Boolean(payload?.mentionAll)
      });
      clientSocket.emit('direct:result', result);
    });

    // memuat pesan terjadwal khusus tipe bot aktif
    clientSocket.on('schedule:list', (payload) => {
      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeType = payload?.botType === 'private_bot' || payload?.botType === 'xu_bot'
        ? payload.botType
        : (activeSession?.botType || currentDatabase.botType || 'xu_bot');

      const filtered = (currentDatabase.scheduledMessages || []).filter(
        (item) => (item?.botType === 'private_bot' ? 'private_bot' : 'xu_bot') === activeType
      );
      clientSocket.emit('schedule:list', filtered);
    });

    // membuat jadwal pesan baru terikat pada tipe mesin bot yang aktif
    clientSocket.on('schedule:create', (payload) => {
      const targetJid = resolveTargetWhatsappJid(payload?.targetJid);
      if (!targetJid) {
        clientSocket.emit('schedule:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidTargetJid });
        return;
      }

      const cleanMessage = String(payload?.message || '').trim().slice(0, 1500);
      if (!cleanMessage) {
        clientSocket.emit('schedule:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.scheduleMessageEmpty });
        return;
      }

      const repeatType = ['once', 'daily', 'interval'].includes(payload?.repeatType) ? payload.repeatType : 'once';
      const nowMs = Date.now();
      let nextRunAt = 0;
      let dailyTime = '';
      let intervalMinutes = 0;

      if (repeatType === 'once') {
        nextRunAt = Number(payload?.runAtMs || 0);
        if (!nextRunAt || nextRunAt < nowMs - 60000) {
          clientSocket.emit('schedule:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.scheduleTimeMustBeFuture });
          return;
        }
      } else if (repeatType === 'daily') {
        dailyTime = String(payload?.dailyTime || '08:00').trim();
        if (!/^\d{2}:\d{2}$/.test(dailyTime)) {
          clientSocket.emit('schedule:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.scheduleDailyFormatInvalid });
          return;
        }
        nextRunAt = computeNextJakartaDailyTimestamp(dailyTime, nowMs);
      } else {
        intervalMinutes = Math.max(1, Math.min(10080, parseInt(payload?.intervalMinutes || '60', 10) || 60));
        nextRunAt = nowMs + intervalMinutes * 60 * 1000;
      }

      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const resolvedBotType = payload?.botType === 'private_bot' || payload?.botType === 'xu_bot'
        ? payload.botType
        : (activeSession?.botType || currentDatabase.botType || 'xu_bot');

      const existingSchedules = Array.isArray(currentDatabase.scheduledMessages) ? currentDatabase.scheduledMessages : [];
      if (existingSchedules.length >= 25) {
        clientSocket.emit('schedule:result', { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.scheduleMaxLimit });
        return;
      }

      const newScheduleItem = {
        id: `sch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        botType: resolvedBotType,
        title: String(payload?.title || '').trim().slice(0, 60) || targetJid.split('@')[0],
        targetJid,
        targetLabel: String(payload?.targetLabel || '').trim().slice(0, 80) || targetJid.split('@')[0],
        message: cleanMessage,
        mentionAll: Boolean(payload?.mentionAll) && targetJid.endsWith('@g.us'),
        repeatType,
        dailyTime,
        intervalMinutes,
        nextRunAt,
        lastRunAt: 0,
        runCount: 0,
        isActive: true,
        lastStatus: 'SCHEDULED',
        createdAt: nowMs
      };

      currentDatabase.scheduledMessages = [newScheduleItem, ...existingSchedules];
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);

      const scopedList = currentDatabase.scheduledMessages.filter(
        (item) => (item?.botType === 'private_bot' ? 'private_bot' : 'xu_bot') === resolvedBotType
      );
      io.to(`user_${authenticatedGoogleId}`).emit('schedule:list', scopedList);
      clientSocket.emit('schedule:result', { isSuccess: true, schedule: newScheduleItem });
      emitLog(
        authenticatedGoogleId,
        'SUCCESS',
        formatMsg(GLOBAL_MESSAGES.logs.scheduleCreated, {
          title: newScheduleItem.title,
          repeatType: repeatType.toUpperCase()
        })
      );
    });

    // menyalakan atau menjeda jadwal pesan tertentu
    clientSocket.on('schedule:toggle', (payload) => {
      const scheduleId = String(payload?.id || '').trim();
      if (!scheduleId) return;

      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeType = activeSession?.botType || currentDatabase.botType || 'xu_bot';
      const nowMs = Date.now();

      currentDatabase.scheduledMessages = (currentDatabase.scheduledMessages || []).map((item) => {
        if (item.id !== scheduleId) return item;
        const nextActive = !item.isActive;
        let nextRunAt = Number(item.nextRunAt || 0);
        if (nextActive && nextRunAt <= nowMs) {
          if (item.repeatType === 'daily') {
            nextRunAt = computeNextJakartaDailyTimestamp(item.dailyTime || '08:00', nowMs);
          } else if (item.repeatType === 'interval') {
            nextRunAt = nowMs + Math.max(1, Number(item.intervalMinutes || 60)) * 60 * 1000;
          } else {
            nextRunAt = nowMs + 60 * 1000;
          }
        }
        return {
          ...item,
          isActive: nextActive,
          nextRunAt,
          lastStatus: nextActive ? 'SCHEDULED' : 'PAUSED'
        };
      });

      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);
      const scopedList = currentDatabase.scheduledMessages.filter(
        (item) => (item?.botType === 'private_bot' ? 'private_bot' : 'xu_bot') === activeType
      );
      io.to(`user_${authenticatedGoogleId}`).emit('schedule:list', scopedList);
    });

    // menghapus jadwal pesan berdasarkan id
    clientSocket.on('schedule:delete', (payload) => {
      const scheduleId = String(payload?.id || '').trim();
      if (!scheduleId) return;

      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeType = activeSession?.botType || currentDatabase.botType || 'xu_bot';

      currentDatabase.scheduledMessages = (currentDatabase.scheduledMessages || []).filter((item) => item.id !== scheduleId);
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);

      const scopedList = currentDatabase.scheduledMessages.filter(
        (item) => (item?.botType === 'private_bot' ? 'private_bot' : 'xu_bot') === activeType
      );
      io.to(`user_${authenticatedGoogleId}`).emit('schedule:list', scopedList);
      emitLog(
        authenticatedGoogleId,
        'WARN',
        formatMsg(GLOBAL_MESSAGES.logs.scheduleDeleted, { id: scheduleId })
      );
    });

    // mengirim broadcast grup dengan jeda anti-spam
    clientSocket.on('broadcast:groups', async (payload) => {
      recordRealtimeActivityHit('POST', '/api/whatsapp/broadcast');
      emitRealtimeVelocityThrottled(io);
      const result = await broadcastToBotGroups(
        io,
        authenticatedGoogleId,
        payload?.message,
        payload?.delaySeconds
      );
      clientSocket.emit('broadcast:result', {
        ...result,
        sentCount: result?.successCount ?? 0,
        totalGroups: result?.total ?? 0
      });
    });

    // mengirim daftar user relasional dan grup terisolasi sesuai tipe mesin bot aktif
    clientSocket.on('manage:list', async (payload) => {
      recordRealtimeActivityHit('GET', '/api/manage/entities');
      emitRealtimeVelocityThrottled(io);
      const managedPayload = await buildManagedEntitiesPayload(authenticatedGoogleId, {
        forceGroupRefresh: Boolean(payload?.forceRefresh),
        botType: payload?.botType || ''
      });
      clientSocket.emit('manage:data', managedPayload);
    });

    // memperbarui limit, status premium reseller, dan banned di sub-dokumen status_per_bot
    clientSocket.on('manage:user:update', async (payload) => {
      const targetJid = String(payload?.jid || '').trim();
      if (!/(@s\.whatsapp\.net|@lid)$/i.test(targetJid)) return;

      const botDb = readBotDatabase(authenticatedGoogleId);
      const defaultLimit = botDb.settings?.limitConfig?.defaultLimit ?? 25;
      const existingUser = ensureUserBotStatusMap(targetJid, authenticatedGoogleId, defaultLimit);
      const botStatus = existingUser.status_per_bot[authenticatedGoogleId];

      if (payload?.limit !== undefined && !Number.isNaN(Number(payload.limit))) {
        botStatus.limit = Math.max(0, parseInt(payload.limit, 10));
      }
      if (typeof payload?.premium === 'boolean') {
        botStatus.premium = payload.premium;
      }
      if (typeof payload?.banned === 'boolean') {
        botStatus.banned = payload.banned;
      }
      botStatus.updatedAt = Date.now();

      existingUser.status_per_bot[authenticatedGoogleId] = botStatus;
      global.db.users[targetJid] = existingUser;

      if (coreModules.multidb && typeof coreModules.multidb.save === 'function') {
        coreModules.multidb.save();
      }

      emitLog(
        authenticatedGoogleId,
        'INFO',
        formatMsg(GLOBAL_MESSAGES.logs.userUpdated, {
          number: targetJid.split('@')[0],
          limit: botStatus.limit,
          premium: botStatus.premium ? 'Ya' : 'Tidak',
          banned: botStatus.banned ? 'Ya' : 'Tidak'
        })
      );
      const managedPayload = await buildManagedEntitiesPayload(authenticatedGoogleId);
      io.to(`user_${authenticatedGoogleId}`).emit('manage:data', managedPayload);
    });

    // memperbarui massal pada sub-dokumen status_per_bot milik bot aktif
    clientSocket.on('manage:users:bulkUpdate', async (payload) => {
      const rawJids = Array.isArray(payload?.jids) ? payload.jids : [];
      const validJids = rawJids
        .map((j) => String(j || '').trim())
        .filter((j) => /(@s\.whatsapp\.net|@lid)$/i.test(j));

      if (validJids.length === 0) return;

      const botDb = readBotDatabase(authenticatedGoogleId);
      const defaultLimit = botDb.settings?.limitConfig?.defaultLimit ?? 25;

      for (const targetJid of validJids) {
        const existingUser = ensureUserBotStatusMap(targetJid, authenticatedGoogleId, defaultLimit);
        const botStatus = existingUser.status_per_bot[authenticatedGoogleId];

        if (payload?.addLimit !== undefined && !Number.isNaN(Number(payload.addLimit))) {
          botStatus.limit = Math.max(0, Number(botStatus.limit || 0) + parseInt(payload.addLimit, 10));
        }
        if (payload?.setLimit !== undefined && !Number.isNaN(Number(payload.setLimit))) {
          botStatus.limit = Math.max(0, parseInt(payload.setLimit, 10));
        }
        if (typeof payload?.premium === 'boolean') {
          botStatus.premium = payload.premium;
        }
        if (typeof payload?.banned === 'boolean') {
          botStatus.banned = payload.banned;
        }
        botStatus.updatedAt = Date.now();

        existingUser.status_per_bot[authenticatedGoogleId] = botStatus;
        global.db.users[targetJid] = existingUser;
      }

      if (coreModules.multidb && typeof coreModules.multidb.save === 'function') {
        coreModules.multidb.save();
      }

      emitLog(
        authenticatedGoogleId,
        'SUCCESS',
        formatMsg(GLOBAL_MESSAGES.logs.usersBulkUpdated, { count: validJids.length })
      );
      const managedPayload = await buildManagedEntitiesPayload(authenticatedGoogleId);
      io.to(`user_${authenticatedGoogleId}`).emit('manage:data', managedPayload);
      clientSocket.emit('manage:users:bulkResult', { isSuccess: true, count: validJids.length });
    });

    // menghapus relasi user hanya untuk bot ini dan membersihkan entri global bila tidak dipakai bot lain
    clientSocket.on('manage:user:delete', async (payload) => {
      const targetJid = String(payload?.jid || '').trim();
      if (!/(@s\.whatsapp\.net|@lid)$/i.test(targetJid)) return;

      const lidModule = coreModules.lid || (await import('../system/lid.js').then((m) => m.default).catch(() => null));
      const mappedPairJid = lidModule
        ? (targetJid.endsWith('@lid') ? lidModule.get(targetJid) : lidModule.getLid(targetJid))
        : null;

      const candidateJids = new Set([targetJid, mappedPairJid].filter(Boolean));
      const candidateNumbers = new Set(
        [...candidateJids]
          .map((id) => String(id).split('@')[0].split(':')[0].replace(/\D/g, ''))
          .filter(Boolean)
      );

      if (global.db?.users) {
        for (const jid of candidateJids) {
          const entry = global.db.users[jid];
          if (!entry) continue;

          if (entry.status_per_bot && typeof entry.status_per_bot === 'object') {
            delete entry.status_per_bot[authenticatedGoogleId];
            if (Object.keys(entry.status_per_bot).length === 0) {
              delete global.db.users[jid];
            } else {
              global.db.users[jid] = entry;
            }
          } else {
            delete global.db.users[jid];
          }
        }
      }

      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      if (Array.isArray(currentDatabase.uniqueUsers)) {
        currentDatabase.uniqueUsers = currentDatabase.uniqueUsers.filter((num) => {
          const cleanEntry = String(num).split('@')[0].split(':')[0].replace(/\D/g, '');
          return !candidateNumbers.has(cleanEntry);
        });
        writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);
      }

      if (coreModules.multidb && typeof coreModules.multidb.save === 'function') {
        coreModules.multidb.save();
      }

      const labelNumber = [...candidateNumbers][0] || targetJid.split('@')[0];
      emitLog(
        authenticatedGoogleId,
        'WARN',
        formatMsg(GLOBAL_MESSAGES.logs.userDeleted, { number: labelNumber })
      );

      emitUserStatsSnapshot(io, authenticatedGoogleId, currentDatabase);
      const managedPayload = await buildManagedEntitiesPayload(authenticatedGoogleId);
      io.to(`user_${authenticatedGoogleId}`).emit('manage:data', managedPayload);
      clientSocket.emit('manage:user:deleted', { jid: targetJid, number: labelNumber });
    });

    // memperbarui status banned grup secara terpisah antara xu bot dan private bot
    clientSocket.on('manage:group:update', async (payload) => {
      const targetGroupJid = String(payload?.jid || '').trim();
      if (!targetGroupJid.endsWith('@g.us')) return;

      const currentDatabase = readBotDatabase(authenticatedGoogleId);
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      const activeBotJid = activeSession?.socketInstance?.user?.jid;
      const targetBotType = payload?.botType === 'private_bot' || payload?.botType === 'xu_bot'
        ? payload.botType
        : (activeSession?.botType || currentDatabase.botType || 'xu_bot');

      const targetSettings = targetBotType === 'private_bot'
        ? currentDatabase.privateSettings
        : currentDatabase.settings;

      const bannedSet = new Set(Array.isArray(targetSettings.bannedGroups) ? targetSettings.bannedGroups : []);
      const nextBanned = typeof payload?.banned === 'boolean'
        ? payload.banned
        : !bannedSet.has(targetGroupJid);

      if (nextBanned) bannedSet.add(targetGroupJid);
      else bannedSet.delete(targetGroupJid);

      targetSettings.bannedGroups = Array.from(bannedSet);
      writeBotDatabaseAtomic(authenticatedGoogleId, currentDatabase);

      // bersihkan sisa flag global lama agar tidak memblokir grup lintas tipe bot
      if (global.db?.groups?.[targetGroupJid]?.banned) {
        global.db.groups[targetGroupJid].banned = false;
        if (coreModules.multidb && typeof coreModules.multidb.save === 'function') {
          coreModules.multidb.save();
        }
      }

      if (activeBotJid) {
        if (targetBotType === 'private_bot') {
          ensurePrivateBotGlobalDb(activeBotJid, currentDatabase);
        } else {
          syncBotSettingsToGlobalDb(activeBotJid, currentDatabase.settings);
        }
      }

      emitLog(
        authenticatedGoogleId,
        'INFO',
        formatMsg(GLOBAL_MESSAGES.logs.groupUpdated, {
          groupId: targetGroupJid.split('@')[0],
          state: nextBanned ? 'dibanned' : 'diaktifkan kembali'
        })
      );
      const managedPayload = await buildManagedEntitiesPayload(authenticatedGoogleId, { botType: targetBotType });
      io.to(`user_${authenticatedGoogleId}`).emit('manage:data', managedPayload);
    });

    // mengambil konfigurasi grup terbaru khusus milik akun bot ini untuk auto-sync modal
    clientSocket.on('manage:group:config:get', (payload, ackFn) => {
      try {
        const groupJid = String(payload?.jid || '').trim();
        if (!groupJid.endsWith('@g.us')) {
          if (typeof ackFn === 'function') ackFn({ isSuccess: false, errorMessage: 'JID grup tidak valid.' });
          return;
        }

        const latestExpandedCfg = getScopedGroupConfigForBot(authenticatedGoogleId, groupJid);
        const responseData = {
          isSuccess: true,
          jid: groupJid,
          config: latestExpandedCfg
        };
        clientSocket.emit('manage:group:config:data', responseData);
        if (typeof ackFn === 'function') ackFn(responseData);
      } catch (err) {
        const failRes = { isSuccess: false, errorMessage: err?.message || 'Gagal memuat kontrol grup.' };
        clientSocket.emit('manage:group:config:data', failRes);
        if (typeof ackFn === 'function') ackFn(failRes);
      }
    });

    // menyimpan pengaturan grup secara sparse terisolasi per akun bot dan langsung aktif tanpa restart
    clientSocket.on('manage:group:config', (payload, ackFn) => {
      try {
        const groupJid = String(payload?.jid || '').trim();
        if (!groupJid.endsWith('@g.us')) {
          const invalidRes = { isSuccess: false, errorMessage: 'JID grup tidak valid.' };
          clientSocket.emit('manage:group:config:saved', invalidRes);
          if (typeof ackFn === 'function') ackFn(invalidRes);
          return;
        }

        const saved = saveScopedGroupConfigForBot(authenticatedGoogleId, groupJid, payload || {}, coreModules);
        if (!saved) {
          const failRes = { isSuccess: false, errorMessage: 'Gagal menyimpan konfigurasi grup.' };
          clientSocket.emit('manage:group:config:saved', failRes);
          if (typeof ackFn === 'function') ackFn(failRes);
          return;
        }

        setSessionConfig(authenticatedGoogleId, saved.userDatabase);
        emitUserStatsSnapshot(io, authenticatedGoogleId, saved.userDatabase);

        const successRes = {
          isSuccess: true,
          jid: groupJid,
          config: saved.expanded
        };
        clientSocket.emit('manage:group:config:saved', successRes);
        clientSocket.to(`user_${authenticatedGoogleId}`).emit('manage:group:config:saved', successRes);
        if (typeof ackFn === 'function') ackFn(successRes);

        emitLog(
          authenticatedGoogleId,
          'SUCCESS',
          formatMsg(GLOBAL_MESSAGES.logs.groupConfigSaved, { groupId: groupJid.split('@')[0] })
        );
      } catch (err) {
        const errRes = { isSuccess: false, errorMessage: err?.message || 'Gagal menyimpan kontrol grup.' };
        clientSocket.emit('manage:group:config:saved', errRes);
        if (typeof ackFn === 'function') ackFn(errRes);
      }
    });

    // menguji koneksi webhook hanya jika bot sedang terhubung dan mencatat delivery logs
    clientSocket.on('gateway:webhook:test', async (payload) => {
      const activeSession = activeBotSessions.get(authenticatedGoogleId);
      if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
        clientSocket.emit('gateway:webhook:test:result', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.botOfflineConnectFirst
        });
        return;
      }

      const targetUrl = String(payload?.webhookUrl || '').trim();
      const secret = String(payload?.webhookSecret || '').trim();
      if (!/^https?:\/\/.+/i.test(targetUrl)) {
        clientSocket.emit('gateway:webhook:test:result', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.invalidWebhookUrl
        });
        return;
      }

      const startedAtMs = Date.now();
      let statusCode = 0;
      let isSuccess = false;
      let errorMessage = '';

      try {
        const headers = { 'Content-Type': 'application/json' };
        if (secret) headers['x-webhook-secret'] = secret;
        const res = await fetch(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            event: 'webhook.test',
            botUserId: authenticatedGoogleId,
            botType: activeSession.botType || 'xu_bot',
            message: GLOBAL_MESSAGES.success.webhookTestMessage,
            timestamp: Date.now()
          })
        });
        statusCode = Number(res.status || 0);
        isSuccess = Boolean(res.ok);
        if (!res.ok) {
          errorMessage = formatMsg(GLOBAL_MESSAGES.errors.webhookHttpError, { status: statusCode });
        }
      } catch (err) {
        errorMessage = err.message || GLOBAL_MESSAGES.errors.webhookReachFailed;
      }

      const updatedLogs = appendWebhookDeliveryLog(authenticatedGoogleId, {
        event: 'webhook.test',
        url: targetUrl,
        statusCode,
        isSuccess,
        durationMs: Date.now() - startedAtMs,
        errorMessage,
        timestamp: Date.now()
      });

      io.to(`user_${authenticatedGoogleId}`).emit('webhook:logs:update', updatedLogs);
      clientSocket.emit('gateway:webhook:test:result', {
        isSuccess,
        statusCode,
        errorMessage: isSuccess ? null : errorMessage
      });
    });

    // membersihkan seluruh riwayat kiriman webhook milik user
    clientSocket.on('webhook:logs:clear', () => {
      const emptyLogs = clearWebhookDeliveryLogs(authenticatedGoogleId);
      io.to(`user_${authenticatedGoogleId}`).emit('webhook:logs:update', emptyLogs);
      emitLog(authenticatedGoogleId, 'INFO', GLOBAL_MESSAGES.logs.webhookLogsCleared);
    });

    // memperbarui foto profil whatsapp bot langsung dari tab kelola
    clientSocket.on('bot:branding:update', async (payload) => {
      const result = await updateBotWhatsappProfile(io, authenticatedGoogleId, {
        avatarBase64: payload?.avatarBase64
      });
      clientSocket.emit('bot:branding:result', result);
    });

    clientSocket.on('plugin:save', async (payload) => {
      if (!isAdmin) {
        clientSocket.emit('plugin:save:result', {
          isSuccess: false,
          errorMessage: GLOBAL_MESSAGES.errors.pluginEditAdminOnly
        });
        return;
      }

      const { fileName, codeContent, preferCodeLocation } = payload || {};
      const resolvedLabel = String(fileName || '').trim() || extractPluginLocationFromCode(codeContent) || 'auto-location';
      emitLog(
        authenticatedGoogleId,
        'INFO',
        formatMsg(GLOBAL_MESSAGES.logs.pluginValidating, { fileName: resolvedLabel })
      );
      const validationResult = await validateAndSavePlugin(
        authenticatedGoogleId,
        fileName,
        codeContent,
        emitLog,
        { preferCodeLocation: Boolean(preferCodeLocation) }
      );

      if (validationResult.isSuccess) {
        await getActivePluginsRegistry(true);
        const latestCatalog = await getFeatureCatalogList(true);
        await refreshGlobalFeaturesCount();
        io.to('platform_admins').emit('plugin:list', getAvailablePluginsList());
        io.emit('catalog:update', latestCatalog);
        emitGlobalGatewayStatsUpdate(io, { force: true, forceRefreshFeatures: true }).catch(() => {});
        clientSocket.emit('plugin:save:result', {
          isSuccess: true,
          fileName: validationResult.fileName,
          detectedFrom: validationResult.detectedFrom || 'path'
        });
      } else {
        emitLog(
          authenticatedGoogleId,
          'ERROR',
          formatMsg(GLOBAL_MESSAGES.logs.pluginValidationFailed, {
            fileName: validationResult.fileName || resolvedLabel,
            errorType: validationResult.errorType,
            lineInfo: validationResult.lineNumber ? ` (Baris ${validationResult.lineNumber})` : ''
          })
        );
        clientSocket.emit('plugin:save:result', {
          isSuccess: false,
          fileName: validationResult.fileName || resolvedLabel,
          errorType: validationResult.errorType,
          lineNumber: validationResult.lineNumber,
          errorMessage: validationResult.errorMessage
        });
      }
    });

    clientSocket.on('plugin:toggle', async (payload) => {
      if (!isAdmin) return;
      const result = togglePluginEnabledState(authenticatedGoogleId, payload?.fileName, emitLog);
      if (result.isSuccess) {
        await getActivePluginsRegistry(true);
        const latestCatalog = await getFeatureCatalogList(true);
        await refreshGlobalFeaturesCount();
        io.to('platform_admins').emit('plugin:list', getAvailablePluginsList());
        io.emit('catalog:update', latestCatalog);
        emitGlobalGatewayStatsUpdate(io, { force: true, forceRefreshFeatures: true }).catch(() => {});
      }
    });

    clientSocket.on('plugin:delete', async (payload) => {
      if (!isAdmin) return;
      const deleted = deletePluginFile(authenticatedGoogleId, payload?.fileName, emitLog);
      if (deleted) {
        await getActivePluginsRegistry(true);
        const latestCatalog = await getFeatureCatalogList(true);
        await refreshGlobalFeaturesCount();
        io.to('platform_admins').emit('plugin:list', getAvailablePluginsList());
        io.emit('catalog:update', latestCatalog);
        emitGlobalGatewayStatsUpdate(io, { force: true, forceRefreshFeatures: true }).catch(() => {});
      }
    });
  });
}
