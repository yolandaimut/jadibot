// manajer sesi baileys, auto-connect, circuit breaker, pembersih ram, dan diagnostik runtime
import fs from 'fs';
import os from 'os';
import path from 'path';
import pino from 'pino';
import QRCode from 'qrcode';
import { Boom } from '@hapi/boom';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  Browsers,
  jidNormalizedUser,
  downloadMediaMessage
} from '@whiskeysockets/baileys';
import { uploadMediaToSupabaseStorage } from './supabase-storage.js';
import {
  ADMIN_WA_NUMBER,
  AI_PROVIDER_CONFIG,
  AUTO_CONNECT_MAX_RETRIES,
  AUTO_CONNECT_TIMEOUT_MS,
  MAIN_DATABASE_FILE_PATH,
  PLUGINS_ROOT_DIR,
  SESSIONS_ROOT_FOLDER_PATH,
  SESSIONS_VOLUME_ROOT,
  CONFIG
} from './config.js';
import { GLOBAL_MESSAGES, formatMsg } from './messages.js';
import {
  appendWebhookDeliveryLog,
  buildLast7DaysTrafficSeries,
  canUserCreateOrStartBot,
  formatBytesReadable,
  getAllUsersGlobalMonitorSnapshot,
  getBotSlotCapacityStatus,
  getGlobalAnnouncement,
  getGlobalAnnouncements,
  getGlobalPlatformStatistics,
  getJakartaDateKey,
  getMasterDatabaseCacheStatus,
  getPublicChatMessages,
  getUserSessionFolderPath,
  incrementDailyTrafficRecord,
  isPlatformAdminById,
  isPlatformAdminUser,
  listVouchers,
  readBotDatabase,
  readMasterDatabaseFile,
  upsertPrivateBotMinimalUserRecord,
  writeBotDatabaseAtomic,
  writeMasterDatabaseFileAtomic
} from './database.js';
import {
  executeDynamicPlugins,
  filterAndSortEventPlugins,
  getActivePluginsRegistry,
  getAvailablePluginsList,
  getCombinedCommandsArray,
  getFeatureCatalogList,
  scanPluginFilesRecursive
} from './plugin-manager.js';
import {
  attachPrivateBotRuntimeToSocket,
  ensurePrivateBotGlobalDb,
  getPrivateBotDefaultConfig,
  handlePrivateBotIncomingMessage
} from './private-bot-adapter.js';
import { scheduleSessionsVaultSync, scheduleVaultExtrasSync } from './supabase-vault.js';
import { sendWebPushToUser } from './web-push.js';
import { askUnifiedAI } from './neosoft.js';
import Extra from '../system/extra.js';
import defaultSerialize from '../system/serialize.js';
import socketRegistry from '../system/socket.js';
import Queue from '../system/queque.js';
import { deleteSessionConfig, setRuntimeErrorReporter, setSessionConfig } from '../system/mapping.js';
import {
  getTenantBucket,
  registerBotOwnerMapping,
  runWithTenantContext,
  scheduleTenantRuntimeSave,
  unregisterBotOwnerMapping
} from '../system/tenant-context.js';
import xuMessageHandler from '../handler.js';

const incomingMessageQueue = new Queue({ maxQueueSize: 20, itemTimeoutMs: 45000 });
const processedIncomingMsgIds = new Map();

// state auto-throttle dan circuit breaker per sesi serta per ruang chat
const CHAT_BURST_WINDOW_MS = 60 * 1000;
const CHAT_BURST_MAX_MESSAGES = 65;
const CHAT_BREAKER_COOLDOWN_MS = 45 * 1000;
const RECONNECT_BURST_WINDOW_MS = 2 * 60 * 1000;
const RECONNECT_BURST_THRESHOLD = 6;
const RECONNECT_BREAKER_COOLDOWN_MS = 30 * 1000;

const chatTrafficBuckets = new Map();
const reconnectBurstBuckets = new Map();
const activeCircuitBreakers = new Map();

const extraInstance = new Extra();

export const activeBotSessions = new Map();
export const userTerminalLogsCache = new Map();
export const userLiveInboxCache = new Map();

// mengambil daftar nama folder sesi aktif untuk whitelist pembersih sesi
export function getActiveSessionNamesSet() {
  const names = new Set();
  for (const sessionRecord of activeBotSessions.values()) {
    if (sessionRecord?.sessionName && !sessionRecord.isDeletingSession) {
      names.add(String(sessionRecord.sessionName).trim());
    }
  }
  return names;
}

const silentLogger = pino({ level: 'silent' });
let schedulerWorkerInterval = null;
let memoryCleanerInterval = null;
let lastExpiryReminderCheckMs = 0;
let lastAutoBackupCheckMs = 0;

// cooldown ai persona per bot dan chat agar tidak memicu spam beruntun
const aiReplyCooldownMap = new Map();
const AI_REPLY_COOLDOWN_MS = 3500;
const EXPIRY_REMINDER_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const AUTO_BACKUP_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const MAX_INBOX_CHATS_PER_USER = 30;
const MAX_INBOX_MESSAGES_PER_CHAT = 40;

// memeriksa lonjakan pesan ekstrem per sesi dan chat untuk memicu circuit breaker otomatis
function checkSessionMessageCircuitBreaker(googleUserId, chatJid, bypassBreaker = false) {
  if (bypassBreaker || !googleUserId || !chatJid) {
    return { allowed: true, newlyTripped: false, remainingSec: 0 };
  }

  const nowMs = Date.now();
  const breakerKey = `${googleUserId}:${chatJid}`;
  const existingTrip = activeCircuitBreakers.get(breakerKey);

  if (existingTrip && existingTrip.trippedUntil > nowMs) {
    return {
      allowed: false,
      newlyTripped: false,
      remainingSec: Math.ceil((existingTrip.trippedUntil - nowMs) / 1000)
    };
  }
  if (existingTrip) {
    activeCircuitBreakers.delete(breakerKey);
  }

  const rawHits = chatTrafficBuckets.get(breakerKey) || [];
  const recentHits = rawHits.filter((ts) => nowMs - ts <= CHAT_BURST_WINDOW_MS);
  recentHits.push(nowMs);
  chatTrafficBuckets.set(breakerKey, recentHits);

  if (recentHits.length > CHAT_BURST_MAX_MESSAGES) {
    const trippedUntil = nowMs + CHAT_BREAKER_COOLDOWN_MS;
    activeCircuitBreakers.set(breakerKey, {
      key: breakerKey,
      googleUserId,
      scope: chatJid,
      type: 'CHAT_FLOOD',
      reason: `Lonjakan ${recentHits.length} pesan/menit pada ${chatJid.split('@')[0]}`,
      hitsInWindow: recentHits.length,
      trippedAt: nowMs,
      trippedUntil
    });
    chatTrafficBuckets.delete(breakerKey);
    return {
      allowed: false,
      newlyTripped: true,
      remainingSec: Math.ceil(CHAT_BREAKER_COOLDOWN_MS / 1000)
    };
  }

  return { allowed: true, newlyTripped: false, remainingSec: 0 };
}

// mencatat frekuensi putus koneksi per sesi untuk menahan reconnect loop secara otomatis
function recordSessionDisconnectForBreaker(googleUserId) {
  if (!googleUserId) return { isLooping: false, extraDelayMs: 0 };

  const nowMs = Date.now();
  const prevHits = reconnectBurstBuckets.get(googleUserId) || [];
  const recentHits = prevHits.filter((ts) => nowMs - ts <= RECONNECT_BURST_WINDOW_MS);
  recentHits.push(nowMs);
  reconnectBurstBuckets.set(googleUserId, recentHits);

  if (recentHits.length >= RECONNECT_BURST_THRESHOLD) {
    const breakerKey = `${googleUserId}:reconnect`;
    activeCircuitBreakers.set(breakerKey, {
      key: breakerKey,
      googleUserId,
      scope: 'RECONNECT_LOOP',
      type: 'RECONNECT_LOOP',
      reason: `${recentHits.length}x putus koneksi dalam 2 menit`,
      hitsInWindow: recentHits.length,
      trippedAt: nowMs,
      trippedUntil: nowMs + RECONNECT_BREAKER_COOLDOWN_MS
    });
    return { isLooping: true, extraDelayMs: RECONNECT_BREAKER_COOLDOWN_MS };
  }

  return { isLooping: false, extraDelayMs: 0 };
}

// membersihkan status circuit breaker dan bucket throttle milik satu sesi atau seluruhnya
export function resetSessionCircuitBreaker(googleUserId = '') {
  const cleanUid = String(googleUserId || '').trim();
  let clearedCount = 0;

  if (!cleanUid) {
    clearedCount = activeCircuitBreakers.size;
    activeCircuitBreakers.clear();
    chatTrafficBuckets.clear();
    reconnectBurstBuckets.clear();
    return { clearedCount };
  }

  const prefix = `${cleanUid}:`;
  for (const key of Array.from(activeCircuitBreakers.keys())) {
    if (key.startsWith(prefix)) {
      activeCircuitBreakers.delete(key);
      clearedCount += 1;
    }
  }
  for (const key of Array.from(chatTrafficBuckets.keys())) {
    if (key.startsWith(prefix)) chatTrafficBuckets.delete(key);
  }
  reconnectBurstBuckets.delete(cleanUid);
  return { clearedCount };
}

// membersihkan cache ram sementara dan memicu gc bila tersedia untuk panel developer
export function clearRuntimeMemoryCaches({ clearInbox = true, clearLogs = false, clearBreakers = false } = {}) {
  const beforeMem = process.memoryUsage();
  const beforeRssMb = Math.round((beforeMem.rss / (1024 * 1024)) * 10) / 10;

  let clearedInboxUsers = 0;
  if (clearInbox) {
    clearedInboxUsers = userLiveInboxCache.size;
    userLiveInboxCache.clear();
  }

  let clearedLogUsers = 0;
  if (clearLogs) {
    clearedLogUsers = userTerminalLogsCache.size;
    userTerminalLogsCache.clear();
  }

  const clearedCooldowns = aiReplyCooldownMap.size;
  aiReplyCooldownMap.clear();

  const clearedDedupeIds = processedIncomingMsgIds.size;
  processedIncomingMsgIds.clear();

  let clearedBreakers = 0;
  if (clearBreakers) {
    clearedBreakers = resetSessionCircuitBreaker('').clearedCount;
  }

  if (typeof global.gc === 'function') {
    try {
      global.gc();
    } catch {
      // abaikan jika gc manual tidak diizinkan runtime
    }
  }

  const afterMem = process.memoryUsage();
  const afterRssMb = Math.round((afterMem.rss / (1024 * 1024)) * 10) / 10;

  return {
    beforeRssMb,
    afterRssMb,
    clearedInboxUsers,
    clearedLogUsers,
    clearedCooldowns,
    clearedDedupeIds,
    clearedBreakers
  };
}

// menyusun snapshot live queue, memori, soket aktif, database, dan circuit breaker untuk developer
export function getRuntimeQueueAndMemoryInspectorSnapshot() {
  const nowMs = Date.now();
  const mem = process.memoryUsage();
  const toMb = (bytes) => Math.round((Number(bytes || 0) / (1024 * 1024)) * 10) / 10;

  let liveInboxChats = 0;
  for (const chatsMap of userLiveInboxCache.values()) {
    liveInboxChats += chatsMap instanceof Map ? chatsMap.size : 0;
  }

  const activeSocketsList = typeof socketRegistry.listActive === 'function'
    ? socketRegistry.listActive().map(({ socket, ...meta }) => meta)
    : [];
  const xuBotCount = activeSocketsList.filter((item) => item.botType !== 'private_bot').length;
  const privateBotCount = activeSocketsList.filter((item) => item.botType === 'private_bot').length;

  let suryaDbSizeBytes = 0;
  const suryaDbPath = path.join(SESSIONS_VOLUME_ROOT, 'surya-db.json');
  try {
    if (fs.existsSync(suryaDbPath)) {
      suryaDbSizeBytes = fs.statSync(suryaDbPath).size;
    }
  } catch {
    suryaDbSizeBytes = 0;
  }

  const breakers = [];
  for (const [key, item] of activeCircuitBreakers.entries()) {
    if (!item || item.trippedUntil <= nowMs) {
      activeCircuitBreakers.delete(key);
      continue;
    }
    breakers.push({
      ...item,
      remainingSec: Math.ceil((item.trippedUntil - nowMs) / 1000)
    });
  }

  return {
    memory: {
      rssMb: toMb(mem.rss),
      heapUsedMb: toMb(mem.heapUsed),
      heapTotalMb: toMb(mem.heapTotal),
      externalMb: toMb(mem.external),
      osTotalMb: toMb(os.totalmem()),
      osFreeMb: toMb(os.freemem())
    },
    queue: incomingMessageQueue.getStats(),
    sockets: {
      total: activeSocketsList.length,
      xuBotCount,
      privateBotCount,
      activeList: activeSocketsList
    },
    caches: {
      liveInboxUsers: userLiveInboxCache.size,
      liveInboxChats,
      terminalLogUsers: userTerminalLogsCache.size,
      aiCooldownKeys: aiReplyCooldownMap.size,
      dedupeMsgIds: processedIncomingMsgIds.size
    },
    database: {
      ...getMasterDatabaseCacheStatus(),
      suryaDbSizeBytes,
      suryaDbSizeLabel: formatBytesReadable(suryaDbSizeBytes)
    },
    circuitBreakers: breakers,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: nowMs
  };
}

// menjalankan pembersihan map memori berkala setiap 5 menit untuk mencegah memory leak jangka panjang
function startRuntimeMemoryCleaner() {
  if (memoryCleanerInterval) return;

  memoryCleanerInterval = setInterval(() => {
    const nowMs = Date.now();

    for (const [key, ts] of aiReplyCooldownMap.entries()) {
      if (nowMs - ts > 5 * 60 * 1000) aiReplyCooldownMap.delete(key);
    }

    for (const [key, ts] of processedIncomingMsgIds.entries()) {
      if (nowMs - ts > 10 * 60 * 1000) processedIncomingMsgIds.delete(key);
    }

    for (const [key, hits] of chatTrafficBuckets.entries()) {
      const fresh = hits.filter((ts) => nowMs - ts <= CHAT_BURST_WINDOW_MS);
      if (fresh.length === 0) chatTrafficBuckets.delete(key);
      else chatTrafficBuckets.set(key, fresh);
    }

    for (const [uid, hits] of reconnectBurstBuckets.entries()) {
      const fresh = hits.filter((ts) => nowMs - ts <= RECONNECT_BURST_WINDOW_MS);
      if (fresh.length === 0) reconnectBurstBuckets.delete(uid);
      else reconnectBurstBuckets.set(uid, fresh);
    }

    for (const [key, entry] of activeCircuitBreakers.entries()) {
      if (!entry || entry.trippedUntil <= nowMs) activeCircuitBreakers.delete(key);
    }

    const inboxCutoff24h = nowMs - 24 * 60 * 60 * 1000;
    const offlineIdleCutoff6h = nowMs - 6 * 60 * 60 * 1000;

    for (const [uid, chatsMap] of userLiveInboxCache.entries()) {
      const isOnline = activeBotSessions.get(uid)?.status === 'CONNECTED';
      let newestChatTs = 0;

      for (const [chatJid, chatObj] of chatsMap.entries()) {
        const filteredMsgs = (Array.isArray(chatObj.messages) ? chatObj.messages : []).filter(
          (m) => Number(m?.timestamp || 0) >= inboxCutoff24h
        );
        if (filteredMsgs.length === 0) {
          chatsMap.delete(chatJid);
        } else {
          chatObj.messages = filteredMsgs;
          if (Number(chatObj.lastTimestamp || 0) > newestChatTs) {
            newestChatTs = Number(chatObj.lastTimestamp || 0);
          }
        }
      }

      if (chatsMap.size === 0 || (!isOnline && newestChatTs > 0 && newestChatTs < offlineIdleCutoff6h)) {
        userLiveInboxCache.delete(uid);
      }
    }
  }, 5 * 60 * 1000);

  if (typeof memoryCleanerInterval.unref === 'function') {
    memoryCleanerInterval.unref();
  }
}

startRuntimeMemoryCleaner();

// pelacak velocity request real-time dan top active endpoints
const VELOCITY_BUCKET_SECONDS = 3;
const VELOCITY_HISTORY_PAST_SLOTS = 6;
const velocityHistoryBuckets = Array(VELOCITY_HISTORY_PAST_SLOTS).fill(0);
let currentVelocityBucketCount = 0;
const endpointActivityCounters = new Map();

// mencatat aktivitas endpoint non-internal dengan menyamarkan parameter id dinamis
export function recordRealtimeActivityHit(methodLabel = 'GET', routePath = '/api/unknown') {
  const cleanMethod = String(methodLabel || 'GET').toUpperCase().slice(0, 8);
  const sanitizedPath = String(routePath || '/')
    .trim()
    .replace(/\/XUC-[A-Z0-9-]+/gi, '/:orderId')
    .replace(/\/[0-9a-f]{24,}/gi, '/:id')
    .slice(0, 80);

  const isInternalRoute = /^\/(health|favicon\.ico|api\/admin\/|api\/auth\/me|socket\/session-sync)/i.test(sanitizedPath);
  if (isInternalRoute) return;

  currentVelocityBucketCount += 1;
  const counterKey = `${cleanMethod} ${sanitizedPath}`;
  const existing = endpointActivityCounters.get(counterKey) || {
    method: cleanMethod,
    path: sanitizedPath,
    hits: 0,
    lastHitAt: 0
  };
  existing.hits += 1;
  existing.lastHitAt = Date.now();
  endpointActivityCounters.set(counterKey, existing);
}

// menggeser jendela bucket velocity setiap 3 detik tanpa duplikasi slot
export function advanceTrafficVelocityBucket() {
  velocityHistoryBuckets.shift();
  velocityHistoryBuckets.push(currentVelocityBucketCount);
  currentVelocityBucketCount = 0;
  return getRealtimeTrafficSnapshot();
}

