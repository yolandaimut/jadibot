// inisialisasi otomatis entitas user, grup, dan pengaturan bot mengacu penuh ke models.js
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import NodeCache from 'node-cache';
import lid from './lid.js';
import models from './models.js';

const processedDbCache = new NodeCache({ stdTTL: 300, checkperiod: 60 });

// memvalidasi kecocokan tipe data dengan bypass khusus untuk nilai PERMANENT dan null
function isType(val, type) {
  const typeCheckers = {
    number: (v) => (typeof v === 'number' && !isNaN(v)) || v === 'PERMANENT',
    string: (v) => typeof v === 'string',
    object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
    boolean: (v) => typeof v === 'boolean',
    array: (v) => Array.isArray(v)
  };
  return typeCheckers[type] ? typeCheckers[type](val) : false;
}

// melengkapi properti yang belum ada pada target berdasarkan skema models.js secara rekursif
function syncSchemaDefaults(target, template, custom = {}) {
  if (!template || typeof template !== 'object') return;

  Object.keys(template).forEach((key) => {
    const defaultValue = template[key];

    if (defaultValue === null) {
      if (!(key in target)) target[key] = null;
      return;
    }

    const type = Array.isArray(defaultValue) ? 'array' : typeof defaultValue;

    if (!(key in target) || !isType(target[key], type)) {
      target[key] = typeof defaultValue === 'object'
        ? JSON.parse(JSON.stringify(defaultValue))
        : defaultValue;
    } else if (type === 'object') {
      syncSchemaDefaults(target[key], defaultValue);
    }
  });

  if (custom && typeof custom === 'object') {
    Object.keys(custom).forEach((key) => {
      if (!(key in target)) {
        target[key] = typeof custom[key] === 'object' && custom[key] !== null
          ? JSON.parse(JSON.stringify(custom[key]))
          : custom[key];
      }
    });
  }
}

// memastikan entri user pn, lazy upgrade dari private bot ke xu bot, status_per_bot, grup, dan setting siap pakai
export default function initIncomingMessageDatabase(client, chat, opts = {}) {
  if (!chat || !chat.key) return;
  if (chat.key.remoteJid === 'status@broadcast') return;

  const botId = jidNormalizedUser(client?.user?.id || client?.user?.jid || '');
  const ownerUserId = String(opts.ownerUserId || client?._xuOwnerId || '').trim();
  const msgId = chat.key.id;
  const cacheKey = msgId ? `${ownerUserId || botId || 'bot'}:${msgId}` : '';

  if (cacheKey && processedDbCache.has(cacheKey)) return;
  if (cacheKey) processedDbCache.set(cacheKey, true);

  const chatId = opts.chatJid || lid.resolveChatJid(client, chat.key) || chat.key.remoteJid || '';
  const rawUserId = opts.senderJid || lid.getSenderJid(client, chat.key) || '';
  const userId = lid.isLidUser(rawUserId) ? (lid.get(rawUserId) || '') : rawUserId;
  const pushname = String(chat.pushName || '').trim().slice(0, 80);

  if (!global.db) global.db = {};
  if (!global.db.users) global.db.users = {};
  if (!global.db.groups) global.db.groups = {};
  if (!global.db.setting) global.db.setting = {};
  if (!global.db.metadata) global.db.metadata = {};

  if (/^\d+@s\.whatsapp\.net$/i.test(userId)) {
    const fallbackNum = userId.split('@')[0];
    const jakartaDate = new Date().toLocaleDateString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });

    let userRecord = global.db.users[userId];
    if (userRecord && typeof userRecord === 'object') {
      syncSchemaDefaults(userRecord, models.users);
      userRecord.id = userId;
      userRecord.jid = userId;
      if (!userRecord.date) userRecord.date = jakartaDate;
      if (pushname && pushname !== '-' && (!userRecord.name || userRecord.name === '-' || userRecord.name === fallbackNum)) {
        userRecord.name = pushname;
      }
    } else {
      userRecord = {
        ...JSON.parse(JSON.stringify(models.users || {})),
        id: userId,
        jid: userId,
        name: pushname || fallbackNum,
        date: jakartaDate
      };
      global.db.users[userId] = userRecord;
    }

    if (ownerUserId) {
      const defaultLimit = Math.max(1, Number(opts.defaultLimit ?? models.users?.limit ?? 15) || 15);
      if (!userRecord.status_per_bot || typeof userRecord.status_per_bot !== 'object') {
        userRecord.status_per_bot = {};
      }
      if (!userRecord.status_per_bot[ownerUserId]) {
        userRecord.status_per_bot[ownerUserId] = {
          limit: typeof userRecord.limit === 'number' ? userRecord.limit : defaultLimit,
          premium: Boolean(userRecord.premium),
          banned: Boolean(userRecord.banned),
          updatedAt: Date.now()
        };
      }
    }
  }

  if (chatId.endsWith('@g.us')) {
    const existingGroup = global.db.groups[chatId];
    if (existingGroup) {
      syncSchemaDefaults(existingGroup, models.groups);
    } else {
      const metadata = global.db.metadata[chatId] || {};
      global.db.groups[chatId] = {
        ...JSON.parse(JSON.stringify(models.groups || {})),
        jid: chatId,
        name: metadata?.subject || '',
        owner: metadata?.owner || ''
      };
    }
  }

  if (botId) {
    const existingSetting = global.db.setting[botId];
    if (existingSetting) {
      syncSchemaDefaults(existingSetting, models.settings);
    } else {
      global.db.setting[botId] = {
        owner: botId,
        ...JSON.parse(JSON.stringify(models.settings || {}))
      };
    }
  }
}