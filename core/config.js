// Konfigurasi platform xu core dan path volume persisten
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pkg from '../package.json' with { type: 'json' };

const currentFilePath = fileURLToPath(import.meta.url);
const coreDirPath = path.dirname(currentFilePath);
const currentYear = new Date().getFullYear().toString();

function sanitize(id) {
  return String(id || '').replace(/\D/g, '') + '@s.whatsapp.net';
}

export const CURRENT_DIR = path.resolve(coreDirPath, '..');
export const PUBLIC_ROOT_DIR = path.join(CURRENT_DIR, 'public');
export const SYSTEM_ROOT_DIR = path.join(CURRENT_DIR, 'system');

// Port runtime dari platform hosting (bukan kredensial) dengan fallback 3000 untuk VPS
export const SERVER_PORT = Number(process.env.PORT) || 3000;
export const GOOGLE_CLIENT_ID = '404486479013-8tpsuq4920rao7clth8graba1vtoon72.apps.googleusercontent.com';
export const ADMIN_EMAILS = ['suryadev2105@gmail.com'];
export const ADMIN_GOOGLE_IDS = ['113793372874509761088'];
export const ADMIN_WA_NUMBER = '62895415497664';
export const DEFAULT_TRIAL_DAYS = 30;
export const QRIS_WEBHOOK_SECRET = '';
export const FORCE_VAULT_RESTORE = false;

// Pengaturan backup sesi terenkripsi 3 jam dan pembersihan sesi sampah
export const VAULT_SESSIONS_ENCRYPTION_KEY = 'xu_core_vault_aes256_surya_2026_keep_secret_private';
export const VAULT_SESSIONS_BACKUP_INTERVAL_MS = 3 * 60 * 60 * 1000;
export const SESSION_UNREGISTERED_TTL_MS = 30 * 60 * 1000;
export const SESSION_SUPERSEDED_TTL_MS = 15 * 60 * 1000;
export const SESSION_DORMANT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export const AI_PROVIDER_CONFIG = {
  apiUrl: '',
  apiKey: '',
  model: 'gpt-4o-mini'
};

export const SESSION_COOKIE_NAME = 'jadibot_session';
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
// batas waktu handshake dan jumlah maksimal percobaan reconnect sebelum sesi dihapus
export const AUTO_CONNECT_TIMEOUT_MS = 45000;
export const AUTO_CONNECT_MAX_RETRIES = 5;

// Pindai mount volume Linux aktif dari /proc/mounts tanpa menimpa folder baru
function detectLinuxMountedVolumes() {
  const mounted = [];
  try {
    const rawMounts = fs.readFileSync('/proc/mounts', 'utf-8');
    const ignoredPrefixes = [
      '/proc', '/sys', '/dev', '/etc', '/run', '/tmp',
      '/var', '/usr', '/lib', '/bin', '/sbin', '/boot'
    ];
    for (const line of rawMounts.split('\n')) {
      const parts = line.trim().split(/\s+/);
      const mountPoint = parts[1];
      if (!mountPoint || mountPoint === '/') continue;
      if (ignoredPrefixes.some((p) => mountPoint === p || mountPoint.startsWith(`${p}/`))) continue;
      mounted.push(mountPoint);
    }
  } catch {
    // Abaikan jika bukan lingkungan Linux
  }
  return mounted;
}

// Periksa apakah direktori sudah berisi database.json atau sesi WhatsApp asli
function hasExistingXuCoreData(dirPath) {
  try {
    if (!fs.existsSync(dirPath)) return false;
    if (fs.existsSync(path.join(dirPath, 'database.json'))) return true;
    const sessDir = path.join(dirPath, 'sessions');
    if (fs.existsSync(sessDir) && fs.readdirSync(sessDir).length > 0) return true;
    return false;
  } catch {
    return false;
  }
}

