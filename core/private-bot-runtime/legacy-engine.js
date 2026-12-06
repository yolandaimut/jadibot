// Lapisan kompatibilitas untuk engine private bot GAYA LAMA.
//
// Kode lama (mis. `client.js` berisi `switch (command) { case 'ping': ... }`)
// menerima tiga argumen: (client, m, store) dan bergantung pada `global.db`
// yang berisi users / settings / groups / jadibot — SATU database, bukan per berkas.
//
// Modul ini:
//   1. mendeteksi engine gaya lama di folder user (client.js / main.js),
//   2. mengisi `global.db` dari database private bot (satu sumber),
//   3. memanggil handler lama dengan kontraknya,
//   4. menyimpan kembali `global.db` ke database setelah selesai.
//
// Yang TIDAK dilakukan (dan alasannya):
//   - Tidak menyalakan socket WhatsApp baru. Satu nomor hanya boleh punya satu
//     koneksi; dua socket ke nomor yang sama akan saling memutus (conflict/401).
//     Karena itu jadibot diarahkan ke platform lewat requestJadibot().
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getBotTypeDataDir, getUserRootDir } from './paths.js';
import { getDatabase, saveDatabase } from './store.js';

// Nama berkas engine gaya lama, dicoba berurutan.
export const LEGACY_ENTRY_CANDIDATES = ['client.js', 'main.js'];

