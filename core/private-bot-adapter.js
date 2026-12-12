// jembatan sesi baileys multifungsi menuju engine private bot dengan hot-reload dan pelaporan error
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import CONFIG from './config.js';
import { getActivePluginsRegistry } from './plugin-manager.js';
import { registerExtra } from '../system/extra.js';
import serialize from '../system/serialize.js';
import lid from '../system/lid.js';
import store from '../system/store.js';
import initIncomingMessageDatabase from '../system/database.js';
import { reportRuntimeError } from '../system/mapping.js';

const PRIVATE_HANDLER_FILE_PATH = path.resolve(process.cwd(), 'private/client.js');
let cachedPrivateHandlerEntry = null;
let lastReportedPrivateLoadMtime = -1;

// mengambil konfigurasi bawaan private bot langsung dari core/config.js
export function getPrivateBotDefaultConfig() {
  return {
    owner: CONFIG.owner,
    ownername: CONFIG.ownername,
    botname: CONFIG.botname,
    prefix: CONFIG.privateDefaults?.prefix || '#',
    storename: CONFIG.privateDefaults?.storename || 'XU STORE',
    emoticon: CONFIG.emoticon,
    api: CONFIG.api,
    mess: CONFIG.mess
  };
}

// memastikan struktur global.db.privateSetting siap dan terpisah penuh dari setting xu bot
export function ensurePrivateBotGlobalDb(botJid, botDatabase = null) {
  const cleanBotJid = String(botJid || '').trim();
  const defaultCfg = getPrivateBotDefaultConfig();
  const privCfg = botDatabase?.privateSettings || {};

  global.db = global.db || {};
  global.db.users = global.db.users || {};
  global.db.groups = global.db.groups || {};
  global.db.metadata = global.db.metadata || {};
  global.db.sticker = global.db.sticker || {};
  global.db.privateSetting = global.db.privateSetting || {};
  global.db.ai_memory = global.db.ai_memory || {};
  global.db.jadibot = Array.isArray(global.db.jadibot) ? global.db.jadibot : [];
  global.db.vip = Array.isArray(global.db.vip) ? global.db.vip : [];
  global.db.blockcmd = Array.isArray(global.db.blockcmd) ? global.db.blockcmd : [];

  if (!cleanBotJid) return {};

  const existing = global.db.privateSetting[cleanBotJid] || {};
  global.db.privateSetting[cleanBotJid] = {
    ...existing,
    prefix: String(privCfg.prefix || existing.prefix || defaultCfg.prefix || '#').slice(0, 5),
    self: privCfg.self !== undefined ? Boolean(privCfg.self) : Boolean(existing.self ?? false),
    online: privCfg.online !== undefined ? Boolean(privCfg.online) : Boolean(existing.online ?? true),
    antidelete: privCfg.antidelete !== undefined ? Boolean(privCfg.antidelete) : Boolean(existing.antidelete ?? false),
    anticall: privCfg.anticall !== undefined ? Boolean(privCfg.anticall) : Boolean(existing.anticall ?? false),
    autoreadsw: privCfg.autoreadsw !== undefined ? Boolean(privCfg.autoreadsw) : Boolean(existing.autoreadsw ?? false),
    autoreact: privCfg.autoreact !== undefined ? Boolean(privCfg.autoreact) : Boolean(existing.autoreact ?? false),
    antivirtex: privCfg.antivirtex !== undefined ? Boolean(privCfg.antivirtex) : Boolean(existing.antivirtex ?? false),
    forward: privCfg.forward !== undefined ? Boolean(privCfg.forward) : Boolean(existing.forward ?? false),
    target: String(privCfg.target ?? existing.target ?? '').trim(),
    botname: String(privCfg.botName || existing.botname || defaultCfg.botname || 'Surya-AI'),
    storename: String(privCfg.storename || existing.storename || defaultCfg.storename || 'XU STORE'),
    packname: String(privCfg.packname || existing.packname || defaultCfg.botname || 'Xu Core'),
    author: String(privCfg.author || existing.author || defaultCfg.ownername || 'SuryaDev'),
    payment_text: privCfg.paymentText !== undefined ? (privCfg.paymentText || null) : (existing.payment_text ?? null),
    payment_qris: existing.payment_qris ?? null,
    rawqris: existing.rawqris ?? null,
    bannedGroups: Array.isArray(privCfg.bannedGroups)
      ? [...privCfg.bannedGroups]
      : (Array.isArray(existing.bannedGroups) ? [...existing.bannedGroups] : []),
    aiEnabled: privCfg.aiEnabled !== undefined ? Boolean(privCfg.aiEnabled) : Boolean(existing.aiEnabled ?? true),
    aiOnlyOffline: privCfg.aiOnlyOffline !== undefined ? Boolean(privCfg.aiOnlyOffline) : Boolean(existing.aiOnlyOffline ?? true),
    aiName: String(privCfg.aiName || existing.aiName || privCfg.botName || defaultCfg.botname || 'Surya'),
    aiOwnerName: String(privCfg.aiOwnerName || existing.aiOwnerName || defaultCfg.ownername || 'Owner'),
    aiPrompt: String(privCfg.aiPrompt ?? existing.aiPrompt ?? ''),
    caller: Array.isArray(existing.caller) ? existing.caller : [],
    stories: Array.isArray(existing.stories) ? existing.stories : [],
    list: Array.isArray(existing.list) ? existing.list : [],
    aiExcept: Array.isArray(privCfg.aiExcept)
      ? [...privCfg.aiExcept]
      : (Array.isArray(existing.aiExcept) ? existing.aiExcept : [])
  };

  if (!global.db.users[cleanBotJid]) {
    global.db.users[cleanBotJid] = {
      id: cleanBotJid,
      jid: cleanBotJid,
      name: defaultCfg.ownername || 'Owner',
      chat: 0
    };
  }

  return global.db.privateSetting[cleanBotJid];
}

