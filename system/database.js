// inisialisasi otomatis entitas user, grup, dan pengaturan bot terisolasi per googleUserId
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import NodeCache from 'node-cache';
import lid from './lid.js';
import models from './models.js';
import { reportRuntimeError } from './mapping.js';
import {
  resolveGoogleUserIdFromClient,
  runWithTenantContext,
  scheduleTenantRuntimeSave
} from './tenant-context.js';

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

// memastikan entri user, chat, grup, dan setting siap pakai pada bucket googleUserId milik pemilik bot
export default function initIncomingMessageDatabase(client, chat, opts = {}) {
  try {
    if (!chat || !chat.key) return;
    if (chat.key.remoteJid === 'status@broadcast') return;

    const botId = jidNormalizedUser(client?.user?.id || client?.user?.jid || '');
    const ownerUserId = resolveGoogleUserIdFromClient(client, opts.ownerUserId);
    const msgId = chat.key.id;
    const cacheKey = msgId ? `${ownerUserId || botId || 'bot'}:${msgId}` : '';

    if (cacheKey && processedDbCache.has(cacheKey)) return;
    if (cacheKey) processedDbCache.set(cacheKey, true);

    const executeInit = () => {
      const chatId = opts.chatJid || lid.resolveChatJid(client, chat.key) || chat.key.remoteJid || '';
      const rawUserId = opts.senderJid || lid.getSenderJid(client, chat.key) || '';
      const userId = lid.isLidUser(rawUserId) ? (lid.get(rawUserId) || '') : rawUserId;
      const pushname = String(chat.pushName || '').trim().slice(0, 80);

      if (!global.db) global.db = {};
      if (!global.db.setting) global.db.setting = {};
      if (!global.db.metadata) global.db.metadata = {};
      if (!global.db.pcstatus) global.db.pcstatus = {};

      let hasTenantMutation = false;

      if (/^\d+@s\.whatsapp\.net$/i.test(userId)) {
        const fallbackNum = userId.split('@')[0];
        const jakartaDate = new Date().toLocaleDateString('id-ID', {
          timeZone: 'Asia/Jakarta',
          day: 'numeric',
          month: 'long',
          year: 'numeric'
        });
        const defaultLimit = Math.max(1, Number(opts.defaultLimit ?? models.users?.limit ?? 15) || 15);

        let userRecord = global.db.users[userId];
        if (userRecord && typeof userRecord === 'object') {
          syncSchemaDefaults(userRecord, models.users);
          delete userRecord.status_per_bot;
          userRecord.id = userId;
          userRecord.jid = userId;
          if (!userRecord.date) userRecord.date = jakartaDate;
          if (pushname && pushname !== '-' && (!userRecord.name || userRecord.name === '-' || userRecord.name === fallbackNum)) {
            userRecord.name = pushname;
          }
          hasTenantMutation = true;
        } else {
          userRecord = {
            ...JSON.parse(JSON.stringify(models.users || {})),
            id: userId,
            jid: userId,
            limit: defaultLimit,
            name: pushname || fallbackNum,
            date: jakartaDate
          };
          global.db.users[userId] = userRecord;
          hasTenantMutation = true;
        }
      }

      if (chatId && /(@s\.whatsapp\.net|@g\.us)$/i.test(chatId)) {
        const existingChat = global.db.chats[chatId];
        if (existingChat && typeof existingChat === 'object') {
          syncSchemaDefaults(existingChat, models.chats);
        } else {
          global.db.chats[chatId] = JSON.parse(JSON.stringify(models.chats || { chat: 0, lastseen: 0, data: {} }));
        }
        hasTenantMutation = true;
      }

      if (chatId.endsWith('@g.us')) {
        const existingGroup = global.db.groups[chatId];
        if (existingGroup && typeof existingGroup === 'object') {
          syncSchemaDefaults(existingGroup, models.groups);
          delete existingGroup.status_per_bot;
          if (!existingGroup.jid) existingGroup.jid = chatId;
        } else {
          const metadata = global.db.metadata[chatId] || {};
          global.db.groups[chatId] = {
            ...JSON.parse(JSON.stringify(models.groups || {})),
            jid: chatId,
            name: metadata?.subject || '',
            owner: metadata?.owner || ''
          };
        }
        hasTenantMutation = true;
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

      if (hasTenantMutation && ownerUserId) {
        scheduleTenantRuntimeSave(ownerUserId);
      }
    };

    if (ownerUserId) {
      runWithTenantContext(ownerUserId, executeInit);
    } else {
      executeInit();
    }
  } catch (err) {
    console.error('[SYSTEM DATABASE ERROR]', err?.stack || err);
    reportRuntimeError('system/database.js', err);
  }
}
