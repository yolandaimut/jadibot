// Store data private bot: satu database terpisah untuk setiap (user, tipe bot).
//
// Aturan yang dijamin modul ini:
//   1. Data user A tidak pernah terbaca oleh user B.
//   2. Data tipe `xu_bot` tidak pernah bercampur dengan `private_bot` milik user yang sama.
//   3. Bentuk data selalu dinormalisasi, jadi pemakai tidak perlu menebak field.
//   4. Tulis bersamaan ke berkas yang sama diantrekan (lihat journal.js).
//   5. Berkas rusak dipulihkan dari .bak, dan bila itu gagal dipakai bentuk default.
import {
  DEFAULT_BOT_TYPE,
  ensureBotTypeDataDir,
  getBotTypeDatabasePath,
  normalizeBotType,
  sanitizeUserId
} from './paths.js';
import { readJsonWithRecovery, writeJsonAtomic, flushPendingWrites } from './journal.js';

const CACHE_TTL_MS = 2000;
const cacheByKey = new Map();

// Bentuk database default. Semua field yang dipakai runtime selalu ada.
export function createDefaultDatabase(googleUserId, botType) {
  return {
    schemaVersion: 1,
    googleUserId: String(googleUserId || ''),
    botType: normalizeBotType(botType),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    settings: {
      botName: 'Private Bot',
      prefix: ['.', '/', '!', '#'],
      publicMode: false,
      autoRead: false,
      ownerJid: ''
    },
    stats: {
      totalMessagesReceived: 0,
      totalMessagesSent: 0
    },
    // pemetaan jid -> data user bot (terpisah dari master database platform)
    users: {},
    // status per chat: banned, muted, dsb.
    chats: {},
    // daftar jadibot (clone) — dalam database yang sama, bukan berkas terpisah
    jadibot: [],
    // penyimpanan bebas milik engine client.js (contoh: limit, afk, stiker).
    // Nama lama `pluginData` tetap dibaca saat memuat (lihat normalizeStoredDatabase)
    // supaya database yang sudah ada tidak kehilangan data.
    engineData: {}
  };
}

function cacheKey(googleUserId, botType) {
  return `${sanitizeUserId(googleUserId)}::${normalizeBotType(botType)}`;
}

// Gabungkan data tersimpan dengan bentuk default, lalu buang field asing pada
// bagian inti. Field tambahan di engineData tetap dipertahankan apa adanya.
function normalizeStoredDatabase(raw, googleUserId, botType) {
  const base = createDefaultDatabase(googleUserId, botType);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

  // Database lama menamai bagian ini `pluginData`. Dibaca sebagai fallback agar
  // pengguna yang sudah punya data tidak kehilangan stiker/limit/afk-nya.
  const rawEngineData = raw.engineData ?? raw.pluginData;
  const engineData = rawEngineData && typeof rawEngineData === 'object' && !Array.isArray(rawEngineData)
    ? rawEngineData
    : {};

  return {
    ...base,
    ...raw,
    schemaVersion: 1,
    // identitas selalu diambil dari argumen, bukan dari isi berkas:
    // mencegah database satu akun dipakai untuk akun lain karena salah salin berkas
    googleUserId: base.googleUserId,
    botType: base.botType,
    settings: { ...base.settings, ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}) },
    stats: { ...base.stats, ...(raw.stats && typeof raw.stats === 'object' ? raw.stats : {}) },
    users: raw.users && typeof raw.users === 'object' && !Array.isArray(raw.users) ? raw.users : {},
    chats: raw.chats && typeof raw.chats === 'object' && !Array.isArray(raw.chats) ? raw.chats : {},
    jadibot: Array.isArray(raw.jadibot) ? raw.jadibot : [],
    engineData,
    createdAt: Number(raw.createdAt) || base.createdAt,
    updatedAt: Number(raw.updatedAt) || base.updatedAt
  };
}