// memuat handler private/client.js dengan hot-reload otomatis saat mtime file berubah
async function loadPrivateBotHandler(forceReload = false) {
  const nowMs = Date.now();
  if (!forceReload && cachedPrivateHandlerEntry && nowMs - cachedPrivateHandlerEntry.checkedAt < 3000) {
    return cachedPrivateHandlerEntry.handlerFn;
  }

  if (!fs.existsSync(PRIVATE_HANDLER_FILE_PATH)) {
    cachedPrivateHandlerEntry = null;
    return null;
  }

  const fileStat = fs.statSync(PRIVATE_HANDLER_FILE_PATH);
  if (!forceReload && cachedPrivateHandlerEntry && cachedPrivateHandlerEntry.mtimeMs === fileStat.mtimeMs) {
    cachedPrivateHandlerEntry.checkedAt = nowMs;
    return cachedPrivateHandlerEntry.handlerFn;
  }

  try {
    const freshModuleUrl = `${pathToFileURL(PRIVATE_HANDLER_FILE_PATH).href}?v=${nowMs}`;
    const mod = await import(freshModuleUrl);
    const handlerFn = mod?.default || null;
    cachedPrivateHandlerEntry = {
      mtimeMs: fileStat.mtimeMs,
      checkedAt: nowMs,
      handlerFn
    };
    lastReportedPrivateLoadMtime = -1;
    return handlerFn;
  } catch (loadErr) {
    if (lastReportedPrivateLoadMtime !== fileStat.mtimeMs) {
      lastReportedPrivateLoadMtime = fileStat.mtimeMs;
      reportRuntimeError('private/client.js', loadErr);
    }
    throw loadErr;
  }
}

// memasang helper extra terpadu dan proteksi anti-call pada soket baileys bersama
export async function attachPrivateBotRuntimeToSocket(client, botDatabase, coreModules = {}, emitLog = null, googleUserId = '') {
  const activeStore = coreModules?.store || store;
  registerExtra(client, activeStore);

  client.ev.on('call', async ([callEvent]) => {
    try {
      if (!callEvent || callEvent.status !== 'offer') return;
      const botId = jidNormalizedUser(client.user?.id || client.user?.jid || '');
      const privSetting = ensurePrivateBotGlobalDb(botId, botDatabase);
      if (!privSetting?.anticall) return;

      const allowedCallers = Array.isArray(privSetting.caller) ? privSetting.caller : [];
      let checkLid = callEvent.from;
      let checkPn = callEvent.callerPn || callEvent.from;

      if (lid.isLidUser(callEvent.from)) {
        checkPn = lid.get(callEvent.from) || checkPn;
      } else {
        checkLid = lid.getLid(callEvent.from) || checkLid;
      }

      const isAllowed = allowedCallers.includes(checkLid) || allowedCallers.includes(checkPn);
      if (!isAllowed) {
        await client.rejectCall(callEvent.id, callEvent.from).catch(() => {});
        if (typeof emitLog === 'function' && googleUserId) {
          emitLog(googleUserId, 'WARN', `[PRIVATE BOT] Panggilan ditolak otomatis dari ${String(callEvent.from).split('@')[0]}.`);
        }
      }
    } catch {
      // abaikan error sementara event panggilan masuk
    }
  });
}

