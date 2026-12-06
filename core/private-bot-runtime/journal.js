// Penulisan berkas JSON yang aman.
//
// Kenapa tidak `fs.writeFileSync` langsung:
//   - Proses bisa mati di tengah tulis -> berkas jadi JSON rusak dan data user hilang.
//   - Dua penulisan bersamaan ke berkas yang sama -> hasil saling menimpa sebagian.
//
// Solusi:
//   1. Tulis ke berkas sementara di folder yang sama, lalu `rename` (atomic di POSIX).
//      Kalau proses mati, berkas lama tetap utuh.
//   2. Antrean per-path: penulisan ke path yang sama dijalankan berurutan, bukan bersamaan.
//   3. Salinan cadangan `.bak` sekali per proses sebelum penulisan pertama, agar isi lama
//      masih bisa diambil bila ada bug di kemudian hari.
import fs from 'node:fs';
import { ensureParentDir, writeFileAtomicSync } from '../file-utils.js';

const writeChains = new Map();
const backedUpPaths = new Set();

// Antrekan pekerjaan tulis untuk satu path. Mengembalikan promise hasil pekerjaan itu.
export function enqueueWrite(filePath, task) {
  const previous = writeChains.get(filePath) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(task);
  writeChains.set(filePath, next.catch(() => {}));
  return next;
}

// Tulis JSON secara atomic. Implementasi atomic-nya ada di core/file-utils.js
// (dipakai bersama modul lain), di sini hanya ditambah backup sekali-per-proses.
export function writeJsonAtomicSync(filePath, data) {
  const serialized = JSON.stringify(data, null, 2);
  ensureParentDir(filePath);

  if (!backedUpPaths.has(filePath) && fs.existsSync(filePath)) {
    try {
      const existing = fs.readFileSync(filePath, 'utf-8');
      if (existing.trim()) fs.writeFileSync(`${filePath}.bak`, existing, 'utf-8');
    } catch {
      // backup gagal bukan alasan menggagalkan penyimpanan utama
    }
    backedUpPaths.add(filePath);
  }

  writeFileAtomicSync(filePath, serialized, 'utf-8');
}

// Versi async: tetap atomic, tapi menunggu antrean path yang sama.
export function writeJsonAtomic(filePath, data) {
  return enqueueWrite(filePath, () => writeJsonAtomicSync(filePath, data));
}

// Baca JSON dengan pemulihan berlapis:
//   berkas utama -> berkas .bak -> nilai default
// Berkas utama yang rusak TIDAK dihapus; ia dipindahkan ke `.corrupt-<waktu>`
// supaya masih bisa diperiksa manual dan tidak hilang.
export function readJsonWithRecovery(filePath, defaultValue) {
  const attempt = (candidatePath) => {
    if (!fs.existsSync(candidatePath)) return undefined;
    const raw = fs.readFileSync(candidatePath, 'utf-8');
    if (!raw.trim()) return undefined;
    return JSON.parse(raw);
  };

  try {
    const value = attempt(filePath);
    if (value !== undefined) return value;
  } catch (mainError) {
    try {
      const quarantinePath = `${filePath}.corrupt-${Date.now()}`;
      fs.renameSync(filePath, quarantinePath);
      console.error(`[RUNTIME DB] Berkas rusak dipindahkan ke ${quarantinePath}: ${mainError.message}`);
    } catch {
      // gagal memindahkan: lanjut ke backup
    }
  }

  try {
    const backupValue = attempt(`${filePath}.bak`);
    if (backupValue !== undefined) {
      console.error(`[RUNTIME DB] Memulihkan dari backup: ${filePath}.bak`);
      return backupValue;
    }
  } catch {
    // backup juga rusak
  }

  return typeof defaultValue === 'function' ? defaultValue() : defaultValue;
}

// Cek apakah masih ada pekerjaan tulis yang belum selesai untuk path ini.
export function hasPendingWrite(filePath) {
  return writeChains.has(filePath);
}

// Tunggu SEMUA penulisan yang sedang berjalan selesai.
// Dipakai saat shutdown agar tidak ada data yang hilang, dan oleh pengujian
// yang perlu membaca berkas tepat setelah menulis.
export async function flushPendingWrites() {
  // Rantai bisa bertambah saat ditunggu, jadi ulangi sampai tenang.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const pending = [...writeChains.values()];
    if (pending.length === 0) return;
    await Promise.allSettled(pending);
    const stillPending = [...writeChains.values()].filter((p) => p !== undefined);
    if (stillPending.length === 0) return;
    // beri kesempatan microtask berikutnya berjalan
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
