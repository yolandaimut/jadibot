// pengingat audio waktu sholat otomatis untuk grup aktif khusus sesi xu bot
import chalk from 'chalk';
import moment from 'moment-timezone';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import { getJadwalSholat } from '../lib/jadwalsholat.js';
import func from './functions.js';
import socket from './socket.js';
import { sentAdzans, adzanLogs, reportRuntimeError } from './mapping.js';

const PRAYER_THUMBS = {
  subuh: 'https://telegra.ph/file/b666be3c20c68d9bd0139.jpg',
  dzuhur: 'https://telegra.ph/file/5295095dad53783b9cd64.jpg',
  ashar: 'https://telegra.ph/file/c0e1948ad75a2cba22845.jpg',
  maghrib: 'https://telegra.ph/file/0082ad9c0e924323e08a6.jpg',
  isya: 'https://telegra.ph/file/fd141833a983afa0a8412.jpg'
};

// mengambil daftar soket xu bot yang aktif terhubung tanpa melibatkan sesi private bot
function getConnectedXuBotSockets() {
  const xuList = typeof socket.listActive === 'function'
    ? socket.listActive('xu_bot').map((entry) => entry.socket)
    : socket.getAllSockets().filter((s) => s?._xuBotType !== 'private_bot');

  return xuList.filter((s) => {
    const isConnected = s?.ws?.socket?.readyState === 1 || s?.ws?.isOpen;
    return Boolean(s?.user?.id && isConnected);
  });
}

// mengirim audio adzan beserta kartu pratinjau waktu sholat ke grup target
const executeAdzanAction = async (sock, groupId, waktu, azanAudio, city, metadata) => {
  const expiration = Number(metadata?.ephemeralDuration || 86400);

  await sock.sendMessage(
    groupId,
    {
      audio: {
        url: `https://raw.githubusercontent.com/Jabalsurya2105/database/master/adzan/${azanAudio}`
      },
      mimetype: 'audio/mp4',
      contextInfo: {
        externalAdReply: {
          title: `Waktu ${waktu} telah tiba, ambillah air wudhu dan segeralah sholat.`,
          body: `untuk wilayah ${city} dan sekitarnya`,
          mediaType: 1,
          previewType: 'PHOTO',
          sourceUrl: '',
          thumbnailUrl: PRAYER_THUMBS[waktu],
          renderLargerThumbnail: true
        }
      }
    },
    {
      quoted: null,
      ephemeralExpiration: expiration
    }
  );
};

// memeriksa jadwal sholat per kota untuk grup autosholat dan melaporkan error ke inspector website
const checkPrayerTime = async () => {
  try {
    const groupData = Object.entries(global.db?.groups || {}).filter(
      ([, group]) => group && !group.banned && group.autosholat
    );
    if (groupData.length === 0) return false;

    const socketsToCheck = getConnectedXuBotSockets();
    if (socketsToCheck.length === 0) return false;

    const now = moment.tz('Asia/Jakarta');
    const timeNow = now.format('HH:mm');
    const nowTimestamp = Date.now();
    const prayerSlots = ['subuh', 'dzuhur', 'ashar', 'maghrib', 'isya'];

    for (const [groupId, group] of groupData) {
      const targetCity = group.city || 'semarang';
      const citySchedule = await getJadwalSholat(targetCity).catch(() => null);
      if (!citySchedule || citySchedule.status === false) continue;

      for (const waktu of prayerSlots) {
        const prayerTime = citySchedule[waktu];
        if (typeof prayerTime !== 'string' || timeNow !== prayerTime) continue;

        const adzanEventId = `${groupId}-${waktu}-${prayerTime}`;
        const lastSentTimestamp = sentAdzans.get(adzanEventId) || 0;
        if (nowTimestamp - lastSentTimestamp < 60 * 1000) continue;

        sentAdzans.set(adzanEventId, nowTimestamp);

        const metadata = global.db?.metadata?.[groupId];
        if (!metadata || !Array.isArray(metadata.participants)) {
          sentAdzans.delete(adzanEventId);
          continue;
        }

        const capableSockets = [];
        for (const sock of socketsToCheck) {
          const sockJid = jidNormalizedUser(sock.user.id);
          const botSetting = global.db?.setting?.[sockJid] || {};
          if (botSetting.maintenance) continue;
          if (Array.isArray(botSetting.bannedGroups) && botSetting.bannedGroups.includes(groupId)) continue;

          const botParticipant = metadata.participants.find((p) => p?.id && jidNormalizedUser(p.id) === sockJid);
          if (!botParticipant) continue;

          const isAdmin = botParticipant.admin === 'admin' || botParticipant.admin === 'superadmin';
          const isGroupClosed = metadata.announce === true;
          if (!isGroupClosed || isAdmin) {
            capableSockets.push({ sock, isAdmin });
          }
        }

        capableSockets.sort((a, b) => (a.isAdmin === b.isAdmin ? 0 : a.isAdmin ? -1 : 1));

        if (capableSockets.length === 0) {
          sentAdzans.delete(adzanEventId);
          if (nowTimestamp - (adzanLogs.get(adzanEventId) || 0) > 60000) {
            console.log(chalk.yellow(`[ADZAN SKIP] "${waktu}" -> "${metadata.subject || groupId}" | Admin/akses tidak mencukupi.`));
            adzanLogs.set(adzanEventId, nowTimestamp);
          }
          continue;
        }

        const azanAudio = waktu === 'subuh' ? 'azan-subuh.m4a' : 'azan.m4a';
        let sentSuccessfully = false;
        let lastError = null;

        for (const { sock: targetSocket } of capableSockets) {
          try {
            if (targetSocket.ws?.socket && targetSocket.ws.socket.readyState !== 1) {
              throw new Error('WebSocket not open');
            }

            await executeAdzanAction(targetSocket, groupId, waktu, azanAudio, targetCity, metadata);

            const botLabel = targetSocket.user?.name || targetSocket.user?.id.split(':')[0] || 'xu-bot';
            func.logAndWrite('adzan', `Success: ${waktu} to ${groupId} at ${prayerTime} via ${botLabel}`);
            sentSuccessfully = true;
            break;
          } catch (error) {
            lastError = error;
          }
        }

        if (!sentSuccessfully) {
          sentAdzans.delete(adzanEventId);
          func.logAndWrite('adzan', `Failed: ${adzanEventId} | Last Error: ${lastError?.message}`, 'red');
          if (lastError) reportRuntimeError('system/adzan.js (sendAdzan)', lastError);
        }
      }
    }

    const cleanupThreshold = 5 * 60 * 1000;
    for (const [id, timestamp] of sentAdzans.entries()) {
      if (nowTimestamp - timestamp > cleanupThreshold) {
        sentAdzans.delete(id);
      }
    }

    return true;
  } catch (error) {
    console.error(chalk.red(`[ADZAN FATAL] ${error?.stack || error?.message || error}`));
    func.logAndWrite('adzan', `Fatal Error: ${error.message}`, 'red');
    reportRuntimeError('system/adzan.js (checkPrayerTime)', error);
    return false;
  }
};

export default checkPrayerTime;