// membangun snapshot data live traffic velocity dan top active endpoints
export function getRealtimeTrafficSnapshot() {
  const series = [...velocityHistoryBuckets, currentVelocityBucketCount];
  const windowTotal = series.reduce((sum, val) => sum + Number(val || 0), 0);
  const totalWindowSec = series.length * VELOCITY_BUCKET_SECONDS;
  const reqPerSec = Math.round((windowTotal / totalWindowSec) * 10) / 10;

  const topEndpoints = Array.from(endpointActivityCounters.values())
    .sort((a, b) => b.hits - a.hits || b.lastHitAt - a.lastHitAt)
    .slice(0, 5);

  return {
    labels: ['-18s', '-15s', '-12s', '-9s', '-6s', '-3s', 'Now'],
    series,
    reqPerSec,
    currentHits: currentVelocityBucketCount,
    topEndpoints,
    timestamp: Date.now()
  };
}

// merekam semua tipe pesan termasuk album multi-media ke cache live inbox 24 jam
export function recordLiveInboxMessage(io, googleUserId, {
  chatJid = '',
  chatName = '',
  senderName = '',
  fromMe = false,
  type = 'text',
  text = '',
  mediaUrl = '',
  posterUrl = '',
  mediaItems = [],
  fileName = '',
  mimetype = '',
  timestamp = Date.now()
} = {}) {
  const cleanJid = String(chatJid || '').trim();
  const normalizedType = ['text', 'image', 'video', 'sticker', 'audio', 'album', 'document', 'location', 'contact'].includes(
    String(type || 'text').toLowerCase()
  )
    ? String(type).toLowerCase()
    : 'text';
  const cleanText = String(text || '').trim().slice(0, 1000);
  const cleanMediaItems = Array.isArray(mediaItems)
    ? mediaItems.filter((it) => it?.url).slice(0, 12).map((it) => ({
        type: it.type === 'video' ? 'video' : 'image',
        url: String(it.url).trim().slice(0, 500),
        posterUrl: String(it.posterUrl || '').trim().slice(0, 500)
      }))
    : [];
  const cleanMediaUrl = String(mediaUrl || cleanMediaItems[0]?.url || '').trim().slice(0, 500);
  const cleanPosterUrl = String(posterUrl || cleanMediaItems[0]?.posterUrl || '').trim().slice(0, 500);
  const cleanFileName = String(fileName || '').trim().slice(0, 160);
  const cleanMime = String(mimetype || '').trim().slice(0, 100);

  if (!googleUserId || !cleanJid || cleanJid === 'status@broadcast') return;
  if (!cleanText && !cleanMediaUrl && normalizedType === 'text') return;

  if (!userLiveInboxCache.has(googleUserId)) {
    userLiveInboxCache.set(googleUserId, new Map());
  }

  const chatsMap = userLiveInboxCache.get(googleUserId);
  const isGroup = cleanJid.endsWith('@g.us');
  const existing = chatsMap.get(cleanJid) || {
    jid: cleanJid,
    name: chatName || cleanJid.split('@')[0],
    isGroup,
    lastMessage: '',
    lastTimestamp: 0,
    unreadCount: 0,
    messages: []
  };

  if (chatName && chatName !== cleanJid.split('@')[0]) {
    existing.name = chatName;
  }

  const fallbackLabelMap = {
    image: '[Foto]',
    video: '[Video]',
    sticker: GLOBAL_MESSAGES.community.fallbackStickerLabel,
    audio: '[Pesan Suara]',
    album: `[Album • ${cleanMediaItems.length} Media]`,
    document: cleanFileName ? `[Dokumen] ${cleanFileName}` : '[Dokumen]',
    location: '[Lokasi]',
    contact: '[Kontak]'
  };
  const previewText = cleanText || fallbackLabelMap[normalizedType] || GLOBAL_MESSAGES.community.fallbackMessageLabel;

  const msgEntry = {
    id: `inb_${timestamp}_${Math.random().toString(36).slice(2, 6)}`,
    fromMe: Boolean(fromMe),
    senderName: String(senderName || (fromMe ? 'Bot' : existing.name)).slice(0, 60),
    type: normalizedType,
    text: cleanText,
    mediaUrl: cleanMediaUrl,
    posterUrl: cleanPosterUrl,
    mediaItems: cleanMediaItems,
    fileName: cleanFileName,
    mimetype: cleanMime,
    timestamp: Number(timestamp || Date.now())
  };

  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
  existing.messages = [...existing.messages, msgEntry]
    .filter((item) => Number(item?.timestamp || 0) >= cutoff24h)
    .slice(-MAX_INBOX_MESSAGES_PER_CHAT);
  existing.lastMessage = previewText;
  existing.lastTimestamp = msgEntry.timestamp;
  if (!fromMe) {
    existing.unreadCount = Number(existing.unreadCount || 0) + 1;
  }

  chatsMap.set(cleanJid, existing);

  if (chatsMap.size > MAX_INBOX_CHATS_PER_USER) {
    const sortedEntries = Array.from(chatsMap.entries()).sort((a, b) => b[1].lastTimestamp - a[1].lastTimestamp);
    userLiveInboxCache.set(googleUserId, new Map(sortedEntries.slice(0, MAX_INBOX_CHATS_PER_USER)));
  }

  if (io) {
    io.to(`user_${googleUserId}`).emit('inbox:update', getLiveInboxSnapshot(googleUserId));
  }
}

// mengekstrak tipe pesan dan mengunggah media masuk whatsapp agar tampil di chat
async function extractIncomingWhatsappInboxMedia(client, messageItem, m, googleUserId) {
  const rawMsg = messageItem?.message || {};
  const unwrappedMsg =
    rawMsg.ephemeralMessage?.message ||
    rawMsg.viewOnceMessage?.message ||
    rawMsg.viewOnceMessageV2?.message ||
    rawMsg.documentWithCaptionMessage?.message ||
    rawMsg;

  let type = 'text';
  let text = String(m?.body || '').trim();
  let mediaUrl = '';
  let fileName = '';
  let mimetype = '';
  let shouldDownload = false;
  let storageFolder = 'chat-images';
  let maxBytes = 6 * 1024 * 1024;

  if (unwrappedMsg.imageMessage) {
    type = 'image';
    text = text || String(unwrappedMsg.imageMessage.caption || '').trim();
    mimetype = unwrappedMsg.imageMessage.mimetype || 'image/jpeg';
    shouldDownload = true;
    storageFolder = 'chat-images';
    maxBytes = 6 * 1024 * 1024;
  } else if (unwrappedMsg.videoMessage) {
    type = 'video';
    text = text || String(unwrappedMsg.videoMessage.caption || '').trim();
    mimetype = unwrappedMsg.videoMessage.mimetype || 'video/mp4';
    shouldDownload = true;
    storageFolder = 'chat-videos';
    maxBytes = 14 * 1024 * 1024;
  } else if (unwrappedMsg.stickerMessage) {
    type = 'sticker';
    mimetype = unwrappedMsg.stickerMessage.mimetype || 'image/webp';
    shouldDownload = true;
    storageFolder = 'stickers';
    maxBytes = 4 * 1024 * 1024;
  } else if (unwrappedMsg.audioMessage) {
    type = 'audio';
    mimetype = unwrappedMsg.audioMessage.mimetype || 'audio/ogg';
    shouldDownload = true;
    storageFolder = 'chat-audio';
    maxBytes = 8 * 1024 * 1024;
  } else if (unwrappedMsg.documentMessage) {
    type = 'document';
    fileName = String(unwrappedMsg.documentMessage.fileName || 'dokumen').trim();
    text = text || String(unwrappedMsg.documentMessage.caption || '').trim();
    mimetype = unwrappedMsg.documentMessage.mimetype || 'application/octet-stream';
    shouldDownload = true;
    storageFolder = 'chat-docs';
    maxBytes = 10 * 1024 * 1024;
  } else if (unwrappedMsg.locationMessage || unwrappedMsg.liveLocationMessage) {
    type = 'location';
    const loc = unwrappedMsg.locationMessage || unwrappedMsg.liveLocationMessage;
    text = loc?.name || loc?.address || `Lokasi (${loc?.degreesLatitude || 0}, ${loc?.degreesLongitude || 0})`;
  } else if (unwrappedMsg.contactMessage || unwrappedMsg.contactsArrayMessage) {
    type = 'contact';
    text = unwrappedMsg.contactMessage?.displayName || 'Kontak WhatsApp';
  }

  if (shouldDownload) {
    try {
      const mediaBuffer = await downloadMediaMessage(
        messageItem,
        'buffer',
        {},
        { logger: silentLogger, reuploadRequest: client.updateMediaMessage }
      );
      if (Buffer.isBuffer(mediaBuffer) && mediaBuffer.length > 0 && mediaBuffer.length <= maxBytes) {
        const cleanMime = String(mimetype || 'application/octet-stream').split(';')[0].trim();
        const dataUrl = `data:${cleanMime};base64,${mediaBuffer.toString('base64')}`;
        const uploaded = await uploadMediaToSupabaseStorage({
          folder: storageFolder,
          ownerId: googleUserId,
          dataUrl,
          maxBytes
        });
        mediaUrl = uploaded?.url || '';
      }
    } catch {
      // tetap simpan log pesan ke inbox meski media gagal diunduh
    }
  }

  return { type, text, mediaUrl, fileName, mimetype };
}

// mengambil daftar percakapan wa live chat inbox terurut dari terbaru
export function getLiveInboxSnapshot(googleUserId) {
  const chatsMap = userLiveInboxCache.get(googleUserId);
  if (!chatsMap) return [];
  return Array.from(chatsMap.values()).sort((a, b) => Number(b.lastTimestamp || 0) - Number(a.lastTimestamp || 0));
}

// menandai percakapan inbox sebagai sudah dibaca
export function markLiveInboxChatRead(io, googleUserId, chatJid) {
  const chatsMap = userLiveInboxCache.get(googleUserId);
  if (!chatsMap || !chatsMap.has(chatJid)) return;
  const target = chatsMap.get(chatJid);
  target.unreadCount = 0;
  chatsMap.set(chatJid, target);
  if (io) {
    io.to(`user_${googleUserId}`).emit('inbox:update', getLiveInboxSnapshot(googleUserId));
  }
}

// mereset limit seluruh user milik akun ini secara terisolasi pada bucket googleUserId
export function resetAllUsersLimit(io, googleUserId, coreModules = {}, targetLimit = null) {
  const userDb = readBotDatabase(googleUserId);
  const resolvedLimit = Math.max(1, Math.min(10000, parseInt(targetLimit ?? userDb.settings?.limitConfig?.defaultLimit ?? 25, 10) || 25));
  const tenantBucket = getTenantBucket(googleUserId);
  const tenantUsers = tenantBucket?.users || {};

  let affectedCount = 0;
  for (const [jid, entry] of Object.entries(tenantUsers)) {
    if (!entry || typeof entry !== 'object') continue;
    delete entry.status_per_bot;
    entry.limit = resolvedLimit;
    tenantUsers[jid] = entry;
    affectedCount += 1;
  }

  if (affectedCount > 0) {
    scheduleTenantRuntimeSave(googleUserId);
  }

  userDb.settings.limitConfig = {
    ...(userDb.settings.limitConfig || {}),
    defaultLimit: resolvedLimit,
    lastResetDate: getJakartaDateKey(new Date())
  };
  writeBotDatabaseAtomic(googleUserId, userDb);

  if (io) {
    emitTerminalLog(
      io,
      googleUserId,
      'SUCCESS',
      formatMsg(GLOBAL_MESSAGES.logs.limitResetSuccess, { count: affectedCount, limit: resolvedLimit })
    );
    emitUserStatsSnapshot(io, googleUserId, userDb);
  }

  return { isSuccess: true, affectedCount, defaultLimit: resolvedLimit };
}

// memancarkan pembaruan statistik user dan global secara terpusat
export function emitUserStatsSnapshot(io, googleUserId, userDatabase) {
  if (!io || !googleUserId || !userDatabase) return;
  io.to(`user_${googleUserId}`).emit('stats:update', {
    userStats: {
      ...userDatabase,
      expiresAt: userDatabase.subscription?.expiresAt || 0
    },
    globalStats: getGlobalPlatformStatistics(activeBotSessions),
    trafficSeries: buildLast7DaysTrafficSeries(userDatabase.trafficHistory),
    topCommands: getTopCommandsLeaderboard(5)
  });
}

// memancarkan pembaruan monitor sesi global ke developer dan status kapasitas slot bot ke seluruh klien
export function emitAdminGlobalSessionsSnapshot(io) {
  if (!io) return;
  try {
    const snapshot = getAllUsersGlobalMonitorSnapshot(activeBotSessions);
    io.to('platform_admins').emit('admin:sessions:data', snapshot);
    io.emit('bot:slots:update', snapshot.summary?.botSlots || getBotSlotCapacityStatus(activeBotSessions));
  } catch {
    // abaikan error sementara pemancaran snapshot admin
  }
}

// memancarkan log terminal ke klien dan menyimpan riwayat ringkas
export function emitTerminalLog(io, googleUserId, logLevel, logMessage) {
  const timestampText = new Date().toLocaleTimeString('id-ID', { hour12: false });
  const logEntry = {
    timestamp: timestampText,
    level: logLevel,
    message: logMessage
  };

  if (!userTerminalLogsCache.has(googleUserId)) {
    userTerminalLogsCache.set(googleUserId, []);
  }
  const userLogs = userTerminalLogsCache.get(googleUserId);
  userLogs.push(logEntry);
  if (userLogs.length > 100) userLogs.shift();

  io.to(`user_${googleUserId}`).emit('terminal:log', logEntry);
}

const adminRuntimeErrorsBuffer = [];
const MAX_ADMIN_RUNTIME_ERRORS = 8;

// memancarkan error runtime modul inti khusus ke inspector plugin ide milik developer
export function emitAdminRuntimeError(io, sourceLabel = 'System', errorObj = null) {
  const timestamp = new Date().toLocaleTimeString('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour12: false
  });
  const rawMessage = errorObj instanceof Error
    ? errorObj.message
    : String(errorObj || 'Unknown runtime error');
  const rawStack = errorObj instanceof Error && errorObj.stack
    ? errorObj.stack.split('\n').slice(0, 6).join('\n')
    : rawMessage;

  const entry = {
    fileName: String(sourceLabel || 'System').trim(),
    errorMessage: `[${timestamp} WIB] ${rawStack}`,
    timestamp
  };

  adminRuntimeErrorsBuffer.unshift(entry);
  if (adminRuntimeErrorsBuffer.length > MAX_ADMIN_RUNTIME_ERRORS) {
    adminRuntimeErrorsBuffer.pop();
  }

  if (io) {
    io.to('platform_admins').emit('plugin:error', entry);
  }
}

// mengambil riwayat error runtime terakhir agar tetap muncul saat ide baru dibuka
export function getAdminRuntimeErrors() {
  return [...adminRuntimeErrorsBuffer];
}

// menormalisasi target jid grup, nomor telepon, maupun lid termasuk suffix perangkat
export function resolveTargetWhatsappJid(rawTarget) {
  const clean = String(rawTarget || '').trim();
  if (!clean) return null;
  if (/^[\d-]+@g\.us$/i.test(clean)) return clean;
  if (/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/i.test(clean)) return jidNormalizedUser(clean);

  const digits = clean.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 20) return null;
  return `${digits}@s.whatsapp.net`;
}

// memproses variabel dinamis pada template pesan langsung maupun terjadwal
export function formatMessageTemplateVariables(rawMessage, botDatabase) {
  const nowJakarta = new Date();
  const dateLabel = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'full'
  }).format(nowJakarta);
  const timeLabel = `${new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(nowJakarta)} WIB`;

  const botName = botDatabase?.settings?.botName || CONFIG.platformName;
  return String(rawMessage || '')
    .replaceAll('{botName}', botName)
    .replaceAll('{date}', dateLabel)
    .replaceAll('{time}', timeLabel);
}

// memproses pola spintax untuk variasi pesan anti-ban
export function parseSpintaxText(rawText) {
  let output = String(rawText || '');
  const spintaxRegex = /\{([^{}]+)\}/g;
  let guardCount = 0;

  while (spintaxRegex.test(output) && guardCount < 10) {
    guardCount += 1;
    output = output.replace(spintaxRegex, (_match, groupContent) => {
      const options = String(groupContent).split('|').map((s) => s.trim()).filter(Boolean);
      if (options.length === 0) return '';
      return options[Math.floor(Math.random() * options.length)];
    });
  }
  return output;
}

// meneruskan event pesan masuk ke webhook url user beserta pencatatan delivery log
export async function forwardIncomingToUserWebhook(userDatabase, payload, io = null, googleUserId = '') {
  const targetUrl = String(userDatabase?.settings?.webhookUrl || '').trim();
  if (!/^https?:\/\/.+/i.test(targetUrl)) return;

  const ownerUserId = String(googleUserId || payload?.botUserId || '').trim();
  const startedAtMs = Date.now();
  let statusCode = 0;
  let isSuccess = false;
  let errorMessage = '';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const headers = { 'Content-Type': 'application/json' };
    if (userDatabase?.settings?.webhookSecret) {
      headers['x-webhook-secret'] = userDatabase.settings.webhookSecret;
    }

    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);

    statusCode = Number(res.status || 0);
    isSuccess = Boolean(res.ok);
    if (!res.ok) {
      errorMessage = `HTTP ${statusCode}`;
    }
  } catch (err) {
    errorMessage = err?.name === 'AbortError' ? 'Timeout (>8s)' : String(err?.message || 'Network error');
  }

  if (ownerUserId) {
    const updatedLogs = appendWebhookDeliveryLog(ownerUserId, {
      event: payload?.event || 'message.received',
      url: targetUrl,
      statusCode,
      isSuccess,
      durationMs: Date.now() - startedAtMs,
      errorMessage,
      timestamp: Date.now()
    });
    if (io) {
      io.to(`user_${ownerUserId}`).emit('webhook:logs:update', updatedLogs);
    }
  }
}

