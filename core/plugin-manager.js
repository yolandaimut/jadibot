// manajer plugin rekursif multi-kategori, tipe cmd dan event, katalog fitur, validator sintaks, dan hot-reload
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
import mapping, { reportRuntimeError } from '../system/mapping.js';

const executeFileAsync = promisify(execFile);
const pluginModuleCache = new Map();
const reportedPluginLoadErrors = new Map();

const EXCEPT_EVENT_FILES = new Set([
  '_antihidetag.js',
  '_antitoxic.js',
  '_antilink.js',
  '_antivirtex.js',
  '_antiedited.js',
  '_response.js',
  '_antilinkch.js',
  '_antigsm.js'
]);

let cachedPluginFilesList = null;
let cachedDisabledPluginsSet = null;
let cachedFeatureCatalogList = null;
let cachedPluginsRegistry = null;

// membersihkan cache daftar plugin, status nonaktif, katalog, dan registry cmd/event saat ada perubahan file
export function invalidatePluginManagerCaches(specificRelPath = '') {
  cachedPluginFilesList = null;
  cachedFeatureCatalogList = null;
  cachedPluginsRegistry = null;
  if (specificRelPath) {
    pluginModuleCache.delete(specificRelPath);
    reportedPluginLoadErrors.delete(specificRelPath);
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
  cachedPluginsRegistry = null;
}

// mengumpulkan seluruh daftar cmd dan alias unik dari seluruh plugin tipe cmd
export function getCombinedCommandsArray(pluginsMap = {}) {
  const collected = [];
  for (const pluginObj of Object.values(pluginsMap)) {
    if (!pluginObj || typeof pluginObj !== 'object') continue;
    if (pluginObj.cmd) {
      const cmdItems = Array.isArray(pluginObj.cmd) ? pluginObj.cmd : [pluginObj.cmd];
      for (const item of cmdItems) {
        const clean = String(item || '').trim().toLowerCase();
        if (clean) collected.push(clean);
      }
    }
    if (pluginObj.alias) {
      const aliasItems = Array.isArray(pluginObj.alias) ? pluginObj.alias : [pluginObj.alias];
      for (const item of aliasItems) {
        const clean = String(item || '').trim().toLowerCase();
        if (clean) collected.push(clean);
      }
    }
  }
  return [...new Set(collected)];
}

// menyaring plugin tipe event (main atau before) dan mengurutkannya berdasarkan priority tertinggi
export function filterAndSortEventPlugins(pluginsMap = {}) {
  const filteredEntries = Object.entries(pluginsMap)
    .filter(([, pluginObj]) =>
      pluginObj &&
      typeof pluginObj === 'object' &&
      (typeof pluginObj.main === 'function' || typeof pluginObj.before === 'function')
    )
    .map(([fileKey, pluginObj]) => [
      fileKey,
      {
        ...pluginObj,
        priority: Number(pluginObj.priority) || 0
      }
    ]);

  filteredEntries.sort((a, b) => b[1].priority - a[1].priority);
  return Object.fromEntries(filteredEntries);
}

// membangun registry plugin aktif (plugins, commands, events) serta melaporkan syntax error ke inspector website
export async function getActivePluginsRegistry(forceRefresh = false) {
  if (!forceRefresh && cachedPluginsRegistry) {
    return cachedPluginsRegistry;
  }

  const relativeFiles = scanPluginFilesRecursive(PLUGINS_ROOT_DIR, PLUGINS_ROOT_DIR, forceRefresh);
  const disabledSet = readDisabledPluginsSet();
  const pluginsMap = {};

  for (const relativeFilePath of relativeFiles) {
    if (disabledSet.has(relativeFilePath)) {
      reportedPluginLoadErrors.delete(relativeFilePath);
      continue;
    }

    const fullPath = path.join(PLUGINS_ROOT_DIR, relativeFilePath);
    try {
      const mod = await loadPluginModuleWithHotReload(relativeFilePath, forceRefresh);
      const pluginObj = mod?.default;
      if (!pluginObj || typeof pluginObj !== 'object') continue;

      const isCmdPlugin =
        typeof pluginObj.run === 'function' &&
        (
          (Array.isArray(pluginObj.cmd) && pluginObj.cmd.length > 0) ||
          (typeof pluginObj.cmd === 'string' && pluginObj.cmd.trim().length > 0)
        );
      const isEventPlugin =
        typeof pluginObj.main === 'function' ||
        typeof pluginObj.before === 'function';

      if (!isCmdPlugin && !isEventPlugin) continue;

      reportedPluginLoadErrors.delete(relativeFilePath);
      pluginsMap[relativeFilePath] = pluginObj;
    } catch (loadError) {
      let fileMtime = 0;
      try {
        if (fs.existsSync(fullPath)) fileMtime = fs.statSync(fullPath).mtimeMs;
      } catch {
        fileMtime = 0;
      }

      if (reportedPluginLoadErrors.get(relativeFilePath) !== fileMtime) {
        reportedPluginLoadErrors.set(relativeFilePath, fileMtime);
        reportRuntimeError(`plugins/${relativeFilePath}`, loadError);
      }
    }
  }

  if (mapping && typeof mapping.plugins === 'object' && mapping.plugins !== null) {
    for (const oldKey of Object.keys(mapping.plugins)) {
      delete mapping.plugins[oldKey];
    }
    for (const [fileKey, pluginObj] of Object.entries(pluginsMap)) {
      mapping.plugins[fileKey] = pluginObj;
    }
  }

  const commands = getCombinedCommandsArray(pluginsMap);
  const events = filterAndSortEventPlugins(pluginsMap);

  cachedPluginsRegistry = {
    plugins: pluginsMap,
    commands,
    events
  };

  return cachedPluginsRegistry;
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

// memvalidasi path relatif plugin multi-kategori dan mencegah path traversal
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

// mengambil daftar lengkap plugin beserta kategori dan status aktif untuk dashboard ide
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

// membuat plugin bawaan format objek di kategori info jika folder plugins kosong
export function initializeDefaultPlugin() {
  if (scanPluginFilesRecursive(PLUGINS_ROOT_DIR).length > 0) return;

  const infoCategoryDir = path.join(PLUGINS_ROOT_DIR, 'info');
  const defaultPluginPath = path.join(infoCategoryDir, 'core-commands.js');
  fs.mkdirSync(infoCategoryDir, { recursive: true });

  const defaultPluginCode = `// plugin default xu core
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

// mengekstrak nomor baris error untuk inspector live ide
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

// memvalidasi sintaks plugin tipe cmd atau event, memperbarui cache ram, dan mengunggah instan ke supabase vault
export async function validateAndSavePlugin(googleUserId, rawFileName, pluginSourceCode, emitLog) {
  const resolvedTarget = resolveSafePluginPath(rawFileName);
  if (!resolvedTarget) {
    return {
      isSuccess: false,
      errorType: 'ValidationError',
      lineNumber: 1,
      errorMessage: 'Nama file atau jalur kategori tidak valid. Contoh: maker/brat.js atau event/_antigsm.js'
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

      const isValidObject = Boolean(exportedPlugin && typeof exportedPlugin === 'object');
      const isCmdPlugin =
        isValidObject &&
        typeof exportedPlugin.run === 'function' &&
        (
          (Array.isArray(exportedPlugin.cmd) && exportedPlugin.cmd.length > 0) ||
          (typeof exportedPlugin.cmd === 'string' && exportedPlugin.cmd.trim().length > 0)
        );
      const isEventPlugin =
        isValidObject &&
        (typeof exportedPlugin.main === 'function' || typeof exportedPlugin.before === 'function');

      if (!isCmdPlugin && !isEventPlugin) {
        if (fs.existsSync(tempValidationPath)) fs.unlinkSync(tempValidationPath);
        return {
          isSuccess: false,
          errorType: 'StructureError',
          lineNumber: 1,
          errorMessage: 'Plugin wajib mengekspor tipe cmd ({ cmd, run }) atau tipe event ({ main }) via export default.'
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
    await getActivePluginsRegistry(true);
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

// membersihkan direktori kategori kosong setelah penghapusan plugin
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

// menjalankan plugin tipe event (main) dan cmd (run) dengan context plugins, commands, events, serta isolasi per bot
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
    const incomingCommand = String(m.command || '').toLowerCase();
    const isGc = Boolean(m.isGc || m.isGroup);
    const isDevs = Boolean(m.isDevs);
    const isOwner = Boolean(m.isOwner || m.fromMe);
    const isAdmin = Boolean(m.isAdmin);
    const isBotAdmin = Boolean(m.isBotAdmin);

    const users = global.db?.users?.[m.sender] || null;
    const groups = isGc ? global.db?.groups?.[m.chat] || null : null;

    const scopedUserStatus = users?.status_per_bot?.[googleUserId] || null;
    const xuBannedGroups = Array.isArray(botDatabase?.settings?.bannedGroups)
      ? botDatabase.settings.bannedGroups
      : [];
    const isUserBanned = scopedUserStatus ? Boolean(scopedUserStatus.banned) : Boolean(users?.banned);
    const isGroupBanned = Boolean(isGc && xuBannedGroups.includes(m.chat));
    const isUserPremiumReseller = scopedUserStatus ? Boolean(scopedUserStatus.premium) : Boolean(users?.premium);
    const isPremiumReseller = Boolean(m.isPrem || m.isVIP || isUserPremiumReseller);

    if (isGroupBanned && !isOwner && !isDevs) return;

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
      author: dbSettings.author || m.setting?.author || 'Xu Core',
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
    const author = (setting.author || 'Xu Core')
      .replaceAll('+date', date)
      .replaceAll('+time', time)
      .replaceAll('+name', senderName);

    const registry = await getActivePluginsRegistry(false);
    const activePlugins = {};

    for (const [relativeFilePath, pluginObj] of Object.entries(registry.plugins)) {
      const pathParts = relativeFilePath.split('/');
      const folderCat = pathParts.length > 1 ? pathParts[0] : 'general';
      const pluginCategory = String(pluginObj.type || folderCat).toLowerCase();
      if (disabledBotCategories.has(pluginCategory)) continue;
      activePlugins[relativeFilePath] = pluginObj;
    }

    const activeCommands = getCombinedCommandsArray(activePlugins);
    const activeEvents = filterAndSortEventPlugins(activePlugins);

    let resolvedFroms = '';
    try {
      if (typeof coreModules.utils?.resolveQuoted === 'function' && m.quoted?.sender) {
        resolvedFroms = coreModules.utils.resolveQuoted(m.quoted.sender) || '';
      }
      if (!resolvedFroms && typeof coreModules.utils?.normalizeJid === 'function' && m.text) {
        resolvedFroms = coreModules.utils.normalizeJid(m.text) || '';
      }
    } catch {
      resolvedFroms = '';
    }

    const executionContext = {
      cfg: {
        ...(coreModules.mapping?.cfg || mapping.cfg || CONFIG),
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
      mapping: coreModules.mapping || mapping,
      lid: coreModules.lid,
      database: coreModules.multidb,
      multidb: coreModules.multidb,
      plugins: activePlugins,
      commands: activeCommands,
      events: activeEvents,
      packname,
      author,
      users,
      groups,
      setting,
      date,
      time,
      isBot: Boolean(m.isBot),
      isBanned: isUserBanned,
      quoted: m.quoted || m,
      froms: resolvedFroms,
      botDatabase,
      googleUserId,
      isFromMe: m.fromMe,
      replyMessage: m.reply
    };

    // eksekusi seluruh plugin tipe event (main dan before) terurut sesuai priority
    for (const [eventPath, eventObj] of Object.entries(activeEvents)) {
      try {
        const basename = path.basename(eventPath);
        const isExceptedEvent = EXCEPT_EVENT_FILES.has(basename);

        if (
          !isExceptedEvent &&
          ((isUserBanned && !isPremiumReseller && !isOwner && !isDevs) ||
            (groups?.mute && !isPremiumReseller && !isAdmin && !isOwner && !isDevs))
        ) {
          continue;
        }

        const currentLimit = scopedUserStatus
          ? Number(scopedUserStatus.limit ?? defaultUserLimit)
          : Number(users?.limit ?? defaultUserLimit);

        if (eventObj.devs && !isDevs) continue;
        if (eventObj.owner && !isOwner && !isDevs) continue;
        if (eventObj.group && !isGc) continue;
        if (eventObj.private && isGc) continue;
        if (eventObj.botAdmin && !isBotAdmin) continue;
        if (eventObj.admin && !isAdmin && !isOwner && !isDevs) continue;
        if (eventObj.limit && !isPremiumReseller && !isOwner && !isDevs && currentLimit < 1) continue;

        let eventResult;
        if (typeof eventObj.main === 'function') {
          eventResult = await eventObj.main(m, client, executionContext);
        } else if (typeof eventObj.before === 'function') {
          eventResult = await eventObj.before(m, client, executionContext);
        }

        if (eventResult === 'BLOCK' || eventResult === true) {
          return;
        }
      } catch (eventError) {
        const fullEventPath = path.join(PLUGINS_ROOT_DIR, eventPath);
        const parsedDetails = extractErrorLineDetails(eventError.stack || eventError.message, fullEventPath);
        emitLog(
          googleUserId,
          'ERROR',
          `Event Error di [${eventPath}]${parsedDetails.lineNumber ? ` baris ${parsedDetails.lineNumber}` : ''}: ${eventError.message}`
        );
        reportRuntimeError(`plugins/${eventPath}`, eventError);
      }
    }

    // hentikan eksekusi command jika pesan berasal dari user dibanned atau tidak cocok daftar commands
    if (!incomingCommand || !activeCommands.includes(incomingCommand)) return;
    if (isUserBanned && !isOwner && !isDevs) return;
    if (isGc && groups?.mute && !isAdmin && !isPremiumReseller && !isOwner && !isDevs && !/^(vote)$/i.test(incomingCommand)) {
      return;
    }

    // eksekusi plugin tipe cmd (run) yang cocok dengan cmd atau alias
    for (const [relativeFilePath, pluginObj] of Object.entries(activePlugins)) {
      if (!pluginObj.cmd || typeof pluginObj.run !== 'function') continue;

      const commandsArray = (Array.isArray(pluginObj.cmd) ? pluginObj.cmd : [pluginObj.cmd])
        .map((item) => String(item || '').trim().toLowerCase())
        .filter(Boolean);
      const aliasArray = pluginObj.alias
        ? (Array.isArray(pluginObj.alias) ? pluginObj.alias : [pluginObj.alias])
            .map((item) => String(item || '').trim().toLowerCase())
            .filter(Boolean)
        : [];

      if (!commandsArray.includes(incomingCommand) && !aliasArray.includes(incomingCommand)) {
        continue;
      }

      try {
        if (
          pluginObj.restrict &&
          m.text &&
          Array.isArray(setting.toxic) &&
          setting.toxic.length > 0 &&
          !isOwner &&
          !isDevs &&
          !isPremiumReseller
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

        if (pluginObj.devs && !isDevs) {
          await m.reply(executionContext.cfg.mess.devs || '✗ Khusus Developer.');
          continue;
        }
        if (pluginObj.owner && !isOwner && !isDevs) {
          await m.reply(executionContext.cfg.mess.owner || '✗ Khusus Owner.');
          continue;
        }
        if ((pluginObj.premium || pluginObj.prem) && !isOwner && !isDevs && !isPremiumReseller) {
          await m.reply(executionContext.cfg.mess.premium || '✗ Khusus pengguna Premium.');
          continue;
        }
        if (pluginObj.register && users && !users.register && !isOwner && !isDevs) {
          await m.reply((executionContext.cfg.mess.notverified || '✗ Silakan verifikasi terlebih dahulu.').replace('@command', `${m.prefix || '.'}register`));
          continue;
        }
        if (pluginObj.group && !isGc) {
          await m.reply(executionContext.cfg.mess.group || '✗ Perintah ini hanya untuk grup.');
          continue;
        }
        if (pluginObj.botAdmin && !isBotAdmin) {
          await m.reply(executionContext.cfg.mess.botAdmin || '✗ Bot harus menjadi admin grup.');
          continue;
        }
        if (pluginObj.admin && !isAdmin && !isOwner && !isDevs) {
          await m.reply(executionContext.cfg.mess.admin || '✗ Khusus admin grup.');
          continue;
        }
        if (pluginObj.private && isGc) {
          await m.reply(executionContext.cfg.mess.private || '✗ Perintah ini hanya untuk chat pribadi.');
          continue;
        }

        if (pluginObj.limit && users && !isOwner && !isDevs && !isPremiumReseller) {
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

// memantau perubahan folder plugins secara rekursif untuk hot-reload registry cmd/event dan sinkronisasi vault
export function watchPluginsDirectory(io) {
  let debounceTimer = null;
  try {
    fs.watch(PLUGINS_ROOT_DIR, { recursive: true }, (_eventType, changedFile) => {
      if (!changedFile || String(changedFile).includes('.temp_')) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(async () => {
        const normalizedRelPath = String(changedFile).replaceAll('\\', '/');
        reportedPluginLoadErrors.delete(normalizedRelPath);
        invalidatePluginManagerCaches(normalizedRelPath);
        await getActivePluginsRegistry(true);
        schedulePluginsVaultSync();
        io.to('platform_admins').emit('plugin:list', getAvailablePluginsList());
        io.emit('catalog:data', await getFeatureCatalogList(true));
      }, 300);
    });
  } catch {
    // abaikan jika filesystem kontainer tidak mendukung recursive fs.watch
  }
}