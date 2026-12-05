// modul auto-checkout qris tako dan perpanjangan masa aktif otomatis
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { QRIS_WEBHOOK_SECRET, SESSIONS_VOLUME_ROOT } from './config.js';
import { readBotDatabase, writeBotDatabaseAtomic } from './database.js';
import { scheduleVaultExtrasSync } from './supabase-vault.js';

const ORDERS_DB_PATH = path.join(SESSIONS_VOLUME_ROOT, 'qris_orders.json');
const TAKO_API_BASE_URL = 'https://tako.id/api/v1';
const TAKO_USER_AGENT = 'XuCorePlatform/1.0';

// --- katalog paket sewabot berbayar (plus, pro, elite, core) ---
export const PACKAGE_CATALOG = {
  plus_7d: { id: 'plus_7d', name: 'Paket Plus (7 Hari)', durationDays: 7, amount: 10000 },
  pro_30d: { id: 'pro_30d', name: 'Paket Pro (30 Hari)', durationDays: 30, amount: 30000 },
  elite_90d: { id: 'elite_90d', name: 'Paket Elite (90 Hari)', durationDays: 90, amount: 80000 },
  core_180d: { id: 'core_180d', name: 'Paket Core (180 Hari)', durationDays: 180, amount: 145000 }
};

// batas anti-spam pembuatan order per user
const CHECKOUT_COOLDOWN_MS = 30 * 1000;
const CHECKOUT_WINDOW_MS = 10 * 60 * 1000;
const MAX_ORDERS_PER_WINDOW = 3;

// baca konfigurasi kredensial tako dari environment
function getTakoConfig() {
  const apiKey = String('tako_fdvasb41a267djnot6vx4ltz').trim();
  const username = String('xucore').trim();
  const callbackSecret = String('c190qnykjr7kkrw2e4n0ktyo').trim();
  const mode = String('topup').trim().toLowerCase() === 'gift' ? 'gift' : 'topup';
  return { apiKey, username, callbackSecret, mode };
}

// baca database transaksi qris lokal
function readOrdersStore() {
  try {
    if (!fs.existsSync(ORDERS_DB_PATH)) return {};
    return JSON.parse(fs.readFileSync(ORDERS_DB_PATH, 'utf8')) || {};
  } catch {
    return {};
  }
}

// menyimpan database transaksi qris secara atomic per-proses dan menyinkronkan ke vault
function writeOrdersStoreAtomic(dataObj) {
  fs.mkdirSync(SESSIONS_VOLUME_ROOT, { recursive: true });
  const tempPath = `${ORDERS_DB_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(dataObj, null, 2), 'utf8');
  fs.renameSync(tempPath, ORDERS_DB_PATH);
  scheduleVaultExtrasSync();
}

// cari order berdasarkan orderId lokal atau takoTransactionId
function findOrderByIdentifier(store, identifier) {
  const cleanId = String(identifier || '').trim();
  if (!cleanId) return null;
  if (store[cleanId]) return store[cleanId];
  return Object.values(store).find((item) => item && item.takoTransactionId === cleanId) || null;
}

// sinkronkan status kedaluwarsa seluruh order user
function syncExpiredOrdersInStore(store, googleUserId) {
  let hasChanged = false;
  const nowMs = Date.now();
  for (const order of Object.values(store)) {
    if (order.googleUserId === googleUserId && order.status === 'PENDING' && nowMs > order.expiresAt) {
      order.status = 'EXPIRED';
      hasChanged = true;
    }
  }
  if (hasChanged) writeOrdersStoreAtomic(store);
}

// --- buat transaksi qris baru ke rest api tako sesuai skema result resmi ---
async function requestTakoQrisPayment(amount) {
  const { apiKey, username, mode } = getTakoConfig();
  if (!apiKey || !username) {
    return { configured: false, takoTransactionId: '', paymentUrl: '', qrImageUrl: '', qrString: '' };
  }

  const endpoint = `${TAKO_API_BASE_URL}/${mode}/${encodeURIComponent(username)}`;
  const requestBody = mode === 'gift'
    ? {
        name: 'Xu Core Member',
        email: 'billing@xucore.local',
        amount: Number(amount),
        paymentMethod: 'qris',
        message: 'Pembayaran Paket Sewa Bot Xu Core'
      }
    : {
        paymentMethod: 'qris',
        amount: Number(amount)
      };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'User-Agent': TAKO_USER_AGENT
    },
    body: JSON.stringify(requestBody)
  });

  const gwData = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errDetail = gwData?.message || gwData?.error || gwData?.result?.message || `HTTP ${response.status}`;
    throw new Error(`Gagal membuat tagihan QRIS Tako (${errDetail}).`);
  }

  const rootObj = gwData?.result || gwData?.data || gwData || {};
  const txObj = rootObj?.transaction && typeof rootObj.transaction === 'object' ? rootObj.transaction : rootObj;

  let paymentUrl = String(
    txObj.paymentUrl || txObj.payment_url || rootObj.paymentUrl || rootObj.payment_url || ''
  ).trim();

  let takoTransactionId = String(
    txObj.transactionId || txObj.id || rootObj.transactionId || rootObj.id || ''
  ).trim();

  if (!takoTransactionId && paymentUrl) {
    const urlMatch = paymentUrl.match(/\/pay\/([^/?#]+)/i);
    if (urlMatch?.[1]) takoTransactionId = urlMatch[1].trim();
  }

  if (!paymentUrl && takoTransactionId) {
    paymentUrl = `https://tako.id/pay/${encodeURIComponent(takoTransactionId)}`;
  }

  if (!takoTransactionId || !paymentUrl) {
    console.error('[TAKO API UNEXPECTED RESPONSE]', JSON.stringify(gwData));
    throw new Error('Respons API Tako tidak menyertakan ID transaksi atau paymentUrl.');
  }

  return {
    configured: true,
    takoTransactionId,
    paymentUrl,
    qrImageUrl: String(txObj.qrImageUrl || txObj.qrUrl || rootObj.qrImageUrl || rootObj.qrUrl || '').trim(),
    qrString: String(txObj.qrString || rootObj.qrString || '').trim()
  };
}

