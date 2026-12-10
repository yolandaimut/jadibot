// konfigurasi terpusat platform xu core untuk xu bot, private bot, dan dashboard
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pkg from '../package.json' with { type: 'json' };

const currentFilePath = fileURLToPath(import.meta.url);
const coreDirPath = path.dirname(currentFilePath);
const currentYear = new Date().getFullYear().toString();

// menormalkan nomor telepon menjadi format jid whatsapp
function sanitize(id) {
  return String(id || '').replace(/\D/g, '') + '@s.whatsapp.net';
}

export const CURRENT_DIR = path.resolve(coreDirPath, '..');
export const PUBLIC_ROOT_DIR = path.join(CURRENT_DIR, 'public');
export const SYSTEM_ROOT_DIR = path.join(CURRENT_DIR, 'system');

// konfigurasi port server, autentikasi google, admin, dan secret dengan dukungan env fallback
export const SERVER_PORT = Number(process.env.PORT) || 3000;
export const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '404486479013-8tpsuq4920rao7clth8graba1vtoon72.apps.googleusercontent.com';
export const ADMIN_EMAILS = process.env.ADMIN_EMAILS
  ? process.env.ADMIN_EMAILS.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
  : ['suryadev2105@gmail.com'];
export const ADMIN_GOOGLE_IDS = process.env.ADMIN_GOOGLE_IDS
  ? process.env.ADMIN_GOOGLE_IDS.split(',').map((id) => id.trim()).filter(Boolean)
  : ['113793372874509761088'];
export const ADMIN_WA_NUMBER = process.env.ADMIN_WA_NUMBER || '62895415497664';
export const DEFAULT_TRIAL_DAYS = Number(process.env.DEFAULT_TRIAL_DAYS) || 30;
export const QRIS_WEBHOOK_SECRET = process.env.QRIS_WEBHOOK_SECRET || '';
export const FORCE_VAULT_RESTORE = process.env.FORCE_VAULT_RESTORE === 'true';

// pengaturan enkripsi vault sesi dan retensi pembersihan sesi tidak aktif
export const VAULT_SESSIONS_ENCRYPTION_KEY = process.env.VAULT_SESSIONS_ENCRYPTION_KEY || 'xu_core_vault_aes256_surya_2026_keep_secret_private';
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
export const AUTO_CONNECT_TIMEOUT_MS = 45000;
export const AUTO_CONNECT_MAX_RETRIES = 5;

// memindai mount volume linux aktif dari /proc/mounts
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
    // abaikan jika berjalan di luar lingkungan linux
  }
  return mounted;
}

// memeriksa apakah direktori sudah berisi database atau folder sesi aktif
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

