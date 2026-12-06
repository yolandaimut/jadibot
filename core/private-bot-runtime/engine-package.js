// Pemasang paket engine private bot.
//
// MASALAH YANG DISELESAIKAN
// Paket engine ada di `<PROYEK>/private bot/` (client.js + main.js + clone.js +
// system/*). Sebelumnya paket itu TIDAK PERNAH dipasang ke folder yang dibaca
// runtime (`<VOLUME>/private-bots/<uid>/`), sehingga:
//   - dashboard menampilkan "client.js belum ada",
//   - bot tidak pernah membalas karena tidak punya engine.
//
// Modul ini menyalin SELURUH paket (bukan hanya client.js) karena client.js
// mengimpor `./system/...` secara relatif — menyalin satu berkas saja akan
// menghasilkan ERR_MODULE_NOT_FOUND saat engine dimuat.
//
// ATURAN KEAMANAN
//   - Tidak pernah menghapus: hanya menambah/menimpa berkas bernama sama.
//   - `overwrite: false` (bawaan) melewati berkas yang sudah ada, sehingga
//     engine yang sudah dimodifikasi user tidak tertimpa tanpa izin.
//   - Berkas `.bak` tidak ikut disalin.
//   - Path dihitung dari path paket + prompt-relative, tidak menerima path dari
//     klien, sehingga tidak bisa dipakai untuk membaca berkas sembarangan.
import fs from 'node:fs';
import path from 'node:path';
import { getUserRootDir } from './paths.js';

// Folder paket engine di dalam proyek. Bisa diarahkan lewat env untuk pengujian.
export const ENGINE_PACKAGE_DIR = process.env.XU_ENGINE_PACKAGE_DIR
  ? path.resolve(process.env.XU_ENGINE_PACKAGE_DIR)
  : path.join(process.cwd(), 'private bot');

// Berkas yang wajib ada di paket sebelum dianggap siap dipasang.
const REQUIRED_PACKAGE_FILES = ['client.js', 'config.json'];

// Subfolder yang ikut dipasang. `system/` wajib: berisi dependensi relatif client.js.
const PACKAGE_SUBDIRS = ['system'];

// Berkas pendukung di akar paket: dibutuhkan oleh `export default` chain engine.
// `config.json` diimpor oleh client.js/clone.js/main.js dan oleh system/events.js,
// system/extra.js, system/redis-auth.js. Tanpa berkas ini engine gagal dimuat.
const PACKAGE_ROOT_FILES = ['config.json', 'main.js', 'clone.js'];
const PACKAGE_ROOT_FILE_PATTERN = /^[a-z0-9][a-z0-9._-]*\.(js|mjs|cjs|json)$/i;

// Batas wajar supaya pemasangan tidak pernah menyalin pohon berkas raksasa
// karena salah konfigurasi XU_ENGINE_PACKAGE_DIR.
const MAX_FILES = 400;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;

// Buang berkas yang tidak berguna untuk runtime dan berkas cadangan editor.
function shouldSkipFile(relativePath) {
  const name = path.basename(relativePath);
  if (name.endsWith('.bak') || name.endsWith('.tmp') || name.endsWith('.log')) return true;
  if (name.startsWith('.')) return true;
  return false;
}

// Kumpulkan seluruh berkas paket beserta ukurannya, tanpa mengikuti symlink.
function collectPackageFiles(packageDir) {
  const collected = [];
  let totalBytes = 0;

  const walk = (currentDir, prefix) => {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (shouldSkipFile(relativePath)) continue;

      if (entry.isSymbolicLink()) continue; // jangan pernah mengikuti symlink
      if (entry.isDirectory()) {
        walk(absolutePath, relativePath);
        continue;
      }
      if (!entry.isFile()) continue;

      let stat;
      try {
        stat = fs.statSync(absolutePath);
      } catch {
        continue;
      }
      if (stat.size > MAX_TOTAL_BYTES) continue;
      totalBytes += stat.size;
      if (collected.length >= MAX_FILES || totalBytes > MAX_TOTAL_BYTES) return;
      collected.push({ absolutePath, relativePath, size: stat.size });
    }
  };

  // Berkas entry di akar paket.
  for (const entryName of REQUIRED_PACKAGE_FILES) {
    const absolutePath = path.join(packageDir, entryName);
    try {
      const stat = fs.statSync(absolutePath);
      if (stat.isFile()) collected.push({ absolutePath, relativePath: entryName, size: stat.size });
    } catch {
      // dilaporkan sebagai missingEntries oleh inspectEnginePackage()
    }
  }

  // Berkas pendukung di akar paket (config.json, main.js, clone.js, ...).
  // Tanpa config.json, engine gagal dimuat karena client.js mengimpornya.
  try {
    for (const entry of fs.readdirSync(packageDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (REQUIRED_PACKAGE_FILES.includes(entry.name)) continue;
      if (!PACKAGE_ROOT_FILE_PATTERN.test(entry.name)) continue;
      if (shouldSkipFile(entry.name)) continue;
      const absolutePath = path.join(packageDir, entry.name);
      try {
        const stat = fs.statSync(absolutePath);
        collected.push({ absolutePath, relativePath: entry.name, size: stat.size });
      } catch {
        // lewati berkas yang tidak bisa dibaca
      }
    }
  } catch {
    // direktori tidak terbaca: dilaporkan lewat inspectEnginePackage
  }

  // Subfolder pendukung (system/).
  for (const subdir of PACKAGE_SUBDIRS) {
    const subPath = path.join(packageDir, subdir);
    if (!fs.existsSync(subPath)) continue;
    walk(subPath, subdir);
  }

  return collected;
}

