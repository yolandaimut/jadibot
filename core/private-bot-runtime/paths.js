// Aturan penamaan path untuk data private bot.
//
// Semua path diturunkan dari SATU sumber (SESSIONS_VOLUME_ROOT) supaya data tidak
// tersebar, dan setiap id disanitasi agar tidak bisa keluar folder lewat `..`.
//
// Tata letak:
//   <VOLUME>/lid.json                                   <- LID global, satu untuk semua bot
//   <VOLUME>/private-bots/<uid>/client.js               <- engine milik user (satu berkas)
//   <VOLUME>/private-bots/<uid>/<botType>/database.json <- database per user DAN per tipe bot
//   <VOLUME>/private-bots/<uid>/<botType>/state.json    <- state kecil (counter, timer)
//
// Tidak ada folder plugin untuk private bot: engine user adalah `client.js`
// dengan `switch (command) { case ... }`, bukan kumpulan plugin.
import fs from 'node:fs';
import path from 'node:path';
import { SESSIONS_VOLUME_ROOT } from '../config.js';

export const PRIVATE_BOT_ROOT = path.join(SESSIONS_VOLUME_ROOT, 'private-bots');

// Tipe bot yang sah. Divalidasi ulang di sini (bukan hanya di core/database.js)
// karena path folder dibangun dari nilai ini: nilai asing bisa jadi path traversal.
export const VALID_BOT_TYPES = Object.freeze(['xu_bot', 'private_bot']);
export const DEFAULT_BOT_TYPE = 'xu_bot';

// Hanya huruf, angka, garis bawah, dan strip. Selain itu dibuang.
export function sanitizeSegment(rawValue, { maxLength = 64 } = {}) {
  const cleaned = String(rawValue ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, maxLength);
  return cleaned;
}

export function normalizeBotType(rawBotType) {
  const candidate = String(rawBotType ?? '').trim().toLowerCase();
  return VALID_BOT_TYPES.includes(candidate) ? candidate : DEFAULT_BOT_TYPE;
}

// Sanitasi id user. Mengembalikan string kosong bila tidak ada karakter sah,
// supaya pemanggil bisa menolak operasi alih-alih menulis ke folder bernama aneh.
export function sanitizeUserId(googleUserId) {
  return sanitizeSegment(googleUserId, { maxLength: 42 });
}

// Path folder engine milik user: <VOLUME>/private-bots/<uid>
export function getUserRootDir(googleUserId) {
  const safeId = sanitizeUserId(googleUserId);
  if (!safeId) throw new Error('googleUserId tidak valid untuk path private bot.');
  return path.join(PRIVATE_BOT_ROOT, safeId);
}

// Path folder data untuk satu kombinasi user + tipe bot.
// Dipisah per tipe supaya Xu Bot dan Private Bot tidak saling menimpa database.
export function getBotTypeDataDir(googleUserId, botType) {
  const safeType = normalizeBotType(botType);
  return path.join(getUserRootDir(googleUserId), safeType);
}

export function getBotTypeDatabasePath(googleUserId, botType) {
  return path.join(getBotTypeDataDir(googleUserId, botType), 'database.json');
}

export function getBotTypeStatePath(googleUserId, botType) {
  return path.join(getBotTypeDataDir(googleUserId, botType), 'state.json');
}

// LID bersifat GLOBAL: satu berkas untuk semua akun dan semua tipe bot.
export function getGlobalLidFilePath() {
  return path.join(SESSIONS_VOLUME_ROOT, 'lid.json');
}

// Buat folder bila belum ada. Aman dipanggil berulang.
export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

// Pastikan folder data satu tipe bot siap dipakai.
export function ensureBotTypeDataDir(googleUserId, botType) {
  const dataDir = getBotTypeDataDir(googleUserId, botType);
  ensureDir(dataDir);
  return dataDir;
}

// Ringkas path yang dipakai, untuk ditampilkan di dashboard/terminal.
export function describeBotTypePaths(googleUserId, botType) {
  return {
    botType: normalizeBotType(botType),
    userRootDir: getUserRootDir(googleUserId),
    dataDir: getBotTypeDataDir(googleUserId, botType),
    databasePath: getBotTypeDatabasePath(googleUserId, botType),
    statePath: getBotTypeStatePath(googleUserId, botType),
    globalLidPath: getGlobalLidFilePath()
  };
}
