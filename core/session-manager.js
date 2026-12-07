// manajer sesi baileys, auto-connect, multi-media, wa live inbox, webhook logs, dan ai persona
import fs from 'fs';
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
  CONFIG
} from './config.js';
import {
  appendWebhookDeliveryLog,
  buildLast7DaysTrafficSeries,
  formatBytesReadable,
  getAllUsersGlobalMonitorSnapshot,
  getGlobalAnnouncement,
  getGlobalAnnouncements,
  getGlobalPlatformStatistics,
  getJakartaDateKey,
  getPublicChatMessages,
  getUserSessionFolderPath,
  incrementDailyTrafficRecord,
  isPlatformAdminById,
  isPlatformAdminUser,
  listVouchers,
  readBotDatabase,
  readMasterDatabaseFile,
  writeBotDatabaseAtomic,
  writeMasterDatabaseFileAtomic
} from './database.js';
import {
  executeDynamicPlugins,
  getAvailablePluginsList,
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
// mengimpor pengirim web push untuk alert koneksi bot terputus
import { sendWebPushToUser } from './web-push.js';
import Extra from '../system/extra.js';
import defaultSerialize from '../system/serialize.js';

const extraInstance = new Extra();

export const activeBotSessions = new Map();
export const userTerminalLogsCache = new Map();
export const userLiveInboxCache = new Map();

// ambil daftar nama folder sesi yang sedang connected atau connecting untuk whitelist gc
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
let lastExpiryReminderCheckMs = 0;
let lastAutoBackupCheckMs = 0;

// cooldown ai persona per bot dan chat agar tidak memicu spam beruntun
const aiReplyCooldownMap = new Map();
const AI_REPLY_COOLDOWN_MS = 3500;
const EXPIRY_REMINDER_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const AUTO_BACKUP_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const MAX_INBOX_CHATS_PER_USER = 30;
const MAX_INBOX_MESSAGES_PER_CHAT = 40;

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

// geser jendela bucket velocity setiap 3 detik tanpa duplikasi slot
export function advanceTrafficVelocityBucket() {
  velocityHistoryBuckets.shift();
  velocityHistoryBuckets.push(currentVelocityBucketCount);
  currentVelocityBucketCount = 0;
  return getRealtimeTrafficSnapshot();
}

// bangun snapshot data live traffic velocity dan top active endpoints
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
    sticker: '[Stiker]',
    audio: '[Pesan Suara]',
    album: `[Album • ${cleanMediaItems.length} Media]`,
    document: cleanFileName ? `[Dokumen] ${cleanFileName}` : '[Dokumen]',
    location: '[Lokasi]',
    contact: '[Kontak]'
  };
  const previewText = cleanText || fallbackLabelMap[normalizedType] || '[Pesan]';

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

// mengekstrak tipe pesan dan mengunggah media masuk whatsapp agar dapat ditampilkan di chat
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

// ambil daftar percakapan wa live chat inbox terurut dari terbaru
export function getLiveInboxSnapshot(googleUserId) {
  const chatsMap = userLiveInboxCache.get(googleUserId);
  if (!chatsMap) return [];
  return Array.from(chatsMap.values()).sort((a, b) => Number(b.lastTimestamp || 0) - Number(a.lastTimestamp || 0));
}

// tandai percakapan inbox sebagai sudah dibaca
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

// reset limit user secara terisolasi pada sub-dokumen status_per_bot milik akun bot aktif
export function resetAllUsersLimit(io, googleUserId, coreModules = {}, targetLimit = null) {
  const userDb = readBotDatabase(googleUserId);
  const resolvedLimit = Math.max(1, Math.min(10000, parseInt(targetLimit ?? userDb.settings?.limitConfig?.defaultLimit ?? 25, 10) || 25));

  global.db = global.db || {};
  global.db.users = global.db.users || {};

  const botUniqueNumbers = new Set(
    (userDb.uniqueUsers || [])
      .map((entry) => String(entry || '').split('@')[0].split(':')[0].replace(/\D/g, ''))
      .filter(Boolean)
  );

  let affectedCount = 0;
  for (const [jid, entry] of Object.entries(global.db.users)) {
    if (!entry || typeof entry !== 'object') continue;
    const cleanNum = String(jid).split('@')[0].split(':')[0].replace(/\D/g, '');
    const hasScopedMap = Boolean(entry.status_per_bot?.[googleUserId]);

    if (!hasScopedMap && !botUniqueNumbers.has(cleanNum)) continue;

    if (!entry.status_per_bot || typeof entry.status_per_bot !== 'object') {
      entry.status_per_bot = {};
    }
    const existingScoped = entry.status_per_bot[googleUserId] || {
      premium: Boolean(entry.premium),
      banned: Boolean(entry.banned)
    };
    entry.status_per_bot[googleUserId] = {
      ...existingScoped,
      limit: resolvedLimit,
      updatedAt: Date.now()
    };

    global.db.users[jid] = entry;
    affectedCount += 1;
  }

  if (coreModules?.multidb && typeof coreModules.multidb.save === 'function') {
    coreModules.multidb.save();
  }

  userDb.settings.limitConfig = {
    ...(userDb.settings.limitConfig || {}),
    defaultLimit: resolvedLimit,
    lastResetDate: getJakartaDateKey(new Date())
  };
  writeBotDatabaseAtomic(googleUserId, userDb);

  if (io) {
    emitTerminalLog(io, googleUserId, 'SUCCESS', `Limit ${affectedCount} user pada bot Anda berhasil direset ke ${resolvedLimit}.`);
    emitUserStatsSnapshot(io, googleUserId, userDb);
  }

  return { isSuccess: true, affectedCount, defaultLimit: resolvedLimit };
}

// pancarkan pembaruan statistik user dan global secara terpusat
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

// pancarkan pembaruan monitor sesi global ke seluruh admin yang terhubung
export function emitAdminGlobalSessionsSnapshot(io) {
  if (!io) return;
  try {
    const snapshot = getAllUsersGlobalMonitorSnapshot(activeBotSessions);
    io.to('platform_admins').emit('admin:sessions:data', snapshot);
  } catch {
    // abaikan error sementara pemancaran snapshot admin
  }
}

// pancarkan log terminal ke klien dan simpan riwayat ringkas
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

// pancarkan error runtime modul inti khusus ke inspector plugin ide milik admin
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

// ambil riwayat error runtime terakhir agar tetap muncul saat admin baru membuka ide
export function getAdminRuntimeErrors() {
  return [...adminRuntimeErrorsBuffer];
}