// Ringkas isi paket untuk ditampilkan di dashboard tanpa membocorkan isi berkas.
export function inspectEnginePackage() {
  const packageDir = ENGINE_PACKAGE_DIR;
  const exists = fs.existsSync(packageDir);
  const missingEntries = [];

  if (!exists) {
    return {
      packageDir,
      exists: false,
      isReady: false,
      fileCount: 0,
      totalBytes: 0,
      missingEntries: [...REQUIRED_PACKAGE_FILES],
      entryFiles: []
    };
  }

  for (const entryName of REQUIRED_PACKAGE_FILES) {
    if (!fs.existsSync(path.join(packageDir, entryName))) missingEntries.push(entryName);
  }

  const files = collectPackageFiles(packageDir);
  const entryFiles = files
    .filter((item) => !item.relativePath.includes('/'))
    .map((item) => item.relativePath);

  return {
    packageDir,
    exists: true,
    isReady: missingEntries.length === 0,
    fileCount: files.length,
    totalBytes: files.reduce((sum, item) => sum + item.size, 0),
    missingEntries,
    entryFiles
  };
}

// Pasang paket ke folder engine milik satu akun.
//   overwrite=false -> hanya menambah berkas yang belum ada (aman, bawaan)
//   overwrite=true  -> timpa berkas bernama sama (diminta eksplisit oleh user)
export function installEnginePackage(googleUserId, { overwrite = false } = {}) {
  const engineDir = getUserRootDir(googleUserId);
  const inspection = inspectEnginePackage();

  if (!inspection.exists) {
    return {
      isSuccess: false,
      reason: 'PAKET_TIDAK_ADA',
      message: `Folder paket engine tidak ditemukan: ${inspection.packageDir}`,
      copied: 0,
      skipped: 0,
      failed: 0,
      engineDir
    };
  }

  if (!inspection.isReady) {
    return {
      isSuccess: false,
      reason: 'PAKET_TIDAK_LENGKAP',
      message: `Paket engine tidak lengkap, berkas hilang: ${inspection.missingEntries.join(', ')}`,
      copied: 0,
      skipped: 0,
      failed: 0,
      engineDir
    };
  }

  const files = collectPackageFiles(inspection.packageDir);
  // Penanda ESM supaya `export default` di client.js diterima Node.
  fs.mkdirSync(engineDir, { recursive: true });
  try {
    const packageJsonPath = path.join(engineDir, 'package.json');
    if (!fs.existsSync(packageJsonPath)) {
      fs.writeFileSync(packageJsonPath, `${JSON.stringify({ type: 'module' }, null, 2)}\n`, 'utf-8');
    }
  } catch {
    // bukan alasan menggagalkan pemasangan; engine bisa tetap dimuat lewat .mjs
  }

  let copied = 0;
  let skipped = 0;
  let failed = 0;
  const failures = [];

  for (const file of files) {
    const targetPath = path.join(engineDir, file.relativePath);
    // Pertahanan terakhir: target tidak boleh keluar dari folder engine.
    if (!targetPath.startsWith(engineDir + path.sep)) {
      failures.push(`${file.relativePath}: path keluar folder engine`);
      failed += 1;
      continue;
    }

    if (!overwrite && fs.existsSync(targetPath)) {
      skipped += 1;
      continue;
    }

    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(file.absolutePath, targetPath);
      copied += 1;
    } catch (copyError) {
      failures.push(`${file.relativePath}: ${copyError.message}`);
      failed += 1;
    }
  }

  return {
    isSuccess: failed === 0,
    reason: failed === 0 ? 'OK' : 'SEBAGIAN_GAGAL',
    message: failed === 0
      ? `${copied} berkas engine dipasang${skipped > 0 ? `, ${skipped} dilewati (sudah ada)` : ''}.`
      : `${copied} berkas dipasang, ${failed} gagal.`,
    copied,
    skipped,
    failed,
    failures: failures.slice(0, 10),
    engineDir,
    overwrite
  };
}

