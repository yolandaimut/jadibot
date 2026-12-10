// pemulihan pesan terhapus di grup dengan deteksi admin-revoke berbasis pn dan anti duplikat lintas bot
import NodeCache from 'node-cache';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import { isAnyBot } from './utils.js';
import lid from './lid.js';
import { reportRuntimeError } from './mapping.js';

const messageCache = new NodeCache({ stdTTL: 20, checkperiod: 10 });

// menormalkan jid aktor menjadi pn @s.whatsapp.net agar perbandingan pengirim dan penghapus akurat
function resolveActorPn(rawJid = '', altJid = '') {
  const candidates = [altJid, rawJid].filter((val) => typeof val === 'string' && val.trim());
  for (const candidate of candidates) {
    const normalized = jidNormalizedUser(candidate);
    if (lid.isPnUser(normalized)) return normalized;
  }
  for (const candidate of candidates) {
    const normalized = jidNormalizedUser(candidate);
    if (lid.isLidUser(normalized)) {
      const mapped = lid.get(normalized);
      if (mapped) return jidNormalizedUser(mapped);
      return normalized;
    }
  }
  return '';
}

// menangani event protocolMessage revoke dan meneruskan error runtime ke inspector website
const antiDeleteHandler = async (client, revokeEvent, deletedMessage) => {
  try {
    if (!client || !deletedMessage || !revokeEvent) return;

    const deletedKey = deletedMessage.key || {};
    const revokeKey = revokeEvent.key || {};
    const msgId = deletedKey.id;
    const chatId = deletedKey.remoteJid || revokeKey.remoteJid;

    if (!msgId || !chatId) return;

    const isGroup = chatId.endsWith('@g.us');
    const botJid = jidNormalizedUser(client.user?.jid || client.user?.id || '');
    const botSetting = botJid ? (global.db?.setting?.[botJid] || {}) : {};
    const groupData = global.db?.groups?.[chatId] || {};

    if (botSetting.maintenance) return;
    if (isGroup && (groupData.banned || (Array.isArray(botSetting.bannedGroups) && botSetting.bannedGroups.includes(chatId)))) {
      return;
    }
    if (isGroup && !groupData.antidelete) return;
    if (!isGroup) return;

    const originalSender = resolveActorPn(
      deletedKey.participant || deletedKey.remoteJid,
      deletedKey.participantPn || deletedKey.participantAlt || deletedKey.senderPn || deletedKey.remoteJidAlt
    );

    const deleterJid = resolveActorPn(
      revokeKey.participant || revokeEvent.participant || originalSender,
      revokeKey.participantPn || revokeKey.participantAlt || revokeKey.senderPn
    ) || originalSender;

    if (deletedKey.fromMe === true || isAnyBot(originalSender)) return;
    if (revokeKey.fromMe === true || isAnyBot(deleterJid)) return;

    // abaikan jika pesan dihapus oleh admin grup dan bukan oleh pengirim aslinya
    if (isGroup && originalSender && deleterJid && deleterJid !== originalSender) {
      return;
    }

    const dedupeKey = `anti_${chatId}_${msgId}`;
    if (messageCache.has(dedupeKey)) return;
    messageCache.set(dedupeKey, true, 20);

    const ephemeralExpiration = Number(groupData.expiration || 86400);

    if (typeof client.copyNForward === 'function') {
      await client.copyNForward(chatId, deletedMessage, false, {
        quoted: deletedMessage,
        ephemeralExpiration
      });
    } else {
      await client.sendMessage(
        chatId,
        { forward: deletedMessage },
        { quoted: deletedMessage, ephemeralExpiration }
      );
    }
  } catch (err) {
    console.error('[ANTI-DELETE ERROR]', err?.stack || err?.message || err);
    reportRuntimeError('system/antidelete.js', err);
  }
};

export default antiDeleteHandler;