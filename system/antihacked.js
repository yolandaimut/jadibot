// proteksi anti-hacked grup terhadap promote, demote, dan kick ilegal lintas sesi xu bot
import { WAMessageStubType, jidNormalizedUser } from '@whiskeysockets/baileys';
import func from './functions.js';
import utils from './utils.js';
import socket from './socket.js';
import lid from './lid.js';
import { reportRuntimeError } from './mapping.js';

// memeriksa apakah target terdaftar sebagai admin atau superadmin di daftar peserta grup
function checkIsAdmin(participants, targetJid) {
  if (!Array.isArray(participants) || !targetJid) return false;
  const cleanTarget = jidNormalizedUser(targetJid);
  const targetDigits = cleanTarget.split('@')[0].replace(/\D/g, '');

  return participants.some((p) => {
    const pid = p?.id ? jidNormalizedUser(p.id) : '';
    const pn = lid.getPhoneNumber(p);
    const isMatched =
      pid === cleanTarget ||
      pn === cleanTarget ||
      (targetDigits && p?.phoneNumber && String(p.phoneNumber).replace(/\D/g, '') === targetDigits);
    return isMatched && (p.admin === 'admin' || p.admin === 'superadmin');
  });
}

// memeriksa apakah target masih berada di dalam daftar peserta grup
function checkIsMember(participants, targetJid) {
  if (!Array.isArray(participants) || !targetJid) return false;
  const cleanTarget = jidNormalizedUser(targetJid);
  const targetDigits = cleanTarget.split('@')[0].replace(/\D/g, '');

  return participants.some((p) => {
    const pid = p?.id ? jidNormalizedUser(p.id) : '';
    const pn = lid.getPhoneNumber(p);
    return (
      pid === cleanTarget ||
      pn === cleanTarget ||
      (targetDigits && p?.phoneNumber && String(p.phoneNumber).replace(/\D/g, '') === targetDigits)
    );
  });
}

// mengambil daftar soket xu bot yang sedang terhubung aktif dari registri socket.js
function getActiveXuBotSockets() {
  const entries = typeof socket.listActive === 'function'
    ? socket.listActive('xu_bot').map((entry) => entry.socket)
    : socket.getAllSockets().filter((s) => s?._xuBotType !== 'private_bot');

  return entries.filter((s) => {
    const isConnected = s?.ws?.socket?.readyState === 1 || s?.ws?.isOpen;
    return Boolean(s?.user?.id && isConnected);
  });
}