// memproses pesan masuk dan status broadcast via private/client.js beserta context registry plugin
export async function handlePrivateBotIncomingMessage({
  client,
  messageItem,
  botDatabase,
  coreModules = {},
  googleUserId = '',
  emitLog = null,
  onRuntimeError = null
}) {
  try {
    const handlerFn = await loadPrivateBotHandler(false);

    const activeStore = coreModules?.store || store;
    const botJid = jidNormalizedUser(client.user?.id || client.user?.jid || '');
    const privSetting = ensurePrivateBotGlobalDb(botJid, botDatabase);

    initIncomingMessageDatabase(client, messageItem);
    const serializedMsg = await serialize(client, messageItem, activeStore);
    if (!serializedMsg) return;

    if (typeof activeStore.assertMessageList === 'function') {
      activeStore.assertMessageList(serializedMsg);
    }

    const isBannedInPrivate =
      serializedMsg.isGc &&
      Array.isArray(privSetting.bannedGroups) &&
      privSetting.bannedGroups.includes(serializedMsg.chat);

    if (isBannedInPrivate && !serializedMsg.fromMe) {
      return;
    }

    if (typeof handlerFn === 'function') {
      const pluginRegistry = await getActivePluginsRegistry(false).catch(() => ({
        plugins: {},
        commands: [],
        events: {}
      }));
      await handlerFn(client, serializedMsg, activeStore, {
        plugins: pluginRegistry.plugins,
        commands: pluginRegistry.commands,
        events: pluginRegistry.events,
        cfg: getPrivateBotDefaultConfig(),
        setting: privSetting,
        botDatabase,
        googleUserId,
        emitLog
      });
    }

    if (privSetting.autoreadsw && messageItem.key?.remoteJid === 'status@broadcast') {
      if (messageItem.message?.protocolMessage) return;
      await client.readMessages([messageItem.key]).catch(() => {});

      if (privSetting.autoreact && serializedMsg.mtype !== 'reactionMessage' && !messageItem.key.fromMe) {
        const maxAgeMs = 5 * 60 * 1000;
        const msgTsMs = Number(messageItem.messageTimestamp || 0) * 1000;
        if (!msgTsMs || Date.now() - msgTsMs <= maxAgeMs) {
          const participant = messageItem.key.participant || messageItem.key.remoteJid;
          if (participant && !participant.startsWith('status')) {
            const emoticons = getPrivateBotDefaultConfig().emoticon;
            const randomEmoji = emoticons[Math.floor(Math.random() * emoticons.length)] || '❤️';
            await client.sendMessage(
              messageItem.key.remoteJid,
              {
                react: {
                  text: randomEmoji,
                  key: {
                    id: messageItem.key.id,
                    participant,
                    remoteJid: messageItem.key.remoteJid
                  }
                }
              },
              { statusJidList: [participant] }
            ).catch(() => {});
          }
        }
      }
    }
  } catch (privateErr) {
    console.error('[PRIVATE BOT ADAPTER ERROR]', privateErr?.message || privateErr);
    if (typeof emitLog === 'function' && googleUserId) {
      emitLog(googleUserId, 'ERROR', `[PRIVATE BOT] ${privateErr?.message || 'Gagal memproses pesan.'}`);
    }
    if (typeof onRuntimeError === 'function') {
      onRuntimeError('private/client.js', privateErr);
    } else {
      reportRuntimeError('private/client.js', privateErr);
    }
  }
}