// normalisasi target jid grup maupun nomor whatsapp pribadi
export function resolveTargetWhatsappJid(rawTarget) {
  const clean = String(rawTarget || '').trim();
  if (!clean) return null;
  if (/^[\d-]+@g\.us$/i.test(clean)) return clean;
  if (/^\d+@(s\.whatsapp\.net|lid)$/i.test(clean)) return jidNormalizedUser(clean);

  const digits = clean.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 20) return null;
  return `${digits}@s.whatsapp.net`;
}

// proses variabel dinamis pada template pesan langsung maupun terjadwal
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

// proses pola spintax untuk variasi pesan anti-ban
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

// teruskan event pesan masuk ke webhook url user beserta pencatatan delivery log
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

// perbarui foto profil whatsapp bot langsung dari dashboard
export async function updateBotWhatsappProfile(io, googleUserId, { avatarBase64 = '' } = {}) {
  const session = activeBotSessions.get(googleUserId);
  if (!session || session.status !== 'CONNECTED' || !session.socketInstance) {
    return { isSuccess: false, errorMessage: 'Bot harus dalam status ONLINE untuk mengubah foto profil WhatsApp.' };
  }

  const client = session.socketInstance;
  const botJid = client.user?.jid || (client.user?.id ? `${client.user.id.split(':')[0]}@s.whatsapp.net` : '');
  if (!botJid) {
    return { isSuccess: false, errorMessage: 'JID bot aktif tidak ditemukan.' };
  }

  if (typeof avatarBase64 !== 'string' || !avatarBase64.trim()) {
    return { isSuccess: false, errorMessage: 'Pilih gambar avatar terlebih dahulu.' };
  }

  let nextAvatarUrl = session.profile?.avatarUrl || '';

  try {
    const rawBase64 = avatarBase64.includes(',') ? avatarBase64.split(',').pop() : avatarBase64;
    const imageBuffer = Buffer.from(String(rawBase64 || '').trim(), 'base64');
    if (!imageBuffer.length || imageBuffer.length > 5 * 1024 * 1024) {
      return { isSuccess: false, errorMessage: 'Ukuran gambar avatar maksimal 5 MB.' };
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
      emitTerminalLog(io, googleUserId, 'SUCCESS', 'Foto profil WhatsApp bot berhasil diperbarui.');
    }

    return { isSuccess: true, updatedAvatar: true, avatarUrl: nextAvatarUrl };
  } catch (err) {
    return { isSuccess: false, errorMessage: err?.message || 'Gagal memperbarui foto profil WhatsApp bot.' };
  }
}

// konversi data url base64 menjadi buffer dan deteksi mimetype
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

