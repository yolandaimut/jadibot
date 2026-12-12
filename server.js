// Entry point utama xu core platform
import express from 'express';
import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  PLUGINS_ROOT_DIR,
  SERVER_PORT,
  SESSIONS_VOLUME_ROOT,
  SYSTEM_ROOT_DIR,
  initPersistentDirectories
} from './core/config.js';
import { reloadPersistentSessionSecret } from './core/auth.js';
import { flushMasterDatabaseToDiskSync } from './core/database.js';
import { initializeDefaultPlugin, watchPluginsDirectory } from './core/plugin-manager.js';
import { registerHttpRoutes, registerSocketHandlers } from './core/socket-routes.js';
import { startAutoBackupWorker } from './core/auto-backup.js';
import { flushGlobalGatewayStatsSync } from './core/gateway-stats.js';
// --- impor pemulihan sesi dan penyedia daftar sesi aktif untuk whitelist vault ---
import { getActiveSessionNamesSet, restoreExistingSessionsOnBoot } from './core/session-manager.js';
import {
  flushPendingVaultSyncOnShutdown,
  registerActiveSessionsProvider,
  restoreVaultFromSupabaseOnBoot,
  scheduleVaultExtrasSync,
  startPeriodicSessionsVaultWorker
} from './core/supabase-vault.js';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// perbesar batas body json dan simpan rawBody untuk verifikasi hmac webhook tako
app.use(express.json({
  limit: '20mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  }
}));

app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Daftar rute halaman html dan pola user-agent klien otomatis
const PROTECTED_HTML_PATHS = new Set([
  '/',
  '/login',
  '/dashboard',
  '/chat',
  '/admin',
  '/sewabot',
  '/dokumentasi',
  '/tutorial',
  '/terms-of-service',
  '/privacy-policy'
]);

const AUTOMATED_CLIENT_UA_REGEX = /(axios|curl|wget|node-fetch|undici|got\/|python|requests|httpx|aiohttp|postman|insomnia|httpie|scrapy|okhttp|go-http-client|java\/|libwww|headless|puppeteer|playwright|phantomjs)/i;

// middleware anti-scraping yang mengizinkan iframe same-origin khusus rute /chat
function htmlAntiScrapingGuard(req, res, next) {
  const reqPath = String(req.path || '').toLowerCase();
  const isDirectHtmlFile = reqPath.endsWith('.html') || reqPath.endsWith('.htm');
  const isHtmlPageRoute = PROTECTED_HTML_PATHS.has(reqPath) || isDirectHtmlFile;

  if (!isHtmlPageRoute) return next();

  // blokir akses langsung ke file .html agar tidak bisa bypass middleware rute
  if (isDirectHtmlFile) {
    return res.status(403).type('text/plain').send('403 Forbidden');
  }

  const userAgent = String(req.headers['user-agent'] || '').trim();
  const acceptHeader = String(req.headers['accept'] || '').toLowerCase();
  const acceptLang = String(req.headers['accept-language'] || '').trim();
  const secFetchMode = String(req.headers['sec-fetch-mode'] || '').toLowerCase();
  const secFetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const requestedWith = String(req.headers['x-requested-with'] || '').trim();

  const isAutomatedUa = !userAgent || AUTOMATED_CLIENT_UA_REGEX.test(userAgent) || !userAgent.includes('Mozilla/');
  const isMissingHtmlAccept = !acceptHeader.includes('text/html');
  const isSameOriginChatIframe =
    reqPath === '/chat' &&
    secFetchMode === 'navigate' &&
    secFetchDest === 'iframe' &&
    secFetchSite === 'same-origin';
  const isInvalidFetchHeaders =
    !isSameOriginChatIframe && (secFetchMode !== 'navigate' || secFetchDest !== 'document');
  const isAjaxRequest = Boolean(requestedWith);

  if (isAutomatedUa || isMissingHtmlAccept || !acceptLang || isInvalidFetchHeaders || isAjaxRequest) {
    return res.status(403).type('text/plain').send('403 Forbidden: Browser navigation required.');
  }

  // cegah browser menyimpan cache halaman html setelah logout
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  return next();
}

app.use(htmlAntiScrapingGuard);

const httpServer = createServer(app);
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  transports: ['websocket', 'polling'],
  allowEIO3: true
});

