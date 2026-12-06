// Registry LID global: SATU sumber kebenaran untuk semua bot dan semua tipe bot.
//
// Masalah pada arsitektur lama:
//   - setiap engine punya `database/lid.json` sendiri, jadi LID yang sudah diketahui
//     bot A tidak dipakai bot B (pesan yang sama bisa dikenali sebagai orang berbeda);
//   - penulisan tidak diantrekan, sehingga dua pemrosesan bersamaan bisa merusak berkas.
//
// Modul ini menyatukannya:
//   - berkas tunggal di <VOLUME>/lid.json (sama dengan yang dipakai system/lid.js Xu Core);
//   - mapping di memori dibagi seluruh proses;
//   - penulisan lewat journal.js (atomic + antrean), dan digabung (debounce) agar
//     tidak menulis disk pada setiap pesan.
import fs from 'node:fs';
import { getGlobalLidFilePath } from './paths.js';
import { enqueueWrite, readJsonWithRecovery, writeJsonAtomicSync } from './journal.js';

const SNET = '@s.whatsapp.net';
const LID = '@lid';

// Debounce tulis: kumpulkan perubahan lalu simpan sekali.
const SAVE_DEBOUNCE_MS = 1500;

const lidMap = new Map(); // lid -> jid (@s.whatsapp.net)
let loadedOnce = false;
let saveTimer = null;
let pendingSavePromise = null;

function ensureLoaded() {
  if (loadedOnce) return;
  loadedOnce = true;

  const filePath = getGlobalLidFilePath();
  const stored = readJsonWithRecovery(filePath, {});
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return;

  for (const [rawLid, rawJid] of Object.entries(stored)) {
    if (!rawLid || typeof rawJid !== 'string') continue;
    const lid = rawLid.includes(LID) ? rawLid : `${rawLid}${LID}`;
    const jid = rawJid.includes(SNET) ? rawJid : `${rawJid.replace(/\D/g, '')}${SNET}`;
    if (jid.length > SNET.length) lidMap.set(lid, jid);
  }
}

// Bentuk ringkas yang disimpan: { "123@lid": "628123" }
function buildCompactPayload() {
  const payload = {};
  for (const [lid, jid] of lidMap.entries()) {
    if (!jid || typeof jid !== 'string') continue;
    const phone = jid.split('@')[0];
    if (phone) payload[lid] = phone;
  }
  return payload;
}

// Simpan segera (dipakai saat shutdown atau saat pemanggil butuh kepastian).
export function flushLidRegistry() {
  ensureLoaded();
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const payload = buildCompactPayload();
  pendingSavePromise = enqueueWrite(getGlobalLidFilePath(), async () => {
    writeJsonAtomicSync(getGlobalLidFilePath(), payload);
  });
  return pendingSavePromise;
}

// Jadwalkan penyimpanan (digabung) setelah ada perubahan.
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushLidRegistry().catch(() => {});
  }, SAVE_DEBOUNCE_MS);
  // Jangan menahan proses tetap hidup hanya untuk menulis LID
  if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

export function isLidJid(jid) {
  return typeof jid === 'string' && jid.endsWith(LID);
}

export function isPnJid(jid) {
  return typeof jid === 'string' && jid.endsWith(SNET);
}

// Ambil nomor telepon (@s.whatsapp.net) dari sebuah LID. Null bila belum diketahui.
export function getJidFromLid(lid) {
  ensureLoaded();
  if (!isLidJid(lid)) return null;
  return lidMap.get(lid) || null;
}

// Kebalikannya: cari LID dari nomor telepon.
export function getLidFromJid(jid) {
  ensureLoaded();
  if (!isPnJid(jid)) return null;
  for (const [lid, mappedJid] of lidMap.entries()) {
    if (mappedJid === jid) return lid;
  }
  return null;
}

// Simpan pemetaan baru. Mengembalikan true bila mapping benar-benar berubah.
export function registerLid(lid, jid) {
  ensureLoaded();
  if (!isLidJid(lid) || !jid || typeof jid !== 'string') return false;

  const normalizedJid = isPnJid(jid) ? jid : `${jid.replace(/\D/g, '')}${SNET}`;
  if (normalizedJid.length <= SNET.length) return false;
  if (lidMap.get(lid) === normalizedJid) return false;

  lidMap.set(lid, normalizedJid);
  scheduleSave();
  return true;
}