// memperbarui foto profil whatsapp bot langsung dari dashboard
export async function updateBotWhatsappProfile(io, googleUserId, { avatarBase64 = '' } = {}) {
  const session = activeBotSessions.get(googleUserId);
  if (!session || session.status !== 'CONNECTED' || !session.socketInstance) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.botMustBeOnlineAvatar };
  }

  const client = session.socketInstance;
  const botJid = client.user?.jid || (client.user?.id ? `${client.user.id.split(':')[0]}@s.whatsapp.net` : '');
  if (!botJid) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.activeBotJidNotFound };
  }

  if (typeof avatarBase64 !== 'string' || !avatarBase64.trim()) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.avatarRequired };
  }

  let nextAvatarUrl = session.profile?.avatarUrl || '';

  try {
    const rawBase64 = avatarBase64.includes(',') ? avatarBase64.split(',').pop() : avatarBase64;
    const imageBuffer = Buffer.from(String(rawBase64 || '').trim(), 'base64');
    if (!imageBuffer.length || imageBuffer.length > 5 * 1024 * 1024) {
      return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.avatarTooLarge };
    }

    await client.updateProfilePicture(botJid, imageBuffer);

    try {
      const refreshedUrl = await client.profilePictureUrl(botJid, 'image');
      if (refreshedUrl) {
        nextAvatarUrl = refreshedUrl;
        if (session.profile) session.profile.avatarUrl = refreshedUrl;
      }
    } catch {
      // abaikan jika url foto profil terbaru belum tersinkron
    }

    if (io) {
      if (session.profile) {
        io.to(`user_${googleUserId}`).emit('connection:status', {
          status: 'CONNECTED',
          profile: session.profile,
          isAutoReconnect: false
        });
      }
      emitTerminalLog(io, googleUserId, 'SUCCESS', GLOBAL_MESSAGES.logs.avatarUpdated);
    }

    return { isSuccess: true, updatedAvatar: true, avatarUrl: nextAvatarUrl };
  } catch (err) {
    return { isSuccess: false, errorMessage: err?.message || GLOBAL_MESSAGES.errors.avatarUpdateFailed };
  }
}

// mengonversi data url base64 menjadi buffer dan mendeteksi mimetype
function parseBase64MediaInput(rawBase64) {
  const clean = String(rawBase64 || '').trim();
  if (!clean) return null;
  const match = clean.match(/^data:([^;]+);base64,(.+)$/i);
  if (match) {
    return {
      mimetype: match[1],
      buffer: Buffer.from(match[2], 'base64')
    };
  }
  return {
    mimetype: 'application/octet-stream',
    buffer: Buffer.from(clean, 'base64')
  };
}

// menghasilkan jawaban ai persona xu bot secara terpusat melalui neosoft.js
export async function generateAiPersonaReply({
  systemPrompt = '',
  userMessage = '',
  senderName = 'Pengguna',
  botName = CONFIG.platformName
} = {}) {
  const cleanUserMsg = String(userMessage || '').trim().slice(0, 1000);
  if (!cleanUserMsg) return null;

  try {
    const aiResult = await askUnifiedAI({
      systemPrompt,
      userMessage: cleanUserMsg,
      senderName,
      botName
    });
    if (aiResult?.reply) {
      return aiResult.reply.slice(0, 1500);
    }
  } catch {
    // lanjutkan ke fallback respons lokal jika jaringan neosoft tidak terjangkau
  }

  const lower = cleanUserMsg.toLowerCase();
  if (/^(halo|hai|hi|assalamualaikum|p|permisi|selamat)/i.test(lower)) {
    return `Halo ${senderName}! Saya asisten otomatis *${botName}*. Ada yang bisa saya bantu hari ini?`;
  }
  if (/(harga|price|beli|sewa|order|daftar)/i.test(lower)) {
    return `Terima kasih sudah menghubungi *${botName}*, ${senderName}. Pesan Anda terkait informasi layanan atau order telah kami terima. Silakan sebutkan detail kebutuhan Anda agar segera dibantu.`;
  }
  return `Halo ${senderName}, pesan Anda sudah diterima oleh asisten AI *${botName}*. Saat ini saya membantu berdasarkan panduan sistem kami—silakan jelaskan pertanyaan Anda secara singkat.`;
}

// mengirim pesan teks atau multi-media asli baileys ke grup atau chat pribadi
export async function sendDirectWhatsAppMessage(io, googleUserId, payload = {}) {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const activeSession = activeBotSessions.get(googleUserId);

  if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.botMustBeConnectedSend };
  }

  const targetJid = resolveTargetWhatsappJid(payload.targetJid);
  if (!targetJid) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidTargetJid };
  }

  const botDatabase = readBotDatabase(googleUserId);
  const client = activeSession.socketInstance;
  const mediaType = String(payload.mediaType || 'text').trim().toLowerCase();
  const formattedCaption = formatMessageTemplateVariables(payload.caption ?? payload.message ?? '', botDatabase).trim();

  let mentionsList = undefined;
  if (payload.mentionAll && targetJid.endsWith('@g.us')) {
    try {
      let participants = global.db?.metadata?.[targetJid]?.participants || [];
      if (participants.length === 0) {
        const meta = await client.groupMetadata(targetJid).catch(() => null);
        participants = meta?.participants || [];
      }
      const mentionJids = participants
        .map((p) => p?.id)
        .filter((id) => typeof id === 'string' && /(@s\.whatsapp\.net|@lid)$/i.test(id));
      if (mentionJids.length > 0) {
        mentionsList = mentionJids;
      }
    } catch {
      // lanjutkan kirim tanpa mentions jika metadata grup gagal diambil
    }
  }

  let messageContent = null;

  if (mediaType === 'text') {
    if (!formattedCaption) {
      return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.emptyMessageText };
    }
    messageContent = { text: formattedCaption };
  } else if (['image', 'video', 'audio', 'sticker', 'document'].includes(mediaType)) {
    const parsedBase64 = parseBase64MediaInput(payload.mediaBase64);
    const mediaUrl = String(payload.mediaUrl || '').trim();
    const mediaSource = parsedBase64 ? parsedBase64.buffer : (mediaUrl ? { url: mediaUrl } : null);

    if (!mediaSource) {
      return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.mediaSourceRequired };
    }

    if (mediaType === 'image') {
      messageContent = {
        image: mediaSource,
        caption: formattedCaption || undefined,
        mimetype: parsedBase64?.mimetype || payload.mimetype || 'image/jpeg'
      };
    } else if (mediaType === 'video') {
      messageContent = {
        video: mediaSource,
        caption: formattedCaption || undefined,
        mimetype: parsedBase64?.mimetype || payload.mimetype || 'video/mp4'
      };
    } else if (mediaType === 'audio') {
      const isPtt = Boolean(payload.ptt);
      messageContent = {
        audio: mediaSource,
        mimetype: isPtt ? 'audio/ogg; codecs=opus' : (parsedBase64?.mimetype || 'audio/mpeg'),
        ptt: isPtt
      };
    } else if (mediaType === 'sticker') {
      if (typeof client.sendSticker === 'function') {
        try {
          let stickerInput = parsedBase64 ? parsedBase64.buffer : null;
          if (!stickerInput && mediaUrl) {
            const fetched = await fetch(mediaUrl);
            if (!fetched.ok) {
              throw new Error(formatMsg(GLOBAL_MESSAGES.errors.stickerDownloadFailed, { status: fetched.status }));
            }
            stickerInput = Buffer.from(await fetched.arrayBuffer());
          }
          if (stickerInput) {
            await client.sendSticker(targetJid, stickerInput, null, {
              packname: botDatabase?.settings?.packname || CONFIG.platformName,
              author: botDatabase?.settings?.author || 'Xu Core'
            });
            recordRealtimeActivityHit('POST', payload.sourceRoute || '/api/whatsapp/direct-send');
            recordLiveInboxMessage(io, googleUserId, {
              chatJid: targetJid,
              chatName: global.db?.metadata?.[targetJid]?.subject || global.db?.users?.[targetJid]?.name || targetJid.split('@')[0],
              senderName: botDatabase?.settings?.botName || 'Bot',
              fromMe: true,
              type: 'sticker',
              text: '',
              mediaUrl: mediaUrl || '',
              timestamp: Date.now()
            });
            emitLog(
              googleUserId,
              'SUCCESS',
              formatMsg(GLOBAL_MESSAGES.logs.stickerSent, { target: targetJid.split('@')[0] })
            );
            return { isSuccess: true, targetJid, messageId: null };
          }
        } catch (stickerErr) {
          emitLog(
            googleUserId,
            'WARN',
            formatMsg(GLOBAL_MESSAGES.logs.stickerFallbackWarn, { error: stickerErr.message })
          );
        }
      }
      messageContent = { sticker: mediaSource };
    } else if (mediaType === 'document') {
      messageContent = {
        document: mediaSource,
        fileName: String(payload.fileName || 'document').trim(),
        mimetype: String(payload.mimetype || parsedBase64?.mimetype || 'application/octet-stream').trim(),
        caption: formattedCaption || undefined
      };
    }
  } else if (mediaType === 'location') {
    const loc = payload.location || {};
    messageContent = {
      location: {
        degreesLatitude: Number(loc.degreesLatitude || 0),
        degreesLongitude: Number(loc.degreesLongitude || 0),
        name: String(loc.name || '').trim() || undefined,
        address: String(loc.address || '').trim() || undefined
      }
    };
  } else if (mediaType === 'contact') {
    const contact = payload.contact || {};
    const cleanPhone = String(contact.phoneNumber || '').replace(/\D/g, '');
    const displayName = String(contact.fullName || 'Kontak').trim();
    if (!cleanPhone) {
      return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidContactPhone };
    }
    const vcard = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `FN:${displayName}`,
      `TEL;type=CELL;type=VOICE;waid=${cleanPhone}:+${cleanPhone}`,
      'END:VCARD'
    ].join('\n');
    messageContent = {
      contacts: {
        displayName,
        contacts: [{ vcard }]
      }
    };
  } else {
    return {
      isSuccess: false,
      errorMessage: formatMsg(GLOBAL_MESSAGES.errors.unsupportedMediaType, { mediaType })
    };
  }

  if (mentionsList) {
    messageContent.mentions = mentionsList;
  }

  try {
    const sentMsg = await client.sendMessage(targetJid, messageContent, {
      bypassGroupBan: payload.bypassGroupBan !== false
    });
    recordRealtimeActivityHit('POST', payload.sourceRoute || '/api/whatsapp/direct-send');
    const shortTarget = targetJid.split('@')[0];
    if (!payload.skipInboxRecord) {
      recordLiveInboxMessage(io, googleUserId, {
        chatJid: targetJid,
        chatName: global.db?.metadata?.[targetJid]?.subject || global.db?.users?.[targetJid]?.name || shortTarget,
        senderName: botDatabase?.settings?.botName || 'Bot',
        fromMe: true,
        type: mediaType,
        text: formattedCaption,
        mediaUrl: String(payload.mediaUrl || '').trim(),
        posterUrl: String(payload.posterUrl || '').trim(),
        fileName: String(payload.fileName || '').trim(),
        mimetype: String(payload.mimetype || '').trim(),
        timestamp: Date.now()
      });
    }
    emitLog(
      googleUserId,
      'SUCCESS',
      formatMsg(GLOBAL_MESSAGES.logs.directMessageSent, {
        mediaType: mediaType.toUpperCase(),
        target: shortTarget,
        mentionTag: mentionsList ? ' (Mention All)' : ''
      })
    );
    return { isSuccess: true, targetJid, messageId: sentMsg?.key?.id || null };
  } catch (sendError) {
    emitLog(
      googleUserId,
      'ERROR',
      formatMsg(GLOBAL_MESSAGES.logs.directMessageFailed, {
        mediaType: mediaType.toUpperCase(),
        target: targetJid.split('@')[0],
        error: sendError.message
      })
    );
    return { isSuccess: false, errorMessage: sendError.message || GLOBAL_MESSAGES.errors.sendMessageFailed };
  }
}

// mencari socket whatsapp aktif dari activeBotSessions maupun registri global socket.js
function findAvailableDeliverySocket(preferredGoogleUserId = null) {
  if (preferredGoogleUserId) {
    const ownSession = activeBotSessions.get(preferredGoogleUserId);
    if (ownSession?.status === 'CONNECTED' && ownSession.socketInstance) {
      return { senderUserId: preferredGoogleUserId, socketInstance: ownSession.socketInstance };
    }
    const regOwnSock = socketRegistry.getByOwner(preferredGoogleUserId);
    if (regOwnSock) {
      return { senderUserId: preferredGoogleUserId, socketInstance: regOwnSock };
    }
  }

  for (const [uid, sess] of activeBotSessions.entries()) {
    if (sess?.status === 'CONNECTED' && sess.socketInstance && isPlatformAdminById(uid)) {
      return { senderUserId: uid, socketInstance: sess.socketInstance };
    }
  }

  for (const [uid, sess] of activeBotSessions.entries()) {
    if (sess?.status === 'CONNECTED' && sess.socketInstance) {
      return { senderUserId: uid, socketInstance: sess.socketInstance };
    }
  }

  const activeList = socketRegistry.listActive();
  if (activeList.length > 0) {
    return {
      senderUserId: activeList[0].googleUserId || 'registry',
      socketInstance: activeList[0].socket
    };
  }

  return null;
}

// mengirim kode otp reset password ke nomor whatsapp owner terdaftar
export async function sendSystemOtpWhatsAppMessage(io, { preferredUserId = null, targetPhone = '', email = '', otpCode = '' } = {}) {
  const targetJid = resolveTargetWhatsappJid(targetPhone);
  if (!targetJid) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.invalidTargetWaPhone };
  }

  const delivery = findAvailableDeliverySocket(preferredUserId);
  if (!delivery) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.noActiveBotForOtp };
  }

  const otpText = formatMsg(GLOBAL_MESSAGES.whatsapp.otpMessage, { email, otpCode });

  try {
    await delivery.socketInstance.sendMessage(targetJid, { text: otpText });
    if (io) {
      emitTerminalLog(
        io,
        delivery.senderUserId,
        'INFO',
        formatMsg(GLOBAL_MESSAGES.logs.otpSentLog, { email, phone: targetPhone })
      );
    }
    return { isSuccess: true, sentViaUserId: delivery.senderUserId };
  } catch (err) {
    return {
      isSuccess: false,
      errorMessage: formatMsg(GLOBAL_MESSAGES.errors.otpWaSendFailed, { error: err.message })
    };
  }
}

// membersihkan file cache sesi baileys tanpa menghapus creds.json
export function clearUserSessionPreKeys(io, googleUserId) {
  const discovered = findValidUserSession(googleUserId);
  const userDb = readBotDatabase(googleUserId);
  const folderPath = discovered?.folderPath || getUserSessionFolderPath(googleUserId, userDb.sessionName);

  if (!folderPath || !fs.existsSync(folderPath)) {
    return {
      isSuccess: false,
      deletedCount: 0,
      freedBytes: 0,
      freedLabel: '0 B',
      errorMessage: GLOBAL_MESSAGES.errors.sessionFolderNotFound
    };
  }

  const targetCachePattern = /^(pre-key|sender-key|session)-.*\.json$/i;
  let deletedCount = 0;
  let freedBytes = 0;

  try {
    const entries = fs.readdirSync(folderPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const lowerName = entry.name.toLowerCase();
      if (lowerName === 'creds.json' || lowerName === '.owner.json') continue;
      if (!targetCachePattern.test(entry.name)) continue;

      const fullFilePath = path.join(folderPath, entry.name);
      try {
        const size = fs.statSync(fullFilePath).size;
        fs.unlinkSync(fullFilePath);
        deletedCount += 1;
        freedBytes += size;
      } catch {
        // abaikan file yang sedang terkunci
      }
    }

    const freedLabel = formatBytesReadable(freedBytes);
    if (io) {
      emitTerminalLog(
        io,
        googleUserId,
        'SUCCESS',
        formatMsg(GLOBAL_MESSAGES.logs.preKeysCleared, { count: deletedCount, freedLabel })
      );
      emitAdminGlobalSessionsSnapshot(io);
    }

    return {
      isSuccess: true,
      deletedCount,
      freedBytes,
      freedLabel,
      sessionFolder: folderPath
    };
  } catch (err) {
    return {
      isSuccess: false,
      deletedCount: 0,
      freedBytes: 0,
      freedLabel: '0 B',
      errorMessage: formatMsg(GLOBAL_MESSAGES.errors.clearPreKeysFailed, { error: err.message })
    };
  }
}

// membuat arsip zip database.json dan plugins lalu mengirim otomatis ke whatsapp developer
export async function runScheduledAutoBackupToAdmin(io, forceNow = false) {
  const masterDb = readMasterDatabaseFile();
  const backupCfg = masterDb.autoBackup || { enabled: false, intervalHours: 24, lastRunAt: 0 };

  if (!forceNow) {
    if (!backupCfg.enabled) return { isSuccess: false, skipped: true };
    const intervalMs = Math.max(1, Number(backupCfg.intervalHours || 24)) * 60 * 60 * 1000;
    if (Date.now() - Number(backupCfg.lastRunAt || 0) < intervalMs) {
      return { isSuccess: false, skipped: true };
    }
  }

  const delivery = findAvailableDeliverySocket(null);
  const adminJid = resolveTargetWhatsappJid(backupCfg.targetWaNumber || ADMIN_WA_NUMBER);
  if (!delivery || !adminJid) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.noActiveBotOrAdminWa };
  }

  try {
    const { zipSync } = await import('fflate');
    const zipEntries = {};

    if (fs.existsSync(MAIN_DATABASE_FILE_PATH)) {
      zipEntries['database.json'] = new Uint8Array(fs.readFileSync(MAIN_DATABASE_FILE_PATH));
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
    const fileName = `xu-core-autobackup-${stamp}.zip`;
    const sizeLabel = formatBytesReadable(archiveBuffer.length);

    await delivery.socketInstance.sendMessage(adminJid, {
      document: archiveBuffer,
      fileName,
      mimetype: 'application/zip',
      caption: formatMsg(GLOBAL_MESSAGES.whatsapp.autoBackupCaption, {
        pluginCount: pluginFiles.length,
        sizeLabel
      })
    });

    const latestMaster = readMasterDatabaseFile();
    latestMaster.autoBackup = {
      ...(latestMaster.autoBackup || {}),
      enabled: Boolean(backupCfg.enabled),
      intervalHours: Number(backupCfg.intervalHours || 24),
      targetWaNumber: String(backupCfg.targetWaNumber || ADMIN_WA_NUMBER),
      lastRunAt: Date.now(),
      lastFileName: fileName,
      lastSizeLabel: sizeLabel
    };
    writeMasterDatabaseFileAtomic(latestMaster);

    if (io) {
      emitTerminalLog(
        io,
        delivery.senderUserId,
        'SUCCESS',
        formatMsg(GLOBAL_MESSAGES.logs.autoBackupSent, { fileName })
      );
    }
    return { isSuccess: true, fileName, sizeLabel };
  } catch (err) {
    return { isSuccess: false, errorMessage: err.message };
  }
}

