// Runtime private bot.
//
// DESAIN: private bot HANYA memakai engine `client.js` gaya lama (switch/case).
// Tidak ada sistem plugin untuk private bot — itu sengaja, karena kode user sudah
// berbentuk `switch (command) { case 'ping': ... }` dan tidak perlu dibungkus ulang.
// Plugin hanya milik Xu Bot (`core/plugin-manager.js`).
//
// Alur per pesan:
//   1. daftarkan LID yang terlihat (global, dipakai semua bot)
//   2. muat database (satu berkas untuk user+tipe ini)
//   3. jalankan `client.js` dengan kontraknya: handler(client, m, store)
//      sambil menyediakan `global.db`
//   4. simpan kembali perubahan global.db ke database yang sama
import { DEFAULT_BOT_TYPE, describeBotTypePaths, normalizeBotType } from './paths.js';
import { getDatabase, recordIncomingMessage, recordOutgoingMessage } from './store.js';
import {
  convertLidText,
  normalizeIdentityJid,
  registerLid,
  registerParticipantsFromMetadata
} from './registry.js';
import { findLegacyEngine, listJadibot, requestJadibot, runLegacyEngine } from './legacy-engine.js';

const SUPPORTED_TYPES = ['xu_bot', 'private_bot'];

// Antrean per (user, tipe) agar dua pesan tidak memutasi database bersamaan.
const processingChains = new Map();

function chainKey(googleUserId, botType) {
  return `${googleUserId}::${botType}`;
}

function enqueueProcessing(googleUserId, botType, task) {
  const key = chainKey(googleUserId, botType);
  const previous = processingChains.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  processingChains.set(key, next.catch(() => {}));
  return next;
}

// Daftarkan pemetaan LID yang muncul pada pesan ini.
// Mapping bersifat global: hasilnya langsung berguna untuk Xu Bot juga.
function captureIdentity(m, emitLog, googleUserId) {
  try {
    const rawSender = String(m?.sender || m?.key?.participant || m?.key?.remoteJid || '');
    if (rawSender.endsWith('@lid')) {
      const phone = m?.key?.participantPn || m?.key?.remoteJidAlt || m?.senderPn;
      if (phone && String(phone).endsWith('@s.whatsapp.net')) registerLid(rawSender, phone);
    }
    if (m?.msg?.contextInfo) registerParticipantsFromMetadata(m.msg.contextInfo);
  } catch (identityError) {
    emitLog?.(googleUserId, 'WARN', `[RUNTIME] gagal mendaftarkan LID: ${identityError.message}`);
  }
}