// Hapus satu mapping. Mengembalikan true bila ada yang terhapus.
// Dibutuhkan oleh system/lid.js agar operasi hapus tetap lewat satu jalur tulis.
export function unregisterLid(lid) {
  ensureLoaded();
  if (!isLidJid(lid)) return false;
  if (!lidMap.has(lid)) return false;
  lidMap.delete(lid);
  scheduleSave();
  return true;
}

// Ubah jid apa pun menjadi nomor telepon bila LID-nya sudah diketahui.
// Nilai yang tidak dikenali dikembalikan apa adanya supaya pemanggil tidak crash.
export function resolveToPhoneJid(jid) {
  ensureLoaded();
  if (!isLidJid(jid)) return jid;
  return lidMap.get(jid) || jid;
}

// Normalisasi jid: buang akhiran device (mis. "628123:12@s.whatsapp.net" -> "628123@s.whatsapp.net").
// Ini setara dengan jidNormalizedUser milik Baileys, tapi tanpa dependensi ke Baileys
// supaya modul ini bisa diuji dan dipakai tanpa memuat library WhatsApp.
export function normalizeJidLocally(rawJid) {
  const clean = String(rawJid || '').trim();
  if (!clean) return '';
  const atIndex = clean.indexOf('@');
  if (atIndex === -1) return clean;
  const localPart = clean.slice(0, atIndex).split(':')[0];
  const server = clean.slice(atIndex + 1);
  return localPart ? `${localPart}@${server}` : clean;
}

// Normalisasi jid identitas dengan menghormati mapping LID.
export function normalizeIdentityJid(jid) {
  const clean = String(jid || '').trim();
  if (!clean) return '';
  const resolved = resolveToPhoneJid(clean);
  return normalizeJidLocally(resolved);
}

// Ganti sebutan @lid di dalam teks menjadi @nomor.
export function convertLidText(text) {
  ensureLoaded();
  if (!text || typeof text !== 'string') return text;
  const matches = [...text.matchAll(/@([0-9]{5,16})/g)];
  if (matches.length === 0) return text;

  let result = text;
  for (const match of matches) {
    const lid = `${match[1]}${LID}`;
    const jid = lidMap.get(lid);
    if (!jid) continue;
    result = result.replace(new RegExp(`@${match[1]}`, 'g'), `@${jid.split('@')[0]}`);
  }
  return result;
}

// Ambil peserta grup dan daftarkan LID yang ditemukan.
export function registerParticipantsFromMetadata(metadata = {}) {
  ensureLoaded();
  const participants = Array.isArray(metadata?.participants) ? metadata.participants : [];
  let changed = false;
  for (const participant of participants) {
    const rawId = participant?.id || participant?.lid;
    if (!isLidJid(rawId)) continue;
    const phone = participant?.phoneNumber || participant?.pn || participant?.jid;
    if (!phone || isLidJid(phone)) continue;
    if (registerLid(rawId, phone)) changed = true;
  }
  return changed;
}

// Statistik ringkas untuk dashboard/diagnostik.
export function getLidRegistryStats() {
  ensureLoaded();
  return {
    filePath: getGlobalLidFilePath(),
    totalMappings: lidMap.size,
    fileExists: fs.existsSync(getGlobalLidFilePath()),
    hasPendingSave: Boolean(saveTimer)
  };
}

// Bersihkan seluruh state di memori (untuk pengujian).
export function resetLidRegistryForTests() {
  lidMap.clear();
  loadedOnce = false;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  pendingSavePromise = null;
}

// Paksa muat berkas sekarang (dipakai saat boot agar berkas besar tidak dibaca
// di tengah pemrosesan pesan pertama).
export function warmupLidRegistry() {
  ensureLoaded();
  return lidMap.size;
}

// Ekspor untuk pemakaian lanjutan oleh engine user (read-only).
export function snapshotLidMap() {
  ensureLoaded();
  return new Map(lidMap);
}