// Hapus hanya berkas engine yang berasal dari paket, tidak menyentuh data user
// (database/ dan state.json ada di subfolder tipe bot, bukan di sini).
export function removeEnginePackage(googleUserId) {
  const engineDir = getUserRootDir(googleUserId);
  const inspection = inspectEnginePackage();
  if (!inspection.exists) {
    return { isSuccess: false, reason: 'PAKET_TIDAK_ADA', removed: 0 };
  }

  const files = collectPackageFiles(inspection.packageDir);
  let removed = 0;
  for (const file of files) {
    const targetPath = path.join(engineDir, file.relativePath);
    if (!targetPath.startsWith(engineDir + path.sep)) continue;
    try {
      fs.rmSync(targetPath, { force: true });
      removed += 1;
    } catch {
      // berkas terkunci: biarkan, laporkan jumlah yang benar-benar terhapus
    }
  }
  return { isSuccess: true, reason: 'OK', removed, engineDir };
}

// ---------------------------------------------------------------------------
// Akses dependensi npm untuk engine yang berada di volume.
//
// Engine ada di `<VOLUME>/private-bots/<uid>/`, sedangkan `node_modules` ada di
// folder proyek. Node mencari dependensi dengan menaiki folder induk, sehingga
// dari volume ia TIDAK akan menemukan `node_modules` proyek dan engine gagal
// dengan "Cannot find package '@whiskeysockets/baileys'".
//
// Solusi: buat symlink `<VOLUME>/private-bots/<uid>/node_modules` -> node_modules
// proyek. Symlink dipilih (bukan salin) supaya tidak menggandakan ratusan MB dan
// supaya pembaruan dependensi langsung terpakai.
// ---------------------------------------------------------------------------

// Folder node_modules proyek, dihitung dari lokasi modul ini (core/..).
const PROJECT_ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const PROJECT_NODE_MODULES = path.join(PROJECT_ROOT_DIR, 'node_modules');

// Apakah ada dependensi nyata (bukan folder kosong)?
function hasRealDependencies(nodeModulesPath) {
  try {
    const entries = fs.readdirSync(nodeModulesPath).filter((name) => !name.startsWith('.'));
    return entries.length > 0;
  } catch {
    return false;
  }
}

// Pastikan engine bisa me-resolve dependensi npm proyek.
// Mengembalikan status yang bisa ditampilkan di dashboard.
export function ensureEngineDependencyLink(googleUserId) {
  const engineDir = getUserRootDir(googleUserId);

  if (!hasRealDependencies(PROJECT_NODE_MODULES)) {
    return {
      isLinked: false,
      reason: 'NODE_MODULES_PROYEK_KOSONG',
      message: `Dependensi proyek belum terpasang di ${PROJECT_NODE_MODULES}. Jalankan npm install.`,
      linkPath: path.join(engineDir, 'node_modules')
    };
  }

  const linkPath = path.join(engineDir, 'node_modules');

  try {
    const existing = fs.lstatSync(linkPath);
    if (existing.isSymbolicLink()) {
      const currentTarget = fs.readlinkSync(linkPath);
      if (path.resolve(engineDir, currentTarget) === PROJECT_NODE_MODULES) {
        return { isLinked: true, reason: 'SUDAH_TERTAUT', linkPath, target: PROJECT_NODE_MODULES };
      }
      // tautan lama menunjuk tempat lain: perbarui
      fs.rmSync(linkPath, { force: true });
    } else if (existing.isDirectory()) {
      // node_modules sungguhan di folder engine: jangan diapa-apakan
      return { isLinked: true, reason: 'NODE_MODULES_LOKAL', linkPath };
    } else {
      fs.rmSync(linkPath, { force: true });
    }
  } catch (statError) {
    if (statError.code !== 'ENOENT') {
      return { isLinked: false, reason: 'GAGAL_BACA_TAUTAN', message: statError.message, linkPath };
    }
  }

  try {
    fs.mkdirSync(engineDir, { recursive: true });
    // Windows membutuhkan 'junction'; Linux/macOS memakai 'dir'.
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(PROJECT_NODE_MODULES, linkPath, linkType);
    return { isLinked: true, reason: 'DIBUAT', linkPath, target: PROJECT_NODE_MODULES };
  } catch (linkError) {
    // Symlink bisa ditolak (mis. filesystem volume tanpa dukungan symlink).
    // Jangan gagal total: laporkan supaya user bisa menyalin manual.
    return {
      isLinked: false,
      reason: 'SYMLINK_GAGAL',
      message: `Tautan node_modules gagal dibuat: ${linkError.message}. Salin folder node_modules proyek ke ${linkPath} secara manual.`,
      linkPath,
      target: PROJECT_NODE_MODULES
    };
  }
}