// Deteksi direktori persistent volume dengan memprioritaskan mount resmi dan data yang sudah ada
function resolvePersistentVolumeRoot() {
  const railwayMount = String(process.env.RAILWAY_VOLUME_MOUNT_PATH || '').trim();
  const discoveredMounts = detectLinuxMountedVolumes();

  const candidateSet = new Set();
  if (railwayMount) {
    candidateSet.add(railwayMount);
    candidateSet.add(path.join(railwayMount, 'sessions'));
  }
  for (const mnt of discoveredMounts) {
    candidateSet.add(mnt);
    candidateSet.add(path.join(mnt, 'sessions'));
  }
  candidateSet.add('/app/mnt/volume/sessions');
  candidateSet.add('/data/sessions');
  candidateSet.add('/data');

  const candidates = Array.from(candidateSet);

  // Tahap 1: prioritaskan direktori yang sudah berisi database.json atau folder sessions
  for (const candidatePath of candidates) {
    if (hasExistingXuCoreData(candidatePath)) {
      try {
        fs.accessSync(candidatePath, fs.constants.W_OK);
        return candidatePath;
      } catch {
        // Lanjut jika izin tulis ditolak
      }
    }
  }

  // Tahap 2: gunakan mount volume resmi Railway atau Linux meskipun baru pertama kali kosong
  const mountPriority = [railwayMount, ...discoveredMounts].filter(Boolean);
  for (const mountPath of mountPriority) {
    try {
      fs.mkdirSync(mountPath, { recursive: true });
      fs.accessSync(mountPath, fs.constants.W_OK);
      return mountPath;
    } catch {
      // Lanjut ke kandidat berikutnya
    }
  }

  // Tahap 3: fallback volume standar atau direktori lokal proyek
  const fallbacks = ['/app/mnt/volume/sessions', '/data/sessions', path.join(CURRENT_DIR, 'data', 'sessions')];
  for (const fallbackPath of fallbacks) {
    try {
      fs.mkdirSync(fallbackPath, { recursive: true });
      fs.accessSync(fallbackPath, fs.constants.W_OK);
      return fallbackPath;
    } catch {
      // Lanjut jika izin tulis ditolak
    }
  }

  return path.join(CURRENT_DIR, 'data', 'sessions');
}

export const SESSIONS_VOLUME_ROOT = resolvePersistentVolumeRoot();
export const MAIN_DATABASE_FILE_PATH = path.join(SESSIONS_VOLUME_ROOT, 'database.json');
export const SESSIONS_ROOT_FOLDER_PATH = path.join(SESSIONS_VOLUME_ROOT, 'sessions');
export const PLUGINS_ROOT_DIR = path.join(SESSIONS_VOLUME_ROOT, 'plugins');
export const DISABLED_PLUGINS_FILE_PATH = path.join(SESSIONS_VOLUME_ROOT, 'disabled-plugins.json');
export const CONTACTS_FILE_PATH = path.join(SESSIONS_VOLUME_ROOT, 'contacts.json');
export const SESSION_SECRET_PATH = path.join(SESSIONS_VOLUME_ROOT, '.session_secret');
export const TRASH_ROOT_DIR = path.join(SESSIONS_VOLUME_ROOT, 'sampah');