// --- cek status transaksi cadangan langsung ke rest api tako (skema result) ---
async function fetchTakoTransactionStatus(takoTransactionId) {
  const { apiKey } = getTakoConfig();
  if (!apiKey || !takoTransactionId) return null;

  try {
    const response = await fetch(`${TAKO_API_BASE_URL}/transactions/${encodeURIComponent(takoTransactionId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': TAKO_USER_AGENT
      }
    });

    if (!response.ok) return null;
    const payload = await response.json().catch(() => ({}));
    const txData = payload?.result || payload?.data || payload || {};
    return String(txData.status || '').trim().toLowerCase() || null;
  } catch {
    return null;
  }
}

// --- verifikasi signature hmac sha-256 dari header X-Tako-Signature ---
export function verifyTakoWebhookSignature(rawBody, signatureHeader, secretOverride = '', parsedBody = null) {
  const secret = String(secretOverride || getTakoConfig().callbackSecret || '').trim();
  if (!signatureHeader || !secret) return false;

  const receivedHex = String(signatureHeader).trim().replace(/^sha256=/i, '').toLowerCase();
  const receivedBuf = Buffer.from(receivedHex, 'utf8');

  const checkPayloadMatch = (payloadInput) => {
    if (!payloadInput) return false;
    const expectedHex = crypto.createHmac('sha256', secret).update(payloadInput).digest('hex');
    const expectedBuf = Buffer.from(expectedHex, 'utf8');
    if (expectedBuf.length !== receivedBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, receivedBuf);
  };

  if (checkPayloadMatch(rawBody)) return true;
  if (parsedBody && checkPayloadMatch(JSON.stringify(parsedBody))) return true;
  return false;
}

// validasi anti-spam sebelum membuat tagihan qris baru
export function validateCheckoutAntiSpam(googleUserId) {
  const store = readOrdersStore();
  syncExpiredOrdersInStore(store, googleUserId);

  const nowMs = Date.now();
  const userOrders = Object.values(store)
    .filter((o) => o.googleUserId === googleUserId)
    .sort((a, b) => b.createdAt - a.createdAt);

  const activePending = userOrders.find((o) => o.status === 'PENDING');
  if (activePending) {
    return {
      allowed: false,
      statusCode: 409,
      errorMessage: `Anda masih memiliki tagihan aktif (${activePending.orderId}). Selesaikan atau batalkan di menu Riwayat terlebih dahulu.`
    };
  }

  const latestOrder = userOrders[0];
  if (latestOrder && nowMs - latestOrder.createdAt < CHECKOUT_COOLDOWN_MS) {
    const waitSec = Math.ceil((CHECKOUT_COOLDOWN_MS - (nowMs - latestOrder.createdAt)) / 1000);
    return {
      allowed: false,
      statusCode: 429,
      retryAfterSec: waitSec,
      errorMessage: `Terlalu cepat. Tunggu ${waitSec} detik sebelum membuat transaksi baru.`
    };
  }

  const recentCount = userOrders.filter((o) => nowMs - o.createdAt < CHECKOUT_WINDOW_MS).length;
  if (recentCount >= MAX_ORDERS_PER_WINDOW) {
    return {
      allowed: false,
      statusCode: 429,
      retryAfterSec: 120,
      errorMessage: 'Batas pembuatan transaksi (maks 3x per 10 menit) tercapai. Coba beberapa saat lagi.'
    };
  }

  return { allowed: true };
}

// ambil riwayat transaksi qris milik user maksimal 20 terbaru
export function listUserQrisOrders(googleUserId) {
  const store = readOrdersStore();
  syncExpiredOrdersInStore(store, googleUserId);

  const orders = Object.values(store)
    .filter((o) => o.googleUserId === googleUserId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20);

  return { isSuccess: true, orders };
}

// batalkan tagihan qris yang masih berstatus pending
export function cancelQrisOrder(orderId, googleUserId) {
  const store = readOrdersStore();
  syncExpiredOrdersInStore(store, googleUserId);

  const order = store[orderId];
  if (!order || order.googleUserId !== googleUserId) {
    return { isSuccess: false, errorMessage: 'Transaksi tidak ditemukan.' };
  }
  if (order.status !== 'PENDING') {
    return { isSuccess: false, errorMessage: `Transaksi sudah berstatus ${order.status} dan tidak dapat dibatalkan.` };
  }

  order.status = 'CANCELLED';
  order.cancelledAt = Date.now();
  store[orderId] = order;
  writeOrdersStoreAtomic(store);

  return { isSuccess: true, order };
}

// buat transaksi qris tako baru untuk user
export async function createQrisOrder(googleUserId, packageId) {
  const guard = validateCheckoutAntiSpam(googleUserId);
  if (!guard.allowed) {
    return {
      isSuccess: false,
      statusCode: guard.statusCode,
      retryAfterSec: guard.retryAfterSec,
      errorMessage: guard.errorMessage
    };
  }

  const pkg = PACKAGE_CATALOG[packageId];
  if (!pkg) {
    return { isSuccess: false, statusCode: 400, errorMessage: 'Paket tidak ditemukan.' };
  }

  const orderId = `XUC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const expiresAt = Date.now() + 15 * 60 * 1000;

  let takoPayment;
  try {
    takoPayment = await requestTakoQrisPayment(pkg.amount);
  } catch (err) {
    return { isSuccess: false, statusCode: 502, errorMessage: err.message };
  }

  const orderRecord = {
    orderId,
    takoTransactionId: takoPayment.takoTransactionId,
    provider: takoPayment.configured ? 'tako' : 'manual',
    googleUserId,
    packageId: pkg.id,
    packageName: pkg.name,
    durationDays: pkg.durationDays,
    amount: pkg.amount,
    status: 'PENDING',
    paymentUrl: takoPayment.paymentUrl,
    qrImageUrl: takoPayment.qrImageUrl,
    qrString: takoPayment.qrString,
    createdAt: Date.now(),
    expiresAt,
    paidAt: null
  };

  const store = readOrdersStore();
  store[orderId] = orderRecord;
  writeOrdersStoreAtomic(store);

  return { isSuccess: true, order: orderRecord };
}

// menandai order lunas, memperpanjang masa aktif, dan mereset status pengingat
export function markOrderPaidAndExtend(identifier) {
  const store = readOrdersStore();
  const order = findOrderByIdentifier(store, identifier);
  if (!order) return { isSuccess: false, errorMessage: 'Order tidak ditemukan.' };
  if (order.status === 'PAID') {
    return {
      isSuccess: true,
      alreadyPaid: true,
      newlyPaid: false,
      order,
      googleUserId: order.googleUserId
    };
  }

  const userDb = readBotDatabase(order.googleUserId);
  const nowMs = Date.now();
  const currentExp = Number(userDb.subscription?.expiresAt || userDb.expiresAt || 0);
  const baseTime = currentExp > nowMs ? currentExp : nowMs;
  const addedMs = order.durationDays * 86400000;
  const nextExpiresAt = baseTime + addedMs;

  userDb.subscription = {
    ...(userDb.subscription || {}),
    plan: order.packageName,
    expiresAt: nextExpiresAt,
    notifiedH3: false,
    notifiedH1: false,
    lastNotifiedExpiresAt: 0,
    updatedAt: nowMs
  };
  userDb.expiresAt = nextExpiresAt;
  writeBotDatabaseAtomic(order.googleUserId, userDb, { immediate: true });

  order.status = 'PAID';
  order.paidAt = nowMs;
  store[order.orderId] = order;
  writeOrdersStoreAtomic(store);

  return {
    isSuccess: true,
    newlyPaid: true,
    order,
    googleUserId: order.googleUserId,
    userDatabase: userDb,
    subscription: userDb.subscription
  };
}

const PAID_REMOTE_STATUSES = new Set(['success', 'paid', 'settled', 'completed']);
const FAILED_REMOTE_STATUSES = new Set(['expired', 'failed', 'cancelled', 'canceled']);

// --- proses payload webhook callback tako lengkap dengan validasi hmac sha-256 & nominal ---
export function handleTakoWebhookPayload({ rawBody, body, signatureHeader }) {
  const { callbackSecret } = getTakoConfig();
  if (!callbackSecret) {
    return {
      isSuccess: false,
      statusCode: 503,
      errorMessage: 'TAKO_CALLBACK_SECRET belum dikonfigurasi di server.'
    };
  }

  if (!verifyTakoWebhookSignature(rawBody, signatureHeader, callbackSecret, body)) {
    return {
      isSuccess: false,
      statusCode: 401,
      errorMessage: 'Invalid Tako webhook signature.'
    };
  }

  const eventName = String(body?.event || '').trim().toLowerCase();
  const txData = body?.data || body?.result || {};
  const takoTransactionId = String(txData.id || txData.transactionId || '').trim();
  const txStatus = String(txData.status || '').trim().toLowerCase();
  const isSuccessStatus = !txStatus || PAID_REMOTE_STATUSES.has(txStatus);

  if (eventName !== 'payment.success' || !isSuccessStatus || !takoTransactionId) {
    return { isSuccess: true, statusCode: 200, ignored: true };
  }

  const store = readOrdersStore();
  const matchedOrder = findOrderByIdentifier(store, takoTransactionId);
  if (!matchedOrder) {
    return { isSuccess: true, statusCode: 200, ignored: true, reason: 'Order tidak ditemukan.' };
  }

  const paidAmount = Number(txData.amount ?? txData.price ?? 0);
  if (paidAmount > 0 && paidAmount < Number(matchedOrder.amount || 0)) {
    return {
      isSuccess: false,
      statusCode: 400,
      errorMessage: 'Nominal pembayaran tidak sesuai dengan nilai tagihan.'
    };
  }

  const paidResult = markOrderPaidAndExtend(matchedOrder.orderId);
  if (!paidResult.isSuccess) {
    return { isSuccess: true, statusCode: 200, ignored: true, reason: paidResult.errorMessage };
  }

  return {
    ...paidResult,
    statusCode: 200,
    received: true
  };
}

// --- cek status order untuk polling frontend dengan fallback langsung ke api tako ---
export async function getQrisOrderStatus(orderId, googleUserId) {
  const store = readOrdersStore();
  const order = store[orderId];
  if (!order || order.googleUserId !== googleUserId) {
    return { isSuccess: false, errorMessage: 'Transaksi tidak ditemukan.' };
  }

  if (order.status === 'PENDING' && order.takoTransactionId) {
    const remoteStatus = await fetchTakoTransactionStatus(order.takoTransactionId);
    if (remoteStatus && PAID_REMOTE_STATUSES.has(remoteStatus)) {
      return markOrderPaidAndExtend(order.orderId);
    }
    if (remoteStatus && FAILED_REMOTE_STATUSES.has(remoteStatus)) {
      order.status = remoteStatus.startsWith('cancel') ? 'CANCELLED' : 'EXPIRED';
      store[order.orderId] = order;
      writeOrdersStoreAtomic(store);
      return { isSuccess: true, newlyPaid: false, order };
    }
  }

  if (order.status === 'PENDING' && Date.now() > order.expiresAt) {
    order.status = 'EXPIRED';
    store[order.orderId] = order;
    writeOrdersStoreAtomic(store);
  }

  return { isSuccess: true, newlyPaid: false, order };
}