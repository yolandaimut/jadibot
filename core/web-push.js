// modul pengiriman notifikasi web push untuk pengumuman global dan alert koneksi bot
import webpush from 'web-push';
import { WEB_PUSH_VAPID } from './config.js';
import { readMasterDatabaseFile, writeMasterDatabaseFileAtomic } from './database.js';

const MAX_DEVICES_PER_USER = 5;
let isVapidConfigured = false;

// menginisialisasi kredensial vapid web-push sekali saja
function ensureWebPushConfigured() {
  if (isVapidConfigured) return true;
  if (!WEB_PUSH_VAPID?.publicKey || !WEB_PUSH_VAPID?.privateKey) return false;
  webpush.setVapidDetails(
    WEB_PUSH_VAPID.subject || 'mailto:suryadev2105@gmail.com',
    WEB_PUSH_VAPID.publicKey,
    WEB_PUSH_VAPID.privateKey
  );
  isVapidConfigured = true;
  return true;
}

// menyimpan langganan push perangkat milik user ke database.json
export function saveUserPushSubscription(userId, subscriptionObj) {
  const cleanUid = String(userId || '').trim();
  const endpoint = String(subscriptionObj?.endpoint || '').trim();
  const p256dh = String(subscriptionObj?.keys?.p256dh || '').trim();
  const auth = String(subscriptionObj?.keys?.auth || '').trim();

  if (!cleanUid || !endpoint || !p256dh || !auth) {
    throw new Error('Data langganan Web Push tidak lengkap.');
  }

  const masterDb = readMasterDatabaseFile();
  masterDb.pushSubscriptions = masterDb.pushSubscriptions && typeof masterDb.pushSubscriptions === 'object'
    ? masterDb.pushSubscriptions
    : {};

  const existingList = Array.isArray(masterDb.pushSubscriptions[cleanUid])
    ? masterDb.pushSubscriptions[cleanUid].filter((item) => item?.endpoint && item.endpoint !== endpoint)
    : [];

  const nextEntry = {
    endpoint,
    expirationTime: subscriptionObj.expirationTime || null,
    keys: { p256dh, auth },
    updatedAt: Date.now()
  };

  masterDb.pushSubscriptions[cleanUid] = [nextEntry, ...existingList].slice(0, MAX_DEVICES_PER_USER);
  writeMasterDatabaseFileAtomic(masterDb);
  return masterDb.pushSubscriptions[cleanUid].length;
}

// menghapus endpoint push perangkat tertentu dari database.json
export function removeUserPushSubscription(userId, endpointUrl) {
  const cleanUid = String(userId || '').trim();
  const targetEndpoint = String(endpointUrl || '').trim();
  if (!cleanUid || !targetEndpoint) return false;

  const masterDb = readMasterDatabaseFile();
  const existingList = Array.isArray(masterDb.pushSubscriptions?.[cleanUid])
    ? masterDb.pushSubscriptions[cleanUid]
    : [];
  const nextList = existingList.filter((item) => item?.endpoint !== targetEndpoint);

  if (nextList.length === existingList.length) return false;
  masterDb.pushSubscriptions[cleanUid] = nextList;
  writeMasterDatabaseFileAtomic(masterDb);
  return true;
}

// mengirim notifikasi web push ke daftar endpoint sekaligus membersihkan endpoint kadaluarsa
async function dispatchPushBatch(entriesWithUid, payloadObj) {
  if (!ensureWebPushConfigured() || entriesWithUid.length === 0) {
    return { sentCount: 0, removedCount: 0 };
  }

  const serializedPayload = JSON.stringify({
    title: String(payloadObj?.title || 'Xu Core'),
    body: String(payloadObj?.body || ''),
    tag: String(payloadObj?.tag || `xucore_${Date.now()}`),
    url: String(payloadObj?.url || '/dashboard')
  });

  const staleItems = [];
  let sentCount = 0;

  await Promise.all(
    entriesWithUid.map(async ({ userId, subscription }) => {
      try {
        await webpush.sendNotification(subscription, serializedPayload, { TTL: 3600 });
        sentCount += 1;
      } catch (pushErr) {
        const statusCode = Number(pushErr?.statusCode || 0);
        if (statusCode === 404 || statusCode === 410) {
          staleItems.push({ userId, endpoint: subscription.endpoint });
        }
      }
    })
  );

  if (staleItems.length > 0) {
    const masterDb = readMasterDatabaseFile();
    let hasChanges = false;
    for (const stale of staleItems) {
      const list = masterDb.pushSubscriptions?.[stale.userId];
      if (!Array.isArray(list)) continue;
      const filtered = list.filter((item) => item?.endpoint !== stale.endpoint);
      if (filtered.length !== list.length) {
        masterDb.pushSubscriptions[stale.userId] = filtered;
        hasChanges = true;
      }
    }
    if (hasChanges) writeMasterDatabaseFileAtomic(masterDb);
  }

  return { sentCount, removedCount: staleItems.length };
}

// mengirim notifikasi web push ke satu user tertentu (misal saat bot terputus)
export async function sendWebPushToUser(userId, payloadObj = {}) {
  const cleanUid = String(userId || '').trim();
  if (!cleanUid) return { sentCount: 0, removedCount: 0 };

  const masterDb = readMasterDatabaseFile();
  const subs = Array.isArray(masterDb.pushSubscriptions?.[cleanUid])
    ? masterDb.pushSubscriptions[cleanUid]
    : [];
  const entries = subs.map((subscription) => ({ userId: cleanUid, subscription }));
  return dispatchPushBatch(entries, payloadObj);
}

// menyiarkan notifikasi web push ke seluruh perangkat terdaftar (misal pengumuman baru)
export async function broadcastWebPushToAll(payloadObj = {}) {
  const masterDb = readMasterDatabaseFile();
  const subsMap = masterDb.pushSubscriptions || {};
  const entries = [];

  for (const [userId, subsList] of Object.entries(subsMap)) {
    if (!Array.isArray(subsList)) continue;
    for (const subscription of subsList) {
      if (subscription?.endpoint && subscription?.keys?.p256dh && subscription?.keys?.auth) {
        entries.push({ userId, subscription });
      }
    }
  }

  return dispatchPushBatch(entries, payloadObj);
}
