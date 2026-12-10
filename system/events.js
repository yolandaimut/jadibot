// siklus normalisasi database xu bot, reset harian 00:00 wib, dan pengecekan masa aktif entitas
import moment from 'moment-timezone';
import chalk from 'chalk';
import cron from 'node-cron';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import func from './functions.js';
import socket from './socket.js';
import multidb from './multidb.js';
import models from './models.js';
import mapping, { processedMessages, reportRuntimeError } from './mapping.js';

let isEventsStarted = false;
let isCheckingSewa = false;
let lastDailyResetKey = '';

// memeriksa apakah entri user merupakan catatan ringan khusus private bot (hanya id dan name)
function isMinimalPrivateUser(userObj) {
  if (!userObj || typeof userObj !== 'object') return false;
  const keys = Object.keys(userObj);
  return keys.length > 0 && keys.every((k) => k === 'id' || k === 'name');
}

// mengambil daftar soket xu bot yang sedang terhubung aktif dari registri socket.js
function getConnectedXuBotSockets() {
  const xuSockets = typeof socket.listActive === 'function'
    ? socket.listActive('xu_bot').map((entry) => entry.socket)
    : socket.getAllSockets().filter((s) => s?._xuBotType !== 'private_bot');

  return xuSockets.filter((s) => {
    const isConnected = s?.ws?.socket?.readyState === 1 || s?.ws?.isOpen;
    return Boolean(s?.user?.id && isConnected);
  });
}

// mengirim notifikasi sistem melalui failover lintas soket xu bot lalu fallback ke owner
async function sendUniversalNotification(text, mentions = [], customTarget = null) {
  const allBots = getConnectedXuBotSockets();
  if (allBots.length === 0) return false;

  const targetChat = customTarget || mapping.cfg?.id?.group || '';
  const ownerId = mapping.cfg?.owner || '6285702691440@s.whatsapp.net';

  if (targetChat) {
    for (const bot of allBots) {
      try {
        if (targetChat.endsWith('@g.us')) {
          const botJid = jidNormalizedUser(bot.user.id);
          const inMeta = global.db?.metadata?.[targetChat]?.participants?.some(
            (p) => p?.id && jidNormalizedUser(p.id) === botJid
          );
          const inGroup = inMeta || (typeof bot.checkInGroup === 'function' && (await bot.checkInGroup(targetChat)));
          if (!inGroup) continue;
        }

        await bot.sendMessage(targetChat, { text, mentions });
        await func.delay(1500);
        return true;
      } catch {
        continue;
      }
    }
  }

  for (const bot of allBots) {
    try {
      await bot.sendMessage(ownerId, { text, mentions });
      return true;
    } catch {
      continue;
    }
  }

  return false;
}

// menormalkan data user xu bot dan grup tanpa menyentuh entri ringan private bot
function normalizeDatabase() {
  const now = Date.now();
  const permanent = 'PERMANENT';
  const defaultLimit = Number(models.users?.limit ?? 15);
  const maxFreeLimit = Number(models.settings?.limit?.free ?? 50);

  if (global.db?.users && typeof global.db.users === 'object') {
    for (const [jid, user] of Object.entries(global.db.users)) {
      if (!user || typeof user !== 'object') continue;
      if (isMinimalPrivateUser(user)) continue;

      user.jid = user.jid || jid;
      user.id = user.id || jid;

      if (user.gender) {
        const gStr = String(user.gender).toLowerCase().trim();
        if (/^(laki-laki|laki|cowok|cowo)$/.test(gStr) && user.gender !== 'L') {
          if (Object.isFrozen(user)) global.db.users[jid] = { ...user, gender: 'L' };
          else user.gender = 'L';
        } else if (/^(perempuan|cewek|cewe)$/.test(gStr) && user.gender !== 'P') {
          if (Object.isFrozen(user)) global.db.users[jid] = { ...user, gender: 'P' };
          else user.gender = 'P';
        }
      }

      if (typeof user.expired === 'object' && user.expired !== null && Object.isFrozen(user.expired)) {
        user.expired = { ...user.expired };
      } else if (!user.expired || typeof user.expired !== 'object') {
        user.expired = {};
      }

      if (!user.date || user.date === '' || user.date === '-') {
        user.date = new Date().toLocaleDateString('id-ID', {
          timeZone: 'Asia/Jakarta',
          day: 'numeric',
          month: 'long',
          year: 'numeric'
        });
      }

      let bal = user.balance === null || isNaN(user.balance) ? 10000 : Number(user.balance);
      let lim = user.limit === null || isNaN(user.limit) ? defaultLimit : Number(user.limit);

      bal = Math.min(Math.max(0, bal), 999999999999999999);
      lim = Math.min(Math.max(0, lim), 1000000000000000);

      if (!user.premium) {
        bal = Math.min(bal, 1000000000);
        lim = Math.min(lim, maxFreeLimit);
      }
      user.balance = bal;
      user.limit = lim;

      const expBanned = user.expired.banned;
      const expPrem = user.expired.premium;
      user.expired.banned = expBanned === null || (expBanned !== permanent && isNaN(expBanned)) ? 0 : expBanned;
      user.expired.premium = expPrem === null || (expPrem !== permanent && isNaN(expPrem)) ? 0 : expPrem;

      if (user.banned && (user.expired.banned === 0 || (user.expired.banned !== permanent && user.expired.banned < now))) {
        user.banned = false;
      }
      if (user.premium && (user.expired.premium === 0 || (user.expired.premium !== permanent && user.expired.premium < now))) {
        user.premium = false;
      }
    }
  }

  if (global.db?.groups && typeof global.db.groups === 'object') {
    for (const group of Object.values(global.db.groups)) {
      if (!group || typeof group !== 'object') continue;
      if (typeof group.sewa === 'object' && group.sewa !== null && Object.isFrozen(group.sewa)) {
        group.sewa = { ...group.sewa };
      } else if (!group.sewa || typeof group.sewa !== 'object') {
        group.sewa = { status: false, notice: false, vip: false, expired: 0 };
      }

      const gSewa = group.sewa;
      if (isNaN(gSewa.expired) && gSewa.expired !== permanent) gSewa.expired = 0;
      if (gSewa.status && (gSewa.expired === 0 || (gSewa.expired !== permanent && gSewa.expired < now))) {
        gSewa.status = false;
        gSewa.notice = false;
      }
    }
  }
}

