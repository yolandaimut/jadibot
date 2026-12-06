// inisialisasi otomatis entitas user, grup, dan pengaturan bot pada setiap pesan masuk
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import NodeCache from 'node-cache';
import lid from './lid.js';
import models from './models.js';

const processedDbCache = new NodeCache({ stdTTL: 300, checkperiod: 60 });

// memvalidasi kecocokan tipe data dengan bypass khusus untuk nilai PERMANENT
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

// melengkapi properti yang belum ada pada target berdasarkan skema default secara rekursif
function syncSchemaDefaults(target, template, custom = {}) {
  if (!template || typeof template !== 'object') return;

  Object.keys(template).forEach((key) => {
    const defaultValue = template[key];
    const type = Array.isArray(defaultValue) ? 'array' : typeof defaultValue;

    if (!(key in target) || !isType(target[key], type)) {
      target[key] = typeof defaultValue === 'object' && defaultValue !== null
        ? JSON.parse(JSON.stringify(defaultValue))
        : defaultValue;
    } else if (type === 'object' && defaultValue !== null) {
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

// memastikan entri user, grup, dan setting bot selalu siap pakai pada global.db
export default function initIncomingMessageDatabase(client, chat) {
  if (!chat || !chat.key) return;

  const msgId = chat.key.id;
  if (msgId && processedDbCache.has(msgId)) return;
  if (msgId) processedDbCache.set(msgId, true);

  if (chat.key.remoteJid === 'status@broadcast') return;

  const chatId = lid.resolveChatJid(client, chat.key) || chat.key.remoteJid || '';
  const botId = jidNormalizedUser(client?.user?.id || client?.user?.jid || '');
  const userId = lid.getSenderJid(client, chat.key) || '';
  const pushname = chat.pushName || '-';

  if (!global.db) global.db = {};
  if (!global.db.users) global.db.users = {};
  if (!global.db.groups) global.db.groups = {};
  if (!global.db.setting) global.db.setting = {};
  if (!global.db.metadata) global.db.metadata = {};

  if (/^\d.*(@s\.whatsapp\.net)$/.test(userId)) {
    const existingUser = global.db.users[userId];
    if (existingUser) {
      syncSchemaDefaults(existingUser, models.users);
    } else {
      const jakartaDate = new Date().toLocaleDateString('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      });
      global.db.users[userId] = {
        ...JSON.parse(JSON.stringify(models.users || {})),
        id: userId,
        jid: userId,
        name: pushname,
        date: jakartaDate
      };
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
