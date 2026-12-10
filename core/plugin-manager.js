// Manajer plugin rekursif multi-kategori, katalog fitur, validator sintaks, dan hot-reload
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  CONFIG,
  DISABLED_PLUGINS_FILE_PATH,
  PLUGINS_ROOT_DIR,
  SESSIONS_VOLUME_ROOT
} from './config.js';
import {
  schedulePluginsVaultSync,
  syncPluginsToVaultImmediate
} from './supabase-vault.js';
import { reportRuntimeError } from '../system/mapping.js';

const executeFileAsync = promisify(execFile);
const pluginModuleCache = new Map();

let cachedPluginFilesList = null;
let cachedDisabledPluginsSet = null;
let cachedFeatureCatalogList = null;

// membersihkan cache daftar plugin, status nonaktif, dan katalog saat ada perubahan file
export function invalidatePluginManagerCaches(specificRelPath = '') {
  cachedPluginFilesList = null;
  cachedFeatureCatalogList = null;
  if (specificRelPath) {
    pluginModuleCache.delete(specificRelPath);
  }
}

// membaca daftar plugin nonaktif dari cache ram agar tidak disk-read setiap pesan
export function readDisabledPluginsSet() {
  if (cachedDisabledPluginsSet instanceof Set) {
    return new Set(cachedDisabledPluginsSet);
  }
  if (!fs.existsSync(DISABLED_PLUGINS_FILE_PATH)) {
    cachedDisabledPluginsSet = new Set();
    return new Set();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DISABLED_PLUGINS_FILE_PATH, 'utf-8'));
    cachedDisabledPluginsSet = new Set(Array.isArray(parsed) ? parsed : []);
    return new Set(cachedDisabledPluginsSet);
  } catch {
    cachedDisabledPluginsSet = new Set();
    return new Set();
  }
}