// mereset hit statistik harian, absen grup, dan limit user xu bot dengan pelaporan error ke website
function clearDailyXuBotData() {
  const freeLimit = Number(models.settings?.limit?.free ?? 50);
  try {
    if (global.db?.statistic && typeof global.db.statistic === 'object') {
      Object.values(global.db.statistic).forEach((data) => {
        if (data && typeof data === 'object') data.hittoday = 0;
      });
    }
    if (Array.isArray(global.db?.limit?.data)) {
      global.db.limit.data = [];
    }
    if (global.db?.users && typeof global.db.users === 'object') {
      for (const user of Object.values(global.db.users)) {
        if (!user || typeof user !== 'object' || isMinimalPrivateUser(user)) continue;
        if (!user.premium && Number(user.limit || 0) < freeLimit) {
          user.limit = freeLimit;
        }
      }
    }
    if (global.db?.groups && typeof global.db.groups === 'object') {
      Object.values(global.db.groups).forEach((group) => {
        if (group && typeof group === 'object') group.absen = {};
      });
    }
    console.log(chalk.green('✓ Daily Xu Bot data (Hit, Limit, Absen) reset complete.'));
    return true;
  } catch (e) {
    console.error(chalk.red(`✗ Error in clearDailyXuBotData: ${e.message}`));
    reportRuntimeError('system/events.js (clearDailyXuBotData)', e);
    return false;
  }
}

const isPastTime = (milliseconds) => typeof milliseconds === 'number' && milliseconds > 0 && milliseconds < Date.now();
const isPermanent = (expire) => /^PERMANENT/i.test(String(expire || ''));