// generator jawaban ai persona menggunakan konfigurasi langsung dari config.js
export async function generateAiPersonaReply({
  systemPrompt = '',
  userMessage = '',
  senderName = 'Pengguna',
  botName = CONFIG.platformName
} = {}) {
  const cleanPrompt = String(systemPrompt || '').trim() ||
    `Kamu adalah asisten WhatsApp ${botName} yang ramah, ringkas, dan membantu dalam Bahasa Indonesia.`;
  const cleanUserMsg = String(userMessage || '').trim().slice(0, 1000);
  if (!cleanUserMsg) return null;

  const customApiUrl = String(AI_PROVIDER_CONFIG.apiUrl || '').trim();
  const customApiKey = String(AI_PROVIDER_CONFIG.apiKey || '').trim();
  const customModel = String(AI_PROVIDER_CONFIG.model || 'gpt-4o-mini').trim();

  if (customApiUrl && customApiKey) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const response = await fetch(customApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customApiKey}`
        },
        body: JSON.stringify({
          model: customModel,
          messages: [
            { role: 'system', content: cleanPrompt },
            { role: 'user', content: `[Pengirim: ${senderName}] ${cleanUserMsg}` }
          ],
          temperature: 0.7,
          max_tokens: 400
        }),
        signal: controller.signal
      });
      clearTimeout(timeout);

      if (response.ok) {
        const json = await response.json();
        const text = String(json?.choices?.[0]?.message?.content || '').trim();
        if (text) return text;
      }
    } catch {
      // lanjutkan ke fallback penyedia gratis jika api kustom gagal
    }
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const response = await fetch('https://text.pollinations.ai/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: `${cleanPrompt}\nJawab singkat dan natural untuk chat WhatsApp.` },
          { role: 'user', content: cleanUserMsg }
        ],
        model: 'openai',
        private: true
      }),
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (response.ok) {
      const replyText = String(await response.text()).trim();
      if (replyText && !replyText.toLowerCase().startsWith('<!doctype html')) {
        return replyText.slice(0, 1500);
      }
    }
  } catch {
    // lanjutkan ke fallback respons lokal jika jaringan eksternal tidak terjangkau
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

// kirim pesan teks atau multi-media asli baileys ke grup atau chat pribadi
export async function sendDirectWhatsAppMessage(io, googleUserId, payload = {}) {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const activeSession = activeBotSessions.get(googleUserId);

  if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
    return { isSuccess: false, errorMessage: 'Bot harus dalam status Connected untuk mengirim pesan.' };
  }

  const targetJid = resolveTargetWhatsappJid(payload.targetJid);
  if (!targetJid) {
    return { isSuccess: false, errorMessage: 'Nomor tujuan atau ID Grup (@g.us) tidak valid.' };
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
      return { isSuccess: false, errorMessage: 'Isi pesan teks tidak boleh kosong.' };
    }
    messageContent = { text: formattedCaption };
  } else if (['image', 'video', 'audio', 'sticker', 'document'].includes(mediaType)) {
    const parsedBase64 = parseBase64MediaInput(payload.mediaBase64);
    const mediaUrl = String(payload.mediaUrl || '').trim();
    const mediaSource = parsedBase64 ? parsedBase64.buffer : (mediaUrl ? { url: mediaUrl } : null);

    if (!mediaSource) {
      return { isSuccess: false, errorMessage: 'URL media atau file lokal wajib diisi.' };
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
            if (!fetched.ok) throw new Error(`Gagal mengunduh URL stiker (HTTP ${fetched.status}).`);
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
            emitLog(googleUserId, 'SUCCESS', `Pesan [STICKER] terkirim ke [${targetJid.split('@')[0]}].`);
            return { isSuccess: true, targetJid, messageId: null };
          }
        } catch (stickerErr) {
          emitLog(googleUserId, 'WARN', `Fallback sendMessage sticker: ${stickerErr.message}`);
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
      return { isSuccess: false, errorMessage: 'Nomor kontak WhatsApp tidak valid.' };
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
    return { isSuccess: false, errorMessage: `Tipe media [${mediaType}] tidak didukung.` };
  }

  if (mentionsList) {
    messageContent.mentions = mentionsList;
  }

  // blok akhir pengiriman pada sendDirectWhatsAppMessage dengan opsi lewati duplikasi log album
  try {
    const sentMsg = await client.sendMessage(targetJid, messageContent);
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
      `Pesan [${mediaType.toUpperCase()}] terkirim ke [${shortTarget}]${mentionsList ? ' (Mention All)' : ''}.`
    );
    return { isSuccess: true, targetJid, messageId: sentMsg?.key?.id || null };
  } catch (sendError) {
    emitLog(googleUserId, 'ERROR', `Gagal mengirim pesan [${mediaType.toUpperCase()}] ke [${targetJid.split('@')[0]}]: ${sendError.message}`);
    return { isSuccess: false, errorMessage: sendError.message || 'Gagal mengirim pesan.' };
  }

}

// cari socket whatsapp aktif dengan prioritas milik user lalu admin
function findAvailableDeliverySocket(preferredGoogleUserId = null) {
  if (preferredGoogleUserId) {
    const ownSession = activeBotSessions.get(preferredGoogleUserId);
    if (ownSession?.status === 'CONNECTED' && ownSession.socketInstance) {
      return { senderUserId: preferredGoogleUserId, socketInstance: ownSession.socketInstance };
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

  return null;
}

// kirim kode otp reset password ke nomor whatsapp owner terdaftar
export async function sendSystemOtpWhatsAppMessage(io, { preferredUserId = null, targetPhone = '', email = '', otpCode = '' } = {}) {
  const targetJid = resolveTargetWhatsappJid(targetPhone);
  if (!targetJid) {
    return { isSuccess: false, errorMessage: 'Nomor WhatsApp tujuan tidak valid.' };
  }

  const delivery = findAvailableDeliverySocket(preferredUserId);
  if (!delivery) {
    return {
      isSuccess: false,
      errorMessage: 'Tidak ada sesi bot WhatsApp aktif di server untuk mengirim OTP. Hubungi admin.'
    };
  }

  const otpText =
    `*[XU CORE — KEAMANAN AKUN]*\n\n` +
    `Permintaan reset kata sandi untuk akun:\n` +
    `• Email: ${email}\n` +
    `• Kode OTP: *${otpCode}*\n\n` +
    `Kode berlaku selama *10 menit*. Jangan bagikan kode ini kepada siapa pun.`;

  try {
    await delivery.socketInstance.sendMessage(targetJid, { text: otpText });
    if (io) {
      emitTerminalLog(io, delivery.senderUserId, 'INFO', `OTP reset password untuk [${email}] terkirim ke +${targetPhone}.`);
    }
    return { isSuccess: true, sentViaUserId: delivery.senderUserId };
  } catch (err) {
    return { isSuccess: false, errorMessage: `Gagal mengirim OTP ke WhatsApp: ${err.message}` };
  }
}

// bersihkan file cache sesi baileys tanpa menghapus creds.json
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
      errorMessage: 'Folder sesi WhatsApp belum ditemukan di volume.'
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
        `Cache sesi dibersihkan: ${deletedCount} file (${freedLabel}) dihapus. creds.json tetap aman.`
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
      errorMessage: `Gagal membersihkan cache sesi: ${err.message}`
    };
  }
}

// buat arsip zip database.json dan plugins lalu kirim otomatis ke whatsapp admin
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
    return { isSuccess: false, errorMessage: 'Tidak ada sesi bot aktif atau nomor WA admin tidak valid.' };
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

    await delivery.socketInstance.sendMessage(adminJid, {
      document: archiveBuffer,
      fileName,
      mimetype: 'application/zip',
      caption: `*[XU CORE — AUTO BACKUP]*\nArsip database.json & ${pluginFiles.length} plugin (${formatBytesReadable(archiveBuffer.length)}).`
    });

    const latestMaster = readMasterDatabaseFile();
    latestMaster.autoBackup = {
      ...(latestMaster.autoBackup || {}),
      enabled: Boolean(backupCfg.enabled),
      intervalHours: Number(backupCfg.intervalHours || 24),
      targetWaNumber: String(backupCfg.targetWaNumber || ADMIN_WA_NUMBER),
      lastRunAt: Date.now(),
      lastFileName: fileName,
      lastSizeLabel: formatBytesReadable(archiveBuffer.length)
    };
    writeMasterDatabaseFileAtomic(latestMaster);

    if (io) {
      emitTerminalLog(io, delivery.senderUserId, 'SUCCESS', `Auto-Backup ZIP [${fileName}] terkirim ke WA Admin.`);
    }
    return { isSuccess: true, fileName, sizeLabel: formatBytesReadable(archiveBuffer.length) };
  } catch (err) {
    return { isSuccess: false, errorMessage: err.message };
  }
}

// hitung waktu eksekusi berikutnya untuk jadwal harian berbasis zona Asia/Jakarta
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

// cek dan kirim pengingat masa aktif otomatis h-3 dan h-1 ke nomor owner terdaftar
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

    const reminderText =
      `*[XU CORE — PENGINGAT MASA AKTIF ${reminderStage}]*\n\n` +
      `Halo Owner *${userDb.settings?.botName || CONFIG.platformName}*,\n` +
      `Masa aktif langganan bot Anda (*${sub.plan || 'Starter'}*) akan berakhir pada:\n` +
      `• *${expiryLabel} WIB*\n\n` +
      `Segera lakukan perpanjangan melalui Dashboard Xu Core atau klaim kode voucher Anda agar koneksi bot tidak terputus otomatis.\n` +
      `• Admin WA: https://wa.me/${ADMIN_WA_NUMBER}`;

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
        `Pengingat masa aktif [${reminderStage}] otomatis terkirim ke +${targetOwnerNumber}.`
      );
      emitUserStatsSnapshot(io, googleUserId, userDb);
    } catch {
      // coba lagi pada siklus pengecekan berikutnya jika pengiriman gagal
    }
  }
}