// Inti pemrosesan satu pesan.
async function processMessage({
  client,
  m,
  messageItem,
  googleUserId,
  botDatabase,
  io,
  emitLog,
  adapterVersion,
  botType = DEFAULT_BOT_TYPE
}) {
  const safeType = normalizeBotType(botType);
  if (!SUPPORTED_TYPES.includes(safeType)) {
    return { handled: false, reason: 'UNSUPPORTED_BOT_TYPE', engine: 'legacy' };
  }

  const cleanUserId = String(googleUserId || '').trim();
  if (!cleanUserId) {
    return { handled: false, reason: 'MISSING_USER_ID', engine: 'legacy' };
  }

  captureIdentity(m, emitLog, cleanUserId);

  // Catat pesan masuk ke database (satu berkas untuk user+tipe ini).
  recordIncomingMessage(cleanUserId, safeType, {
    senderJid: normalizeIdentityJid(m?.sender || ''),
    pushName: m?.pushname
  });

  // Cari engine `client.js` milik user.
  const engineInfo = findLegacyEngine(cleanUserId);
  if (!engineInfo) {
    // Tidak ada client.js: mode private bot tenang, tidak membalas apa pun.
    return { handled: false, reason: 'NO_ENGINE_INSTALLED', engine: 'legacy' };
  }

  if (!engineInfo.isLegacy) {
    // Berkas ada tapi bentuknya bukan engine client.js gaya lama.
    emitLog?.(
      cleanUserId,
      'WARN',
      `[PRIVATE BOT] ${engineInfo.fileName} bukan engine gaya client.js. Gunakan handler(client, m, store) atau switch (command).`
    );
    return { handled: false, reason: 'ENGINE_CONTRACT_UNSUPPORTED', engine: 'legacy' };
  }

  // Siapkan objek pesan dengan body yang sudah dinormalisasi LID-nya.
  //
  // PENTING: JANGAN memakai `{ ...m }`. `m` dari system/serialize.js berisi
  // GETTER (command, args, prefix, setting, isPrefix, ...) yang menghitung nilai
  // dari `global.db`. Spread akan MENGEVALUASI getter itu saat runtime berjalan —
  // yaitu SEBELUM legacy-engine mengisi global.db — lalu membekukan hasilnya.
  // Akibatnya `m.command` selalu kosong dan setiap `switch (command) { case ... }`
  // di client.js user tidak pernah cocok.
  //
  // Solusi: salin rantai prototipe + seluruh deskriptor properti (getter ikut
  // terbawa apa adanya), lalu timpa hanya dua field yang memang perlu diubah.
  const normalizedMessage = Object.create(
    Object.getPrototypeOf(m || null),
    Object.getOwnPropertyDescriptors(m || {})
  );
  if ('body' in normalizedMessage || normalizedMessage.body === undefined) {
    Object.defineProperty(normalizedMessage, 'body', {
      value: convertLidText(m?.body || ''),
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  Object.defineProperty(normalizedMessage, 'sender', {
    value: normalizeIdentityJid(m?.sender || ''),
    writable: true,
    enumerable: true,
    configurable: true
  });

  const result = await runLegacyEngine({
    engineInfo,
    client,
    m: normalizedMessage,
    googleUserId: cleanUserId,
    botType: safeType,
    emitLog,
    io,
    botDatabase,
    adapterVersion
  });

  if (result.handled) recordOutgoingMessage(cleanUserId, safeType);
  return result;
}

// Titik masuk yang dipanggil adapter.
export function handleMessage(payload) {
  const { googleUserId, botType = DEFAULT_BOT_TYPE } = payload || {};
  const safeType = normalizeBotType(botType);
  return enqueueProcessing(String(googleUserId || ''), safeType, () =>
    processMessage({ ...payload, botType: safeType })
  );
}

// Ringkasan kondisi runtime untuk dashboard.
export async function getRuntimeStatus(googleUserId, botType = DEFAULT_BOT_TYPE) {
  const safeType = normalizeBotType(botType);
  const db = getDatabase(googleUserId, safeType);
  const engineInfo = findLegacyEngine(googleUserId);
  const jadibotList = listJadibot(googleUserId, safeType);

  return {
    botType: safeType,
    paths: describeBotTypePaths(googleUserId, safeType),
    // Jenis engine: 'client_js' bila ada, selain itu 'belum_ada'.
    engineKind: engineInfo?.isLegacy ? 'client_js' : 'belum_ada',
    engineFile: engineInfo?.fileName || null,
    isEngineInstalled: Boolean(engineInfo),
    isEngineValid: Boolean(engineInfo?.isLegacy),
    engineUpdatedAt: engineInfo ? new Date(engineInfo.mtimeMs).toISOString() : null,
    engineSizeBytes: engineInfo?.size || 0,
    jadibotCount: jadibotList.length,
    jadibotList: jadibotList.slice(0, 10).map((item) => ({
      number: item.number,
      botname: item.botname,
      status: item.status
    })),
    stats: {
      totalMessagesReceived: db.stats.totalMessagesReceived,
      totalMessagesSent: db.stats.totalMessagesSent,
      trackedUsers: Object.keys(db.users).length
    },
    settings: {
      prefix: db.settings.prefix,
      publicMode: db.settings.publicMode
    }
  };
}

// Bersihkan cache saat sesi dihapus.
export function disposeRuntimeCache(googleUserId) {
  for (const key of [...processingChains.keys()]) {
    if (key.startsWith(`${googleUserId}::`)) processingChains.delete(key);
  }
}

// Ekspor untuk pengujian.
export const __internal = { processMessage, captureIdentity };