// memeriksa seluruh entitas xu bot yang masa berlakunya telah habis
async function runExpirationChecks() {
  const freeLimit = Number(models.settings?.limit?.free ?? 50);
  const usersMap = global.db?.users || {};
  const groupsMap = global.db?.groups || {};
  let hasChanges = false;

  for (const [id, user] of Object.entries(usersMap)) {
    if (!user || typeof user !== 'object' || isMinimalPrivateUser(user)) continue;

    if (!user.banned && user.expired?.user && !isPermanent(user.expired.user) && isPastTime(user.expired.user)) {
      delete usersMap[id];
      hasChanges = true;
      func.logAndWrite('expired', `user ${user.name || id} (${id}) has expired`);
      continue;
    }

    if (user.premium && user.expired?.premium && !isPermanent(user.expired.premium) && isPastTime(user.expired.premium)) {
      user.expired.premium = 0;
      user.premium = false;
      user.limit = freeLimit;
      if (user.status_per_bot && typeof user.status_per_bot === 'object') {
        for (const scoped of Object.values(user.status_per_bot)) {
          if (scoped && typeof scoped === 'object') {
            scoped.premium = false;
            scoped.updatedAt = Date.now();
          }
        }
      }
      hasChanges = true;
      await sendUniversalNotification(
        `ⓘ Paket Premium @${id.split('@')[0]} telah berakhir. Terima kasih telah menggunakan layanan kami.`,
        [id]
      );
    }

    if (user.expired?.owner && !isPermanent(user.expired.owner) && isPastTime(user.expired.owner)) {
      user.expired.owner = 0;
      hasChanges = true;
      if (Array.isArray(global.db?.owner)) {
        const idx = global.db.owner.indexOf(id);
        if (idx !== -1) {
          global.db.owner.splice(idx, 1);
          await sendUniversalNotification(
            `ⓘ Masa berlaku Owner untuk @${id.split('@')[0]} telah berakhir. Akses owner dihapus.`,
            [id]
          );
        }
      }
    }

    if (user.banned && user.expired?.banned && !isPermanent(user.expired.banned) && isPastTime(user.expired.banned)) {
      user.expired.banned = 0;
      user.banned = false;
      if (user.status_per_bot && typeof user.status_per_bot === 'object') {
        for (const scoped of Object.values(user.status_per_bot)) {
          if (scoped && typeof scoped === 'object') {
            scoped.banned = false;
            scoped.updatedAt = Date.now();
          }
        }
      }
      hasChanges = true;
      await sendUniversalNotification(
        `ⓘ Masa Banned untuk @${id.split('@')[0]} telah berakhir. Mohon patuhi aturan grup ya!`,
        [id]
      );
    }
  }

  for (const [groupId, group] of Object.entries(groupsMap)) {
    if (!group || typeof group !== 'object') continue;
    const exp = group.expired;
    if (!group.banned && exp && !isPermanent(exp) && isPastTime(exp)) {
      delete groupsMap[groupId];
      if (global.db?.metadata?.[groupId]) delete global.db.metadata[groupId];
      hasChanges = true;
      func.logAndWrite('expired', `group ${group.name || groupId} (${groupId}) has expired`);
    }
  }

  if (!isCheckingSewa) {
    isCheckingSewa = true;
    try {
      const expiredSewaGroups = Object.entries(groupsMap).filter(([, group]) =>
        group?.sewa?.status &&
        group.sewa.expired &&
        !isPermanent(group.sewa.expired) &&
        isPastTime(group.sewa.expired)
      );

      if (expiredSewaGroups.length > 0) {
        const activeXuBots = getConnectedXuBotSockets();

        for (const [groupId, group] of expiredSewaGroups) {
          try {
            const metadata = global.db?.metadata?.[groupId];
            const mentions = Array.isArray(metadata?.participants) ? metadata.participants.map((x) => x.id).filter(Boolean) : [];

            await sendUniversalNotification(
              '⟡ *Waktu sewa bot sudah habis*\n\n_Jangan lupa perpanjang sewanya ya biar aku tetap bisa nemenin grup ini~_',
              mentions,
              groupId
            );
            await sendUniversalNotification(
              `ⓘ Sewa Grup *${group.name || groupId}* telah berakhir. Bot otomatis keluar dari grup tersebut.`,
              []
            );

            for (const bot of activeXuBots) {
              try {
                if (typeof bot.checkInGroup === 'function' && (await bot.checkInGroup(groupId))) {
                  await bot.groupLeave(groupId);
                  await func.delay(2000);
                }
              } catch {
                // abaikan kegagalan keluar grup pada soket tertentu
              }
            }
          } finally {
            group.sewa.expired = 0;
            group.sewa.status = false;
            hasChanges = true;
          }
          await func.delay(3000);
        }
      }
    } finally {
      isCheckingSewa = false;
    }
  }

  if (global.db?.server && typeof global.db.server === 'object') {
    for (const [id, server] of Object.entries(global.db.server)) {
      if (!Array.isArray(server?.data) || server.data.length === 0) continue;
      const expiredData = server.data.filter((data) => isPastTime(data?.expired));
      if (expiredData.length === 0) continue;

      for (const data of expiredData) {
        await sendUniversalNotification(
          `ⓘ Server Panel @${id.split('@')[0]} (${data.username || 'server'}) telah habis masa aktifnya.`,
          [id]
        );
        await func.delay(2000);
      }
      server.data = server.data.filter((data) => !isPastTime(data?.expired));
      hasChanges = true;
    }
  }

  if (hasChanges) {
    await multidb.save();
  }
}

// menjalankan normalisasi awal, cron reset harian, dan interval masa aktif dengan laporan error ke website
export default async function startXuEvents() {
  if (isEventsStarted) return;
  isEventsStarted = true;

  try {
    normalizeDatabase();
    console.log(chalk.green('✓ Initial Xu Bot database normalization complete.'));
  } catch (err) {
    console.error(chalk.red(`[EVENTS INIT ERROR] ${err?.stack || err?.message || err}`));
    reportRuntimeError('system/events.js (initial normalize)', err);
  }

  cron.schedule(
    '0 0 0 * * *',
    async () => {
      try {
        const todayKey = moment.tz('Asia/Jakarta').format('YYYY-MM-DD');
        if (lastDailyResetKey === todayKey) return;
        lastDailyResetKey = todayKey;

        clearDailyXuBotData();
        normalizeDatabase();
        await multidb.save();
        console.log(chalk.green('✓ Daily database normalization complete.'));
      } catch (cronErr) {
        console.error(chalk.red(`[EVENTS CRON ERROR] ${cronErr?.stack || cronErr?.message || cronErr}`));
        reportRuntimeError('system/events.js (daily cron)', cronErr);
      }
    },
    { scheduled: true, timezone: 'Asia/Jakarta' }
  );

  setInterval(async () => {
    try {
      await runExpirationChecks();
      if (processedMessages.size > 4000) processedMessages.clear();
    } catch (err) {
      console.error(chalk.red(`[EVENTS LOOP ERROR] ${err?.stack || err?.message || err}`));
      reportRuntimeError('system/events.js (expiration loop)', err);
    }
  }, 60 * 1000).unref();
}
