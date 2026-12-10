// eksekutor alarm terjadwal grup dan waktu ibadah dinamis khusus sesi xu bot aktif
import chalk from 'chalk';
import moment from 'moment-timezone';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import { getJadwalSholat } from '../lib/jadwalsholat.js';
import func from './functions.js';
import socket from './socket.js';
import utils from './utils.js';
import { processedAlarms, alarmLogs, reportRuntimeError } from './mapping.js';

const fstatus = {
  key: {
    participant: '0@s.whatsapp.net',
    remoteJid: '0@s.whatsapp.net'
  },
  message: {
    conversation: 'ALARM NOTIFICATION'
  }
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

// mengeksekusi aksi buka atau tutup grup lalu mengirim pesan alarm ke grup target
const executeAlarmAction = async (sock, data, groupId, metadata, isBotAdmin) => {
  const announceAction = {
    close: 'announcement',
    open: 'not_announcement'
  }[data.announce];

  const text = String(data.textAlarm || '').trim();
  const mentions = data.tagAll && Array.isArray(metadata?.participants)
    ? metadata.participants.map((x) => x.id).filter(Boolean)
    : [];
  const expiration = Number(metadata?.ephemeralDuration || 0);

  if (['announcement', 'not_announcement'].includes(announceAction) && isBotAdmin) {
    if (announceAction === 'not_announcement') {
      await utils.openGroup(sock, groupId);
    } else {
      await utils.closeGroup(sock, groupId);
    }
    await func.delay(1000);
  }

  await sock.sendMessage(
    groupId,
    { text, mentions },
    { quoted: fstatus, ephemeralExpiration: expiration }
  );
};

// memilih soket xu bot terbaik untuk eksekusi alarm dan meneruskan error ke inspector website
const scheduleTaskAlarm = async (_mainClient, data, chatId, alarmUniqueId) => {
  const socketsToCheck = getConnectedXuBotSockets();
  if (socketsToCheck.length === 0) return false;

  const metadata = global.db?.metadata?.[chatId];
  if (!metadata || !Array.isArray(metadata.participants)) return false;

  const capableSockets = [];

  for (const sock of socketsToCheck) {
    const sockJid = jidNormalizedUser(sock.user.id);
    const botSetting = global.db?.setting?.[sockJid] || {};
    if (botSetting.maintenance) continue;
    if (Array.isArray(botSetting.bannedGroups) && botSetting.bannedGroups.includes(chatId)) continue;

    const botParticipant = metadata.participants.find((p) => p?.id && jidNormalizedUser(p.id) === sockJid);
    if (!botParticipant) continue;

    const isAdmin = botParticipant.admin === 'admin' || botParticipant.admin === 'superadmin';
    const isGroupClosed = metadata.announce === true;
    const requiresAdminAction = data.announce === 'open' || data.announce === 'close';

    if (isAdmin || (!isGroupClosed && !requiresAdminAction)) {
      capableSockets.push({ sock, isAdmin });
    }
  }

  capableSockets.sort((a, b) => (a.isAdmin === b.isAdmin ? 0 : a.isAdmin ? -1 : 1));

  if (capableSockets.length === 0) {
    if (Date.now() - (alarmLogs.get(alarmUniqueId) || 0) > 60000) {
      console.log(chalk.yellow(`[ALARM SKIP] "${data.name}" -> "${metadata.subject || chatId}" | Admin/akses tidak mencukupi.`));
      alarmLogs.set(alarmUniqueId, Date.now());
    }
    return false;
  }

  let sentSuccessfully = false;
  let lastError = null;

  for (const { sock: targetSocket, isAdmin: isBotAdmin } of capableSockets) {
    try {
      if (targetSocket.ws?.socket && targetSocket.ws.socket.readyState !== 1) {
        throw new Error('WebSocket not open');
      }

      await executeAlarmAction(targetSocket, data, chatId, metadata, isBotAdmin);

      const botLabel = targetSocket.user?.name || targetSocket.user?.id.split(':')[0] || 'xu-bot';
      func.logAndWrite('alarm', `Success: ${data.name} to ${chatId} at ${data.time} via ${botLabel}`);
      sentSuccessfully = true;
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (!sentSuccessfully) {
    func.logAndWrite('alarm', `Failed: ${alarmUniqueId} | Last Error: ${lastError?.message}`, 'red');
    if (lastError) reportRuntimeError('system/alarm.js (scheduleTaskAlarm)', lastError);
  }

  return sentSuccessfully;
};

// memeriksa kecocokan jadwal hari alarm terhadap hari saat ini
const isAlarmDayMatched = (days, dayNow) => {
  if (days === null || days === undefined) return true;
  if (Array.isArray(days)) return days.map(Number).includes(dayNow);
  return Number(days) === dayNow;
};

// menambahkan offset menit ke string waktu format HH:mm
function addMinutesToTime(waktu, extraMinutes = 20) {
  if (!waktu || !String(waktu).includes(':')) return '00:00';
  let [jam, menit] = String(waktu).split(':').map(Number);
  menit += extraMinutes;
  const extraHours = Math.floor(menit / 60);
  menit %= 60;
  jam = (jam + extraHours) % 24;
  return `${String(jam).padStart(2, '0')}:${String(menit).padStart(2, '0')}`;
}

// memindai seluruh grup yang memiliki alarm aktif pada menit berjalan dengan pelaporan error ke website
const checkAlarmGroups = async (client) => {
  try {
    const groupsMap = global.db?.groups || {};
    const alarmData = Object.entries(groupsMap).filter(
      ([, group]) => group && !group.banned && Array.isArray(group.alarm) && group.alarm.length > 0
    );
    if (alarmData.length === 0) return;

    const now = moment.tz('Asia/Jakarta');
    const dayNow = now.day();
    const timeNow = now.format('HH:mm');
    const nowTimestamp = Date.now();
    const dynamicEvents = ['sahur', 'imsak', 'maghrib'];

    for (const [jid, group] of alarmData) {
      const hasDynamicAlarm = group.alarm.some((a) => a && dynamicEvents.includes(a.name));
      let citySchedule = null;

      if (hasDynamicAlarm) {
        const targetCity = group.city || 'semarang';
        const fetchedSchedule = await getJadwalSholat(targetCity).catch(() => null);
        if (fetchedSchedule && fetchedSchedule.status !== false) {
          citySchedule = fetchedSchedule;
        }
      }

      for (const item of group.alarm) {
        if (!item || !item.status) continue;
        let effectiveTime = item.time;

        if (dynamicEvents.includes(item.name) && citySchedule && typeof citySchedule[item.name] === 'string') {
          effectiveTime = citySchedule[item.name];
          item.time = effectiveTime;

          if (item.name === 'maghrib') {
            const maghribOverIndex = group.alarm.findIndex((x) => x?.name === 'maghrib over');
            if (maghribOverIndex !== -1) {
              group.alarm[maghribOverIndex].time = addMinutesToTime(effectiveTime, 20);
            }
          }
        }

        if (isAlarmDayMatched(item.days, dayNow) && timeNow === effectiveTime) {
          const alarmUniqueId = `${jid}-${item.name}-${effectiveTime}`;
          const lastProcessed = processedAlarms.get(alarmUniqueId) || 0;

          if (nowTimestamp - lastProcessed < 60 * 1000) continue;
          processedAlarms.set(alarmUniqueId, nowTimestamp);

          const success = await scheduleTaskAlarm(client, item, jid, alarmUniqueId);
          if (!success) {
            processedAlarms.delete(alarmUniqueId);
          }
        }
      }
    }

    const cleanupThreshold = 5 * 60 * 1000;
    for (const [id, timestamp] of processedAlarms.entries()) {
      if (nowTimestamp - timestamp > cleanupThreshold) {
        processedAlarms.delete(id);
      }
    }
  } catch (error) {
    console.error(chalk.red(`[ALARM FATAL] ${error?.stack || error?.message || error}`));
    reportRuntimeError('system/alarm.js (checkAlarmGroups)', error);
  }
};

export default checkAlarmGroups;