// menentukan direktori persistent volume dengan memprioritaskan data yang sudah ada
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

  for (const candidatePath of candidateSet) {
    if (hasExistingXuCoreData(candidatePath)) {
      try {
        fs.accessSync(candidatePath, fs.constants.W_OK);
        return candidatePath;
      } catch {
        // lanjut jika izin tulis ditolak
      }
    }
  }

  const mountPriority = [railwayMount, ...discoveredMounts].filter(Boolean);
  for (const mountPath of mountPriority) {
    try {
      fs.mkdirSync(mountPath, { recursive: true });
      fs.accessSync(mountPath, fs.constants.W_OK);
      return mountPath;
    } catch {
      // lanjut ke kandidat berikutnya
    }
  }

  const fallbacks = ['/app/mnt/volume/sessions', '/data/sessions', path.join(CURRENT_DIR, 'data', 'sessions')];
  for (const fallbackPath of fallbacks) {
    try {
      fs.mkdirSync(fallbackPath, { recursive: true });
      fs.accessSync(fallbackPath, fs.constants.W_OK);
      return fallbackPath;
    } catch {
      // lanjut ke fallback berikutnya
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
export const QRIS_STORAGE_DIR = path.join(SESSIONS_VOLUME_ROOT, 'qris');

// konfigurasi kunci vapid web push dengan prioritas environment variable bila tersedia
export const WEB_PUSH_VAPID = {
  subject: process.env.WEB_PUSH_SUBJECT || 'mailto:suryadev2105@gmail.com',
  publicKey: process.env.WEB_PUSH_PUBLIC_KEY || 'BFohXfAeSKzcAZUZDuPDLztTOuZFZZ7vxTVEoSaOXM77PT2dWFYr9LnsjTUi8YjXM5-IJftvfpw_dYeng_Zl0Dc',
  privateKey: process.env.WEB_PUSH_PRIVATE_KEY || 'Tf3H5n1mhn-ur7KQM4QvYe9Ifc77VwS8U9lvGemTICg'
};

// konfigurasi statis global lintas xu bot, private bot, dan dashboard
export const CONFIG = {
  platformName: 'XU CORE',
  owner: sanitize('6285702691440'),
  ownername: 'SuryaDev',
  botName: 'Xu Core',
  botname: 'Surya-AI',
  version: pkg.version,
  copyright: `Copyright © ${currentYear} Xu Core`,
  header: `© xu-core v${pkg.version}`,
  footer: 'ꜱɪᴍᴘʟᴇ ᴡʜᴀᴛꜱᴀᴘᴘ ʙᴏᴛ ᴍᴀᴅᴇ ʙʏ ꜱᴜʀʏᴀ',

  // daftar developer utama lintas seluruh bot
  devs: [
    '62895415497664',
    '6285700408187',
    '6289504842184',
    '6285602467071',
    '6285702691440',
    '6285126904781'
  ].map(sanitize),

  // endpoint api pihak ketiga untuk fitur converter dan media
  api: {
    quickchat: 'https://qc.botcahx.eu.org/generate',
    brat: 'https://rainsz-stext.hf.space/?text='
  },

  // nilai default statis untuk inisialisasi mode private bot di database.json
  privateDefaults: {
    prefix: '#',
    storename: 'XU STORE',
    pairingCode: 'SURYADEV',
    self: false,
    online: true,
    antidelete: false,
    anticall: false,
    autoreadsw: false,
    autoreact: false,
    antivirtex: false
  },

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
    trash: TRASH_ROOT_DIR,
    qris: QRIS_STORAGE_DIR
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
    wait: '✦ bentar ya, lagi diproses...',
    ok: '✓ udah beres.',
    url: '✗ url tidak valid.',
    limit: '✗ limit harianmu habis (reset jam 12 malam). ketik .buylimit atau .buyprem biar puas tanpa batas.',
    premium: '✗ ini khusus member premium. ketik .buyprem yuk!',
    jadibot: '✗ maaf, ini khusus buat yang jadi bot aja.',
    owner: '✗ fitur ini khusus untuk owner bot.',
    devs: '✗ maaf, ini khusus developer bot.',
    group: '✗ ini cuma bisa dipakai di grup.',
    private: '✗ ini khusus di chat pribadi (dm).',
    admin: '✗ ini khusus admin grup.',
    botAdmin: '✗ jadikan bot sebagai admin grup terlebih dahulu.',
    game: '✗ main game di dm khusus premium, ketik .buyprem dulu.',
    error: {
      url: '✗ url tidak valid.',
      api: '✗ maaf, server api sedang error.'
    },
    block: {
      owner: '✗ fitur ini sedang dimatikan owner.',
      system: '✗ fitur ini sedang diblokir sistem karena error.'
    },
    query: '✗ masukkan teks yang ingin dicari.',
    search: '✦ sedang dicari, tunggu sebentar...',
    empty: '✗ data sedang kosong.',
    wrong: (error) => `✗ terjadi kesalahan: ${error}`,
    antispam: '✗ jangan spam, tunggu @cooldown detik. peringatan ke-@warning dari @maxwarning.',
    antispam2: '✗ maaf @sender, kamu diblokir otomatis karena spam.',
    verify: '✗ nomormu belum verifikasi, kirim @command dulu.',
    notverified: '✗ nomormu belum terdaftar, ketik @command untuk daftar.',
    restrict: '✗ kata terlarang terdeteksi. cooldown @menit menit.',
    banned2: '✗ akunmu sedang dibanned sampai: *@expire*.',
    cooldown: '✗ sedang cooldown, tunggu @detik detik lagi.'
  }
};

// memastikan seluruh direktori persisten dan struktur global.db siap saat boot
export function initPersistentDirectories() {
  fs.mkdirSync(SESSIONS_VOLUME_ROOT, { recursive: true });
  fs.mkdirSync(SESSIONS_ROOT_FOLDER_PATH, { recursive: true });
  fs.mkdirSync(PLUGINS_ROOT_DIR, { recursive: true });
  fs.mkdirSync(TRASH_ROOT_DIR, { recursive: true });
  fs.mkdirSync(QRIS_STORAGE_DIR, { recursive: true });

  global.db = global.db || {};
  global.db.users = global.db.users || {};
  global.db.groups = global.db.groups || {};
  global.db.setting = global.db.setting || {};
  global.db.metadata = global.db.metadata || {};
  global.db.statistic = global.db.statistic || {};
}

export default CONFIG;