// worker latar belakang untuk jadwal pesan, auto-reset limit harian, notifikasi h-3/h-1, dan auto-backup zip
export function startMessageSchedulerWorker(io, coreModules = {}) {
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

        for (const item of schedules) {
          if (!item || !item.isActive || Number(item.nextRunAt || 0) > nowMs) {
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
          io.to(`user_${googleUserId}`).emit('schedule:list', updatedSchedules);
        }
      }

      await processSubscriptionExpiryReminders(io, nowMs);

      if (nowMs - lastAutoBackupCheckMs >= AUTO_BACKUP_CHECK_INTERVAL_MS) {
        lastAutoBackupCheckMs = nowMs;
        await runScheduledAutoBackupToAdmin(io, false);
      }
    } catch (schedulerErr) {
      emitAdminRuntimeError(io, 'session-manager.js (scheduler)', schedulerErr);
    }
  }, 15000);

  schedulerWorkerInterval.unref();
}

// ambil 5 perintah paling populer dari global.db.statistic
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

// cek apakah masa aktif langganan bot sudah habis
export function isBotSubscriptionExpired(googleUserId, botDatabase) {
  if (isPlatformAdminById(googleUserId)) return false;
  const expiresAt = Number(botDatabase?.subscription?.expiresAt || 0);
  if (expiresAt <= 0) return false;
  return Date.now() > expiresAt;
}

// sinkronkan pengaturan dashboard, prefix kustom, menu, dan owner ke global.db.setting
export function syncBotSettingsToGlobalDb(botJid, settingsObject) {
  if (!botJid || !settingsObject) return;
  global.db = global.db || {};
  global.db.setting = global.db.setting || {};

  const formattedOwners = (Array.isArray(settingsObject.owners) ? settingsObject.owners : [])
    .map((num) => String(num).replace(/\D/g, ''))
    .filter((num) => num.length >= 6)
    .map((num) => `${num}@s.whatsapp.net`);

  global.db.setting[botJid] = {
    ...(global.db.setting[botJid] || {}),
    botName: settingsObject.botName || CONFIG.platformName,
    packname: settingsObject.packname || CONFIG.platformName,
    author: settingsObject.author || 'Surya Core',
    header: settingsObject.menuConfig?.header || CONFIG.header,
    footer: settingsObject.menuConfig?.footer || CONFIG.footer,
    thumbnailUrl: settingsObject.menuConfig?.thumbnailUrl || '',
    prefixConfig: settingsObject.prefixConfig || { prefixes: '.!/#' },
    isNoPrefix: settingsObject.isNoPrefix ?? true,
    allowedPc: settingsObject.allowedPc ?? true,
    isAiEnabled: Boolean(settingsObject.isAiEnabled),
    aiSystemPrompt: String(settingsObject.aiSystemPrompt || ''),
    owners: formattedOwners,
    toxic: Array.isArray(settingsObject.toxic) ? settingsObject.toxic : []
  };
}

// validasi sesi terdaftar atau sesi yang baru menerima pair-success (memiliki me dan account)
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

// tulis metadata pemilik sesi lengkap dengan lastConnectedAt untuk deteksi sesi dormant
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

function readSessionOwnerMetadata(sessionFolderPath) {
  const ownerFilePath = path.join(sessionFolderPath, '.owner.json');
  if (!fs.existsSync(ownerFilePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(ownerFilePath, 'utf-8'));
  } catch {
    return null;
  }
}

// hapus semua folder sesi milik akun ini termasuk sisa pairing atau folder lama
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