// mengeksekusi tindakan pertahanan grup dan melaporkan error runtime ke inspector website
const handleAntiHacked = async (client, chat, context = {}) => {
  const {
    chatId,
    jid,
    affectedJids = [],
    bot,
    expiration = 86400,
    adminIdentifier = '',
    groups = {},
    formatParticipantsAsMentions
  } = context;

  if (!client || !chatId || !jid || !groups?.antihacked) return;

  const normalizedActor = jidNormalizedUser(jid);
  const normalizedOwner = groups.owner ? jidNormalizedUser(groups.owner) : '';
  const normalizedBot = bot ? jidNormalizedUser(bot) : jidNormalizedUser(client.user?.jid || client.user?.id || '');
  const normalizedAffected = (Array.isArray(affectedJids) ? affectedJids : [])
    .filter(Boolean)
    .map((id) => jidNormalizedUser(id));

  if (normalizedOwner && normalizedActor === normalizedOwner) return;
  if (utils.isAnyBot(normalizedActor)) return;

  const relevantStubTypes = [
    WAMessageStubType.GROUP_PARTICIPANT_PROMOTE,
    WAMessageStubType.GROUP_PARTICIPANT_DEMOTE,
    WAMessageStubType.GROUP_PARTICIPANT_REMOVE
  ];
  if (!relevantStubTypes.includes(chat?.messageStubType)) return;

  const except = [...normalizedAffected, normalizedActor];
  const formatMentions = typeof formatParticipantsAsMentions === 'function'
    ? formatParticipantsAsMentions
    : (arr) => arr.map((id) => `@${String(id).split('@')[0]}`).join(', ');

  try {
    const participantsMetadata = global.db?.metadata?.[chatId]?.participants || [];
    const isBotAdminRealTime = checkIsAdmin(participantsMetadata, normalizedBot);

    switch (chat.messageStubType) {
      case WAMessageStubType.GROUP_PARTICIPANT_PROMOTE: {
        if (except.includes(normalizedBot) || !isBotAdminRealTime) return;

        await client.sendMessage(
          chatId,
          {
            text: `⚠️ *ANTI HACKED SYSTEM*\n\n${adminIdentifier} terdeteksi menaikkan jabatan ${formatMentions(normalizedAffected)} secara ilegal.\n\nSistem membatalkan pengangkatan admin tersebut dan mencabut jabatan admin pelaku!`,
            mentions: except
          },
          { ephemeralExpiration: expiration }
        ).catch(() => {});

        await func.delay(1500);
        await client.groupParticipantsUpdate(chatId, [normalizedActor, ...normalizedAffected], 'demote').catch(() => {});
        break;
      }

      case WAMessageStubType.GROUP_PARTICIPANT_DEMOTE: {
        if (except.includes(normalizedBot) || !isBotAdminRealTime) return;

        await client.sendMessage(
          chatId,
          {
            text: `⚠️ *ANTI HACKED SYSTEM*\n\n${adminIdentifier} terdeteksi menurunkan jabatan ${formatMentions(normalizedAffected)} sebagai member. Bot mempromosikan kembali mereka dan mencabut jabatan admin pelaku.`,
            mentions: except
          },
          { ephemeralExpiration: expiration }
        ).catch(() => {});

        await client.groupParticipantsUpdate(chatId, [normalizedActor], 'demote').catch(() => {});
        await func.delay(2000);
        await client.groupParticipantsUpdate(chatId, normalizedAffected, 'promote').catch(() => {});
        break;
      }

      case WAMessageStubType.GROUP_PARTICIPANT_REMOVE: {
        const isKickingBot = normalizedAffected.some((id) => utils.isAnyBot(id));

        if (isKickingBot) {
          const activeXuSockets = getActiveXuBotSockets();
          let executorSock = null;
          let freshParticipants = [];

          for (const sock of activeXuSockets) {
            const sockJid = jidNormalizedUser(sock.user.id);
            if (normalizedAffected.includes(sockJid)) continue;

            try {
              const participatingGroups = await sock.groupFetchAllParticipating();
              const groupMeta = participatingGroups?.[chatId];
              if (!groupMeta) continue;

              if (checkIsAdmin(groupMeta.participants, sockJid)) {
                executorSock = sock;
                freshParticipants = groupMeta.participants || [];
                break;
              }
            } catch {
              continue;
            }
          }

          if (executorSock) {
            global.db = global.db || {};
            global.db.antihack_cache = global.db.antihack_cache || {};
            const now = Date.now();

            if (!global.db.antihack_cache[chatId] || now - global.db.antihack_cache[chatId] > 10000) {
              global.db.antihack_cache[chatId] = now;

              if (checkIsMember(freshParticipants, normalizedActor)) {
                await executorSock.sendMessage(
                  chatId,
                  {
                    text: `*BOT ATTACK DETECTED*\n\n${adminIdentifier} terdeteksi mengeluarkan bot dari grup secara paksa! Sistem keamanan darurat diambil alih oleh bot cadangan.\n\nPelaku dicopot jabatannya dan langsung dikeluarkan!`,
                    mentions: except
                  },
                  { ephemeralExpiration: expiration }
                ).catch(() => {});

                await executorSock.groupParticipantsUpdate(chatId, [normalizedActor], 'demote').catch(() => {});
                await func.delay(1000);
                await executorSock.groupParticipantsUpdate(chatId, [normalizedActor], 'remove').catch(() => {});
              }
            }
          }
        } else {
          if (except.includes(normalizedBot) || !isBotAdminRealTime) return;

          await client.sendMessage(
            chatId,
            {
              text: `⚠️ *ANTI HACKED SYSTEM*\n\n${adminIdentifier} terdeteksi mengeluarkan ${formatMentions(normalizedAffected)} secara ilegal! Bot mencabut jabatan admin pelaku.`,
              mentions: except
            },
            { ephemeralExpiration: expiration }
          ).catch(() => {});

          await func.delay(1000);
          await client.groupParticipantsUpdate(chatId, [normalizedActor], 'demote').catch(() => {});
        }
        break;
      }

      default:
        break;
    }
  } catch (error) {
    func.logAndWrite('error', `Anti-Hacked Error: ${error.message}`, 'red');
    reportRuntimeError('system/antihacked.js', error);
  }
};

export default handleAntiHacked;
