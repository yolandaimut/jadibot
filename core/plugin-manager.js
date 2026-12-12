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
import { expandGroupConfig, saveScopedGroupConfigForBot } from './database.js';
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

// mengekstrak path tujuan dari properti location di dalam kode plugin
export function extractPluginLocationFromCode(pluginSourceCode = '') {
  const sourceText = String(pluginSourceCode || '');
  if (!sourceText) return '';

  const locationMatch = sourceText.match(/(?:['"`]?location['"`]?)\s*:\s*['"`]([^'"`\r\n]+)['"`]/);
  if (!locationMatch || !locationMatch[1]) return '';

  const cleaned = locationMatch[1]
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.?\//, '')
    .replace(/^plugins\//i, '')
    .replace(/\.js$/i, '')
    .replace(/^\/+|\/+$/g, '');

  return cleaned ? `${cleaned}.js` : '';
}

// mengekstrak kategori fallback dari properti type di dalam kode plugin
export function extractPluginTypeFromCode(pluginSourceCode = '') {
  const sourceText = String(pluginSourceCode || '');
  if (!sourceText) return '';

  const typeMatch = sourceText.match(/(?:['"`]?type['"`]?)\s*:\s*['"`]([a-zA-Z0-9_-]+)['"`]/);
  return typeMatch && typeMatch[1] ? typeMatch[1].trim().toLowerCase() : '';
}

// memvalidasi sintaks plugin tipe cmd atau event, deteksi otomatis location, simpan atomic, dan hot-reload
export async function validateAndSavePlugin(
  googleUserId,
  rawFileName,
  pluginSourceCode,
  emitLog,
  options = {}
) {
  const { deferSync = false, preferCodeLocation = false } = options || {};
  const sourceCode = String(pluginSourceCode || '');

  if (!sourceCode.trim()) {
    return {
      isSuccess: false,
      errorType: 'EmptyContentError',
      lineNumber: 1,
      errorMessage: 'Konten kode plugin tidak boleh kosong.'
    };
  }

  const detectedLocationPath = extractPluginLocationFromCode(sourceCode);
  const manualFileName = String(rawFileName || '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.?\//, '')
    .replace(/^plugins\//i, '');

  const candidatePath = preferCodeLocation
    ? (detectedLocationPath || manualFileName)
    : (manualFileName || detectedLocationPath);
  const detectedFrom = detectedLocationPath && candidatePath === detectedLocationPath
    ? 'location'
    : 'path';

  const resolvedTarget = resolveSafePluginPath(candidatePath);
  if (!resolvedTarget) {
    return {
      isSuccess: false,
      errorType: 'ValidationError',
      lineNumber: 1,
      errorMessage: 'Path lokasi plugin tidak ditemukan atau tidak valid. Sertakan properti location di kode atau isi path tujuan (contoh: convert/stcaudio.js).'
    };
  }

  fs.mkdirSync(resolvedTarget.dirPath, { recursive: true });
  const tempValidationName = `.temp_validate_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${resolvedTarget.baseFileName}`;
  const tempValidationPath = path.join(resolvedTarget.dirPath, tempValidationName);

  try {
    fs.writeFileSync(tempValidationPath, sourceCode, 'utf-8');

    try {
      await executeFileAsync(process.execPath, ['--check', tempValidationPath]);
    } catch (syntaxError) {
      const parsedDetails = extractErrorLineDetails(syntaxError.stderr || syntaxError.message, tempValidationPath);
      if (fs.existsSync(tempValidationPath)) fs.unlinkSync(tempValidationPath);
      return {
        isSuccess: false,
        fileName: resolvedTarget.relativePath,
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
          fileName: resolvedTarget.relativePath,
          errorType: 'StructureError',
          lineNumber: 1,
          errorMessage: 'Format tidak sesuai: wajib mengekspor tipe cmd ({ cmd, run }) atau tipe event ({ main/before }) via export default.'
        };
      }
    } catch (evaluationError) {
      const rawEvalMsg = String(evaluationError?.message || '');
      const isMissingModule =
        evaluationError?.code === 'ERR_MODULE_NOT_FOUND' ||
        /cannot find (package|module)/i.test(rawEvalMsg);
      const parsedDetails = extractErrorLineDetails(evaluationError?.stack || rawEvalMsg, tempValidationPath);
      if (fs.existsSync(tempValidationPath)) fs.unlinkSync(tempValidationPath);
      return {
        isSuccess: false,
        fileName: resolvedTarget.relativePath,
        errorType: isMissingModule ? 'MissingModuleError' : (evaluationError?.name || 'RuntimeEvaluationError'),
        lineNumber: parsedDetails.lineNumber,
        errorMessage: parsedDetails.cleanedErrorText
      };
    }

    fs.renameSync(tempValidationPath, resolvedTarget.fullPath);

    if (!deferSync) {
      invalidatePluginManagerCaches(resolvedTarget.relativePath);
      await loadPluginModuleWithHotReload(resolvedTarget.relativePath, true);
      await getActivePluginsRegistry(true);
      await syncPluginsToVaultImmediate();
      if (typeof emitLog === 'function') {
        emitLog(googleUserId, 'SUCCESS', `Plugin [${resolvedTarget.relativePath}] lulus uji & aktif (Hot-Reload).`);
      }
    }

    return {
      isSuccess: true,
      fileName: resolvedTarget.relativePath,
      detectedFrom
    };
  } catch (systemError) {
    if (fs.existsSync(tempValidationPath)) fs.unlinkSync(tempValidationPath);
    return {
      isSuccess: false,
      fileName: resolvedTarget.relativePath,
      errorType: 'FileSystemError',
      lineNumber: null,
      errorMessage: systemError.message
    };
  }
}

// menormalisasi fallback path plugin dari struktur file/zip bila properti location tidak ditulis di kode
function buildFallbackPluginTargetPath(rawEntryPath, archiveCategoryHint, pluginSourceCode) {
  const normalizedEntry = String(rawEntryPath || '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/^plugins\//i, '');

  const segments = normalizedEntry.split('/').filter(Boolean);
  const baseFile = segments[segments.length - 1] || '';

  if (segments.length >= 2) {
    return segments.join('/');
  }

  const codeTypeCat = extractPluginTypeFromCode(pluginSourceCode);
  const cleanHintCat = String(archiveCategoryHint || '')
    .trim()
    .toLowerCase()
    .replace(/\.zip$/i, '')
    .replace(/[^a-z0-9_-]/g, '');

  const resolvedFolder = codeTypeCat || cleanHintCat || '';
  return resolvedFolder ? `${resolvedFolder}/${baseFile}` : baseFile;
}

// memproses unggahan massal multi-file .js dan arsip .zip dengan ekstraksi location otomatis serta isolasi error per file
export async function bulkImportPlugins(googleUserId, uploadedFiles = [], emitLog = null) {
  const incomingList = Array.isArray(uploadedFiles) ? uploadedFiles : [];
  const extractedEntries = [];
  const succeeded = [];
  const failed = [];
  const skipped = [];

  for (const fileItem of incomingList) {
    const rawName = String(fileItem?.fileName || fileItem?.name || '').trim();
    const lowerName = rawName.toLowerCase();

    if (!rawName) {
      skipped.push({ sourceName: 'unknown', reason: 'Nama file kosong.' });
      continue;
    }

    if (lowerName.endsWith('.zip')) {
      try {
        const rawBase64 = String(fileItem?.base64 || fileItem?.dataUrl || '').trim();
        const pureBase64 = rawBase64.includes(',') ? rawBase64.split(',').pop() : rawBase64;
        const zipBytes = new Uint8Array(Buffer.from(String(pureBase64 || '').trim(), 'base64'));
        if (zipBytes.length === 0) {
          failed.push({
            sourceName: rawName,
            targetPath: rawName,
            errorType: 'ZipExtractError',
            lineNumber: null,
            errorMessage: 'Isi arsip ZIP kosong atau gagal dibaca.'
          });
          continue;
        }

        const { unzipSync, strFromU8 } = await import('fflate');
        const archiveMap = unzipSync(zipBytes);
        const archiveHint = path.basename(rawName, '.zip');
        let jsCountInZip = 0;

        for (const [entryPath, entryBytes] of Object.entries(archiveMap || {})) {
          const cleanEntry = String(entryPath || '').replaceAll('\\', '/');
          if (!cleanEntry || cleanEntry.endsWith('/')) continue;
          if (cleanEntry.includes('__MACOSX/') || path.basename(cleanEntry).startsWith('.')) continue;

          if (!cleanEntry.toLowerCase().endsWith('.js')) {
            skipped.push({
              sourceName: `${rawName} -> ${cleanEntry}`,
              reason: 'Bukan file plugin (.js).'
            });
            continue;
          }

          jsCountInZip += 1;
          const codeContent = strFromU8(entryBytes);
          extractedEntries.push({
            sourceName: `${rawName} -> ${cleanEntry}`,
            fallbackPath: buildFallbackPluginTargetPath(cleanEntry, archiveHint, codeContent),
            codeContent
          });
        }

        if (jsCountInZip === 0) {
          skipped.push({
            sourceName: rawName,
            reason: 'Tidak ditemukan file .js di dalam arsip ZIP.'
          });
        }
      } catch (zipErr) {
        failed.push({
          sourceName: rawName,
          targetPath: rawName,
          errorType: 'ZipExtractError',
          lineNumber: null,
          errorMessage: `Gagal mengekstrak arsip ZIP: ${zipErr?.message || zipErr}`
        });
      }
      continue;
    }

    if (lowerName.endsWith('.js')) {
      let codeContent = typeof fileItem?.codeContent === 'string' ? fileItem.codeContent : '';
      if (!codeContent && (fileItem?.base64 || fileItem?.dataUrl)) {
        const rawBase64 = String(fileItem.base64 || fileItem.dataUrl).trim();
        const pureBase64 = rawBase64.includes(',') ? rawBase64.split(',').pop() : rawBase64;
        codeContent = Buffer.from(String(pureBase64 || '').trim(), 'base64').toString('utf-8');
      }

      extractedEntries.push({
        sourceName: rawName,
        fallbackPath: buildFallbackPluginTargetPath(rawName, '', codeContent),
        codeContent
      });
      continue;
    }

    skipped.push({
      sourceName: rawName,
      reason: 'Format file tidak didukung (hanya .js atau .zip).'
    });
  }

  for (const item of extractedEntries) {
    try {
      const result = await validateAndSavePlugin(
        googleUserId,
        item.fallbackPath,
        item.codeContent,
        emitLog,
        { deferSync: true, preferCodeLocation: true }
      );

      if (result.isSuccess) {
        succeeded.push({
          sourceName: item.sourceName,
          fileName: result.fileName,
          detectedFrom: result.detectedFrom || 'location'
        });
      } else {
        failed.push({
          sourceName: item.sourceName,
          targetPath: result.fileName || item.fallbackPath,
          errorType: result.errorType || 'PluginLoadError',
          lineNumber: result.lineNumber ?? null,
          errorMessage: result.errorMessage || 'Plugin gagal divalidasi.'
        });
      }
    } catch (unexpectedErr) {
      failed.push({
        sourceName: item.sourceName,
        targetPath: item.fallbackPath,
        errorType: unexpectedErr?.name || 'UnexpectedError',
        lineNumber: null,
        errorMessage: unexpectedErr?.message || String(unexpectedErr)
      });
    }
  }

  if (succeeded.length > 0) {
    invalidatePluginManagerCaches();
    for (const savedItem of succeeded) {
      pluginModuleCache.delete(savedItem.fileName);
      reportedPluginLoadErrors.delete(savedItem.fileName);
    }
    await getActivePluginsRegistry(true);
    await syncPluginsToVaultImmediate();
  }

  if (typeof emitLog === 'function') {
    if (succeeded.length > 0) {
      emitLog(
        googleUserId,
        'SUCCESS',
        `Bulk Import selesai: ${succeeded.length} plugin aktif (Hot-Reload)${failed.length > 0 ? `, ${failed.length} gagal` : ''}.`
      );
    }
    if (failed.length > 0) {
      emitLog(
        googleUserId,
        'ERROR',
        `Bulk Import mendeteksi ${failed.length} plugin bermasalah. Cek detail pada Real-Time Syntax & Runtime Inspector.`
      );
    }
  }

  return {
    isSuccess: succeeded.length > 0 || (failed.length === 0 && skipped.length === 0),
    totalProcessed: extractedEntries.length,
    savedCount: succeeded.length,
    failedCount: failed.length,
    skippedCount: skipped.length,
    succeeded,
    failed,
    skipped
  };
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

// memformat sisa waktu bila helper expireTime atau timeReverse belum tersedia di modul fungsi
function formatRemainingDurationFallback(targetMsOrSec) {
  const rawNum = Number(targetMsOrSec || 0);
  if (!rawNum) return '-';
  const targetMs = rawNum < 1e12 ? rawNum * 1000 : rawNum;
  const diffMs = Math.max(0, targetMs - Date.now());
  if (diffMs <= 0) return 'Kedaluwarsa';

  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return `${days}h ${hours}j ${minutes}m`;
}

// menormalisasi groups, users, dan helper waktu berbasis googleUserId agar terisolasi penuh antar bot
export function applyScopedOwnerDataToContext({
  googleUserId = '',
  m,
  botDatabase = null,
  coreModules = {},
  baseContext = {}
} = {}) {
  const ownerId = String(googleUserId || '').trim();
  const chatJid = String(m?.chat || '').trim();
  const senderJid = String(m?.sender || '').trim();
  const dbSettings = botDatabase?.settings || {};
  const defaultLimit = Number(dbSettings.limitConfig?.defaultLimit ?? 25);
  const sessionExpiresAt = Number(botDatabase?.subscription?.expiresAt || 0);

  let scopedGroups = baseContext.groups ?? null;
  if (chatJid && chatJid.endsWith('@g.us')) {
    global.db = global.db || {};
    global.db.groups = global.db.groups || {};
    const rawGroup = global.db.groups[chatJid] || (scopedGroups && typeof scopedGroups === 'object' ? scopedGroups : {});
    global.db.groups[chatJid] = rawGroup;

    const expandedCfg = expandGroupConfig(dbSettings.groupConfigs?.[chatJid] || {});
    const scopedToCfgPropMap = {
      welcome: 'welcomeEnabled',
      welcomeText: 'welcomeMessage',
      goodbye: 'goodbyeEnabled',
      goodbyeText: 'goodbyeMessage',
      antilink: 'antiLink',
      antitoxic: 'antiToxic',
      antidelete: 'antidelete',
      antihacked: 'antihacked',
      antibot: 'antibot',
      antiluar: 'antiluar',
      detect: 'detect',
      verification: 'verification',
      autosholat: 'autosholat',
      autokicksider: 'autokicksider',
      mute: 'mute',
      city: 'city'
    };

    scopedGroups = new Proxy(rawGroup, {
      get(target, prop, receiver) {
        if (prop === 'sewa') {
          const baseSewa = target.sewa && typeof target.sewa === 'object' ? target.sewa : { expired: 0 };
          return {
            ...baseSewa,
            expired: baseSewa.expired || sessionExpiresAt || 0
          };
        }
        if (ownerId && Object.prototype.hasOwnProperty.call(scopedToCfgPropMap, prop)) {
          const mappedKey = scopedToCfgPropMap[prop];
          return expandedCfg[mappedKey];
        }
        return Reflect.get(target, prop, receiver);
      },
      set(target, prop, value, receiver) {
        if (ownerId && Object.prototype.hasOwnProperty.call(scopedToCfgPropMap, prop)) {
          const mappedKey = scopedToCfgPropMap[prop];
          expandedCfg[mappedKey] = value;
          saveScopedGroupConfigForBot(ownerId, chatJid, { [mappedKey]: value });
          return true;
        }
        return Reflect.set(target, prop, value, receiver);
      }
    });
  }

  let scopedUsers = baseContext.users ?? null;
  const rawUser = (senderJid && global.db?.users?.[senderJid]) || scopedUsers;
  if (rawUser && typeof rawUser === 'object') {
    const ensureScopedStatusBucket = () => {
      if (!ownerId) return null;
      if (!rawUser.status_per_bot || typeof rawUser.status_per_bot !== 'object') {
        rawUser.status_per_bot = {};
      }
      if (!rawUser.status_per_bot[ownerId] || typeof rawUser.status_per_bot[ownerId] !== 'object') {
        rawUser.status_per_bot[ownerId] = {
          limit: Number(rawUser.limit ?? defaultLimit),
          premium: Boolean(rawUser.premium),
          banned: Boolean(rawUser.banned),
          updatedAt: Date.now()
        };
      }
      return rawUser.status_per_bot[ownerId];
    };

    scopedUsers = new Proxy(rawUser, {
      get(target, prop, receiver) {
        const scopedBucket = ownerId && target.status_per_bot?.[ownerId] ? target.status_per_bot[ownerId] : null;
        if (prop === 'jid') return target.jid || senderJid;
        if (prop === 'premium') return scopedBucket ? Boolean(scopedBucket.premium) : Boolean(target.premium);
        if (prop === 'banned') return scopedBucket ? Boolean(scopedBucket.banned) : Boolean(target.banned);
        if (prop === 'limit') {
          return scopedBucket
            ? Number(scopedBucket.limit ?? defaultLimit)
            : Number(target.limit ?? defaultLimit);
        }
        if (prop === 'expired') {
          return {
            ...(target.expired && typeof target.expired === 'object' ? target.expired : {}),
            ...(scopedBucket?.expired && typeof scopedBucket.expired === 'object' ? scopedBucket.expired : {})
          };
        }
        return Reflect.get(target, prop, receiver);
      },
      set(target, prop, value, receiver) {
        if (ownerId && (prop === 'premium' || prop === 'banned' || prop === 'limit')) {
          const bucket = ensureScopedStatusBucket();
          if (bucket) {
            bucket[prop] = prop === 'limit' ? Number(value) : Boolean(value);
            bucket.updatedAt = Date.now();
            return true;
          }
        }
        return Reflect.set(target, prop, value, receiver);
      }
    });
  }

  const rawFunc = coreModules?.functions || baseContext.func || {};
  const enhancedFunc = {
    ...rawFunc,
    expireTime: typeof rawFunc.expireTime === 'function'
      ? rawFunc.expireTime
      : (v) => formatRemainingDurationFallback(v),
    timeReverse: typeof rawFunc.timeReverse === 'function'
      ? rawFunc.timeReverse
      : (v) => formatRemainingDurationFallback(v)
  };

  return {
    ...baseContext,
    func: enhancedFunc,
    groups: scopedGroups,
    users: scopedUsers,
    googleUserId: ownerId
  };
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

    const scopedExecutionContext = applyScopedOwnerDataToContext({
      googleUserId,
      m,
      botDatabase,
      coreModules,
      baseContext: executionContext
    });

    // eksekusi seluruh plugin tipe event (main dan before) terurut sesuai priority
    for (const [eventPath, eventObj] of Object.entries(activeEvents)) {
      try {
        const basename = path.basename(eventPath);
        const isExceptedEvent = EXCEPT_EVENT_FILES.has(basename);
        const isHybridPlugin = Boolean(eventObj.cmd && typeof eventObj.run === 'function');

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
        if (eventObj.limit && !isHybridPlugin && !isPremiumReseller && !isOwner && !isDevs && currentLimit < 1) continue;

        let eventResult;
        if (typeof eventObj.main === 'function') {
          eventResult = await eventObj.main(m, client, scopedExecutionContext);
        } else if (typeof eventObj.before === 'function') {
          eventResult = await eventObj.before(m, client, scopedExecutionContext);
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
          await m.reply(scopedExecutionContext.cfg.mess.devs || '✗ Khusus Developer.');
          continue;
        }
        if (pluginObj.owner && !isOwner && !isDevs) {
          await m.reply(scopedExecutionContext.cfg.mess.owner || '✗ Khusus Owner.');
          continue;
        }
        if ((pluginObj.premium || pluginObj.prem) && !isOwner && !isDevs && !isPremiumReseller) {
          await m.reply(scopedExecutionContext.cfg.mess.premium || '✗ Khusus pengguna Premium.');
          continue;
        }
        if (pluginObj.register && users && !users.register && !isOwner && !isDevs) {
          await m.reply((scopedExecutionContext.cfg.mess.notverified || '✗ Silakan verifikasi terlebih dahulu.').replace('@command', `${m.prefix || '.'}register`));
          continue;
        }
        if (pluginObj.group && !isGc) {
          await m.reply(scopedExecutionContext.cfg.mess.group || '✗ Perintah ini hanya untuk grup.');
          continue;
        }
        if (pluginObj.botAdmin && !isBotAdmin) {
          await m.reply(scopedExecutionContext.cfg.mess.botAdmin || '✗ Bot harus menjadi admin grup.');
          continue;
        }
        if (pluginObj.admin && !isAdmin && !isOwner && !isDevs) {
          await m.reply(scopedExecutionContext.cfg.mess.admin || '✗ Khusus admin grup.');
          continue;
        }
        if (pluginObj.private && isGc) {
          await m.reply(scopedExecutionContext.cfg.mess.private || '✗ Perintah ini hanya untuk chat pribadi.');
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

        await pluginObj.run(m, client, scopedExecutionContext);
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
  } catch (err) {
    reportRuntimeError('core/plugin-manager.js', err);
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