// cari folder sesi terdaftar milik akun tanpa menghidupkan kembali sesi yang sudah logout
export function findValidUserSession(googleUserId) {
  const userDatabase = readBotDatabase(googleUserId);

  // hentikan pencarian jika akun sudah berstatus logout bersih di database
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

// hentikan seluruh timer sesi termasuk timer permintaan pairing code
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

// ekstrak jid nomor telepon valid dari key baileys dan sinkronkan lid.json ke vault
function resolvePhoneJidFromBaileysKey(messageKey = {}, coreModules = {}) {
  const rawRemoteJid = String(messageKey?.remoteJid || '').trim();
  const isGroup = rawRemoteJid.endsWith('@g.us');

  if (!isGroup && rawRemoteJid.endsWith('@lid') && typeof messageKey?.senderPn === 'string' && messageKey.senderPn.includes('@s.whatsapp.net')) {
    const normalizedPn = jidNormalizedUser(messageKey.senderPn);
    lidToPhoneJidCache.set(rawRemoteJid, normalizedPn);
    persistLidMappingToVault(coreModules, rawRemoteJid, normalizedPn);
  }

  if (isGroup && typeof messageKey?.participant === 'string' && messageKey.participant.endsWith('@lid') && typeof messageKey?.participantPn === 'string' && messageKey.participantPn.includes('@s.whatsapp.net')) {
    const normalizedPartPn = jidNormalizedUser(messageKey.participantPn);
    lidToPhoneJidCache.set(messageKey.participant, normalizedPartPn);
    persistLidMappingToVault(coreModules, messageKey.participant, normalizedPartPn);
  }

  const lookupLidToPn = (rawJid) => {
    const clean = String(rawJid || '').trim();
    if (!clean) return '';
    if (!clean.endsWith('@lid')) return jidNormalizedUser(clean);
    if (lidToPhoneJidCache.has(clean)) return lidToPhoneJidCache.get(clean);
    const fromModule = coreModules?.lid && typeof coreModules.lid.get === 'function' ? coreModules.lid.get(clean) : null;
    if (fromModule && String(fromModule).includes('@s.whatsapp.net')) {
      const normalized = jidNormalizedUser(fromModule);
      lidToPhoneJidCache.set(clean, normalized);
      return normalized;
    }
    return clean;
  };

  if (isGroup) {
    const resolvedSender =
      (typeof messageKey?.participantPn === 'string' && messageKey.participantPn.includes('@s.whatsapp.net'))
        ? jidNormalizedUser(messageKey.participantPn)
        : lookupLidToPn(messageKey?.participant || rawRemoteJid);
    return {
      isGroup: true,
      chatJid: rawRemoteJid,
      senderJid: resolvedSender,
      phoneNumber: resolvedSender.split('@')[0].split(':')[0].replace(/\D/g, '')
    };
  }

  const resolvedPrivateJid =
    (typeof messageKey?.senderPn === 'string' && messageKey.senderPn.includes('@s.whatsapp.net'))
      ? jidNormalizedUser(messageKey.senderPn)
      : (typeof messageKey?.remoteJidAlt === 'string' && messageKey.remoteJidAlt.includes('@s.whatsapp.net'))
        ? jidNormalizedUser(messageKey.remoteJidAlt)
        : lookupLidToPn(rawRemoteJid);

  return {
    isGroup: false,
    chatJid: resolvedPrivateJid,
    senderJid: resolvedPrivateJid,
    phoneNumber: resolvedPrivateJid.split('@')[0].split(':')[0].replace(/\D/g, '')
  };
}

// serialisasi pesan langsung via system/serialize.js dan teruskan error ke inspector ide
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

// memulai sesi whatsapp baileys multifungsi (xu_bot atau private_bot) pada folder sesi yang sama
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
  const activeBotType = botDatabase.settings?.botType === 'private_bot' ? 'private_bot' : 'xu_bot';
  const maxReconnectRetries = Math.max(5, Number(AUTO_CONNECT_MAX_RETRIES) || 5);

  if (isBotSubscriptionExpired(googleUserId, botDatabase)) {
    emitLog(googleUserId, 'ERROR', 'Masa aktif langganan bot Anda telah habis. Silakan perpanjang paket untuk menyalakan bot.');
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
    `Menyiapkan koneksi Baileys [${connectionMethod.toUpperCase()} • ${activeBotType === 'private_bot' ? 'PRIVATE BOT' : 'XU BOT'}] (Percobaan ${attemptCount}/${maxReconnectRetries}) sesi: ${activeSessionName}`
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
        emitLog(googleUserId, 'ERROR', `Batas maksimal ${maxReconnectRetries}x percobaan reconnect tercapai. Menghapus sesi tidak responsif.`);
        await destroyBotSession(io, coreModules, googleUserId, false, 'MAX_RETRY_EXCEEDED');
        return;
      }

      const nextAttempt = latestRecord.attemptCount + 1;
      const persistedDb = readBotDatabase(googleUserId);
      emitLog(googleUserId, 'WARN', `Timeout koneksi, mencoba reconnect (${nextAttempt}/${maxReconnectRetries})...`);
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

    // pasang helper soket sesuai tipe bot yang aktif pada sesi ini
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
        emitLog(googleUserId, 'SUCCESS', `Kode Pairing diterbitkan: ${formattedCode}`);
      } catch (pairingError) {
        emitLog(googleUserId, 'ERROR', `Gagal meminta kode pairing: ${pairingError.message}`);
        io.to(`user_${googleUserId}`).emit('pairing:error', 'Gagal menerbitkan kode pairing. Periksa nomor Anda.');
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

    client.ev.on('connection.update', async (connectionState) => {
      const currentRecord = activeBotSessions.get(googleUserId);
      if (!currentRecord || currentRecord !== sessionRecord || currentRecord.isDeletingSession) {
        return;
      }

      const { connection, lastDisconnect, qr } = connectionState;

      if (qr && isAutoReconnect) {
        clearSessionTimers(currentRecord);
        cleanupSocketListenersAndEnd(client);

        if (currentRecord.attemptCount >= maxReconnectRetries) {
          emitLog(googleUserId, 'ERROR', 'Sesi tidak lagi valid setelah mencapai batas max retry. Menghapus sesi lama...');
          await destroyBotSession(io, coreModules, googleUserId, false, 'SESSION_EXPIRED_RELINK');
          return;
        }

        const nextAttempt = currentRecord.attemptCount + 1;
        const persistedDb = readBotDatabase(googleUserId);
        emitLog(googleUserId, 'WARN', `Sinkronisasi sesi tertunda, mencoba reconnect (${nextAttempt}/${maxReconnectRetries})...`);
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
          emitLog(googleUserId, 'INFO', `QR Code dimuat untuk sesi: ${activeSessionName}`);
        } catch (qrRenderError) {
          emitLog(googleUserId, 'ERROR', `Gagal membuat QR Code: ${qrRenderError.message}`);
        }
      }

      if (connection === 'open') {
        clearSessionTimers(currentRecord);

        const normalizedBotJid = jidNormalizedUser(client.user?.id || '');
        const cleanPhoneNumber = normalizedBotJid.split('@')[0];
        const whatsappName = client.user?.name || client.user?.verifiedName || CONFIG.platformName;
        const connectedTimestamp = Date.now();

        if (client.user) {
          client.user.jid = normalizedBotJid;
        }

        if (coreModules.socket && typeof coreModules.socket.set === 'function') {
          coreModules.socket.set(normalizedBotJid, client);
        }

        const latestDatabase = readBotDatabase(googleUserId);
        latestDatabase.phoneNumber = cleanPhoneNumber;
        latestDatabase.sessionName = activeSessionName;
        writeBotDatabaseAtomic(googleUserId, latestDatabase);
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
          `Connected as ${whatsappName} (+${cleanPhoneNumber}) [${activeBotType === 'private_bot' ? 'PRIVATE BOT' : 'XU BOT'}]`
        );
      }

      if (connection === 'close') {
        const activeRecordNow = activeBotSessions.get(googleUserId);
        if (!activeRecordNow || activeRecordNow !== sessionRecord || activeRecordNow.isDeletingSession) {
          return;
        }

        clearSessionTimers(activeRecordNow);

        const disconnectCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
        const disconnectLabel = DisconnectReason[disconnectCode] || `Code ${disconnectCode || 'Unknown'}`;
        const isRegisteredNow = Boolean(client.authState?.creds?.registered);
        const hasPairedAccount = Boolean(
          client.authState?.creds?.account?.accountSignatureKey || client.authState?.creds?.account?.details
        );
        const isPostPairingRestart = disconnectCode === DisconnectReason.restartRequired || disconnectCode === 515;

        if (disconnectCode === DisconnectReason.loggedOut) {
          emitLog(googleUserId, 'WARN', 'Status logout terdeteksi. Koneksi dihentikan tanpa menghapus folder sesi.');
          await destroyBotSession(io, coreModules, googleUserId, false, 'LOGGED_OUT');
          return;
        }

        if (isManualAuthMode && !isRegisteredNow && !hasPairedAccount && !isPostPairingRestart) {
          emitLog(googleUserId, 'WARN', `Proses ${connectionMethod.toUpperCase()} terhenti (${disconnectLabel}). Silakan ulangi permintaan.`);
          await destroyBotSession(io, coreModules, googleUserId, false, disconnectLabel);
          if (connectionMethod === 'pairing') {
            io.to(`user_${googleUserId}`).emit('pairing:error', `Sesi pairing terputus (${disconnectLabel}). Silakan klik Request Pairing lagi.`);
          }
          return;
        }

        if (isPostPairingRestart) {
          try {
            await saveCreds();
          } catch {}
          emitLog(googleUserId, 'INFO', 'Autentikasi diterima (restartRequired). Menyambungkan ulang untuk menyelesaikan login...');
        }

        const currentAttempt = Number(activeRecordNow.attemptCount || 1);
        if (!isPostPairingRestart && currentAttempt >= maxReconnectRetries) {
          emitLog(
            googleUserId,
            'ERROR',
            `Koneksi terputus (${disconnectLabel}) dan sudah mencapai max retry (${maxReconnectRetries}x). Sesi dihapus agar siap login ulang.`
          );
          await destroyBotSession(io, coreModules, googleUserId, false, 'MAX_RETRY_EXCEEDED');
          return;
        }

        const persistedDatabase = readBotDatabase(googleUserId);
        const nextAttempt = isPostPairingRestart ? currentAttempt : currentAttempt + 1;
        const reconnectDelayMs = isPostPairingRestart ? 800 : Math.min(15000, 2500 * currentAttempt);
        const nextMethod = isPostPairingRestart ? 'post-pairing' : 'reconnect';

        emitLog(
          googleUserId,
          'WARN',
          `Koneksi terputus (${disconnectLabel}). Mencoba reconnect (${nextAttempt}/${maxReconnectRetries}) dalam ${(reconnectDelayMs / 1000).toFixed(1)} detik...`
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

    // router pesan masuk untuk kedua mesin bot (private_bot dan xu_bot) pada satu sesi
    client.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const messageItem of messages) {
        try {
          if (!messageItem.message) continue;
          const isStatusBroadcast = messageItem.key.remoteJid === 'status@broadcast';

          const currentDatabase = readBotDatabase(googleUserId);
          const effectiveBotType = sessionRecord.botType || currentDatabase.settings?.botType || 'xu_bot';

          if (isStatusBroadcast && effectiveBotType !== 'private_bot') continue;

          if (isBotSubscriptionExpired(googleUserId, currentDatabase)) {
            emitLog(googleUserId, 'WARN', 'Masa aktif bot berakhir. Memutus koneksi otomatis...');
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
            coreModules.store.saveMessage(messageItem, client.user?.id);
          }

          if (typeof coreModules.database === 'function') {
            coreModules.database(client, messageItem);
          }

          // jalankan jalur private_bot jika tipe sesi aktif adalah private_bot
          if (effectiveBotType === 'private_bot') {
            if (!isStatusBroadcast) {
              const resolvedIdentity = resolvePhoneJidFromBaileysKey(messageItem.key, coreModules);
              const remoteJid = resolvedIdentity.chatJid;
              const senderNumber = resolvedIdentity.phoneNumber || remoteJid.split('@')[0];

              if (!messageItem.key.fromMe) {
                recordRealtimeActivityHit('MSG', '/api/whatsapp/private-bot');
                currentDatabase.totalMessagesReceived += 1;
                incrementDailyTrafficRecord(currentDatabase, 'in');
                if (senderNumber && !currentDatabase.uniqueUsers.includes(senderNumber)) {
                  currentDatabase.uniqueUsers.push(senderNumber);
                }
                writeBotDatabaseAtomic(googleUserId, currentDatabase);
                emitUserStatsSnapshot(io, googleUserId, currentDatabase);
              }

              const inboxMediaPayload = await extractIncomingWhatsappInboxMedia(
                client,
                messageItem,
                { body: messageItem.message?.conversation || messageItem.message?.extendedTextMessage?.text || '' },
                googleUserId
              );
              if (inboxMediaPayload.text || inboxMediaPayload.mediaUrl || inboxMediaPayload.type !== 'text') {
                recordLiveInboxMessage(io, googleUserId, {
                  chatJid: remoteJid,
                  chatName: resolvedIdentity.isGroup
                    ? (global.db?.metadata?.[remoteJid]?.subject || remoteJid.split('@')[0])
                    : (messageItem.pushName || senderNumber),
                  senderName: messageItem.key.fromMe
                    ? (currentDatabase.settings?.botName || 'Bot')
                    : (messageItem.pushName || senderNumber),
                  fromMe: Boolean(messageItem.key.fromMe),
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
                  `[PRIVATE ${messageItem.key.fromMe ? 'OUT' : 'IN'}] ${senderNumber}: ${inboxMediaPayload.text.slice(0, 80)}`
                );
              }
            }

            await handlePrivateBotIncomingMessage({
              client,
              messageItem,
              botDatabase: currentDatabase,
              coreModules,
              googleUserId,
              emitLog,
              onRuntimeError: (sourceLabel, err) => emitAdminRuntimeError(io, sourceLabel, err)
            });
            continue;
          }

          // jalur standar xu_bot dengan plugin, moderasi grup, auto-reply, dan ai persona
          const resolvedIdentity = resolvePhoneJidFromBaileysKey(messageItem.key, coreModules);
          const remoteJid = resolvedIdentity.chatJid;
          if (resolvedIdentity.isGroup && typeof coreModules.metadata === 'function') {
            if (!global.db?.metadata?.[remoteJid]) {
              await coreModules.metadata(client, remoteJid, false).catch(() => {});
            } else {
              coreModules.metadata(client, remoteJid, false).catch(() => {});
            }
          }

          const m = await serializeIncomingMessage(coreModules, client, messageItem, io);
          if (!m) continue;

          const resolvedSenderJid = resolvedIdentity.senderJid || m.sender;
          const resolvedSenderNumber = resolvedIdentity.phoneNumber || resolvedSenderJid.split('@')[0];

          if (!m.fromMe) {
            recordRealtimeActivityHit(m.command ? 'CMD' : 'MSG', m.command ? `/cmd/${m.command}` : '/api/whatsapp/incoming');
            currentDatabase.totalMessagesReceived += 1;
            incrementDailyTrafficRecord(currentDatabase, 'in');
            if (resolvedSenderNumber && !currentDatabase.uniqueUsers.includes(resolvedSenderNumber)) {
              currentDatabase.uniqueUsers.push(resolvedSenderNumber);
            }
            writeBotDatabaseAtomic(googleUserId, currentDatabase);
            emitUserStatsSnapshot(io, googleUserId, currentDatabase);

            if (currentDatabase.settings.autoRead) {
              try {
                await client.readMessages([messageItem.key]);
              } catch {
                // abaikan error tanda baca pesan
              }
            }
          }

          const isGroupChat = resolvedIdentity.isGroup;
          const resolvedChatName = isGroupChat
            ? (global.db?.metadata?.[remoteJid]?.subject || remoteJid.split('@')[0])
            : (m.pushname || resolvedSenderNumber);

          const inboxMediaPayload = await extractIncomingWhatsappInboxMedia(client, messageItem, m, googleUserId);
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

            const groupCfg = isGroupChat ? currentDatabase.settings.groupConfigs?.[remoteJid] : null;
            if (!m.fromMe && groupCfg) {
              const hasWhatsappLink = /(https?:\/\/)?(chat\.whatsapp\.com|wa\.me|t\.me|bit\.ly)\/[^\s]+/i.test(m.body);
              if (groupCfg.antiLink && hasWhatsappLink) {
                await client.sendMessage(remoteJid, { delete: messageItem.key }).catch(() => {});
                await m.reply('Link tidak diizinkan di grup ini.').catch(() => {});
                continue;
              }
              if (groupCfg.antiToxic && Array.isArray(currentDatabase.settings.toxic) && currentDatabase.settings.toxic.length > 0) {
                const lowerBody = m.body.toLowerCase();
                const hitToxic = currentDatabase.settings.toxic.some((w) => w && lowerBody.includes(String(w).toLowerCase()));
                if (hitToxic) {
                  await client.sendMessage(remoteJid, { delete: messageItem.key }).catch(() => {});
                  await m.reply('Mohon jaga bahasa di grup ini.').catch(() => {});
                  continue;
                }
              }
            }

            let wasHandledByAutoReply = false;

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

            if (!currentDatabase.settings.publicMode && !m.fromMe) continue;

            const sentCountBeforePlugins = Number(readBotDatabase(googleUserId).totalMessagesSent || 0);

            await executeDynamicPlugins({
              googleUserId,
              m,
              client,
              botDatabase: currentDatabase,
              coreModules,
              io,
              emitLog
            });

            const sentCountAfterPlugins = Number(readBotDatabase(googleUserId).totalMessagesSent || 0);
            const wasPluginTriggered = sentCountAfterPlugins > sentCountBeforePlugins;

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
                    await client.sendMessage(remoteJid, { text: aiAnswer }, { quoted: messageItem });
                    recordRealtimeActivityHit('AI', '/api/whatsapp/ai-persona');
                    emitLog(googleUserId, 'INFO', `[AI PERSONA] Menjawab ${resolvedSenderNumber} secara otomatis.`);
                  }
                } catch (aiErr) {
                  emitLog(googleUserId, 'WARN', `[AI PERSONA] Gagal memproses jawaban AI: ${aiErr.message}`);
                }
              }
            }
          }
        } catch (upsertErr) {
          console.error('[MESSAGES UPSERT ERROR]', upsertErr?.message || upsertErr);
          emitAdminRuntimeError(io, 'session-manager.js (messages.upsert)', upsertErr);
        }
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

    client.ev.on('group-participants.update', async (event) => {
      try {
        const groupId = event?.id;
        if (!groupId || !Array.isArray(event.participants) || event.participants.length === 0) return;

        const latestDb = readBotDatabase(googleUserId);
        const groupCfg = latestDb.settings?.groupConfigs?.[groupId];
        if (!groupCfg) return;

        const isAdd = event.action === 'add';
        const isRemove = event.action === 'remove';
        if (!isAdd && !isRemove) return;

        const templateText = isAdd
          ? (groupCfg.welcomeEnabled ? String(groupCfg.welcomeMessage || '').trim() : '')
          : (groupCfg.goodbyeEnabled ? String(groupCfg.goodbyeMessage || '').trim() : '');
        if (!templateText) return;

        const groupMeta = global.db?.metadata?.[groupId] || await client.groupMetadata(groupId).catch(() => null);
        const groupName = groupMeta?.subject || groupId.split('@')[0];

        for (const participantJid of event.participants) {
          const cleanNumber = String(participantJid).split('@')[0];
          const renderedText = formatMessageTemplateVariables(templateText, latestDb)
            .replaceAll('@user', `@${cleanNumber}`)
            .replaceAll('@group', groupName);

          await client.sendMessage(groupId, {
            text: renderedText,
            mentions: [participantJid]
          }).catch(() => {});
        }
      } catch (groupEventErr) {
        emitAdminRuntimeError(io, 'session-manager.js (group-participants.update)', groupEventErr);
      }
    });
  } catch (sessionError) {
    clearSessionTimers(sessionRecord);
    if (activeBotSessions.get(googleUserId) === sessionRecord) {
      activeBotSessions.delete(googleUserId);
    }
    emitAdminRuntimeError(io, 'session-manager.js (startWhatsAppSession)', sessionError);
    emitLog(googleUserId, 'ERROR', `Kegagalan inisialisasi sesi: ${sessionError.message}`);
    io.to(`user_${googleUserId}`).emit('connection:status', {
      status: 'DISCONNECTED',
      profile: null,
      isAutoReconnect: false,
      reason: sessionError.message
    });
    emitAdminGlobalSessionsSnapshot(io);
  }
}