// menyimpan daftar plugin nonaktif secara atomic dan memperbarui cache ram
function writeDisabledPluginsSetAtomic(disabledSet) {
  fs.mkdirSync(SESSIONS_VOLUME_ROOT, { recursive: true });
  const tempPath = `${DISABLED_PLUGINS_FILE_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify([...disabledSet].sort(), null, 2), 'utf-8');
  fs.renameSync(tempPath, DISABLED_PLUGINS_FILE_PATH);
  cachedDisabledPluginsSet = new Set(disabledSet);
  cachedFeatureCatalogList = null;
}

// mengubah status aktif atau nonaktif plugin lalu menyinkronkan ke vault
export function togglePluginEnabledState(googleUserId, rawFileName, emitLog) {
  const resolvedTarget = resolveSafePluginPath(rawFileName);
  if (!resolvedTarget || !fs.existsSync(resolvedTarget.fullPath)) {
    return { isSuccess: false, fileName: rawFileName, isEnabled: false };
  }

  const disabledSet = readDisabledPluginsSet();
  let isEnabledNow = true;

  if (disabledSet.has(resolvedTarget.relativePath)) {
    disabledSet.delete(resolvedTarget.relativePath);
    isEnabledNow = true;
  } else {
    disabledSet.add(resolvedTarget.relativePath);
    isEnabledNow = false;
  }

  writeDisabledPluginsSetAtomic(disabledSet);
  syncPluginsToVaultImmediate().catch(() => {});

  emitLog(
    googleUserId,
    isEnabledNow ? 'SUCCESS' : 'WARN',
    `Plugin [${resolvedTarget.relativePath}] ${isEnabledNow ? 'diaktifkan' : 'dinonaktifkan'}.`
  );

  return {
    isSuccess: true,
    fileName: resolvedTarget.relativePath,
    isEnabled: isEnabledNow
  };
}

// memindai sub-folder kategori plugin dengan cache ram untuk root plugins utama
export function scanPluginFilesRecursive(baseDir = PLUGINS_ROOT_DIR, currentDir = baseDir, forceRescan = false) {
  const isDefaultRootScan = baseDir === PLUGINS_ROOT_DIR && currentDir === PLUGINS_ROOT_DIR;
  if (isDefaultRootScan && !forceRescan && Array.isArray(cachedPluginFilesList)) {
    return [...cachedPluginFilesList];
  }

  if (!fs.existsSync(currentDir)) {
    if (isDefaultRootScan) cachedPluginFilesList = [];
    return [];
  }

  const collectedFiles = [];
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;

    const fullEntryPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectedFiles.push(...scanPluginFilesRecursive(baseDir, fullEntryPath, true));
    } else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('.temp_')) {
      const relativePosixPath = path.relative(baseDir, fullEntryPath).split(path.sep).join('/');
      collectedFiles.push(relativePosixPath);
    }
  }

  const sorted = collectedFiles.sort((a, b) => a.localeCompare(b));
  if (isDefaultRootScan) {
    cachedPluginFilesList = sorted;
  }
  return [...sorted];
}

// Validasi path relatif plugin multi-kategori dan cegah path traversal
export function resolveSafePluginPath(rawFileName) {
  const normalizedInput = String(rawFileName || '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '');

  if (!normalizedInput) return null;

  const rawSegments = normalizedInput.split('/').filter(Boolean);
  if (rawSegments.length === 0) return null;

  const cleanSegments = [];
  for (let index = 0; index < rawSegments.length; index += 1) {
    const isLastSegment = index === rawSegments.length - 1;
    let segment = rawSegments[index].trim();

    if (segment === '.' || segment === '..') return null;

    if (isLastSegment) {
      segment = segment.replace(/\.js$/i, '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!segment) return null;
      cleanSegments.push(`${segment}.js`);
    } else {
      segment = segment.replace(/[^a-zA-Z0-9_-]/g, '');
      if (!segment) return null;
      cleanSegments.push(segment);
    }
  }

  const relativePath = cleanSegments.join('/');
  const resolvedRoot = path.resolve(PLUGINS_ROOT_DIR);
  const fullPath = path.resolve(resolvedRoot, ...cleanSegments);

  if (!fullPath.startsWith(`${resolvedRoot}${path.sep}`)) {
    return null;
  }

  return {
    relativePath,
    fullPath,
    dirPath: path.dirname(fullPath),
    baseFileName: cleanSegments[cleanSegments.length - 1]
  };
}

// Ambil daftar lengkap plugin beserta kategori dan status aktif untuk dashboard ide
export function getAvailablePluginsList() {
  const relativeFiles = scanPluginFilesRecursive(PLUGINS_ROOT_DIR);
  const disabledSet = readDisabledPluginsSet();

  return relativeFiles.map((relativeFilePath) => {
    const fullPath = path.join(PLUGINS_ROOT_DIR, relativeFilePath);
    const codeContent = fs.readFileSync(fullPath, 'utf-8');
    const fileStat = fs.statSync(fullPath);
    const pathParts = relativeFilePath.split('/');

    return {
      fileName: relativeFilePath,
      category: pathParts.length > 1 ? pathParts[0] : 'root',
      isEnabled: !disabledSet.has(relativeFilePath),
      codeContent,
      updatedAt: fileStat.mtimeMs
    };
  });
}

// membangun katalog perintah dari cache ram agar tidak membebani disk saat trafik pesan tinggi
export async function getFeatureCatalogList(forceRefresh = false) {
  if (!forceRefresh && Array.isArray(cachedFeatureCatalogList)) {
    return cachedFeatureCatalogList;
  }

  const relativeFiles = scanPluginFilesRecursive(PLUGINS_ROOT_DIR, PLUGINS_ROOT_DIR, forceRefresh);
  const disabledSet = readDisabledPluginsSet();
  const catalogItems = [];

  for (const relativeFilePath of relativeFiles) {
    if (disabledSet.has(relativeFilePath)) continue;

    try {
      const mod = await loadPluginModuleWithHotReload(relativeFilePath, false);
      const pluginObj = mod?.default;
      if (!pluginObj || typeof pluginObj !== 'object') continue;

      const pathParts = relativeFilePath.split('/');
      const folderCategory = pathParts.length > 1 ? pathParts[0] : 'general';
      const resolvedCategory = String(pluginObj.type || folderCategory).toLowerCase();

      const cmdList = Array.isArray(pluginObj.cmd)
        ? pluginObj.cmd.map((c) => String(c))
        : (typeof pluginObj.cmd === 'string' && pluginObj.cmd.trim() ? [pluginObj.cmd.trim()] : []);

      if (cmdList.length === 0) continue;

      const aliasList = Array.isArray(pluginObj.alias) ? pluginObj.alias.map((a) => String(a)) : [];

      catalogItems.push({
        fileName: relativeFilePath,
        category: resolvedCategory,
        commands: cmdList,
        aliases: aliasList,
        usage: String(pluginObj.use || ''),
        limit: typeof pluginObj.limit === 'number' ? pluginObj.limit : (pluginObj.limit ? 1 : 0),
        premiumOnly: Boolean(pluginObj.premium || pluginObj.prem),
        ownerOnly: Boolean(pluginObj.owner)
      });
    } catch {
      // lewati plugin yang gagal dimuat agar katalog tetap tampil
    }
  }

  cachedFeatureCatalogList = catalogItems.sort((a, b) => a.category.localeCompare(b.category));
  return cachedFeatureCatalogList;
}

// Buat plugin bawaan format objek di kategori info jika folder plugins kosong
export function initializeDefaultPlugin() {
  if (scanPluginFilesRecursive(PLUGINS_ROOT_DIR).length > 0) return;

  const infoCategoryDir = path.join(PLUGINS_ROOT_DIR, 'info');
  const defaultPluginPath = path.join(infoCategoryDir, 'core-commands.js');
  fs.mkdirSync(infoCategoryDir, { recursive: true });

  const defaultPluginCode = `// Plugin default
export default {
  cmd: ['ping', 'status'],
  type: 'info',
  run: async (m, client, { botDatabase, cfg }) => {
    if (m.command === 'ping') {
      await m.reply(
        \`Pong! \${cfg.botName} Aktif.\\nPesan Masuk: \${botDatabase.totalMessagesReceived}\\nPesan Terkirim: \${botDatabase.totalMessagesSent}\\nUser Unik: \${botDatabase.uniqueUsers.length}\`
      );
      return;
    }

    if (m.command === 'status') {
      const uptimeSeconds = Math.floor((Date.now() - botDatabase.startTime) / 1000);
      await m.reply(
        \`[ \${cfg.botName.toUpperCase()} ]\\nDurasi Aktif: \${uptimeSeconds} detik\\nPublic Mode: \${botDatabase.settings.publicMode ? 'Aktif' : 'Nonaktif'}\`
      );
    }
  }
};
`;

  fs.writeFileSync(defaultPluginPath, defaultPluginCode, 'utf-8');
}

// Ekstraksi nomor baris error untuk inspector live ide
function extractErrorLineDetails(rawErrorOutput, referenceFilePath) {
  const outputString = String(rawErrorOutput);
  let detectedLineNumber = null;

  for (const singleLine of outputString.split('\n')) {
    const lineMatch = singleLine.match(/:(\d+)(?::(\d+))?/);
    if (lineMatch && (singleLine.includes(referenceFilePath) || singleLine.includes('.js'))) {
      detectedLineNumber = parseInt(lineMatch[1], 10);
      break;
    }
  }

  return {
    lineNumber: detectedLineNumber,
    cleanedErrorText: outputString.replaceAll(referenceFilePath, 'plugin-module.js').trim()
  };
}

// memuat modul plugin dari cache ram dengan pembatasan pengecekan statSync setiap 3 detik
export async function loadPluginModuleWithHotReload(relativePath, forceReload = false) {
  const cachedEntry = pluginModuleCache.get(relativePath);
  const nowMs = Date.now();

  if (!forceReload && cachedEntry && nowMs - cachedEntry.checkedAt < 3000) {
    return cachedEntry.module;
  }

  const fullPath = path.join(PLUGINS_ROOT_DIR, relativePath);
  if (!fs.existsSync(fullPath)) {
    pluginModuleCache.delete(relativePath);
    invalidatePluginManagerCaches();
    return null;
  }

  const fileStat = fs.statSync(fullPath);
  if (!forceReload && cachedEntry && cachedEntry.mtimeMs === fileStat.mtimeMs) {
    cachedEntry.checkedAt = nowMs;
    return cachedEntry.module;
  }

  const freshModuleUrl = `${pathToFileURL(fullPath).href}?v=${nowMs}`;
  const importedModule = await import(freshModuleUrl);

  pluginModuleCache.set(relativePath, {
    mtimeMs: fileStat.mtimeMs,
    checkedAt: nowMs,
    module: importedModule
  });

  return importedModule;
}

// memvalidasi sintaks plugin, memperbarui cache ram, dan mengunggah instan ke supabase vault
export async function validateAndSavePlugin(googleUserId, rawFileName, pluginSourceCode, emitLog) {
  const resolvedTarget = resolveSafePluginPath(rawFileName);
  if (!resolvedTarget) {
    return {
      isSuccess: false,
      errorType: 'ValidationError',
      lineNumber: 1,
      errorMessage: 'Nama file atau jalur kategori tidak valid. Contoh: maker/brat.js'
    };
  }

  fs.mkdirSync(resolvedTarget.dirPath, { recursive: true });
  const tempValidationName = `.temp_validate_${Date.now()}_${resolvedTarget.baseFileName}`;
  const tempValidationPath = path.join(resolvedTarget.dirPath, tempValidationName);

  try {
    fs.writeFileSync(tempValidationPath, pluginSourceCode, 'utf-8');

    try {
      await executeFileAsync(process.execPath, ['--check', tempValidationPath]);
    } catch (syntaxError) {
      const parsedDetails = extractErrorLineDetails(syntaxError.stderr || syntaxError.message, tempValidationPath);
      if (fs.existsSync(tempValidationPath)) fs.unlinkSync(tempValidationPath);
      return {
        isSuccess: false,
        errorType: 'SyntaxError',
        lineNumber: parsedDetails.lineNumber,
        errorMessage: parsedDetails.cleanedErrorText
      };
    }

    try {
      const evaluatedModule = await import(`${pathToFileURL(tempValidationPath).href}?v=${Date.now()}`);
      const exportedPlugin = evaluatedModule.default;

      const isObjectPluginValid =
        exportedPlugin &&
        typeof exportedPlugin === 'object' &&
        typeof exportedPlugin.run === 'function' &&
        (
          (Array.isArray(exportedPlugin.cmd) && exportedPlugin.cmd.length > 0) ||
          (typeof exportedPlugin.cmd === 'string' && exportedPlugin.cmd.trim().length > 0) ||
          typeof exportedPlugin.before === 'function'
        );

      if (!isObjectPluginValid) {
        if (fs.existsSync(tempValidationPath)) fs.unlinkSync(tempValidationPath);
        return {
          isSuccess: false,
          errorType: 'StructureError',
          lineNumber: 1,
          errorMessage: 'Plugin wajib mengekspor objek valid: export default { cmd: ["perintah"], type: "kategori", run: async (m, client, ctx) => { ... } }'
        };
      }
    } catch (evaluationError) {
      const parsedDetails = extractErrorLineDetails(evaluationError.stack || evaluationError.message, tempValidationPath);
      if (fs.existsSync(tempValidationPath)) fs.unlinkSync(tempValidationPath);
      return {
        isSuccess: false,
        errorType: evaluationError.name || 'RuntimeEvaluationError',
        lineNumber: parsedDetails.lineNumber,
        errorMessage: parsedDetails.cleanedErrorText
      };
    }

    fs.renameSync(tempValidationPath, resolvedTarget.fullPath);
    invalidatePluginManagerCaches(resolvedTarget.relativePath);
    await loadPluginModuleWithHotReload(resolvedTarget.relativePath, true);
    await syncPluginsToVaultImmediate();
    emitLog(googleUserId, 'SUCCESS', `Plugin [${resolvedTarget.relativePath}] lulus uji & aktif (Hot-Reload).`);

    return {
      isSuccess: true,
      fileName: resolvedTarget.relativePath
    };
  } catch (systemError) {
    if (fs.existsSync(tempValidationPath)) fs.unlinkSync(tempValidationPath);
    return {
      isSuccess: false,
      errorType: 'FileSystemError',
      lineNumber: null,
      errorMessage: systemError.message
    };
  }
}

// Bersihkan direktori kategori kosong setelah penghapusan plugin
function cleanupEmptyPluginParentDirs(startDirPath) {
  let currentDir = path.resolve(startDirPath);
  const rootDir = path.resolve(PLUGINS_ROOT_DIR);

  while (currentDir !== rootDir && currentDir.startsWith(`${rootDir}${path.sep}`)) {
    try {
      if (fs.readdirSync(currentDir).length === 0) {
        fs.rmdirSync(currentDir);
        currentDir = path.dirname(currentDir);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

// menghapus file plugin dari volume, membersihkan cache memori, dan menyinkronkan ke vault
export function deletePluginFile(googleUserId, rawFileName, emitLog) {
  const resolvedTarget = resolveSafePluginPath(rawFileName);
  if (!resolvedTarget || !fs.existsSync(resolvedTarget.fullPath)) {
    return false;
  }

  fs.unlinkSync(resolvedTarget.fullPath);
  invalidatePluginManagerCaches(resolvedTarget.relativePath);

  const disabledSet = readDisabledPluginsSet();
  if (disabledSet.delete(resolvedTarget.relativePath)) {
    writeDisabledPluginsSetAtomic(disabledSet);
  }

  cleanupEmptyPluginParentDirs(resolvedTarget.dirPath);
  syncPluginsToVaultImmediate().catch(() => {});
  emitLog(googleUserId, 'WARN', `Plugin [${resolvedTarget.relativePath}] dihapus.`);
  return true;
}

// menjalankan plugin dinamis xu bot dengan isolasi limit, ban per bot, dan pelaporan error ke website
export async function executeDynamicPlugins({
  googleUserId,
  m,
  client,
  botDatabase,
  coreModules,
  io,
  emitLog
}) {
  try {
    const relativePluginFiles = scanPluginFilesRecursive(PLUGINS_ROOT_DIR);
    const disabledSet = readDisabledPluginsSet();
    const incomingCommand = String(m.command || '').toLowerCase();

    const users = global.db?.users?.[m.sender] || null;
    const groups = (m.isGc || m.isGroup) ? global.db?.groups?.[m.chat] || null : null;

    const scopedUserStatus = users?.status_per_bot?.[googleUserId] || null;
    const xuBannedGroups = Array.isArray(botDatabase?.settings?.bannedGroups)
      ? botDatabase.settings.bannedGroups
      : [];
    const isUserBanned = scopedUserStatus ? Boolean(scopedUserStatus.banned) : Boolean(users?.banned);
    const isGroupBanned = Boolean((m.isGc || m.isGroup) && xuBannedGroups.includes(m.chat));
    const isUserPremiumReseller = scopedUserStatus ? Boolean(scopedUserStatus.premium) : Boolean(users?.premium);

    if (isUserBanned && !m.isOwner && !m.fromMe) return;
    if (isGroupBanned && !m.isOwner && !m.fromMe) return;

    const dbSettings = botDatabase?.settings || {};
    const customMessages = dbSettings.customMessages || {};
    const defaultUserLimit = Number(dbSettings.limitConfig?.defaultLimit ?? 25);
    const disabledBotCategories = new Set(
      (Array.isArray(dbSettings.disabledCategories) ? dbSettings.disabledCategories : [])
        .map((cat) => String(cat).toLowerCase())
    );

    const setting = {
      ...(m.setting || {}),
      botName: dbSettings.botName || m.setting?.botName || CONFIG.platformName,
      packname: dbSettings.packname || m.setting?.packname || CONFIG.platformName,
      author: dbSettings.author || m.setting?.author || 'Surya Core',
      isNoPrefix: dbSettings.isNoPrefix ?? m.setting?.isNoPrefix ?? true,
      allowedPc: dbSettings.allowedPc ?? m.setting?.allowedPc ?? true,
      toxic: Array.isArray(dbSettings.toxic) && dbSettings.toxic.length > 0
        ? dbSettings.toxic
        : (m.setting?.toxic || [])
    };

    const { date, time } =
      typeof coreModules.functions?.getCurrentTimeInZone === 'function'
        ? coreModules.functions.getCurrentTimeInZone('Asia/Jakarta')
        : { date: '', time: '' };

    const senderName = users?.name || m.pushname || 'User';
    const botName = setting.botName || CONFIG.platformName;
    const packname = (setting.packname || botName)
      .replaceAll('+date', date)
      .replaceAll('+time', time)
      .replaceAll('+name', senderName);
    const author = (setting.author || 'Surya Core')
      .replaceAll('+date', date)
      .replaceAll('+time', time)
      .replaceAll('+name', senderName);

    const executionContext = {
      cfg: {
        ...(coreModules.mapping?.cfg || CONFIG),
        botName,
        header: dbSettings.menuConfig?.header || setting.header || CONFIG.header,
        footer: dbSettings.menuConfig?.footer || setting.footer || CONFIG.footer,
        isNoPrefix: setting.isNoPrefix,
        allowedPc: setting.allowedPc,
        mess: {
          ...CONFIG.mess,
          ...customMessages
        }
      },
      func: coreModules.functions,
      extra: coreModules.extra,
      utils: coreModules.utils,
      store: coreModules.store,
      socket: coreModules.socket,
      multidb: coreModules.multidb,
      packname,
      author,
      users,
      groups,
      setting,
      date,
      time,
      quoted: m.quoted || m,
      botDatabase,
      googleUserId,
      isFromMe: m.fromMe,
      replyMessage: m.reply
    };

    for (const relativeFilePath of relativePluginFiles) {
      if (disabledSet.has(relativeFilePath)) continue;

      try {
        const plugin = await loadPluginModuleWithHotReload(relativeFilePath, false);
        const pluginObj = plugin?.default;
        if (!pluginObj || typeof pluginObj !== 'object') continue;

        const pathParts = relativeFilePath.split('/');
        const folderCat = pathParts.length > 1 ? pathParts[0] : 'general';
        const pluginCategory = String(pluginObj.type || folderCat).toLowerCase();

        if (disabledBotCategories.has(pluginCategory)) continue;

        if (typeof pluginObj.before === 'function') {
          const shouldStop = await pluginObj.before(m, client, executionContext);
          if (shouldStop === true) break;
        }

        if (pluginObj.cmd && incomingCommand) {
          const commandsArray = (Array.isArray(pluginObj.cmd) ? pluginObj.cmd : [pluginObj.cmd])
            .map((item) => String(item).toLowerCase());
          const aliasArray = Array.isArray(pluginObj.alias)
            ? pluginObj.alias.map((item) => String(item).toLowerCase())
            : [];

          if (!commandsArray.includes(incomingCommand) && !aliasArray.includes(incomingCommand)) {
            continue;
          }

          if (
            pluginObj.restrict &&
            m.text &&
            Array.isArray(setting.toxic) &&
            setting.toxic.length > 0 &&
            !m.isOwner &&
            !m.isPrem &&
            !isUserPremiumReseller &&
            !m.fromMe
          ) {
            const escapeFn = coreModules.functions?.escapeRegExp || ((s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
            const toxicPattern = new RegExp(
              `\\b(${setting.toxic.map((w) => escapeFn(w)).join('|')})\\b`,
              'i'
            );
            if (toxicPattern.test(m.text)) {
              await m.reply('✗ Teks mengandung kata yang dilarang.');
              continue;
            }
          }

          const isPremiumReseller = Boolean(m.isPrem || isUserPremiumReseller);
          if (pluginObj.limit && users && !m.isOwner && !m.isDevs && !isPremiumReseller && !m.isVIP && !m.fromMe) {
            const limitCost = typeof pluginObj.limit === 'number' ? pluginObj.limit : 1;
            const activeLimit = scopedUserStatus
              ? Number(scopedUserStatus.limit ?? defaultUserLimit)
              : Number(users.limit ?? defaultUserLimit);

            if (activeLimit < limitCost) {
              await m.reply(customMessages.limit || '✗ Limit kamu habis! Tunggu reset harian atau upgrade premium.');
              continue;
            }

            if (scopedUserStatus) {
              scopedUserStatus.limit = activeLimit - limitCost;
              scopedUserStatus.updatedAt = Date.now();
            } else {
              users.limit = activeLimit - limitCost;
            }
          }

          if (typeof coreModules.functions?.addcommand === 'function') {
            coreModules.functions.addcommand(incomingCommand);
          }

          await pluginObj.run(m, client, executionContext);
        }
      } catch (runtimeError) {
        const fullPluginPath = path.join(PLUGINS_ROOT_DIR, relativeFilePath);
        const parsedDetails = extractErrorLineDetails(runtimeError.stack || runtimeError.message, fullPluginPath);

        emitLog(
          googleUserId,
          'ERROR',
          `Runtime Error di [${relativeFilePath}]${parsedDetails.lineNumber ? ` baris ${parsedDetails.lineNumber}` : ''}: ${runtimeError.message}`
        );

        reportRuntimeError(`plugins/${relativeFilePath}`, runtimeError);
      }
    }
  } catch (fatalPluginErr) {
    reportRuntimeError('core/plugin-manager.js', fatalPluginErr);
  }
}

// memantau perubahan folder plugins secara rekursif untuk hot-reload cache ram dan sinkronisasi vault
export function watchPluginsDirectory(io) {
  let debounceTimer = null;
  try {
    fs.watch(PLUGINS_ROOT_DIR, { recursive: true }, (_eventType, changedFile) => {
      if (!changedFile || String(changedFile).includes('.temp_')) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(async () => {
        const normalizedRelPath = String(changedFile).replaceAll('\\', '/');
        invalidatePluginManagerCaches(normalizedRelPath);
        schedulePluginsVaultSync();
        io.to('platform_admins').emit('plugin:list', getAvailablePluginsList());
        io.emit('catalog:data', await getFeatureCatalogList(true));
      }, 300);
    });
  } catch {
    // abaikan jika filesystem kontainer tidak mendukung recursive fs.watch
  }
}