// menghitung waktu eksekusi berikutnya untuk jadwal harian berbasis zona Asia/Jakarta
export function computeNextJakartaDailyTimestamp(timeHHMM, fromMs = Date.now()) {
  const [rawHour, rawMinute] = String(timeHHMM || '08:00').split(':').map((n) => parseInt(n, 10));
  const hour = Number.isFinite(rawHour) ? Math.max(0, Math.min(23, rawHour)) : 8;
  const minute = Number.isFinite(rawMinute) ? Math.max(0, Math.min(59, rawMinute)) : 0;

  const jakartaDateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(fromMs));

  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  let candidateMs = Date.parse(`${jakartaDateStr}T${hh}:${mm}:00+07:00`);

  if (Number.isNaN(candidateMs) || candidateMs <= fromMs + 5000) {
    candidateMs = (Number.isNaN(candidateMs) ? fromMs : candidateMs) + 24 * 60 * 60 * 1000;
  }
  return candidateMs;
}

// memeriksa dan mengirim pengingat masa aktif otomatis h-3 dan h-1 ke nomor owner terdaftar
async function processSubscriptionExpiryReminders(io, nowMs) {
  if (nowMs - lastExpiryReminderCheckMs < EXPIRY_REMINDER_CHECK_INTERVAL_MS) {
    return;
  }
  lastExpiryReminderCheckMs = nowMs;

  const masterDb = readMasterDatabaseFile();
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const THREE_DAYS_MS = 3 * ONE_DAY_MS;

  for (const googleUserId of Object.keys(masterDb.users || {})) {
    if (isPlatformAdminById(googleUserId)) continue;

    const userDb = readBotDatabase(googleUserId);
    const sub = userDb.subscription || {};
    const expiresAt = Number(sub.expiresAt || 0);
    if (expiresAt <= nowMs) continue;

    const remainingMs = expiresAt - nowMs;
    const isWithinH3 = remainingMs <= THREE_DAYS_MS && remainingMs > ONE_DAY_MS;
    const isWithinH1 = remainingMs <= ONE_DAY_MS;

    let reminderStage = null;
    if (isWithinH1 && !sub.notifiedH1) {
      reminderStage = 'H-1';
    } else if (isWithinH3 && !sub.notifiedH3) {
      reminderStage = 'H-3';
    }

    if (!reminderStage) continue;

    const ownerCandidates = [
      ...(Array.isArray(userDb.settings?.owners) ? userDb.settings.owners : []),
      userDb.phoneNumber
    ]
      .map((n) => String(n || '').replace(/\D/g, ''))
      .filter((n) => n.length >= 8);

    const targetOwnerNumber = ownerCandidates[0];
    if (!targetOwnerNumber) continue;

    const delivery = findAvailableDeliverySocket(googleUserId);
    if (!delivery) continue;

    const targetJid = resolveTargetWhatsappJid(targetOwnerNumber);
    if (!targetJid) continue;

    const expiryLabel = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      dateStyle: 'full',
      timeStyle: 'short'
    }).format(new Date(expiresAt));

    const reminderText = formatMsg(GLOBAL_MESSAGES.whatsapp.expiryReminder, {
      stage: reminderStage,
      botName: userDb.settings?.botName || CONFIG.platformName,
      plan: sub.plan || 'Starter',
      expiryLabel,
      adminWa: ADMIN_WA_NUMBER
    });

    try {
      await delivery.socketInstance.sendMessage(targetJid, { text: reminderText });
      userDb.subscription = {
        ...sub,
        notifiedH3: reminderStage === 'H-3' ? true : Boolean(sub.notifiedH3),
        notifiedH1: reminderStage === 'H-1' ? true : Boolean(sub.notifiedH1),
        lastNotifiedExpiresAt: expiresAt
      };
      writeBotDatabaseAtomic(googleUserId, userDb);
      emitTerminalLog(
        io,
        googleUserId,
        'WARN',
        formatMsg(GLOBAL_MESSAGES.logs.expiryReminderSent, { stage: reminderStage, phone: targetOwnerNumber })
      );
      emitUserStatsSnapshot(io, googleUserId, userDb);
    } catch {
      // coba lagi pada siklus pengecekan berikutnya jika pengiriman gagal
    }
  }
}

// menjalankan worker jadwal pesan, pengingat masa aktif, auto-backup, dan mengaktifkan pelapor error website
export function startMessageSchedulerWorker(io, coreModules = {}) {
  setRuntimeErrorReporter((sourceLabel, errorObj) => {
    emitAdminRuntimeError(io, sourceLabel, errorObj);
  });

  if (schedulerWorkerInterval) return;

  schedulerWorkerInterval = setInterval(async () => {
    try {
      const nowMs = Date.now();
      const nowJakartaDate = getJakartaDateKey(new Date(nowMs));
      const jakartaHour = parseInt(
        new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', hour12: false }).format(new Date(nowMs)),
        10
      );
      const masterDb = readMasterDatabaseFile();

      for (const googleUserId of Object.keys(masterDb.users || {})) {
        const userDatabase = readBotDatabase(googleUserId);
        const limitCfg = userDatabase.settings?.limitConfig || {};
        if (
          limitCfg.autoResetEnabled &&
          jakartaHour >= Number(limitCfg.resetHourWib ?? 0) &&
          limitCfg.lastResetDate !== nowJakartaDate
        ) {
          resetAllUsersLimit(io, googleUserId, coreModules, limitCfg.defaultLimit ?? 25);
        }

        const activeSession = activeBotSessions.get(googleUserId);
        if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
          continue;
        }

        if (isBotSubscriptionExpired(googleUserId, userDatabase)) continue;

        const schedules = Array.isArray(userDatabase.scheduledMessages) ? userDatabase.scheduledMessages : [];
        if (schedules.length === 0) continue;

        let hasChanges = false;
        const updatedSchedules = [];
        const activeSessionBotType = activeSession.botType === 'private_bot' ? 'private_bot' : 'xu_bot';

        for (const item of schedules) {
          const itemBotType = item?.botType === 'private_bot' ? 'private_bot' : 'xu_bot';
          if (!item || !item.isActive || itemBotType !== activeSessionBotType || Number(item.nextRunAt || 0) > nowMs) {
            updatedSchedules.push(item);
            continue;
          }

          const sendResult = await sendDirectWhatsAppMessage(io, googleUserId, {
            targetJid: item.targetJid,
            message: item.message,
            mentionAll: Boolean(item.mentionAll),
            sourceRoute: '/api/whatsapp/scheduler'
          });

          hasChanges = true;
          const nextItem = {
            ...item,
            lastRunAt: nowMs,
            runCount: Number(item.runCount || 0) + 1,
            lastStatus: sendResult.isSuccess ? 'SENT' : 'FAILED'
          };

          if (item.repeatType === 'daily') {
            nextItem.nextRunAt = computeNextJakartaDailyTimestamp(item.dailyTime || '08:00', nowMs);
          } else if (item.repeatType === 'interval') {
            const intervalMinutes = Math.max(1, Number(item.intervalMinutes || 60));
            nextItem.nextRunAt = nowMs + intervalMinutes * 60 * 1000;
          } else {
            nextItem.isActive = false;
            nextItem.lastStatus = sendResult.isSuccess ? 'COMPLETED' : 'FAILED';
          }

          updatedSchedules.push(nextItem);
        }

        if (hasChanges) {
          userDatabase.scheduledMessages = updatedSchedules;
          writeBotDatabaseAtomic(googleUserId, userDatabase);
          const filteredForActive = updatedSchedules.filter(
            (s) => (s?.botType === 'private_bot' ? 'private_bot' : 'xu_bot') === activeSessionBotType
          );
          io.to(`user_${googleUserId}`).emit('schedule:list', filteredForActive);
        }
      }

      await processSubscriptionExpiryReminders(io, nowMs);

      if (nowMs - lastAutoBackupCheckMs >= AUTO_BACKUP_CHECK_INTERVAL_MS) {
        lastAutoBackupCheckMs = nowMs;
        await runScheduledAutoBackupToAdmin(io, false);
      }
    } catch (err) {
      emitAdminRuntimeError(io, 'session-manager.js (scheduler)', err);
    }
  }, 15000);

  schedulerWorkerInterval.unref();
}

// mengambil 5 perintah paling populer dari global.db.statistic
export function getTopCommandsLeaderboard(limitCount = 5) {
  const statsMap = global.db?.statistic || {};
  return Object.entries(statsMap)
    .map(([cmdKey, info]) => ({
      name: info?.name || cmdKey,
      hit: Number(info?.hit || 0),
      hittoday: Number(info?.hittoday || 0),
      lastused: Number(info?.lastused || 0)
    }))
    .filter((item) => item.hit > 0)
    .sort((a, b) => b.hit - a.hit)
    .slice(0, limitCount);
}

// memeriksa apakah masa aktif langganan bot sudah habis
export function isBotSubscriptionExpired(googleUserId, botDatabase) {
  if (isPlatformAdminById(googleUserId)) return false;
  const expiresAt = Number(botDatabase?.subscription?.expiresAt || 0);
  if (expiresAt <= 0) return false;
  return Date.now() > expiresAt;
}

// menyinkronkan seluruh pengaturan dinamis xu bot ke global.db.setting terpisah dari private bot
export function syncBotSettingsToGlobalDb(botJid, settingsObject) {
  if (!botJid || !settingsObject) return;
  global.db = global.db || {};
  global.db.setting = global.db.setting || {};

  const formattedOwners = (Array.isArray(settingsObject.owners) ? settingsObject.owners : [])
    .map((num) => String(num).replace(/\D/g, ''))
    .filter((num) => num.length >= 6)
    .map((num) => `${num}@s.whatsapp.net`);

  const rawPrefixes = String(settingsObject.prefixConfig?.prefixes || '.!/#').trim();
  const primaryPrefix = rawPrefixes.charAt(0) || '.';

  global.db.setting[botJid] = {
    ...(global.db.setting[botJid] || {}),
    botName: settingsObject.botName || CONFIG.platformName,
    botname: settingsObject.botName || CONFIG.platformName,
    packname: settingsObject.packname || CONFIG.platformName,
    author: settingsObject.author || 'Xu Core',
    header: settingsObject.menuConfig?.header || CONFIG.header,
    footer: settingsObject.menuConfig?.footer || CONFIG.footer,
    thumbnailUrl: settingsObject.menuConfig?.thumbnailUrl || '',
    prefix: primaryPrefix,
    prefixConfig: settingsObject.prefixConfig || { prefixes: '.!/#' },
    multiprefix: Boolean(settingsObject.multiprefix ?? true),
    isNoPrefix: Boolean(settingsObject.isNoPrefix ?? true),
    allowedPc: Boolean(settingsObject.allowedPc ?? true),
    self: settingsObject.publicMode === false,
    antispam: Boolean(settingsObject.antispam ?? true),
    autoblockcmd: Boolean(settingsObject.autoblockcmd),
    maintenance: Boolean(settingsObject.maintenance),
    groupmode: Boolean(settingsObject.groupmode),
    verify: Boolean(settingsObject.verify),
    button: Boolean(settingsObject.button ?? true),
    autoreadsw: Boolean(settingsObject.autoreadsw),
    autoreact: Boolean(settingsObject.autoreact),
    autolevelup: Boolean(settingsObject.autolevelup ?? true),
    isAiEnabled: Boolean(settingsObject.isAiEnabled),
    aiSystemPrompt: String(settingsObject.aiSystemPrompt || ''),
    bannedGroups: Array.isArray(settingsObject.bannedGroups) ? [...settingsObject.bannedGroups] : [],
    owners: formattedOwners,
    toxic: Array.isArray(settingsObject.toxic) ? settingsObject.toxic : []
  };
}

// memvalidasi sesi terdaftar atau sesi yang baru menyelesaikan pairing
function isValidRegisteredSession(sessionFolderPath) {
  const credsPath = path.join(sessionFolderPath, 'creds.json');
  if (!fs.existsSync(credsPath)) return false;
  try {
    const parsedCreds = JSON.parse(fs.readFileSync(credsPath, 'utf-8'));
    if (!parsedCreds || !parsedCreds.me?.id) return false;
    const isFullyRegistered = parsedCreds.registered === true;
    const hasCompletedPairing = Boolean(
      parsedCreds.account?.accountSignatureKey || parsedCreds.account?.details
    );
    return isFullyRegistered || hasCompletedPairing;
  } catch {
    return false;
  }
}

// menulis metadata pemilik sesi lengkap dengan lastConnectedAt untuk deteksi sesi dormant
function writeSessionOwnerMetadata(sessionFolderPath, googleUserId, sessionName, phoneNumber = null, markConnectedNow = false) {
  try {
    fs.mkdirSync(sessionFolderPath, { recursive: true });
    const ownerFilePath = path.join(sessionFolderPath, '.owner.json');
    const existingMeta = readSessionOwnerMetadata(sessionFolderPath) || {};
    const nowMs = Date.now();
    const payload = {
      googleUserId,
      sessionName,
      phoneNumber: phoneNumber || existingMeta.phoneNumber || null,
      createdAt: Number(existingMeta.createdAt || nowMs),
      lastConnectedAt: markConnectedNow ? nowMs : Number(existingMeta.lastConnectedAt || 0),
      updatedAt: nowMs
    };
    const tempOwnerPath = `${ownerFilePath}.${process.pid}.${nowMs}.tmp`;
    fs.writeFileSync(tempOwnerPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tempOwnerPath, ownerFilePath);
  } catch {
    // abaikan error penulisan metadata pemilik
  }
}

// membaca metadata pemilik sesi dari folder sesi
function readSessionOwnerMetadata(sessionFolderPath) {
  const ownerFilePath = path.join(sessionFolderPath, '.owner.json');
  if (!fs.existsSync(ownerFilePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(ownerFilePath, 'utf-8'));
  } catch {
    return null;
  }
}