// kirim pesan broadcast ke seluruh grup bot dengan spintax dan jeda anti-ban
export async function broadcastToBotGroups(io, googleUserId, messageText, delaySeconds = 5) {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const activeSession = activeBotSessions.get(googleUserId);

  if (!activeSession || activeSession.status !== 'CONNECTED' || !activeSession.socketInstance) {
    return { isSuccess: false, errorMessage: 'Bot harus dalam status Connected untuk melakukan broadcast grup.' };
  }

  const botDatabase = readBotDatabase(googleUserId);
  const cleanText = formatMessageTemplateVariables(messageText, botDatabase).trim();
  if (!cleanText) {
    return { isSuccess: false, errorMessage: 'Isi pesan broadcast tidak boleh kosong.' };
  }

  const safeDelayMs = Math.max(2, Math.min(30, Number(delaySeconds) || 5)) * 1000;
  const client = activeSession.socketInstance;

  let targetGroups = [];
  try {
    const participating = await client.groupFetchAllParticipating();
    targetGroups = Object.values(participating || {}).filter(
      (grp) => grp?.id && !global.db?.groups?.[grp.id]?.banned
    );
  } catch {
    targetGroups = Object.values(global.db?.metadata || {}).filter(
      (grp) => grp?.id?.endsWith('@g.us') && !global.db?.groups?.[grp.id]?.banned
    );
  }

  if (targetGroups.length === 0) {
    return { isSuccess: false, errorMessage: 'Tidak ada grup aktif yang ditemukan untuk broadcast.' };
  }

  emitLog(googleUserId, 'INFO', `Memulai broadcast ke ${targetGroups.length} grup (jeda ${safeDelayMs / 1000} detik/grup)...`);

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

  emitLog(googleUserId, 'SUCCESS', `Broadcast selesai. Berhasil: ${successCount}, Gagal: ${failedCount}.`);
  return { isSuccess: true, total: targetGroups.length, successCount, failedCount };
}