// Konfigurasi global level platform
export const CONFIG = {
  platformName: 'XU CORE',
  version: pkg.version,
  copyright: `Copyright © ${currentYear} Xu Core`,
  header: `© xu-core v${pkg.version}`,
  footer: 'ꜱɪᴍᴘʟᴇ ᴡʜᴀᴛꜱᴀᴘᴘ ʙᴏᴛ ᴍᴀᴅᴇ ʙʏ ꜱᴜʀʏᴀ',

  // Daftar developer platform lintas semua bot
  devs: [
    '62895415497664',
    '6285700408187',
    '6289504842184',
    '6285602467071',
    '6285702691440',
    '6285126904781'
  ].map(sanitize),

  blocks: ['91', '92', '212'],
  prefixes: /^[°•π÷×¶∆£¢€¥®™+✓_=|/~!?@#%^&.,©^]/i,
  useRedis: false,

  cooldown: {
    antispam: 10,
    command: 5000
  },

  spam: {
    limit: 3,
    cooldown: 10,
    warning: 3,
    action: 'BOTH'
  },

  path: {
    system: SYSTEM_ROOT_DIR,
    logs: path.join(SESSIONS_VOLUME_ROOT, 'logs'),
    trash: TRASH_ROOT_DIR
  },

  emoticon: [
    '🙂‍↔', '💫', '✨', '💥', '🌹', '🤍',
    '😹', '🥰', '🤗', '😊', '🥳', '😍',
    '💌', '💐', '🦋', '🖤', '💗', '😻',
    '🫶🏻', '👏🏻', '💋', '🫰🏻', '😎', '🙂‍↕',
    '🤩', '😀', '😇', '🌚', '💖', '🌝',
    '🥀', '🗿', '🔥', '❤️', '👀', '😌',
    '🌟', '🥳', '🤡'
  ],

  mess: {
    wait: '✦ bentar ya sayang, lagi diproses...',
    ok: '✓ udah beres ya sayang.',
    limit: '✗ limit harianmu habis sayang (reset jam 12 malam). ketik .buylimit atau .buyprem biar puas tanpa batas.',
    premium: '✗ ini khusus member premium sayang. ketik .buyprem yuk!',
    jadibot: '✗ maaf sayang, ini khusus buat yang jadi bot aja ya.',
    owner: '✗ ih, ini cuma buat owner sayang, jangan nakal ya.',
    devs: '✗ maaf sayang, ini khusus developer bot aja.',
    group: '✗ ini cuma bisa dipakai di grup ya sayang.',
    private: '✗ ini khusus di chat pribadi (dm) aku ya sayang.',
    admin: '✗ ini khusus admin grup aja sayang.',
    botAdmin: '✗ aku jadiin admin dulu dong sayang biar bisa kerja.',
    game: '✗ main game di dm khusus premium sayang, ketik .buyprem dulu yuk.',
    error: {
      url: '✗ duh, url-nya nggak valid sayang.',
      api: '✗ maaf sayang, server aku lagi error nih.'
    },
    block: {
      owner: '✗ fitur ini lagi dimatiin owner sayang.',
      system: '✗ fitur ini lagi diblokir sistem karena error sayang.'
    },
    query: '✗ masukin teks yang mau dicari ya sayang.',
    search: '✦ lagi dicariin nih sayang, tunggu ya...',
    empty: '✗ duh sayang, datanya lagi kosong nih.',
    wrong: (error) => `✗ ada masalah nih sayang: ${error}`,
    antispam: '✗ jangan spam sayang, tunggu @cooldown detik ya. ini peringatan ke-@warning dari @maxwarning.',
    antispam2: '✗ maaf @sender, kamu aku blokir otomatis karena spam. chat owner buat buka blokirnya ya.',
    verify: '✗ nomormu belum verifikasi sayang, kirim @command dulu ya.',
    notverified: '✗ nomormu belum terdaftar sayang, ketik @command buat daftar ya.',
    restrict: '✗ hmm, kamu pakai kata terlarang sayang. dihukum nggak bisa pakai bot @menit menit ya.',
    banned2: '✗ yah sayang, akunmu lagi dibanned. sabar ya sampai: *@expire*.',
    cooldown: '✗ lagi cooldown sayang, tunggu @detik detik lagi ya.'
  }
};

// Pastikan seluruh direktori persisten dan struktur global.db siap saat boot
export function initPersistentDirectories() {
  fs.mkdirSync(SESSIONS_VOLUME_ROOT, { recursive: true });
  fs.mkdirSync(SESSIONS_ROOT_FOLDER_PATH, { recursive: true });
  fs.mkdirSync(PLUGINS_ROOT_DIR, { recursive: true });
  fs.mkdirSync(TRASH_ROOT_DIR, { recursive: true });

  global.db = global.db || {};
  global.db.users = global.db.users || {};
  global.db.groups = global.db.groups || {};
  global.db.setting = global.db.setting || {};
  global.db.metadata = global.db.metadata || {};
  global.db.statistic = global.db.statistic || {};
}

export default CONFIG;