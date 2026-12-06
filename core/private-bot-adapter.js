// jembatan sesi baileys multifungsi menuju engine private bot berbasis config.js terpadu
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import CONFIG from './config.js';
import { registerExtra } from '../system/extra.js';
import serialize from '../system/serialize.js';
import lid from '../system/lid.js';
import store from '../system/store.js';
import initIncomingMessageDatabase from '../system/database.js';

let cachedPrivateHandlerFn = null;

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

// memastikan struktur global.db dan pengaturan sesi bot siap untuk private/client.js
export function ensurePrivateBotGlobalDb(botJid, botDatabase = null) {
  const cleanBotJid = String(botJid || '').trim();
  const defaultCfg = getPrivateBotDefaultConfig();
  const dbSettings = botDatabase?.settings || {};
  const privCfg = dbSettings.privateConfig || {};

  global.db = global.db || {};
  global.db.users = global.db.users || {};
  global.db.groups = global.db.groups || {};
  global.db.sticker = global.db.sticker || {};
  global.db.setting = global.db.setting || {};
  global.db.ai_memory = global.db.ai_memory || {};
  global.db.jadibot = Array.isArray(global.db.jadibot) ? global.db.jadibot : [];
  global.db.vip = Array.isArray(global.db.vip) ? global.db.vip : [];
  global.db.blockcmd = Array.isArray(global.db.blockcmd) ? global.db.blockcmd : [];

  if (!cleanBotJid) return {};

  const existing = global.db.setting[cleanBotJid] || {};
  global.db.setting[cleanBotJid] = {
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
    botname: String(dbSettings.botName || existing.botname || defaultCfg.botname || 'Surya-AI'),
    storename: String(privCfg.storename || existing.storename || defaultCfg.storename || 'XU STORE'),
    packname: String(dbSettings.packname || existing.packname || defaultCfg.botname || 'Xu Core'),
    author: String(dbSettings.author || existing.author || defaultCfg.ownername || 'SuryaDev'),
    payment_text: privCfg.paymentText !== undefined ? (privCfg.paymentText || null) : (existing.payment_text ?? null),
    payment_qris: existing.payment_qris ?? null,
    rawqris: existing.rawqris ?? null,
    caller: Array.isArray(existing.caller) ? existing.caller : [],
    stories: Array.isArray(existing.stories) ? existing.stories : [],
    list: Array.isArray(existing.list) ? existing.list : [],
    aiExcept: Array.isArray(existing.aiExcept) ? existing.aiExcept : []
  };

  if (!global.db.users[cleanBotJid]) {
    global.db.users[cleanBotJid] = {
      id: cleanBotJid,
      jid: cleanBotJid,
      name: defaultCfg.ownername || 'Owner',
      chat: 0
    };
  }

  return global.db.setting[cleanBotJid];
}

// memuat handler private/client.js sekali lalu menyimpannya di cache memori
async function loadPrivateBotHandler() {
  if (!cachedPrivateHandlerFn) {
    const mod = await import('../private/client.js');
    cachedPrivateHandlerFn = mod.default;
  }
  return cachedPrivateHandlerFn;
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

// memproses pesan masuk dan status broadcast via private/client.js dengan serializer terpadu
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
    const handlerFn = await loadPrivateBotHandler();
    const activeStore = coreModules?.store || store;
    const botJid = jidNormalizedUser(client.user?.id || client.user?.jid || '');
    const privSetting = ensurePrivateBotGlobalDb(botJid, botDatabase);

    initIncomingMessageDatabase(client, messageItem);
    const serializedMsg = serialize(client, messageItem, activeStore);
    if (!serializedMsg) return;

    if (typeof activeStore.assertMessageList === 'function') {
      activeStore.assertMessageList(serializedMsg);
    }

    if (typeof handlerFn === 'function') {
      await handlerFn(client, serializedMsg, activeStore);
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
    }
  }
}