// Penanda bahwa berkas adalah engine gaya lama (punya switch/case perintah),
// bukan engine kontrak baru (`export default async function handler({...})`).
function looksLikeLegacyHandler(sourceText) {
  // Engine baru selalu mengambil satu objek destructuring: handler({ client, m, ... })
  const hasObjectContract = /export\s+default\s+async\s+function\s+\w*\s*\(\s*\{/.test(sourceText);
  if (hasObjectContract) return false;
  // Engine lama menerima tiga parameter terpisah
  const hasPositionalContract = /export\s+default\s+async\s+function\s+\w*\s*\(\s*client\s*,\s*m\b/.test(sourceText);
  return hasPositionalContract || /switch\s*\(\s*command\s*\)/.test(sourceText);
}

const legacyModuleCache = new Map();

// Tandai folder engine sebagai ESM bila belum. Idempoten dan tidak pernah melempar:
// kegagalan menulis penanda bukan alasan untuk menghentikan pemrosesan pesan.
function ensureEsmMarker(dirPath) {
  const packageJsonPath = path.join(dirPath, 'package.json');
  try {
    if (fs.existsSync(packageJsonPath)) {
      const existing = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
      if (String(existing.type || '').toLowerCase() === 'module') return;
    }
    fs.writeFileSync(packageJsonPath, `${JSON.stringify({ type: 'module' }, null, 2)}\n`, 'utf-8');
  } catch {
    // biarkan import di bawah yang melaporkan bila memang tidak bisa dimuat
  }
}

// Cari engine gaya lama milik satu user.
export function findLegacyEngine(googleUserId) {
  const engineDir = getUserRootDir(googleUserId);
  for (const fileName of LEGACY_ENTRY_CANDIDATES) {
    const candidatePath = path.join(engineDir, fileName);
    if (!fs.existsSync(candidatePath)) continue;
    try {
      const stat = fs.statSync(candidatePath);
      const sourceText = fs.readFileSync(candidatePath, 'utf-8');
      return {
        filePath: candidatePath,
        fileName,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        isLegacy: looksLikeLegacyHandler(sourceText)
      };
    } catch {
      // lanjut ke kandidat berikutnya
    }
  }
  return null;
}

// `system/serialize.js` membaca `setting.prefix` sebagai SATU string (dipakai
// `m.budy.startsWith(m.prefix)`), sedangkan database private bot menyimpannya
// sebagai daftar prefix (`['.', '/', '!', '#']`). Tanpa normalisasi ini
// `m.isPrefix` selalu false dan `m.command` selalu kosong, sehingga setiap
// `switch (command) { case ... }` di client.js user tidak pernah cocok.
// Prefix pertama dipakai sebagai default; multiprefix tetap didukung serialize
// lewat `prefixConfig.prefixes`.
function normalizeEngineSettings(settings) {
  const raw = settings && typeof settings === 'object' ? settings : {};
  const rawPrefix = Array.isArray(raw.prefix) ? raw.prefix : [raw.prefix];
  const prefixList = rawPrefix.map((item) => String(item ?? '')).filter((item) => item.length > 0);
  const primaryPrefix = prefixList[0] || '.';

  return {
    ...raw,
    // bentuk yang dibaca serialize.js: satu karakter string
    prefix: primaryPrefix,
    // serialize.js memanggil String(prefixes).split(''), jadi ini harus STRING
    // berisi seluruh karakter prefix, bukan array.
    prefixConfig: { ...(raw.prefixConfig || {}), prefixes: prefixList.join('') },
    multiprefix: raw.multiprefix ?? true
  };
}

// Bentuk `global.db` yang diharapkan kode lama.
// Dibuat dari SATU database private bot milik user ini.
function buildLegacyGlobalDb(db, botJid) {
  return {
    users: db.users || {},
    // kode lama mengakses settings per-jid bot: global.db.setting[m.bot]
    setting: { [botJid]: normalizeEngineSettings(db.settings) },
    groups: db.chats || {},
    // jadibot disimpan dalam database yang sama, bukan berkas terpisah
    jadibot: Array.isArray(db.jadibot) ? db.jadibot : [],
    sticker: db.engineData?.sticker || {},
    store: db.engineData?.store || {},
    statistic: db.engineData?.statistic || {}
  };
}

// Tulis kembali isi global.db ke database private bot (satu berkas).
function persistLegacyGlobalDb(db, legacyDb, botJid) {
  db.users = legacyDb.users || db.users;
  db.chats = legacyDb.groups || db.chats;
  db.jadibot = Array.isArray(legacyDb.jadibot) ? legacyDb.jadibot : db.jadibot;
  const scopedSettings = legacyDb.setting?.[botJid];
  if (scopedSettings && typeof scopedSettings === 'object') {
    // Bentuk `prefix` di database adalah DAFTAR; normalizeEngineSettings() yang
    // menyajikannya sebagai string ke engine. Saat menyimpan balik, kembalikan ke
    // bentuk daftar supaya database tidak berubah bentuk setiap kali ada pesan.
    const { prefixConfig, ...restSettings } = scopedSettings;
    const listPrefix = Array.isArray(prefixConfig?.prefixes)
      ? prefixConfig.prefixes
      : String(prefixConfig?.prefixes || scopedSettings.prefix || '.').split('').filter(Boolean);
    db.settings = { ...db.settings, ...restSettings, prefix: listPrefix };
  }
  db.engineData = {
    ...db.engineData,
    sticker: legacyDb.sticker || db.engineData?.sticker || {},
    store: legacyDb.store || db.engineData?.store || {},
    statistic: legacyDb.statistic || db.engineData?.statistic || {}
  };
}

// Muat (dengan cache + hot reload) modul engine gaya lama.
async function loadLegacyModule(engineInfo) {
  const cached = legacyModuleCache.get(engineInfo.filePath);
  if (cached && cached.mtimeMs === engineInfo.mtimeMs && cached.size === engineInfo.size) {
    return cached.handler;
  }

  // Folder engine berada di volume dan tidak selalu punya package.json. Tanpa
  // {"type":"module"} di folder itu, Node menganggap client.js sebagai CommonJS
  // dan `export default` gagal dimuat. Ditulis di sini (bukan hanya saat upload)
  // supaya berkas yang diletakkan manual lewat panel berkas juga tetap jalan.
  ensureEsmMarker(path.dirname(engineInfo.filePath));

  const moduleUrl = `${pathToFileURL(engineInfo.filePath).href}?v=${Math.round(engineInfo.mtimeMs)}`;
  const imported = await import(moduleUrl);
  const handler = imported.default || imported.handlePrivateBotMessage || imported.handler;
  if (typeof handler !== 'function') {
    throw new Error(`${engineInfo.fileName} tidak mengekspor fungsi handler`);
  }

  legacyModuleCache.set(engineInfo.filePath, {
    handler,
    mtimeMs: engineInfo.mtimeMs,
    size: engineInfo.size
  });
  return handler;
}

// Jalankan engine gaya lama untuk satu pesan.
// Mengembalikan { handled, reason, engine } mengikuti kontrak adapter.
export async function runLegacyEngine({
  engineInfo,
  client,
  m,
  googleUserId,
  botType,
  emitLog,
  io,
  botDatabase,
  adapterVersion
}) {
  const db = getDatabase(googleUserId, botType);

  // Jid bot dipakai kode lama sebagai kunci settings; ambil dari client bila ada.
  const botJid = String(client?.user?.jid || client?.user?.id || 'bot@s.whatsapp.net');

  // Simpan global.db sebelumnya supaya tidak merusak proses lain bila ada.
  const previousGlobalDb = global.db;
  const legacyDb = buildLegacyGlobalDb(db, botJid);

  // Objek bantu yang bisa dipakai kode user tanpa mengimpornya.
  // Jadibot TIDAK membuka socket: dicatat ke database yang sama, sesi dijalankan platform.
  legacyDb.runtime = {
    requestJadibot: (options) => requestJadibot(googleUserId, botType, options),
    listJadibot: () => listJadibot(googleUserId, botType),
    googleUserId,
    botType,
    adapterVersion
  };
  // botDatabase platform (read-only) tetap bisa dibaca kode lama bila perlu.
  legacyDb.platform = botDatabase || {};

  global.db = legacyDb;

  try {
    const handler = await loadLegacyModule(engineInfo);
    // Kontrak lama: (client, m, store). `store` di kode lama adalah message store;
    // di sini diberikan objek yang aman (tidak wajib dipakai).
    await handler(client, m, {});
    return { handled: true, reason: 'LEGACY_HANDLED', engine: 'legacy' };
  } catch (runtimeError) {
    emitLog?.(googleUserId, 'ERROR', `[PRIVATE BOT/legacy] ${runtimeError.message}`);
    return { handled: false, reason: 'LEGACY_RUNTIME_ERROR', engine: 'legacy' };
  } finally {
    // Simpan hasil mutasi engine ke database (satu berkas), lalu pulihkan global.db.
    // Field bantu runtime/platform tidak ikut disimpan.
    delete legacyDb.runtime;
    delete legacyDb.platform;
    persistLegacyGlobalDb(db, legacyDb, botJid);
    saveDatabase(googleUserId, botType, db).catch(() => {});
    global.db = previousGlobalDb;
  }
}

// Ajukan permintaan jadibot ke platform. Engine TIDAK membuat socket sendiri.
//
// Mengapa begini: satu nomor WhatsApp hanya boleh punya satu koneksi aktif.
// Kalau engine membuat socket sendiri untuk nomor yang sama, sesi utama akan
// terputus (conflict/401). Jadi jadibot dicatat sebagai permintaan yang
// dieksekusi platform lewat startWhatsAppSession().
export function requestJadibot(googleUserId, botType, { number, botname, session } = {}) {
  const cleanNumber = String(number || '').replace(/\D/g, '');
  if (!cleanNumber) {
    return { isSuccess: false, reason: 'NOMOR_TIDAK_VALID' };
  }

  const db = getDatabase(googleUserId, botType);
  db.jadibot = Array.isArray(db.jadibot) ? db.jadibot : [];

  const existing = db.jadibot.find((item) => item.number === cleanNumber);
  const nowMs = Date.now();

  if (existing) {
    existing.botname = String(botname || existing.botname || '').trim();
    existing.session = String(session || existing.session || '').trim();
    existing.updatedAt = nowMs;
  } else {
    db.jadibot.push({
      number: cleanNumber,
      botname: String(botname || '').trim(),
      session: String(session || cleanNumber).trim(),
      status: 'PENDING',
      createdAt: nowMs,
      updatedAt: nowMs
    });
  }

  saveDatabase(googleUserId, botType, db).catch(() => {});

  // Permintaan diteruskan ke platform (session-manager), bukan dieksekusi di sini.
  return {
    isSuccess: true,
    reason: 'PERMINTAAN_DICATAT',
    number: cleanNumber,
    hint: 'Platform akan memulai sesi lewat startWhatsAppSession(). Engine tidak membuka socket sendiri.'
  };
}

// Daftar jadibot milik user, dibaca dari database yang sama.
export function listJadibot(googleUserId, botType) {
  const db = getDatabase(googleUserId, botType);
  return Array.isArray(db.jadibot) ? db.jadibot : [];
}

export function disposeLegacyCache(googleUserId) {
  const engineDir = getUserRootDir(googleUserId);
  for (const key of [...legacyModuleCache.keys()]) {
    if (key.startsWith(engineDir)) legacyModuleCache.delete(key);
  }
}

// Ekspor untuk pengujian.
export const __internal = { looksLikeLegacyHandler, buildLegacyGlobalDb, persistLegacyGlobalDb };