// menghapus semua folder sesi milik akun ini termasuk sisa pairing atau folder lama
function removeAllUserSessionFolders(googleUserId, extraSessionNames = []) {
  const removedNames = new Set();
  const userDb = readBotDatabase(googleUserId);
  const directCandidates = new Set(
    [
      ...extraSessionNames,
      userDb?.sessionName,
      userDb?.phoneNumber,
      `qr_${googleUserId}`
    ]
      .map((name) => String(name || '').trim())
      .filter(Boolean)
  );

  for (const folderName of directCandidates) {
    const folderPath = getUserSessionFolderPath(googleUserId, folderName);
    if (fs.existsSync(folderPath)) {
      try {
        fs.rmSync(folderPath, { recursive: true, force: true });
        removedNames.add(folderName);
      } catch {
        // abaikan jika folder sedang terkunci sementara
      }
    }
  }

  if (!fs.existsSync(SESSIONS_ROOT_FOLDER_PATH)) return Array.from(removedNames);

  const userPhoneDigits = String(userDb?.phoneNumber || '').replace(/\D/g, '');
  for (const entry of fs.readdirSync(SESSIONS_ROOT_FOLDER_PATH, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folderName = entry.name;
    const folderPath = path.join(SESSIONS_ROOT_FOLDER_PATH, folderName);
    const ownerMeta = readSessionOwnerMetadata(folderPath);

    let isOwnedByUser = ownerMeta?.googleUserId === googleUserId || folderName.includes(googleUserId);
    if (!isOwnedByUser && userPhoneDigits && !ownerMeta?.googleUserId) {
      try {
        const credsPath = path.join(folderPath, 'creds.json');
        if (fs.existsSync(credsPath)) {
          const creds = JSON.parse(fs.readFileSync(credsPath, 'utf-8'));
          const credsPhone = String(creds?.me?.id || '').split(':')[0].split('@')[0].replace(/\D/g, '');
          if (credsPhone && credsPhone === userPhoneDigits) isOwnedByUser = true;
        }
      } catch {
        // abaikan creds rusak
      }
    }

    if (isOwnedByUser) {
      try {
        fs.rmSync(folderPath, { recursive: true, force: true });
        removedNames.add(folderName);
      } catch {
        // abaikan error hapus folder sisa
      }
    }
  }

  return Array.from(removedNames);
}

// menutup semua listener termasuk call dan mengakhiri soket lama secara bersih
function cleanupSocketListenersAndEnd(socketInstance) {
  if (!socketInstance) return;
  try {
    socketInstance.ev.removeAllListeners('connection.update');
    socketInstance.ev.removeAllListeners('creds.update');
    socketInstance.ev.removeAllListeners('messages.upsert');
    socketInstance.ev.removeAllListeners('groups.upsert');
    socketInstance.ev.removeAllListeners('groups.update');
    socketInstance.ev.removeAllListeners('group-participants.update');
    socketInstance.ev.removeAllListeners('call');
    socketInstance.end(undefined);
  } catch {
    // abaikan error penutupan socket
  }
}

// mencari folder sesi terdaftar milik akun tanpa menghidupkan kembali sesi yang sudah logout
export function findValidUserSession(googleUserId) {
  const userDatabase = readBotDatabase(googleUserId);

  if (userDatabase.sessionName === null && userDatabase.phoneNumber === null) {
    return null;
  }

  const candidateNames = [userDatabase.sessionName, userDatabase.phoneNumber, `qr_${googleUserId}`].filter(Boolean);

  for (const candidateName of candidateNames) {
    const candidateFolder = getUserSessionFolderPath(googleUserId, candidateName);
    if (isValidRegisteredSession(candidateFolder)) {
      if (userDatabase.sessionName !== candidateName) {
        userDatabase.sessionName = candidateName;
        writeBotDatabaseAtomic(googleUserId, userDatabase);
      }
      writeSessionOwnerMetadata(candidateFolder, googleUserId, candidateName, userDatabase.phoneNumber);
      return { sessionName: candidateName, folderPath: candidateFolder };
    }
  }

  if (!fs.existsSync(SESSIONS_ROOT_FOLDER_PATH)) return null;

  for (const entry of fs.readdirSync(SESSIONS_ROOT_FOLDER_PATH, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folderName = entry.name;
    const folderPath = path.join(SESSIONS_ROOT_FOLDER_PATH, folderName);
    if (!isValidRegisteredSession(folderPath)) continue;

    const ownerMeta = readSessionOwnerMetadata(folderPath);
    let isMatchedByPhone = false;
    if (userDatabase.phoneNumber) {
      try {
        const creds = JSON.parse(fs.readFileSync(path.join(folderPath, 'creds.json'), 'utf-8'));
        const credsPhone = String(creds?.me?.id || '').split(':')[0].split('@')[0];
        isMatchedByPhone = credsPhone === userDatabase.phoneNumber;
      } catch {
        isMatchedByPhone = false;
      }
    }

    if (ownerMeta?.googleUserId === googleUserId || folderName.includes(googleUserId) || isMatchedByPhone) {
      userDatabase.sessionName = folderName;
      writeBotDatabaseAtomic(googleUserId, userDatabase);
      writeSessionOwnerMetadata(folderPath, googleUserId, folderName, userDatabase.phoneNumber);
      return { sessionName: folderName, folderPath };
    }
  }

  return null;
}

// menghentikan seluruh timer sesi termasuk timer permintaan pairing code
function clearSessionTimers(sessionRecord) {
  if (!sessionRecord) return;
  if (sessionRecord.reconnectTimer) {
    clearTimeout(sessionRecord.reconnectTimer);
    sessionRecord.reconnectTimer = null;
  }
  if (sessionRecord.connectTimeoutTimer) {
    clearTimeout(sessionRecord.connectTimeoutTimer);
    sessionRecord.connectTimeoutTimer = null;
  }
  if (sessionRecord.pairingRequestTimer) {
    clearTimeout(sessionRecord.pairingRequestTimer);
    sessionRecord.pairingRequestTimer = null;
  }
}

// menyimpan pemetaan lid ke nomor telepon dan menjadwalkan sinkronisasi vault otomatis
function persistLidMappingToVault(coreModules, lidKey, phoneJid) {
  if (!lidKey || !phoneJid) return;
  try {
    if (coreModules?.lid && typeof coreModules.lid.add === 'function') {
      coreModules.lid.add(phoneJid, lidKey);
    } else if (coreModules?.lid && typeof coreModules.lid.set === 'function') {
      coreModules.lid.set(lidKey, phoneJid);
    }
    scheduleVaultExtrasSync();
  } catch {
    // abaikan error sementara sinkronisasi lid
  }
}

// cache pemetaan lid ke phone jid agar chat masuk dan keluar tidak terpecah
const lidToPhoneJidCache = new Map();

// meresolusi identitas pesan menjadi pn @s.whatsapp.net melalui lid.js lalu menyinkronkan lid.json ke vault
async function resolvePhoneJidFromBaileysKey(client, messageKey = {}, coreModules = {}) {
  const lidHelper = coreModules?.lid;
  if (lidHelper && typeof lidHelper.resolveMessageIdentity === 'function') {
    const prevSize = lidHelper.lidMap instanceof Map ? lidHelper.lidMap.size : 0;
    const identity = await lidHelper.resolveMessageIdentity(client, messageKey);
    const nextSize = lidHelper.lidMap instanceof Map ? lidHelper.lidMap.size : 0;
    if (nextSize !== prevSize) {
      scheduleVaultExtrasSync();
    }
    return identity;
  }

  const rawRemoteJid = String(messageKey?.remoteJid || '').trim();
  const isGroup = rawRemoteJid.endsWith('@g.us');
  const pnCandidate = isGroup
    ? [messageKey?.participantPn, messageKey?.participantAlt, messageKey?.participant].find((id) =>
        typeof id === 'string' && id.endsWith('@s.whatsapp.net')
      )
    : [messageKey?.remoteJidAlt, messageKey?.senderPn, rawRemoteJid].find((id) =>
        typeof id === 'string' && id.endsWith('@s.whatsapp.net')
      );

  const normalizedPn = pnCandidate ? jidNormalizedUser(pnCandidate) : null;
  const chatJid = isGroup ? jidNormalizedUser(rawRemoteJid) : (normalizedPn || jidNormalizedUser(rawRemoteJid));
  const senderJid = normalizedPn || jidNormalizedUser(isGroup ? (messageKey?.participant || '') : rawRemoteJid);

  return {
    isGroup,
    chatJid,
    senderJid,
    senderPn: normalizedPn,
    phoneNumber: normalizedPn ? normalizedPn.split('@')[0].replace(/\D/g, '') : ''
  };
}

// menserialisasi pesan langsung via system/serialize.js dan meneruskan error ke inspector ide
async function serializeIncomingMessage(coreModules, client, rawMessage, io = null) {
  const serializeFn = typeof coreModules?.serialize === 'function'
    ? coreModules.serialize
    : defaultSerialize;

  try {
    return await serializeFn(client, rawMessage, coreModules?.store);
  } catch (serializeErr) {
    console.error('[SERIALIZE ERROR]', serializeErr?.message || serializeErr);
    emitAdminRuntimeError(io, 'system/serialize.js', serializeErr);
    return null;
  }
}

// memulai sesi whatsapp baileys multifungsi (xu_bot atau private_bot) dengan isolasi AsyncLocalStorage per googleUserId
export async function startWhatsAppSession(
  io,
  coreModules,
  googleUserId,
  connectionMethod = 'qr',
  phoneNumberInput = '',
  attemptCount = 1,
  forceRestart = false
) {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const botDatabase = readBotDatabase(googleUserId);
  const activeBotType = (botDatabase.botType || botDatabase.settings?.botType) === 'private_bot'
    ? 'private_bot'
    : 'xu_bot';
  const activeBotTypeLabel = activeBotType === 'private_bot' ? 'PRIVATE BOT' : 'XU BOT';
  const maxReconnectRetries = Math.max(5, Number(AUTO_CONNECT_MAX_RETRIES) || 5);

  if (isBotSubscriptionExpired(googleUserId, botDatabase)) {
    emitLog(googleUserId, 'ERROR', GLOBAL_MESSAGES.logs.subscriptionExpiredStart);
    io.to(`user_${googleUserId}`).emit('connection:status', {
      status: 'DISCONNECTED',
      profile: null,
      isAutoReconnect: false,
      reason: 'SUBSCRIPTION_EXPIRED'
    });
    return;
  }

  const existingSession = activeBotSessions.get(googleUserId);
  const isPostPairingMode = connectionMethod === 'post-pairing';
  const isAutoReconnect = connectionMethod === 'reconnect' || isPostPairingMode;
  const isManualAuthMode = connectionMethod === 'pairing' || connectionMethod === 'qr';

  if (existingSession) {
    if (!forceRestart && existingSession.status === 'CONNECTED' && existingSession.socketInstance) {
      io.to(`user_${googleUserId}`).emit('connection:status', {
        status: 'CONNECTED',
        profile: existingSession.profile,
        isAutoReconnect: false
      });
      return;
    }

    if (connectionMethod === 'reconnect' && !forceRestart && existingSession.status === 'CONNECTING') {
      io.to(`user_${googleUserId}`).emit('connection:status', {
        status: 'CONNECTING',
        profile: null,
        isAutoReconnect: Boolean(existingSession.isAutoReconnect)
      });
      return;
    }

    existingSession.isDeletingSession = true;
    clearSessionTimers(existingSession);
    cleanupSocketListenersAndEnd(existingSession.socketInstance);
    activeBotSessions.delete(googleUserId);
  }

  const cleanedPhoneInput = String(phoneNumberInput || '').replace(/[^0-9]/g, '');
  let activeSessionName = botDatabase.sessionName;

  if (isManualAuthMode) {
    removeAllUserSessionFolders(googleUserId, [existingSession?.sessionName, activeSessionName, cleanedPhoneInput]);

    if (connectionMethod === 'pairing' && cleanedPhoneInput) {
      activeSessionName = cleanedPhoneInput;
      botDatabase.phoneNumber = cleanedPhoneInput;
      botDatabase.sessionName = activeSessionName;
    } else {
      activeSessionName = `qr_${googleUserId}`;
      botDatabase.phoneNumber = null;
      botDatabase.sessionName = activeSessionName;
    }
    writeBotDatabaseAtomic(googleUserId, botDatabase);
  } else if (isPostPairingMode) {
    activeSessionName = existingSession?.sessionName || botDatabase.sessionName || cleanedPhoneInput || `qr_${googleUserId}`;
    const postPairingFolder = getUserSessionFolderPath(googleUserId, activeSessionName);
    if (!fs.existsSync(path.join(postPairingFolder, 'creds.json'))) {
      activeBotSessions.delete(googleUserId);
      io.to(`user_${googleUserId}`).emit('connection:status', {
        status: 'DISCONNECTED',
        profile: null,
        isAutoReconnect: false
      });
      emitAdminGlobalSessionsSnapshot(io);
      return;
    }
  } else if (connectionMethod === 'reconnect') {
    const discoveredSession = findValidUserSession(googleUserId);
    if (!discoveredSession) {
      activeBotSessions.delete(googleUserId);
      io.to(`user_${googleUserId}`).emit('connection:status', {
        status: 'DISCONNECTED',
        profile: null,
        isAutoReconnect: false
      });
      emitAdminGlobalSessionsSnapshot(io);
      return;
    }
    activeSessionName = discoveredSession.sessionName;
  }

  const userSessionFolder = getUserSessionFolderPath(googleUserId, activeSessionName);
  fs.mkdirSync(userSessionFolder, { recursive: true });
  writeSessionOwnerMetadata(userSessionFolder, googleUserId, activeSessionName, botDatabase.phoneNumber);

  const sessionRecord = {
    socketInstance: null,
    status: 'CONNECTING',
    profile: null,
    sessionName: activeSessionName,
    botType: activeBotType,
    connectionMethod,
    isAutoReconnect,
    wasPreviouslyConnected: Boolean(!isManualAuthMode && !isPostPairingMode && existingSession?.wasPreviouslyConnected),
    attemptCount,
    connectedAt: 0,
    reconnectTimer: null,
    connectTimeoutTimer: null,
    pairingRequestTimer: null,
    hasRequestedPairing: false,
    latestPairingCode: null,
    latestQrDataUrl: null,
    isDeletingSession: false
  };
  activeBotSessions.set(googleUserId, sessionRecord);

  io.to(`user_${googleUserId}`).emit('connection:status', {
    status: 'CONNECTING',
    profile: null,
    isAutoReconnect
  });
  emitAdminGlobalSessionsSnapshot(io);
  emitLog(
    googleUserId,
    'INFO',
    formatMsg(GLOBAL_MESSAGES.logs.sessionPreparing, {
      method: connectionMethod.toUpperCase(),
      botTypeLabel: activeBotTypeLabel,
      attempt: attemptCount,
      maxRetries: maxReconnectRetries,
      sessionName: activeSessionName
    })
  );

  if (isAutoReconnect) {
    const timeoutDurationMs = Math.max(45000, Number(AUTO_CONNECT_TIMEOUT_MS) || 45000);
    sessionRecord.connectTimeoutTimer = setTimeout(async () => {
      const latestRecord = activeBotSessions.get(googleUserId);
      if (!latestRecord || latestRecord !== sessionRecord || latestRecord.status === 'CONNECTED' || latestRecord.isDeletingSession) {
        return;
      }

      clearSessionTimers(latestRecord);
      cleanupSocketListenersAndEnd(latestRecord.socketInstance);

      if (latestRecord.attemptCount >= maxReconnectRetries) {
        emitLog(
          googleUserId,
          'ERROR',
          formatMsg(GLOBAL_MESSAGES.logs.reconnectMaxRetryTimeout, { maxRetries: maxReconnectRetries })
        );
        await destroyBotSession(io, coreModules, googleUserId, false, 'MAX_RETRY_EXCEEDED');
        return;
      }

      const nextAttempt = latestRecord.attemptCount + 1;
      const persistedDb = readBotDatabase(googleUserId);
      emitLog(
        googleUserId,
        'WARN',
        formatMsg(GLOBAL_MESSAGES.logs.reconnectTimeoutRetry, {
          attempt: nextAttempt,
          maxRetries: maxReconnectRetries
        })
      );
      latestRecord.reconnectTimer = setTimeout(() => {
        startWhatsAppSession(io, coreModules, googleUserId, 'reconnect', persistedDb.phoneNumber || '', nextAttempt, true);
      }, 2500);
    }, timeoutDurationMs);
  }

  try {
    const { state: authState, saveCreds } = await useMultiFileAuthState(userSessionFolder);

    let latestVersion;
    try {
      const waVersionInfo = await fetchLatestWaWebVersion();
      latestVersion = waVersionInfo?.version;
    } catch {
      latestVersion = undefined;
    }

    if (activeBotSessions.get(googleUserId) !== sessionRecord || sessionRecord.isDeletingSession) {
      return;
    }

    const client = makeWASocket({
      ...(latestVersion ? { version: latestVersion } : {}),
      logger: silentLogger,
      printQRInTerminal: false,
      auth: {
        creds: authState.creds,
        keys: makeCacheableSignalKeyStore(authState.keys, silentLogger)
      },
      browser: Browsers.ubuntu('Chrome'),
      keepAliveIntervalMs: 25000,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      retryRequestDelayMs: 500,
      maxMsgRetryCount: 5,
      markOnlineOnConnect: activeBotType !== 'private_bot',
      generateHighQualityLinkPreview: true,
      syncFullHistory: false
    });

    // menyematkan identitas googleUserId dan tipe bot aktif pada soket untuk isolasi penuh
    client._xuOwnerId = googleUserId;
    client._xuBotType = activeBotType;

    if (activeBotType === 'private_bot') {
      await attachPrivateBotRuntimeToSocket(client, botDatabase, coreModules, emitLog, googleUserId);
    } else {
      extraInstance.registerComponents(client);
    }

    const originalSendMessage = client.sendMessage.bind(client);
    client.sendMessage = async (recipientJid, messageContent, messageOptions = {}) => {
      const sendResult = await originalSendMessage(recipientJid, messageContent, messageOptions);
      recordRealtimeActivityHit('POST', '/api/whatsapp/send');
      const latestDatabase = readBotDatabase(googleUserId);
      latestDatabase.totalMessagesSent += 1;
      incrementDailyTrafficRecord(latestDatabase, 'out');
      writeBotDatabaseAtomic(googleUserId, latestDatabase);
      emitUserStatsSnapshot(io, googleUserId, latestDatabase);
      return sendResult;
    };

    sessionRecord.socketInstance = client;

    const requestPairingCodeSafely = async () => {
      if (sessionRecord.hasRequestedPairing) return;
      const currentRecord = activeBotSessions.get(googleUserId);
      if (
        !currentRecord ||
        currentRecord !== sessionRecord ||
        currentRecord.isDeletingSession ||
        client.authState.creds.registered
      ) {
        return;
      }
      sessionRecord.hasRequestedPairing = true;
      if (sessionRecord.pairingRequestTimer) {
        clearTimeout(sessionRecord.pairingRequestTimer);
        sessionRecord.pairingRequestTimer = null;
      }

      try {
        const rawCode = await client.requestPairingCode(cleanedPhoneInput);
        if (activeBotSessions.get(googleUserId) !== sessionRecord || sessionRecord.isDeletingSession) {
          return;
        }
        const formattedCode = rawCode?.match(/.{1,4}/g)?.join('-') || rawCode;
        sessionRecord.latestPairingCode = formattedCode;
        io.to(`user_${googleUserId}`).emit('connection:status', {
          status: 'CONNECTING',
          profile: null,
          isAutoReconnect: false
        });
        io.to(`user_${googleUserId}`).emit('pairing:code', formattedCode);
        emitLog(
          googleUserId,
          'SUCCESS',
          formatMsg(GLOBAL_MESSAGES.logs.pairingIssued, { code: formattedCode })
        );
      } catch (pairingError) {
        emitLog(
          googleUserId,
          'ERROR',
          formatMsg(GLOBAL_MESSAGES.logs.pairingRequestError, { error: pairingError.message })
        );
        io.to(`user_${googleUserId}`).emit('pairing:error', GLOBAL_MESSAGES.errors.pairingRequestFailed);
      }
    };

    if (connectionMethod === 'pairing' && cleanedPhoneInput && !client.authState.creds.registered) {
      sessionRecord.pairingRequestTimer = setTimeout(() => {
        requestPairingCodeSafely();
      }, 2200);
    }

    client.ev.on('creds.update', async () => {
      const currentRecord = activeBotSessions.get(googleUserId);
      if (!currentRecord || currentRecord !== sessionRecord || currentRecord.isDeletingSession) {
        return;
      }
      await saveCreds();
    });

    // memantau status koneksi baileys dan memetakan botJid ke googleUserId pemiliknya
    client.ev.on('connection.update', async (connectionState) => {
      const currentRecord = activeBotSessions.get(googleUserId);
      if (!currentRecord || currentRecord !== sessionRecord || currentRecord.isDeletingSession) {
        return;
      }

      const { connection, lastDisconnect, qr } = connectionState;

      if (qr && isAutoReconnect) {
        clearSessionTimers(currentRecord);
        socketRegistry.deleteByOwner(googleUserId);
        cleanupSocketListenersAndEnd(client);

        if (currentRecord.attemptCount >= maxReconnectRetries) {
          emitLog(googleUserId, 'ERROR', GLOBAL_MESSAGES.logs.reconnectSessionExpired);
          await destroyBotSession(io, coreModules, googleUserId, false, 'SESSION_EXPIRED_RELINK');
          return;
        }

        const nextAttempt = currentRecord.attemptCount + 1;
        const persistedDb = readBotDatabase(googleUserId);
        emitLog(
          googleUserId,
          'WARN',
          formatMsg(GLOBAL_MESSAGES.logs.reconnectSyncDelayed, {
            attempt: nextAttempt,
            maxRetries: maxReconnectRetries
          })
        );
        currentRecord.reconnectTimer = setTimeout(() => {
          startWhatsAppSession(io, coreModules, googleUserId, 'reconnect', persistedDb.phoneNumber || '', nextAttempt, true);
        }, 3000);
        return;
      }

      if (qr && connectionMethod === 'pairing' && cleanedPhoneInput && !client.authState.creds.registered) {
        requestPairingCodeSafely();
        return;
      }

      if (qr && connectionMethod === 'qr' && !client.authState.creds.registered) {
        try {
          const qrImageDataUrl = await QRCode.toDataURL(qr, {
            margin: 2,
            width: 280,
            color: { dark: '#090d16', light: '#ffffff' }
          });
          sessionRecord.latestQrDataUrl = qrImageDataUrl;
          io.to(`user_${googleUserId}`).emit('connection:status', {
            status: 'CONNECTING',
            profile: null,
            isAutoReconnect: false
          });
          io.to(`user_${googleUserId}`).emit('qr:update', qrImageDataUrl);
          emitLog(
            googleUserId,
            'INFO',
            formatMsg(GLOBAL_MESSAGES.logs.qrLoaded, { sessionName: activeSessionName })
          );
        } catch (qrRenderError) {
          emitLog(
            googleUserId,
            'ERROR',
            formatMsg(GLOBAL_MESSAGES.logs.qrRenderError, { error: qrRenderError.message })
          );
        }
      }

      if (connection === 'open') {
        clearSessionTimers(currentRecord);
        resetSessionCircuitBreaker(googleUserId);

        const normalizedBotJid = jidNormalizedUser(client.user?.id || '');
        const cleanPhoneNumber = normalizedBotJid.split('@')[0];
        const whatsappName = client.user?.name || client.user?.verifiedName || CONFIG.platformName;
        const connectedTimestamp = Date.now();

        if (client.user) {
          client.user.jid = normalizedBotJid;
        }

        registerBotOwnerMapping(normalizedBotJid, googleUserId);
        registerBotOwnerMapping(cleanPhoneNumber, googleUserId);

        socketRegistry.set(normalizedBotJid, client, {
          googleUserId,
          botType: activeBotType,
          sessionName: activeSessionName,
          connectedAt: connectedTimestamp
        });
        if (coreModules.socket && coreModules.socket !== socketRegistry && typeof coreModules.socket.set === 'function') {
          coreModules.socket.set(normalizedBotJid, client);
        }

        const latestDatabase = readBotDatabase(googleUserId);
        latestDatabase.hasEverConnected = true;
        latestDatabase.isStoppedByUser = false;
        latestDatabase.phoneNumber = cleanPhoneNumber;
        latestDatabase.sessionName = activeSessionName;
        latestDatabase.setupMeta = {
          ...(latestDatabase.setupMeta || {}),
          completed: true,
          botNumber: cleanPhoneNumber || latestDatabase.setupMeta?.botNumber || '',
          updatedAt: connectedTimestamp
        };
        writeBotDatabaseAtomic(googleUserId, latestDatabase, { immediate: true });
        setSessionConfig(googleUserId, latestDatabase);
        writeSessionOwnerMetadata(userSessionFolder, googleUserId, activeSessionName, cleanPhoneNumber, true);

        if (activeBotType === 'private_bot') {
          ensurePrivateBotGlobalDb(normalizedBotJid, latestDatabase);
        } else {
          syncBotSettingsToGlobalDb(normalizedBotJid, latestDatabase.settings);
        }
        scheduleSessionsVaultSync(false);

        let avatarImageUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(whatsappName)}&background=10b981&color=fff&size=128`;
        try {
          const fetchedAvatar = await Promise.race([
            client.profilePictureUrl(normalizedBotJid, 'image'),
            new Promise((_, reject) => setTimeout(() => reject(new Error('AvatarTimeout')), 3000))
          ]);
          if (fetchedAvatar) avatarImageUrl = fetchedAvatar;
        } catch {
          // gunakan avatar bawaan jika foto profil gagal dimuat
        }

        const connectedProfile = {
          name: whatsappName,
          number: cleanPhoneNumber,
          jid: normalizedBotJid,
          avatarUrl: avatarImageUrl,
          connectedAt: connectedTimestamp,
          botType: activeBotType
        };

        currentRecord.status = 'CONNECTED';
        currentRecord.botJid = normalizedBotJid;
        currentRecord.profile = connectedProfile;
        currentRecord.connectedAt = connectedTimestamp;
        currentRecord.isAutoReconnect = false;
        currentRecord.wasPreviouslyConnected = true;
        currentRecord.latestPairingCode = null;
        currentRecord.latestQrDataUrl = null;
        currentRecord.attemptCount = 1;

        io.to(`user_${googleUserId}`).emit('connection:status', {
          status: 'CONNECTED',
          profile: connectedProfile,
          isAutoReconnect: false
        });
        emitUserStatsSnapshot(io, googleUserId, latestDatabase);
        emitAdminGlobalSessionsSnapshot(io);
        emitLog(
          googleUserId,
          'SUCCESS',
          formatMsg(GLOBAL_MESSAGES.logs.connectedAs, {
            name: whatsappName,
            phone: cleanPhoneNumber,
            botTypeLabel: activeBotTypeLabel
          })
        );
      }

      if (connection === 'close') {
        const activeRecordNow = activeBotSessions.get(googleUserId);
        if (!activeRecordNow || activeRecordNow !== sessionRecord || activeRecordNow.isDeletingSession) {
          return;
        }

        clearSessionTimers(activeRecordNow);
        socketRegistry.deleteByOwner(googleUserId);

        const disconnectCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
        const disconnectLabel = DisconnectReason[disconnectCode] || `Code ${disconnectCode || 'Unknown'}`;
        const isRegisteredNow = Boolean(client.authState?.creds?.registered);
        const hasPairedAccount = Boolean(
          client.authState?.creds?.account?.accountSignatureKey || client.authState?.creds?.account?.details
        );
        const isPostPairingRestart = disconnectCode === DisconnectReason.restartRequired || disconnectCode === 515;

        if (disconnectCode === DisconnectReason.loggedOut) {
          emitLog(googleUserId, 'WARN', GLOBAL_MESSAGES.logs.logoutDetected);
          await destroyBotSession(io, coreModules, googleUserId, false, 'LOGGED_OUT');
          return;
        }

        if (isManualAuthMode && !isRegisteredNow && !hasPairedAccount && !isPostPairingRestart) {
          emitLog(
            googleUserId,
            'WARN',
            formatMsg(GLOBAL_MESSAGES.logs.manualAuthStopped, {
              method: connectionMethod.toUpperCase(),
              reason: disconnectLabel
            })
          );
          await destroyBotSession(io, coreModules, googleUserId, false, disconnectLabel);
          if (connectionMethod === 'pairing') {
            io.to(`user_${googleUserId}`).emit(
              'pairing:error',
              formatMsg(GLOBAL_MESSAGES.errors.pairingInterrupted, { reason: disconnectLabel })
            );
          }
          return;
        }

        if (isPostPairingRestart) {
          try {
            await saveCreds();
          } catch {}
          emitLog(googleUserId, 'INFO', GLOBAL_MESSAGES.logs.postPairingRestart);
        }

        const currentAttempt = Number(activeRecordNow.attemptCount || 1);
        if (!isPostPairingRestart && currentAttempt >= maxReconnectRetries) {
          emitLog(
            googleUserId,
            'ERROR',
            formatMsg(GLOBAL_MESSAGES.logs.closeMaxRetry, {
              reason: disconnectLabel,
              maxRetries: maxReconnectRetries
            })
          );
          await destroyBotSession(io, coreModules, googleUserId, false, 'MAX_RETRY_EXCEEDED');
          return;
        }

        const breakerState = isPostPairingRestart
          ? { isLooping: false, extraDelayMs: 0 }
          : recordSessionDisconnectForBreaker(googleUserId);

        const persistedDatabase = readBotDatabase(googleUserId);
        const nextAttempt = isPostPairingRestart ? currentAttempt : currentAttempt + 1;
        const baseDelayMs = isPostPairingRestart ? 800 : Math.min(15000, 2500 * currentAttempt);
        const reconnectDelayMs = baseDelayMs + breakerState.extraDelayMs;
        const nextMethod = isPostPairingRestart ? 'post-pairing' : 'reconnect';

        if (breakerState.isLooping) {
          emitLog(
            googleUserId,
            'WARN',
            `[CIRCUIT BREAKER] Reconnect loop terdeteksi, menunda sambungan ulang menjadi ${(reconnectDelayMs / 1000).toFixed(1)} detik.`
          );
        }

        emitLog(
          googleUserId,
          'WARN',
          formatMsg(GLOBAL_MESSAGES.logs.closeReconnectScheduled, {
            reason: disconnectLabel,
            attempt: nextAttempt,
            maxRetries: maxReconnectRetries,
            delaySec: (reconnectDelayMs / 1000).toFixed(1)
          })
        );

        activeRecordNow.status = 'CONNECTING';
        activeRecordNow.profile = null;
        activeRecordNow.isAutoReconnect = true;

        io.to(`user_${googleUserId}`).emit('connection:status', {
          status: 'CONNECTING',
          profile: null,
          isAutoReconnect: true
        });
        emitAdminGlobalSessionsSnapshot(io);

        activeRecordNow.reconnectTimer = setTimeout(() => {
          startWhatsAppSession(io, coreModules, googleUserId, nextMethod, persistedDatabase.phoneNumber || '', nextAttempt, true);
        }, reconnectDelayMs);
      }
    });

    // router pesan masuk terantre yang dibungkus penuh dengan runWithTenantContext(googleUserId)
    client.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;

      for (const messageItem of messages) {
        if (!messageItem?.key) continue;

        const hasStubEvent = Boolean(messageItem.messageStubType || messageItem.messageStubParameters);
        if (hasStubEvent) {
          const stubDb = readBotDatabase(googleUserId);
          const stubBotType = sessionRecord.botType || stubDb.botType || 'xu_bot';
          if (
            stubBotType !== 'private_bot' &&
            !isBotSubscriptionExpired(googleUserId, stubDb) &&
            typeof coreModules.detects === 'function'
          ) {
            runWithTenantContext(googleUserId, () => coreModules.detects(client, messageItem)).catch((detectErr) => {
              emitAdminRuntimeError(io, 'system/detects.js', detectErr);
            });
          }
          if (!messageItem.message || type === 'append') continue;
        }

        if (type !== 'notify' || !messageItem.message) continue;

        const msgTime = Number(
          typeof messageItem.messageTimestamp === 'number'
            ? messageItem.messageTimestamp
            : messageItem.messageTimestamp?.low || messageItem.messageTimestamp?.high
        ) || 0;
        const nowSec = Math.floor(Date.now() / 1000);
        if (msgTime > 0 && nowSec - msgTime > 30) continue;

        const rawMsgId = String(messageItem.key.id || '').trim();
        const dedupeKey = rawMsgId ? `${googleUserId}:${rawMsgId}` : '';
        if (dedupeKey) {
          if (processedIncomingMsgIds.has(dedupeKey)) continue;
          processedIncomingMsgIds.set(dedupeKey, Date.now());
          if (processedIncomingMsgIds.size > 1500) {
            const oldestKey = processedIncomingMsgIds.keys().next().value;
            if (oldestKey) processedIncomingMsgIds.delete(oldestKey);
          }
        }

        const rawChatBucket = String(messageItem.key.remoteJid || 'unknown').trim();
        const breakerCheck = checkSessionMessageCircuitBreaker(
          googleUserId,
          rawChatBucket,
          Boolean(messageItem.key.fromMe)
        );
        if (!breakerCheck.allowed) {
          if (breakerCheck.newlyTripped) {
            emitLog(
              googleUserId,
              'WARN',
              formatMsg(GLOBAL_MESSAGES.logs.circuitBreakerChatFlood, {
                target: rawChatBucket.split('@')[0],
                remainingSec: breakerCheck.remainingSec
              })
            );
          }
          continue;
        }

        const queueBucketKey = `${googleUserId}:${rawChatBucket}`;
        incomingMessageQueue.add(queueBucketKey, messageItem);
        incomingMessageQueue.processQueue(
          queueBucketKey,
          async (queuedMessage) => {
            await runWithTenantContext(googleUserId, async () => {
              try {
                const isStatusBroadcast = queuedMessage.key.remoteJid === 'status@broadcast';
                const currentDatabase = readBotDatabase(googleUserId);
                const effectiveBotType = sessionRecord.botType || currentDatabase.botType || 'xu_bot';

                if (isBotSubscriptionExpired(googleUserId, currentDatabase)) {
                  emitLog(googleUserId, 'WARN', GLOBAL_MESSAGES.logs.subscriptionExpiredDisconnect);
                  incomingMessageQueue.clearPrefix(`${googleUserId}:`);
                  socketRegistry.deleteByOwner(googleUserId);
                  cleanupSocketListenersAndEnd(client);
                  activeBotSessions.delete(googleUserId);
                  io.to(`user_${googleUserId}`).emit('connection:status', {
                    status: 'DISCONNECTED',
                    profile: null,
                    isAutoReconnect: false,
                    reason: 'SUBSCRIPTION_EXPIRED'
                  });
                  emitAdminGlobalSessionsSnapshot(io);
                  return;
                }

                if (coreModules.store && typeof coreModules.store.saveMessage === 'function') {
                  coreModules.store.saveMessage(queuedMessage, client.user?.id);
                }

                // menangani auto-read dan auto-react status whatsapp untuk mode xu_bot
                if (isStatusBroadcast && effectiveBotType !== 'private_bot') {
                  if (currentDatabase.settings?.autoreadsw && !queuedMessage.message?.protocolMessage) {
                    await client.readMessages([queuedMessage.key]).catch(() => {});

                    if (currentDatabase.settings?.autoreact && !queuedMessage.key.fromMe) {
                      const participant = queuedMessage.key.participant || '';
                      const statusKeyId = `${googleUserId}:${queuedMessage.key.id || ''}`;
                      const reactionCache = coreModules.mapping?.statusReactionCache;
                      const alreadyReacted = reactionCache && typeof reactionCache.has === 'function'
                        ? reactionCache.has(statusKeyId)
                        : false;

                      if (participant && !participant.startsWith('status') && !alreadyReacted) {
                        if (reactionCache && typeof reactionCache.add === 'function') {
                          reactionCache.add(statusKeyId);
                        }
                        const emojis = Array.isArray(CONFIG.emoticon) && CONFIG.emoticon.length > 0 ? CONFIG.emoticon : ['✨'];
                        const pickedEmoji = emojis[Math.floor(Math.random() * emojis.length)];
                        await client.sendMessage(
                          queuedMessage.key.remoteJid,
                          {
                            react: {
                              text: pickedEmoji,
                              key: {
                                id: queuedMessage.key.id,
                                participant,
                                remoteJid: queuedMessage.key.remoteJid
                              }
                            }
                          },
                          { statusJidList: [participant] }
                        ).catch(() => {});
                      }
                    }
                  }
                  return;
                }

                // jalur private_bot wajib pn hanya mencatat id dan name di bucket tenant ini
                if (effectiveBotType === 'private_bot') {
                  if (!isStatusBroadcast) {
                    const resolvedIdentity = await resolvePhoneJidFromBaileysKey(client, queuedMessage.key, coreModules);
                    const remoteJid = resolvedIdentity.chatJid;
                    const senderPn = resolvedIdentity.senderPn;
                    const senderJid = senderPn || resolvedIdentity.senderJid || remoteJid;
                    const senderNumber = resolvedIdentity.phoneNumber || senderJid.split('@')[0];

                    if (!queuedMessage.key.fromMe) {
                      if (senderPn) {
                        upsertPrivateBotMinimalUserRecord(senderPn, queuedMessage.pushName || senderNumber, coreModules);
                        if (resolvedIdentity.phoneNumber && !currentDatabase.uniqueUsers.includes(resolvedIdentity.phoneNumber)) {
                          currentDatabase.uniqueUsers.push(resolvedIdentity.phoneNumber);
                        }
                      }
                      recordRealtimeActivityHit('MSG', '/api/whatsapp/private-bot');
                      currentDatabase.totalMessagesReceived += 1;
                      incrementDailyTrafficRecord(currentDatabase, 'in');
                      writeBotDatabaseAtomic(googleUserId, currentDatabase);
                      emitUserStatsSnapshot(io, googleUserId, currentDatabase);
                    }

                    const inboxMediaPayload = await extractIncomingWhatsappInboxMedia(
                      client,
                      queuedMessage,
                      { body: queuedMessage.message?.conversation || queuedMessage.message?.extendedTextMessage?.text || '' },
                      googleUserId
                    );
                    if (inboxMediaPayload.text || inboxMediaPayload.mediaUrl || inboxMediaPayload.type !== 'text') {
                      recordLiveInboxMessage(io, googleUserId, {
                        chatJid: remoteJid,
                        chatName: resolvedIdentity.isGroup
                          ? (global.db?.metadata?.[remoteJid]?.subject || remoteJid.split('@')[0])
                          : (queuedMessage.pushName || senderNumber),
                        senderName: queuedMessage.key.fromMe
                          ? (currentDatabase.privateSettings?.botName || 'Bot')
                          : (queuedMessage.pushName || senderNumber),
                        fromMe: Boolean(queuedMessage.key.fromMe),
                        type: inboxMediaPayload.type,
                        text: inboxMediaPayload.text,
                        mediaUrl: inboxMediaPayload.mediaUrl,
                        fileName: inboxMediaPayload.fileName,
                        mimetype: inboxMediaPayload.mimetype,
                        timestamp: Date.now()
                      });
                    }

                    if (inboxMediaPayload.text) {
                      emitLog(
                        googleUserId,
                        'MSG',
                        `[PRIVATE ${queuedMessage.key.fromMe ? 'OUT' : 'IN'}] ${senderNumber}: ${inboxMediaPayload.text.slice(0, 80)}`
                      );
                    }

                    if (!queuedMessage.key.fromMe && currentDatabase.settings.webhookUrl && (inboxMediaPayload.text || inboxMediaPayload.mediaUrl)) {
                      forwardIncomingToUserWebhook(
                        currentDatabase,
                        {
                          event: 'message.received',
                          botUserId: googleUserId,
                          botType: 'private_bot',
                          chat: remoteJid,
                          sender: senderJid,
                          phoneNumber: senderNumber,
                          pushName: queuedMessage.pushName || '',
                          isGroup: resolvedIdentity.isGroup,
                          messageType: inboxMediaPayload.type || 'text',
                          text: inboxMediaPayload.text || '',
                          mediaUrl: inboxMediaPayload.mediaUrl || '',
                          timestamp: Date.now()
                        },
                        io,
                        googleUserId
                      ).catch(() => {});
                    }
                  }

                  await handlePrivateBotIncomingMessage({
                    client,
                    messageItem: queuedMessage,
                    botDatabase: currentDatabase,
                    coreModules,
                    googleUserId,
                    emitLog,
                    onRuntimeError: (sourceLabel, err) => emitAdminRuntimeError(io, sourceLabel, err)
                  });
                  return;
                }

                // jalur xu_bot dalam konteks googleUserId terisolasi penuh
                const resolvedIdentity = await resolvePhoneJidFromBaileysKey(client, queuedMessage.key, coreModules);
                const remoteJid = resolvedIdentity.chatJid;

                if (resolvedIdentity.isGroup && typeof coreModules.metadata === 'function') {
                  if (!global.db?.metadata?.[remoteJid]) {
                    await coreModules.metadata(client, remoteJid, false).catch((metaErr) => {
                      emitAdminRuntimeError(io, 'system/metadata.js', metaErr);
                    });
                  } else {
                    coreModules.metadata(client, remoteJid, false).catch((metaErr) => {
                      emitAdminRuntimeError(io, 'system/metadata.js', metaErr);
                    });
                  }
                }

                if (typeof coreModules.database === 'function') {
                  try {
                    coreModules.database(client, queuedMessage, {
                      senderJid: resolvedIdentity.senderPn || resolvedIdentity.senderJid,
                      chatJid: remoteJid,
                      ownerUserId: googleUserId,
                      defaultLimit: currentDatabase.settings?.limitConfig?.defaultLimit ?? 15
                    });
                  } catch (dbErr) {
                    emitAdminRuntimeError(io, 'system/database.js', dbErr);
                  }
                }

                const isRevokeMsg = queuedMessage.message?.protocolMessage?.type === 0;
                if (isRevokeMsg) {
                  const deletedKey = queuedMessage.message.protocolMessage.key;
                  const originalMsg = coreModules.store?.loadMessage
                    ? await Promise.resolve(coreModules.store.loadMessage(deletedKey?.id)).catch(() => null)
                    : null;
                  if (originalMsg) {
                    try {
                      if (typeof coreModules.antidelete === 'function') {
                        await coreModules.antidelete(client, queuedMessage, originalMsg);
                      } else if (resolvedIdentity.isGroup && global.db?.groups?.[remoteJid]?.antidelete && !originalMsg.key?.fromMe) {
                        await client.sendMessage(remoteJid, { forward: originalMsg }, { quoted: originalMsg }).catch(() => {});
                      }
                    } catch (antiDelErr) {
                      emitAdminRuntimeError(io, 'system/antidelete.js', antiDelErr);
                    }
                  }
                  return;
                }

                const m = await serializeIncomingMessage(coreModules, client, queuedMessage, io);
                if (!m) return;

                const resolvedSenderJid = resolvedIdentity.senderPn || resolvedIdentity.senderJid || m.sender;
                const resolvedSenderNumber = resolvedIdentity.phoneNumber || resolvedSenderJid.split('@')[0];

                if (resolvedIdentity.senderPn && coreModules.store && typeof coreModules.store.addContact === 'function') {
                  coreModules.store.addContact(resolvedIdentity.senderPn, {
                    id: resolvedIdentity.senderPn,
                    name: m.pushname || ''
                  });
                }

                if (!m.fromMe) {
                  recordRealtimeActivityHit(m.command ? 'CMD' : 'MSG', m.command ? `/cmd/${m.command}` : '/api/whatsapp/incoming');
                  currentDatabase.totalMessagesReceived += 1;
                  incrementDailyTrafficRecord(currentDatabase, 'in');
                  if (resolvedIdentity.senderPn && resolvedIdentity.phoneNumber && !currentDatabase.uniqueUsers.includes(resolvedIdentity.phoneNumber)) {
                    currentDatabase.uniqueUsers.push(resolvedIdentity.phoneNumber);
                  }
                  writeBotDatabaseAtomic(googleUserId, currentDatabase);
                  emitUserStatsSnapshot(io, googleUserId, currentDatabase);

                  if (currentDatabase.settings.autoRead) {
                    await client.readMessages([queuedMessage.key]).catch(() => {});
                  }
                }

                const isGroupChat = resolvedIdentity.isGroup;
                const resolvedChatName = isGroupChat
                  ? (global.db?.metadata?.[remoteJid]?.subject || remoteJid.split('@')[0])
                  : (m.pushname || resolvedSenderNumber);

                const inboxMediaPayload = await extractIncomingWhatsappInboxMedia(client, queuedMessage, m, googleUserId);
                if (inboxMediaPayload.text || inboxMediaPayload.mediaUrl || inboxMediaPayload.type !== 'text') {
                  recordLiveInboxMessage(io, googleUserId, {
                    chatJid: remoteJid,
                    chatName: resolvedChatName,
                    senderName: m.fromMe
                      ? (currentDatabase.settings?.botName || 'Bot')
                      : (m.pushname || resolvedSenderNumber),
                    fromMe: Boolean(m.fromMe),
                    type: inboxMediaPayload.type,
                    text: inboxMediaPayload.text,
                    mediaUrl: inboxMediaPayload.mediaUrl,
                    fileName: inboxMediaPayload.fileName,
                    mimetype: inboxMediaPayload.mimetype,
                    timestamp: Date.now()
                  });
                }

                let wasHandledByAutoReply = false;

                if (m.body) {
                  emitLog(googleUserId, 'MSG', `${m.fromMe ? '[OUT]' : '[IN]'} ${resolvedSenderNumber}: ${m.body.slice(0, 80)}`);

                  if (!m.fromMe && currentDatabase.settings.webhookUrl) {
                    forwardIncomingToUserWebhook(
                      currentDatabase,
                      {
                        event: 'message.received',
                        botUserId: googleUserId,
                        chat: remoteJid,
                        sender: resolvedSenderJid,
                        phoneNumber: resolvedSenderNumber,
                        pushName: m.pushname || '',
                        isGroup: isGroupChat,
                        messageType: m.mtype || inboxMediaPayload.type || 'text',
                        text: m.body,
                        timestamp: Date.now()
                      },
                      io,
                      googleUserId
                    ).catch(() => {});
                  }

                  const activeTenantGroup = isGroupChat ? global.db?.groups?.[remoteJid] : null;
                  if (!m.fromMe && activeTenantGroup) {
                    const hasWhatsappLink = /(https?:\/\/)?(chat\.whatsapp\.com|wa\.me|t\.me|bit\.ly)\/[^\s]+/i.test(m.body);
                    if (activeTenantGroup.antilink && hasWhatsappLink && m.isBotAdmin && !m.isAdmin && !m.isOwner && !m.isDevs) {
                      await client.sendMessage(remoteJid, { delete: queuedMessage.key }).catch(() => {});
                      await m.reply(GLOBAL_MESSAGES.whatsapp.antiLinkWarning).catch(() => {});
                      return;
                    }
                    if (activeTenantGroup.antitoxic && Array.isArray(currentDatabase.settings.toxic) && currentDatabase.settings.toxic.length > 0 && !m.isAdmin && !m.isOwner && !m.isDevs) {
                      const lowerBody = m.body.toLowerCase();
                      const hitToxic = currentDatabase.settings.toxic.some((w) => w && lowerBody.includes(String(w).toLowerCase()));
                      if (hitToxic) {
                        await client.sendMessage(remoteJid, { delete: queuedMessage.key }).catch(() => {});
                        await m.reply(GLOBAL_MESSAGES.whatsapp.antiToxicWarning).catch(() => {});
                        return;
                      }
                    }
                  }

                  if (!m.fromMe && Array.isArray(currentDatabase.settings.autoReplies) && currentDatabase.settings.autoReplies.length > 0) {
                    const rawBodyLower = m.body.trim().toLowerCase();
                    const matchedReply = currentDatabase.settings.autoReplies.find((item) => {
                      const triggerText = String(item?.trigger || '').trim().toLowerCase();
                      if (!triggerText) return false;
                      const matchMode = String(item?.matchType || 'exact').trim().toLowerCase();
                      if (matchMode === 'contains') return rawBodyLower.includes(triggerText);
                      if (matchMode === 'starts') return rawBodyLower.startsWith(triggerText);
                      return rawBodyLower === triggerText;
                    });

                    if (matchedReply) {
                      wasHandledByAutoReply = true;
                      const replyType = String(matchedReply.mediaType || 'text').toLowerCase();
                      const formattedReply = formatMessageTemplateVariables(matchedReply.response || '', currentDatabase);

                      if (replyType !== 'text' && matchedReply.mediaUrl) {
                        await sendDirectWhatsAppMessage(io, googleUserId, {
                          targetJid: remoteJid,
                          mediaType: replyType,
                          mediaUrl: matchedReply.mediaUrl,
                          caption: formattedReply,
                          fileName: matchedReply.fileName || 'file',
                          sourceRoute: '/api/whatsapp/auto-reply'
                        }).catch(() => {});
                      } else if (formattedReply) {
                        await m.reply(formattedReply).catch(() => {});
                      }
                    }
                  }
                }

                if (!currentDatabase.settings.publicMode && !m.fromMe) return;

                const sentCountBeforePlugins = Number(readBotDatabase(googleUserId).totalMessagesSent || 0);
                const pluginRegistry = await getActivePluginsRegistry(false).catch(() => ({
                  plugins: {},
                  commands: [],
                  events: {}
                }));
                const disabledCategoriesSet = new Set(
                  (Array.isArray(currentDatabase.settings?.disabledCategories) ? currentDatabase.settings.disabledCategories : [])
                    .map((cat) => String(cat || '').trim().toLowerCase())
                    .filter(Boolean)
                );

                const scopedPlugins = {};
                for (const [relPath, pluginObj] of Object.entries(pluginRegistry.plugins || {})) {
                  if (!pluginObj || typeof pluginObj !== 'object') continue;
                  const pathParts = String(relPath).split('/');
                  const folderCat = pathParts.length > 1 ? pathParts[0] : 'general';
                  const pluginCategory = String(pluginObj.type || folderCat).toLowerCase();
                  if (disabledCategoriesSet.has(pluginCategory)) continue;
                  scopedPlugins[relPath] = pluginObj;
                }

                const scopedCommands = getCombinedCommandsArray(scopedPlugins);
                const scopedEvents = filterAndSortEventPlugins(scopedPlugins);

                const handlerResult = await xuMessageHandler(client, {
                  store: coreModules.store,
                  m,
                  cfg: CONFIG,
                  plugins: scopedPlugins,
                  commands: scopedCommands,
                  events: scopedEvents,
                  database: coreModules.multidb,
                  botDatabase: currentDatabase,
                  googleUserId,
                  executeDynamicPluginsFn: executeDynamicPlugins,
                  coreModules,
                  io,
                  emitLog,
                  onRuntimeError: (sourceLabel, err) => emitAdminRuntimeError(io, sourceLabel, err)
                });

                const sentCountAfterPlugins = Number(readBotDatabase(googleUserId).totalMessagesSent || 0);
                const wasPluginTriggered = Boolean(handlerResult?.handled) || sentCountAfterPlugins > sentCountBeforePlugins;

                if (m.body) {
                  const normalizedBotJid = jidNormalizedUser(client.user?.id || '');
                  const isBotMentionedOrQuoted =
                    (Array.isArray(m.mentionedJid) && m.mentionedJid.some((jid) => jidNormalizedUser(jid) === normalizedBotJid)) ||
                    (m.quoted?.sender && jidNormalizedUser(m.quoted.sender) === normalizedBotJid);

                  const shouldRunAiInChat = !isGroupChat || Boolean(currentDatabase.settings.aiGroupAutoReply) || isBotMentionedOrQuoted;
                  const looksLikePrefixCommand = Boolean((m.isPrefix !== undefined ? m.isPrefix : Boolean(m.prefix)) && m.command);

                  if (
                    !m.fromMe &&
                    !wasHandledByAutoReply &&
                    !wasPluginTriggered &&
                    !looksLikePrefixCommand &&
                    Boolean(currentDatabase.settings.isAiEnabled) &&
                    shouldRunAiInChat
                  ) {
                    const cooldownKey = `${googleUserId}:${remoteJid}`;
                    const lastAiAt = aiReplyCooldownMap.get(cooldownKey) || 0;
                    const nowMs = Date.now();

                    if (nowMs - lastAiAt >= AI_REPLY_COOLDOWN_MS) {
                      aiReplyCooldownMap.set(cooldownKey, nowMs);
                      try {
                        const aiAnswer = await generateAiPersonaReply({
                          systemPrompt: currentDatabase.settings.aiSystemPrompt,
                          userMessage: m.body,
                          senderName: m.pushname || resolvedSenderNumber,
                          botName: currentDatabase.settings.botName || CONFIG.platformName
                        });
                        if (aiAnswer) {
                          await client.sendMessage(remoteJid, { text: aiAnswer }, { quoted: queuedMessage });
                          recordRealtimeActivityHit('AI', '/api/whatsapp/ai-persona');
                          emitLog(
                            googleUserId,
                            'INFO',
                            formatMsg(GLOBAL_MESSAGES.logs.aiAutoReplied, { sender: resolvedSenderNumber })
                          );
                        }
                      } catch (aiErr) {
                        emitLog(
                          googleUserId,
                          'WARN',
                          formatMsg(GLOBAL_MESSAGES.logs.aiReplyFailed, { error: aiErr.message })
                        );
                      }
                    }
                  }
                }
              } catch (err) {
                console.error('[MESSAGES UPSERT ERROR]', err?.message || err);
                emitAdminRuntimeError(io, 'session-manager.js (messages.upsert)', err);
              } finally {
                scheduleTenantRuntimeSave(googleUserId);
              }
            });
          },
          350,
          { maxAgeMs: 45000 }
        );
      }
    });

    client.ev.on('groups.upsert', (newGroups) => {
      if (!Array.isArray(newGroups)) return;
      global.db = global.db || {};
      global.db.metadata = global.db.metadata || {};
      for (const group of newGroups) {
        if (!group?.id) continue;
        global.db.metadata[group.id] = {
          ...group,
          participants: coreModules.lid?.formatGroupParticipants
            ? coreModules.lid.formatGroupParticipants(group)
            : group.participants || []
        };
      }
    });

    client.ev.on('groups.update', (updates) => {
      if (!Array.isArray(updates)) return;
      global.db = global.db || {};
      global.db.metadata = global.db.metadata || {};
      for (const update of updates) {
        if (!update?.id) continue;
        if (global.db.metadata[update.id]) {
          Object.assign(global.db.metadata[update.id], update);
        } else if (typeof coreModules.metadata === 'function') {
          coreModules.metadata(client, update.id, true).catch(() => {});
        }
      }
    });

    // menjalankan event peserta grup dalam konteks googleUserId agar welcome/goodbye tidak tertukar antar bot
    client.ev.on('group-participants.update', async (event) => {
      await runWithTenantContext(googleUserId, async () => {
        try {
          const groupId = event?.id;
          if (!groupId || !groupId.endsWith('@g.us') || !Array.isArray(event.participants) || event.participants.length === 0) {
            return;
          }

          const latestDb = readBotDatabase(googleUserId);
          const effectiveBotType = sessionRecord.botType || latestDb.botType || 'xu_bot';
          if (effectiveBotType === 'private_bot') return;
          if (isBotSubscriptionExpired(googleUserId, latestDb)) return;

          const isAdd = event.action === 'add';
          const isRemove = event.action === 'remove';
          if (!isAdd && !isRemove) return;

          const groupMeta = global.db?.metadata?.[groupId] || await client.groupMetadata(groupId).catch(() => null);
          const groupName = groupMeta?.subject || groupId.split('@')[0];
          const groupDesc = groupMeta?.desc || '';
          const activeGroupObj = global.db?.groups?.[groupId] || null;

          for (const rawParticipant of event.participants) {
            let resolvedJid = typeof rawParticipant === 'object' && rawParticipant !== null
              ? (rawParticipant.phoneNumber || rawParticipant.pn || rawParticipant.jid || rawParticipant.id || '')
              : String(rawParticipant || '');

            if (!resolvedJid) continue;
            if (resolvedJid.endsWith('@lid') && coreModules.lid) {
              const mappedPn = typeof coreModules.lid.resolveLidToPn === 'function'
                ? await coreModules.lid.resolveLidToPn(client, resolvedJid)
                : coreModules.lid.get(resolvedJid);
              if (mappedPn) resolvedJid = mappedPn;
            }
            resolvedJid = jidNormalizedUser(resolvedJid);

            if (coreModules.groups && typeof coreModules.groups.groupAdd === 'function' && typeof coreModules.groups.groupRemove === 'function') {
              const extraPayload = {
                act: event.action,
                from: groupId,
                subject: groupName,
                desc: groupDesc,
                jid: resolvedJid,
                metadata: groupMeta || {}
              };

              if (isAdd) {
                await coreModules.groups.groupAdd(client, extraPayload);
              } else {
                await coreModules.groups.groupRemove(client, extraPayload);
              }
              continue;
            }

            if (!activeGroupObj) continue;
            const templateText = isAdd
              ? (activeGroupObj.welcome ? String(activeGroupObj.welcomeText || '').trim() : '')
              : (activeGroupObj.goodbye ? String(activeGroupObj.goodbyeText || '').trim() : '');
            if (!templateText) continue;

            const cleanNumber = resolvedJid.split('@')[0];
            const renderedText = formatMessageTemplateVariables(templateText, latestDb)
              .replaceAll('+user', `@${cleanNumber}`)
              .replaceAll('@user', `@${cleanNumber}`)
              .replaceAll('+group', groupName)
              .replaceAll('@group', groupName);

            await client.sendMessage(groupId, {
              text: renderedText,
              mentions: [resolvedJid]
            }).catch(() => {});
          }
        } catch (groupEventErr) {
          emitAdminRuntimeError(io, 'session-manager.js (group-participants.update)', groupEventErr);
        } finally {
          scheduleTenantRuntimeSave(googleUserId);
        }
      });
    });

  } catch (sessionError) {
    clearSessionTimers(sessionRecord);
    if (activeBotSessions.get(googleUserId) === sessionRecord) {
      activeBotSessions.delete(googleUserId);
    }
    emitAdminRuntimeError(io, 'session-manager.js (startWhatsAppSession)', sessionError);
    emitLog(
      googleUserId,
      'ERROR',
      formatMsg(GLOBAL_MESSAGES.logs.sessionInitFailed, { error: sessionError.message })
    );
    io.to(`user_${googleUserId}`).emit('connection:status', {
      status: 'DISCONNECTED',
      profile: null,
      isAutoReconnect: false,
      reason: sessionError.message
    });
    emitAdminGlobalSessionsSnapshot(io);
  }
}

// mengirim pesan broadcast ke seluruh grup bot dengan spintax dan jeda anti-ban
export async function broadcastToBotGroups(io, googleUserId, messageText, delaySeconds = 5) {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const activeSession = activeBotSessions.get(googleUserId);

  if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.botMustBeConnectedBroadcast };
  }

  const botDatabase = readBotDatabase(googleUserId);
  const cleanText = formatMessageTemplateVariables(messageText, botDatabase).trim();
  if (!cleanText) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.broadcastMessageEmpty };
  }

  const safeDelayMs = Math.max(2, Math.min(30, Number(delaySeconds) || 5)) * 1000;
  const client = activeSession.socketInstance;

  const activeBannedGroups = new Set(
    activeSession.botType === 'private_bot'
      ? (botDatabase.privateSettings?.bannedGroups || [])
      : (botDatabase.settings?.bannedGroups || [])
  );

  let targetGroups = [];
  try {
    const participating = await client.groupFetchAllParticipating();
    targetGroups = Object.values(participating || {}).filter(
      (grp) => grp?.id && !activeBannedGroups.has(grp.id)
    );
  } catch {
    targetGroups = Object.values(global.db?.metadata || {}).filter(
      (grp) => grp?.id?.endsWith('@g.us') && !activeBannedGroups.has(grp.id)
    );
  }

  if (targetGroups.length === 0) {
    return { isSuccess: false, errorMessage: GLOBAL_MESSAGES.errors.noActiveGroupsForBroadcast };
  }

  emitLog(
    googleUserId,
    'INFO',
    formatMsg(GLOBAL_MESSAGES.logs.broadcastStarted, {
      total: targetGroups.length,
      delaySec: safeDelayMs / 1000
    })
  );

  let successCount = 0;
  let failedCount = 0;

  for (let idx = 0; idx < targetGroups.length; idx += 1) {
    const groupItem = targetGroups[idx];
    try {
      const variedText = parseSpintaxText(cleanText);
      await client.sendMessage(groupItem.id, { text: variedText });
      successCount += 1;
    } catch {
      failedCount += 1;
    }

    io.to(`user_${googleUserId}`).emit('broadcast:progress', {
      current: idx + 1,
      total: targetGroups.length,
      successCount,
      failedCount
    });

    if (idx < targetGroups.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, safeDelayMs));
    }
  }

  emitLog(
    googleUserId,
    'SUCCESS',
    formatMsg(GLOBAL_MESSAGES.logs.broadcastFinished, {
      success: successCount,
      failed: failedCount
    })
  );
  return { isSuccess: true, total: targetGroups.length, successCount, failedCount };
}

// melakukan soft restart koneksi whatsapp tanpa menghapus kredensial sesi
export async function restartWhatsAppSession(io, coreModules, googleUserId) {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const discoveredSession = findValidUserSession(googleUserId);

  if (!discoveredSession) {
    emitLog(googleUserId, 'WARN', GLOBAL_MESSAGES.logs.restartNoSession);
    io.to(`user_${googleUserId}`).emit('connection:status', {
      status: 'DISCONNECTED',
      profile: null,
      isAutoReconnect: false
    });
    emitAdminGlobalSessionsSnapshot(io);
    return false;
  }

  emitLog(
    googleUserId,
    'INFO',
    formatMsg(GLOBAL_MESSAGES.logs.restartStarted, { sessionName: discoveredSession.sessionName })
  );
  const userDatabase = readBotDatabase(googleUserId);
  await startWhatsAppSession(io, coreModules, googleUserId, 'reconnect', userDatabase.phoneNumber || '', 1, true);
  return true;
}

// memutus sesi baileys, membersihkan antrean, breaker, pemetaan pemilik, serta file sesi saat logout permanen
export async function destroyBotSession(io, coreModules, googleUserId, triggerLogout = true, reasonLabel = 'LOGGED_OUT') {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const existingSession = activeBotSessions.get(googleUserId);
  const currentDatabase = readBotDatabase(googleUserId);
  const targetSessionName = existingSession?.sessionName || currentDatabase.sessionName;
  const previousPhoneNumber = existingSession?.profile?.number || currentDatabase.phoneNumber;
  const previousBotJid = existingSession?.botJid || existingSession?.profile?.jid || '';
  const normalizedReason = String(reasonLabel || '').toUpperCase();
  const shouldDeleteSessionFiles =
    Boolean(triggerLogout) ||
    ['LOGGED_OUT', 'ADMIN_FORCE_LOGOUT', 'MAX_RETRY_EXCEEDED', 'ACCOUNT_DELETED'].includes(normalizedReason);

  if (existingSession) {
    existingSession.isDeletingSession = true;
    clearSessionTimers(existingSession);
  }

  incomingMessageQueue.clearPrefix(`${googleUserId}:`);
  resetSessionCircuitBreaker(googleUserId);
  socketRegistry.deleteByOwner(googleUserId);
  unregisterBotOwnerMapping(previousBotJid);
  unregisterBotOwnerMapping(previousPhoneNumber);

  const socketDeleteKeys = Array.from(new Set([previousBotJid, previousPhoneNumber].filter(Boolean)));
  for (const keyToDelete of socketDeleteKeys) {
    socketRegistry.delete(keyToDelete);
    if (coreModules?.socket && coreModules.socket !== socketRegistry && typeof coreModules.socket.delete === 'function') {
      coreModules.socket.delete(keyToDelete);
    }
  }

  if (existingSession) {
    if (existingSession.socketInstance) {
      try {
        if (triggerLogout && shouldDeleteSessionFiles && existingSession.status === 'CONNECTED') {
          await Promise.race([
            existingSession.socketInstance.logout(),
            new Promise((resolve) => setTimeout(resolve, 2000))
          ]);
        }
      } catch {
        // abaikan error saat proses penutupan koneksi
      }
      cleanupSocketListenersAndEnd(existingSession.socketInstance);
    }

    activeBotSessions.delete(googleUserId);
  }

  if (shouldDeleteSessionFiles) {
    deleteSessionConfig(googleUserId);
    removeAllUserSessionFolders(googleUserId, [targetSessionName, previousPhoneNumber]);
    currentDatabase.sessionName = null;
    currentDatabase.phoneNumber = null;
    currentDatabase.isStoppedByUser = false;
    writeBotDatabaseAtomic(googleUserId, currentDatabase, { immediate: true });
    scheduleSessionsVaultSync(true);
  }

  const globalStats = getGlobalPlatformStatistics(activeBotSessions);
  io.to(`user_${googleUserId}`).emit('session:reset', {
    status: 'DISCONNECTED',
    profile: null,
    isAutoReconnect: false,
    reason: reasonLabel,
    database: currentDatabase,
    globalStats
  });
  io.to(`user_${googleUserId}`).emit('connection:status', {
    status: 'DISCONNECTED',
    profile: null,
    isAutoReconnect: false,
    reason: reasonLabel
  });
  emitUserStatsSnapshot(io, googleUserId, currentDatabase);
  emitAdminGlobalSessionsSnapshot(io);

  if (normalizedReason !== 'ACCOUNT_DELETED') {
    const pushBody = shouldDeleteSessionFiles
      ? formatMsg(GLOBAL_MESSAGES.push.botDisconnectedPermanentBody, { reason: reasonLabel })
      : formatMsg(GLOBAL_MESSAGES.push.botDisconnectedTempBody, { reason: reasonLabel });
    sendWebPushToUser(googleUserId, {
      title: GLOBAL_MESSAGES.push.botDisconnectedTitle,
      body: pushBody,
      tag: `bot_disconnect_${googleUserId}`,
      url: '/dashboard'
    }).catch(() => {});
  }

  emitLog(
    googleUserId,
    'WARN',
    shouldDeleteSessionFiles
      ? GLOBAL_MESSAGES.logs.sessionFilesDeleted
      : GLOBAL_MESSAGES.logs.sessionStoppedKept
  );
}

// menghentikan koneksi bot sementara tanpa logout dan tanpa menghapus folder sesi creds.json
export async function stopBotSessionTemporary(io, googleUserId) {
  const cleanUid = String(googleUserId || '').trim();
  if (!cleanUid) return { isSuccess: false, errorMessage: 'User ID tidak valid.' };

  const existingSession = activeBotSessions.get(cleanUid);
  if (existingSession) {
    existingSession.isDeletingSession = true;
    existingSession.isManuallyStopped = true;
    existingSession.status = 'DISCONNECTED';
    clearSessionTimers(existingSession);
    cleanupSocketListenersAndEnd(existingSession.socketInstance);
    activeBotSessions.delete(cleanUid);
  }

  incomingMessageQueue.clearPrefix(`${cleanUid}:`);
  socketRegistry.deleteByOwner(cleanUid);

  const currentDb = readBotDatabase(cleanUid);
  currentDb.isStoppedByUser = true;
  writeBotDatabaseAtomic(cleanUid, currentDb);

  emitTerminalLog(io, cleanUid, 'WARN', 'Bot dihentikan sementara oleh user. Sesi tersimpan tetap aman.');
  if (io) {
    io.to(`user_${cleanUid}`).emit('connection:status', {
      status: 'DISCONNECTED',
      profile: null,
      isAutoReconnect: false,
      reason: 'STOPPED_BY_USER'
    });
    emitUserStatsSnapshot(io, cleanUid, currentDb);
    emitAdminGlobalSessionsSnapshot(io);
  }

  return { isSuccess: true };
}

// memulihkan hanya sesi terdaftar milik akun yang tidak sedang berstatus logout saat boot
export function restoreExistingSessionsOnBoot(io, coreModules) {
  if (!fs.existsSync(SESSIONS_ROOT_FOLDER_PATH)) {
    fs.mkdirSync(SESSIONS_ROOT_FOLDER_PATH, { recursive: true });
    return;
  }

  try {
    const masterDb = readMasterDatabaseFile();
    const accountsToRestore = new Map();

    for (const userIdKey of Object.keys(masterDb.users)) {
      const userRecord = masterDb.users[userIdKey];
      if (userRecord?.sessionName === null && userRecord?.phoneNumber === null) {
        removeAllUserSessionFolders(userIdKey);
        continue;
      }

      const foundSession = findValidUserSession(userIdKey);
      if (foundSession) {
        accountsToRestore.set(userIdKey, {
          sessionName: foundSession.sessionName,
          phoneNumber: userRecord?.phoneNumber || ''
        });
      }
    }

    for (const entry of fs.readdirSync(SESSIONS_ROOT_FOLDER_PATH, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const folderName = entry.name;
      const folderPath = path.join(SESSIONS_ROOT_FOLDER_PATH, folderName);

      if (!isValidRegisteredSession(folderPath)) {
        try { fs.rmSync(folderPath, { recursive: true, force: true }); } catch {}
        continue;
      }

      const ownerMeta = readSessionOwnerMetadata(folderPath);
      let matchedGoogleId = ownerMeta?.googleUserId || null;

      if (!matchedGoogleId) {
        for (const userIdKey of Object.keys(masterDb.users)) {
          const userRecord = masterDb.users[userIdKey];
          if (userRecord.sessionName === folderName || userRecord.phoneNumber === folderName || folderName.includes(userIdKey)) {
            matchedGoogleId = userIdKey;
            break;
          }
        }
      }

      if (matchedGoogleId) {
        const dbUser = masterDb.users[matchedGoogleId];
        if (!dbUser || (dbUser.sessionName === null && dbUser.phoneNumber === null)) {
          try { fs.rmSync(folderPath, { recursive: true, force: true }); } catch {}
          continue;
        }
        if (!accountsToRestore.has(matchedGoogleId)) {
          accountsToRestore.set(matchedGoogleId, {
            sessionName: folderName,
            phoneNumber: ownerMeta?.phoneNumber || dbUser.phoneNumber || ''
          });
        }
      }
    }

    let delayIndex = 0;
    for (const [googleUserId, sessionMeta] of accountsToRestore.entries()) {
      const staggerDelayMs = delayIndex * 400;
      delayIndex += 1;

      setTimeout(() => {
        console.log(`[BOOT AUTO-START] Recovering User ID session: ${googleUserId} (${sessionMeta.sessionName})`);
        startWhatsAppSession(io, coreModules, googleUserId, 'reconnect', sessionMeta.phoneNumber, 1, false);
      }, staggerDelayMs);
    }
  } catch (bootScanError) {
    console.error('[BOOT ERROR] Failed to scan saved sessions:', bootScanError.message);
    emitAdminRuntimeError(io, 'session-manager.js (restoreExistingSessionsOnBoot)', bootScanError);
  }
}

// memindai seluruh case perintah dari private/client.js secara otomatis
export function getPrivateBotCommandsCatalog() {
  const clientFilePath = path.resolve(process.cwd(), 'private/client.js');
  if (!fs.existsSync(clientFilePath)) return [];

  try {
    const rawCode = fs.readFileSync(clientFilePath, 'utf-8');
    const caseRegex = /case\s+['"`]([a-zA-Z0-9_-]{1,32})['"`]\s*:/g;
    const uniqueCmds = new Set();
    let match = null;

    while ((match = caseRegex.exec(rawCode)) !== null) {
      const cmdName = String(match[1] || '').trim().toLowerCase();
      if (cmdName) uniqueCmds.add(cmdName);
    }

    return Array.from(uniqueCmds)
      .sort((a, b) => a.localeCompare(b))
      .map((cmdName) => ({
        commands: [cmdName],
        category: 'private',
        usage: '',
        description: `Perintah case ${cmdName} pada engine Private Bot.`
      }));
  } catch {
    return [];
  }
}

// menyinkronkan state sesi, kapasitas slot bot, registry plugin, dan error runtime ke dashboard
export async function syncSessionStateToSocket(io, coreModules, clientSocket, sessionUser) {
  const googleUserId = sessionUser.googleId;
  const isAdmin = isPlatformAdminUser(sessionUser);
  const userDatabase = readBotDatabase(googleUserId);
  let currentBotState = activeBotSessions.get(googleUserId);
  const discoveredSession = findValidUserSession(googleUserId);

  if (
    !currentBotState &&
    discoveredSession &&
    userDatabase.sessionName !== null &&
    !userDatabase.isStoppedByUser &&
    !isBotSubscriptionExpired(googleUserId, userDatabase)
  ) {
    startWhatsAppSession(io, coreModules, googleUserId, 'reconnect', userDatabase.phoneNumber || '', 1, false);
    currentBotState = activeBotSessions.get(googleUserId);
  }

  const resolvedStatus = currentBotState ? currentBotState.status : 'DISCONNECTED';
  const resolvedProfile = currentBotState ? currentBotState.profile : null;
  const isAutoReconnect = Boolean(currentBotState?.isAutoReconnect);

  await getActivePluginsRegistry(false).catch((err) => {
    emitAdminRuntimeError(io, 'core/plugin-manager.js', err);
    return null;
  });
  const catalogList = await getFeatureCatalogList().catch(() => []);
  const resolvedBotType = currentBotState?.botType || userDatabase.botType || 'xu_bot';
  const scopedSchedules = (userDatabase.scheduledMessages || []).filter(
    (item) => (item?.botType === 'private_bot' ? 'private_bot' : 'xu_bot') === resolvedBotType
  );
  const botSlotsStatus = getBotSlotCapacityStatus(activeBotSessions, googleUserId);

  clientSocket.emit('session:ready', {
    user: sessionUser,
    isAdmin,
    adminWaNumber: ADMIN_WA_NUMBER,
    volumePath: discoveredSession?.folderPath || getUserSessionFolderPath(googleUserId),
    status: resolvedStatus,
    profile: resolvedProfile,
    isAutoReconnect,
    activeBotType: resolvedBotType,
    privateSettings: userDatabase.privateSettings,
    schedules: scopedSchedules,
    privateBotDefaults: getPrivateBotDefaultConfig(),
    database: userDatabase,
    botSlots: botSlotsStatus,
    apiKey: userDatabase.apiKey || null,
    apiKeyStats: userDatabase.apiKeyStats || { createdAt: 0, lastUsedAt: 0, totalCalls: 0 },
    liveInbox: getLiveInboxSnapshot(googleUserId),
    publicChatMessages: getPublicChatMessages(),
    globalStats: getGlobalPlatformStatistics(activeBotSessions),
    trafficSeries: buildLast7DaysTrafficSeries(userDatabase.trafficHistory),
    trafficVelocity: isAdmin
      ? getRealtimeTrafficSnapshot()
      : { ...getRealtimeTrafficSnapshot(), topEndpoints: [] },
    topCommands: getTopCommandsLeaderboard(5),
    announcement: getGlobalAnnouncement(),
    announcements: getGlobalAnnouncements(),
    catalog: catalogList,
    privateCatalog: getPrivateBotCommandsCatalog(),
    plugins: isAdmin ? getAvailablePluginsList() : [],
    runtimeErrors: isAdmin ? getAdminRuntimeErrors() : [],
    vouchers: isAdmin ? listVouchers() : [],
    adminGlobalMonitor: isAdmin ? getAllUsersGlobalMonitorSnapshot(activeBotSessions) : null,
    logs: userTerminalLogsCache.get(googleUserId) || []
  });

  clientSocket.emit('connection:status', {
    status: resolvedStatus,
    profile: resolvedProfile,
    isAutoReconnect
  });

  if (currentBotState?.status === 'CONNECTING' && !isAutoReconnect) {
    if (currentBotState.latestPairingCode) {
      clientSocket.emit('pairing:code', currentBotState.latestPairingCode);
    } else if (currentBotState.latestQrDataUrl) {
      clientSocket.emit('qr:update', currentBotState.latestQrDataUrl);
    }
  }
}