// Ambil database untuk satu (user, tipe bot). Hasil di-cache singkat agar
// pemrosesan beberapa pesan berturut-turut tidak membaca disk terus-menerus.
export function getDatabase(googleUserId, botType = DEFAULT_BOT_TYPE) {
  const safeType = normalizeBotType(botType);
  const key = cacheKey(googleUserId, safeType);
  const nowMs = Date.now();
  const cached = cacheByKey.get(key);
  if (cached && nowMs - cached.loadedAtMs < CACHE_TTL_MS) return cached.db;

  const databasePath = getBotTypeDatabasePath(googleUserId, safeType);
  const stored = readJsonWithRecovery(databasePath, null);
  const db = normalizeStoredDatabase(stored, googleUserId, safeType);

  cacheByKey.set(key, { db, loadedAtMs: nowMs, filePath: databasePath });
  return db;
}

// Simpan database. `updatedAt` selalu diperbarui.
// Mengembalikan promise supaya pemanggil bisa menunggu bila perlu.
export function saveDatabase(googleUserId, botType = DEFAULT_BOT_TYPE, db) {
  const safeType = normalizeBotType(botType);
  const target = db || getDatabase(googleUserId, safeType);
  target.updatedAt = Date.now();

  ensureBotTypeDataDir(googleUserId, safeType);
  const databasePath = getBotTypeDatabasePath(googleUserId, safeType);

  // Segarkan cache supaya pembacaan berikutnya melihat data terbaru
  cacheByKey.set(cacheKey(googleUserId, safeType), {
    db: target,
    loadedAtMs: Date.now(),
    filePath: databasePath
  });

  return writeJsonAtomic(databasePath, target);
}

// Ubah database lewat fungsi, lalu simpan. Bentuk paling aman untuk dipakai engine:
//   await mutateDatabase(uid, 'private_bot', (db) => { db.stats.totalMessagesSent += 1; });
export async function mutateDatabase(googleUserId, botType, mutator) {
  const safeType = normalizeBotType(botType);
  const db = getDatabase(googleUserId, safeType);
  const result = await mutator(db);
  await saveDatabase(googleUserId, safeType, db);
  return result;
}

// Catat satu pesan masuk/keluar beserta data pengirimnya.
export function recordIncomingMessage(googleUserId, botType, { senderJid, pushName }) {
  const safeType = normalizeBotType(botType);
  const db = getDatabase(googleUserId, safeType);
  db.stats.totalMessagesReceived = Number(db.stats.totalMessagesReceived || 0) + 1;

  const cleanSender = String(senderJid || '').trim();
  if (cleanSender) {
    const existing = db.users[cleanSender] || {};
    db.users[cleanSender] = {
      jid: cleanSender,
      name: String(pushName || existing.name || '').trim(),
      firstSeenAt: Number(existing.firstSeenAt) || Date.now(),
      lastSeenAt: Date.now(),
      messageCount: Number(existing.messageCount || 0) + 1
    };
  }

  saveDatabase(googleUserId, safeType, db);
  return db;
}

export function recordOutgoingMessage(googleUserId, botType) {
  const safeType = normalizeBotType(botType);
  const db = getDatabase(googleUserId, safeType);
  db.stats.totalMessagesSent = Number(db.stats.totalMessagesSent || 0) + 1;
  saveDatabase(googleUserId, safeType, db);
  return db;
}

// Kosongkan cache satu key. Dipakai saat sesi dihapus.
export function invalidateDatabaseCache(googleUserId, botType) {
  if (botType === undefined) {
    for (const type of ['xu_bot', 'private_bot']) {
      cacheByKey.delete(cacheKey(googleUserId, type));
    }
    return;
  }
  cacheByKey.delete(cacheKey(googleUserId, botType));
}

export function clearAllDatabaseCache() {
  cacheByKey.clear();
}

// Tunggu semua penyimpanan selesai lalu kosongkan cache.
// Wajib dipakai sebelum shutdown dan sebelum membaca berkas tepat setelah menulis.
export async function flushAllDatabases() {
  await flushPendingWrites();
  cacheByKey.clear();
}