// soft restart koneksi whatsapp tanpa menghapus kredensial sesi
export async function restartWhatsAppSession(io, coreModules, googleUserId) {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const discoveredSession = findValidUserSession(googleUserId);

  if (!discoveredSession) {
    emitLog(googleUserId, 'WARN', 'Tidak ada sesi tersimpan untuk di-restart. Silakan tautkan QR atau Pairing terlebih dahulu.');
    io.to(`user_${googleUserId}`).emit('connection:status', {
      status: 'DISCONNECTED',
      profile: null,
      isAutoReconnect: false
    });
    emitAdminGlobalSessionsSnapshot(io);
    return false;
  }

  emitLog(googleUserId, 'INFO', `Memulai soft restart koneksi sesi [${discoveredSession.sessionName}]...`);
  const userDatabase = readBotDatabase(googleUserId);
  await startWhatsAppSession(io, coreModules, googleUserId, 'reconnect', userDatabase.phoneNumber || '', 1, true);
  return true;
}

// memutus sesi baileys dan hanya menghapus berkas sesi jika mencapai max retry atau akun dihapus
export async function destroyBotSession(io, coreModules, googleUserId, triggerLogout = true, reasonLabel = 'LOGGED_OUT') {
  const emitLog = (uid, level, msg) => emitTerminalLog(io, uid, level, msg);
  const existingSession = activeBotSessions.get(googleUserId);
  const currentDatabase = readBotDatabase(googleUserId);
  const targetSessionName = existingSession?.sessionName || currentDatabase.sessionName;
  const previousPhoneNumber = existingSession?.profile?.number || currentDatabase.phoneNumber;
  const shouldDeleteSessionFiles = ['MAX_RETRY_EXCEEDED', 'ACCOUNT_DELETED'].includes(
    String(reasonLabel || '').toUpperCase()
  );

  if (existingSession) {
    existingSession.isDeletingSession = true;
    clearSessionTimers(existingSession);

    if (existingSession.profile?.number && coreModules.socket && typeof coreModules.socket.delete === 'function') {
      coreModules.socket.delete(existingSession.profile.number);
    }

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
    removeAllUserSessionFolders(googleUserId, [targetSessionName, previousPhoneNumber]);
    currentDatabase.sessionName = null;
    currentDatabase.phoneNumber = null;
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
  // mengirim notifikasi web push jika koneksi bot terhenti di luar penghapusan akun
  if (String(reasonLabel || '').toUpperCase() !== 'ACCOUNT_DELETED') {
    const pushBody = shouldDeleteSessionFiles
      ? `Sesi bot WhatsApp Anda terputus permanen (${reasonLabel}). Buka dashboard untuk menautkan ulang.`
      : `Koneksi bot WhatsApp Anda terputus (${reasonLabel}). Buka dashboard untuk menyambungkan kembali.`;
    sendWebPushToUser(googleUserId, {
      title: 'Xu Core — Koneksi Bot Terputus',
      body: pushBody,
      tag: `bot_disconnect_${googleUserId}`,
      url: '/dashboard'
    }).catch(() => {});
  }
  emitLog(
    googleUserId,
    'WARN',
    shouldDeleteSessionFiles
      ? 'Sesi kredensial WhatsApp telah dihapus bersih dari volume.'
      : 'Koneksi WhatsApp dihentikan (logout). Folder sesi tetap dipertahankan di volume.'
  );
}

// pulihkan hanya sesi terdaftar milik akun yang tidak sedang berstatus logout saat boot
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
        console.log(`[BOOT AUTO-START] Memulihkan sesi User ID: ${googleUserId} (${sessionMeta.sessionName})`);
        startWhatsAppSession(io, coreModules, googleUserId, 'reconnect', sessionMeta.phoneNumber, 1, false);
      }, staggerDelayMs);
    }
  } catch (bootScanError) {
    console.error('[BOOT ERROR] Gagal memindai sesi tersimpan:', bootScanError.message);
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

// menyinkronkan state sesi, tipe bot aktif, dan default private/config.json ke dashboard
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
    !isBotSubscriptionExpired(googleUserId, userDatabase)
  ) {
    startWhatsAppSession(io, coreModules, googleUserId, 'reconnect', userDatabase.phoneNumber || '', 1, false);
    currentBotState = activeBotSessions.get(googleUserId);
  }

  const resolvedStatus = currentBotState ? currentBotState.status : 'DISCONNECTED';
  const resolvedProfile = currentBotState ? currentBotState.profile : null;
  const isAutoReconnect = Boolean(currentBotState?.isAutoReconnect);
  const catalogList = await getFeatureCatalogList();

  clientSocket.emit('session:ready', {
    user: sessionUser,
    isAdmin,
    adminWaNumber: ADMIN_WA_NUMBER,
    volumePath: discoveredSession?.folderPath || getUserSessionFolderPath(googleUserId),
    status: resolvedStatus,
    profile: resolvedProfile,
    isAutoReconnect,
    activeBotType: currentBotState?.botType || userDatabase.settings?.botType || 'xu_bot',
    privateBotDefaults: getPrivateBotDefaultConfig(),
    database: userDatabase,
    apiKey: userDatabase.apiKey || null,
    apiKeyStats: userDatabase.apiKeyStats || { createdAt: 0, lastUsedAt: 0, totalCalls: 0 },
    schedules: userDatabase.scheduledMessages || [],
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

// Kloning objek aman berbasis spread untuk menjaga Uint8Array dan mediaKey
/*function cloneSafeObject(sourceObject) {
  if (!sourceObject || typeof sourceObject !== 'object') return sourceObject;
  if (sourceObject instanceof Uint8Array || Buffer.isBuffer(sourceObject)) return sourceObject;
  return { ...sourceObject };
}*/