// memuat seluruh modul sistem xu core secara singleton tanpa cache-buster agar state terbagi utuh
async function loadSystemCoreModules() {
  const loadedModules = {
    mapping: null,
    serialize: null,
    functions: {},
    extra: null,
    utils: {},
    store: null,
    socket: null,
    multidb: null,
    metadata: null,
    lid: null,
    database: null,
    detects: null,
    groups: null,
    antidelete: null,
    scheduler: null,
    events: null
  };

  const moduleSpecs = [
    { key: 'mapping', file: 'mapping.js' },
    { key: 'serialize', file: 'serialize.js' },
    { key: 'functions', file: 'functions.js' },
    { key: 'extra', file: 'extra.js' },
    { key: 'utils', file: 'utils.js' },
    { key: 'store', file: 'store.js' },
    { key: 'socket', file: 'socket.js' },
    { key: 'multidb', file: 'multidb.js' },
    { key: 'metadata', file: 'metadata.js' },
    { key: 'lid', file: 'lid.js' },
    { key: 'database', file: 'database.js' },
    { key: 'detects', file: 'detects.js' },
    { key: 'groups', file: 'groups.js' },
    { key: 'antidelete', file: 'antidelete.js' },
    { key: 'scheduler', file: 'scheduler.js' },
    { key: 'events', file: 'events.js' }
  ];

  for (const spec of moduleSpecs) {
    const targetPath = path.join(SYSTEM_ROOT_DIR, spec.file);
    if (!fs.existsSync(targetPath)) continue;

    try {
      const imported = await import(pathToFileURL(targetPath).href);
      const exported = imported.default || imported;
      const shouldInstantiate = (spec.key === 'extra' || spec.key === 'groups') && typeof exported === 'function';
      loadedModules[spec.key] = shouldInstantiate ? new exported() : exported;
    } catch (loadError) {
      console.error(`[SYSTEM WARN] Gagal memuat system/${spec.file}: ${loadError.message}`);
    }
  }

  if (loadedModules.extra && typeof loadedModules.extra.registerPrototype === 'function') {
    loadedModules.extra.registerPrototype();
  }

  return loadedModules;
}

// menjalankan bootstrap xu core beserta auto-restore vault, lifecycle events, scheduler, dan graceful shutdown
async function bootstrap() {
  initPersistentDirectories();
  await restoreVaultFromSupabaseOnBoot();
  reloadPersistentSessionSecret();

  const coreModules = await loadSystemCoreModules();

  if (coreModules.multidb && typeof coreModules.multidb.initDatabase === 'function') {
    await coreModules.multidb.initDatabase();

    if (typeof coreModules.multidb.save === 'function') {
      const originalMultidbSave = coreModules.multidb.save.bind(coreModules.multidb);
      coreModules.multidb.save = (...saveArgs) => {
        const result = originalMultidbSave(...saveArgs);
        scheduleVaultExtrasSync();
        return result;
      };
    }

    setInterval(() => coreModules.multidb.save(), 60000).unref();
  }

  if (typeof coreModules.events === 'function') {
    await coreModules.events().catch((err) => {
      console.error('[SYSTEM WARN] Gagal memulai system/events.js:', err.message);
    });
  }

  initializeDefaultPlugin();
  watchPluginsDirectory(io);
  registerHttpRoutes(app);
  registerSocketHandlers(io, coreModules);
  registerActiveSessionsProvider(getActiveSessionNamesSet);

  httpServer.listen(SERVER_PORT, '0.0.0.0', () => {
    console.log(`[XU CORE] Aktif di port ${SERVER_PORT} | Volume: ${SESSIONS_VOLUME_ROOT} | Plugins: ${PLUGINS_ROOT_DIR}`);
    restoreExistingSessionsOnBoot(io, coreModules);
    startPeriodicSessionsVaultWorker(getActiveSessionNamesSet);
    startAutoBackupWorker();

    if (typeof coreModules.scheduler === 'function') {
      coreModules.scheduler().catch((err) => {
        console.error('[SYSTEM WARN] Gagal memulai system/scheduler.js:', err.message);
      });
    }
  });

  let isShuttingDown = false;
  const handleGracefulShutdown = async (signalName) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[XU CORE] Menerima ${signalName}, menyinkronkan data terakhir ke disk dan Supabase Vault...`);
    try {
      flushMasterDatabaseToDiskSync();
      flushGlobalGatewayStatsSync();
    } catch (flushErr) {
      console.error('[SHUTDOWN FLUSH WARN]', flushErr.message);
    }
    if (coreModules.multidb && typeof coreModules.multidb.save === 'function') {
      await coreModules.multidb.save().catch(() => {});
    }
    await flushPendingVaultSyncOnShutdown();
    process.exit(0);
  };

  process.on('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => handleGracefulShutdown('SIGINT'));
}

bootstrap();