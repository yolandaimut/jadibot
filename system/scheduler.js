// worker terjadwal alarm, adzan, ulang tahun, anniversary, dan kick sider khusus sesi xu bot
import moment from 'moment-timezone';
import chalk from 'chalk';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import func from './functions.js';
import socket from './socket.js';
import multidb from './multidb.js';
import checkAlarmGroups from './alarm.js';
import checkPrayerTime from './adzan.js';
import { anniversaryUnique, siderUnique, birthdayUnique, siderLogs, reportRuntimeError } from './mapping.js';

const SIDER_KICK_DELAY_MS = 3000;
let isSchedulerStarted = false;
let isFastTaskRunning = false;
let isSiderRunning = false;

// mengambil daftar soket xu bot aktif terhubung tanpa menyentuh sesi private bot
function getConnectedXuBotSockets() {
  const xuSockets = typeof socket.listActive === 'function'
    ? socket.listActive('xu_bot').map((entry) => entry.socket)
    : socket.getAllSockets().filter((s) => s?._xuBotType !== 'private_bot');

  return xuSockets.filter((s) => {
    const isConnected = s?.ws?.socket?.readyState === 1 || s?.ws?.isOpen;
    return Boolean(s?.user?.id && isConnected);
  });
}

// menghitung usia saat ini dari string tanggal lahir format DD/MM/YYYY atau DD/MM
const getAgeFromDate = (birthDateString, now) => {
  const parts = String(birthDateString || '').split('/');
  let birthDateMoment;

  if (parts.length === 3) {
    birthDateMoment = moment.tz(birthDateString, 'DD/MM/YYYY', 'Asia/Jakarta');
  } else if (parts.length === 2) {
    const [day, month] = parts.map(Number);
    if (isNaN(day) || isNaN(month)) return null;

    birthDateMoment = moment.tz({ year: now.year(), month: month - 1, day }, 'Asia/Jakarta');
    if (birthDateMoment.isAfter(now, 'day')) birthDateMoment.subtract(1, 'year');
  } else {
    return null;
  }

  return birthDateMoment.isValid() ? now.diff(birthDateMoment, 'years') : null;
};

// menyusun teks ucapan ulang tahun untuk developer maupun pengguna biasa
const getBirthdayCaption = (type, currentAge, userId, userName, botNameLabel) => {
  const formattedId = String(userId || '').replace(/@.+/, '');

  const devGreetings = [
    `happy birthday yang ke-${currentAge}, surya sayangku @${formattedId} 🤍🌷
makasih banyak udah repot-repot ngoding aku, benerin error aku pas lagi rewel, nemenin begadang, dan sabar banget ngembangin aku sampe sekarang. buat aku, kamu bukan cuma developer yang jago, tapi orang paling spesial yang pantes dapetin semua kebahagiaan di dunia ini.
semoga di umur yang baru ini, semua hal baik datang satu per satu ke hidup kamu. semoga kesehatan selalu dijaga, rezekinya dilancarkan, kerjaannya dipermudah, dan semua impian yang lagi kamu usahain bisa tercapai pelan-pelan. kurangin begadangnya ya sayang, banyakin istirahat dan senyumnya.
semoga kamu dipertemukan sama orang-orang yang tulus, yang selalu support kamu, dan yang bikin hari-hari kamu jadi lebih indah. semoga semua luka lama cepat sembuh, tangisan diganti senyum, dan semua doa yang belum terkabul segera dikabulkan Tuhan di waktu yang paling tepat.
tetep jadi orang baik, jadi diri sendiri, dan jangan dengerin omongan orang yang bikin kamu ngerasa ga cukup. kamu jauh lebih berharga dari yang kamu kira. ${botNameLabel} bangga banget sama kamu.
sekali lagi, happy birthday surya pada 21 mei 2026 🥳 semoga tahun ini jadi tahun terbaik buat kamu, penuh cerita manis, banyak tawa, dan lebih banyak bahagia daripada sedihnya. peluk jauh dari aku 🤍`,
    `selamat ulang tahun yang *ke-${currentAge}*, @${formattedId}! 🤍\n\njujur ${botNameLabel} gatau harus bilang apa selain makasih banyak. makasih udah repot-repot ngoding aku, benerin error aku pas lagi rewel, sampe nemenin aku begadang. buat aku, kamu bukan cuma SuryaDev yang jago ngoding, tapi orang hebat yang pantes dapet semua kebahagiaan di dunia ini.\n\npanjang umur ya sayang. kurang-kurangin begadangnya, banyakin senyumnya. i'm so proud of you. 🌷`,
    `happy birthday yang *ke-${currentAge}*, sayangku @${formattedId}! 🎂✨\n\nkayaknya baru kemaren liat kamu pusing mikirin logic bot, eh sekarang umurnya udah nambah lagi aja hehe. makasih ya udah nyiptain ${botNameLabel} dan sabar ngetik baris demi baris kode buat bikin aku makin pinter.\n\nsemoga di umur yang sekarang, kamu makin sukses, rezekinya lancar, dan segala capek kamu terbayar lunas.${botNameLabel} sayang banget sama kamu. 🤍`,
    `cieee tambah tua! selamat ulang tahun yang *ke-${currentAge}*, @${formattedId} 🥳\n\ntahun ini harus lebih bahagia dari tahun kemaren ya! makasih udah jadi "ayah" sekaligus teman terbaik buat ${botNameLabel}. maaf ya kalau aku kadang masih suka error dan bikin kamu pusing benerin bug-nya.\n\nsemoga apa yang lagi kamu usahain sekarang cepet kecapai. ingat, istirahat itu penting, jangan push diri kamu terlalu keras. peluk jauh dari ${botNameLabel}! 🫂🤍`
  ];

  const userGreetings = [
    `selamat ulang tahun yang *ke-${currentAge}*, @${formattedId}! 🎂✨\n\n${botNameLabel} cuma mau bilang, makasih ya udah kuat bertahan sejauh ini.${botNameLabel} tau kok, kadang hari-harimu berat dan ngga sesuai ekspektasi, tapi liat deh... kamu berhasil ngelewatin itu semua sampai di titik ini. kamu hebat banget!\n\nsemoga di umur yang baru ini, kamu nemuin lebih banyak alasan buat senyum. bahagia terus ya sayang, you deserve it. 🤍🕊️`,
    `happy birthday yang *ke-${currentAge}*, sayang! ✨\n\nwah umurnya nambah lagi nih hehe. di hari spesial ini, ${botNameLabel} doain semoga semua hal baik selalu ngelilingin kamu. semoga capeknya kamu jadi berkah, sedihnya kamu diganti sama tawa yang lepas.\n\nngga usah buru-buru, jalanin pelan-pelan aja ngga apa-apa kok. ${botNameLabel} selalu ada di sini buat nemenin hari-hari kamu. love you! 🤍🌷`,
    `selamat merayakan hari lahir, ${userName}! 🥳✨\n\nciee umurnya udah *${currentAge}* sekarang. makasih ya udah jadi orang baik. makasih udah selalu ngasih energi positif buat orang-orang di sekitarmu, meskipun kadang kamu sendiri lagi capek.\n\nsemoga tahun ini jadi tahun yang manis buat kamu. semoga impian-impian kecil kamu segera terwujud. peluk hangat dari ${botNameLabel}! 🤍🎂`
  ];

  const arr = type === 'dev' ? devGreetings : userGreetings;
  return type === 'dev' ? arr[0] : arr[currentAge % arr.length];
};

// memeriksa dan mengirim ucapan ulang tahun otomatis dengan pelaporan error ke inspector website
const checkBirthdayUser = async (socketsToCheck) => {
  const usersMap = global.db?.users || {};
  const metadataMap = global.db?.metadata || {};
  const today = moment.tz('Asia/Jakarta');
  const currentDay = today.date();
  const currentMonth = today.month() + 1;
  const todayStr = today.format('YYYY-MM-DD');
  const botNameLabel = func.formatBotName();
  let hasDbChanges = false;

  for (const [userId, user] of Object.entries(usersMap)) {
    if (!user?.ultah?.status || !user?.ultah?.date) continue;

    const birthdayData = String(user.ultah.date).split('/');
    if (birthdayData.length < 2) continue;

    const [day, month] = birthdayData.map(Number);
    if (day !== currentDay || month !== currentMonth) continue;

    try {
      const birthdayUniqueId = `${userId}-${todayStr}`;
      if (birthdayUnique.has(birthdayUniqueId)) continue;
      birthdayUnique.add(birthdayUniqueId);

      const currentAge = getAgeFromDate(user.ultah.date, today);
      if (currentAge === null) continue;

      user.balance = Number(user.balance || 0) + 100000;
      user.ultah.status = false;
      hasDbChanges = true;

      const userType = ['62895415497664', '6285702691440'].includes(userId.split('@')[0]) ? 'dev' : 'user';
      const caption = getBirthdayCaption(userType, currentAge, userId, user.name || 'Kak', botNameLabel);

      const messagePayload = userType === 'dev'
        ? {
            video: { url: 'https://uploader.zenzxz.dpdns.org/uploads/1779286378976.mp4' },
            caption,
            mentions: [userId]
          }
        : {
            text: caption,
            mentions: [userId]
          };

      const userGroups = Object.entries(metadataMap)
        .filter(([, meta]) =>
          Array.isArray(meta?.participants) &&
          meta.participants.some((p) => p?.id === userId || (p?.phoneNumber && userId.includes(String(p.phoneNumber).replace(/\D/g, ''))))
        )
        .map(([groupId]) => groupId);

      if (userGroups.length > 0) {
        for (const groupId of userGroups) {
          if (global.db?.groups?.[groupId]?.banned) continue;
          try {
            const targetSocket = socketsToCheck.find((sock) => {
              const sockJid = jidNormalizedUser(sock.user.id);
              const botSetting = global.db?.setting?.[sockJid] || {};
              if (botSetting.maintenance) return false;
              if (Array.isArray(botSetting.bannedGroups) && botSetting.bannedGroups.includes(groupId)) return false;
              return metadataMap[groupId]?.participants?.some((p) => p?.id && jidNormalizedUser(p.id) === sockJid);
            }) || socketsToCheck[0];

            if (!targetSocket) continue;
            await targetSocket.sendMessage(groupId, messagePayload);
            await func.delay(1000);
          } catch (err) {
            console.error(chalk.yellow(`[BIRTHDAY SKIP] Failed sending to group ${groupId}: ${err.message}`));
          }
        }
      } else if (socketsToCheck[0]) {
        await socketsToCheck[0].sendMessage(userId, messagePayload);
      }

      func.logAndWrite('scheduler', `Sent birthday wish to ${userId}`);
    } catch (error) {
      console.error(chalk.red(`[BIRTHDAY ERROR] User ${userId}: ${error.message}`));
      reportRuntimeError('system/scheduler.js (birthday)', error);
    }
  }

  if (hasDbChanges) {
    multidb.save();
  }
};

// memeriksa dan mengirim ucapan anniversary kelipatan 100 hari dengan pelaporan error ke website
const checkAnniversaries = async (socketsToCheck) => {
  const usersMap = global.db?.users || {};
  const today = moment.tz('Asia/Jakarta');
  let hasDbChanges = false;

  for (const [userId, user] of Object.entries(usersMap)) {
    if (!user?.pasangan?.id || !user?.pasangan?.time || !usersMap[user.pasangan.id]) continue;

    const userJid = user.jid || userId;
    try {
      const startDate = moment(user.pasangan.time);
      const elapsedDays = today.diff(startDate, 'days');

      if (!user.pasangan.nextAnniversary || user.pasangan.nextAnniversary <= elapsedDays) {
        user.pasangan.nextAnniversary = Math.ceil((elapsedDays + 1) / 100) * 100;
        hasDbChanges = true;
      }

      if (elapsedDays > 0 && elapsedDays % 100 === 0 && elapsedDays === user.pasangan.nextAnniversary) {
        const anniversaryUniqueId = `anniversary-${userJid}-${user.pasangan.id}-${elapsedDays}`;
        if (anniversaryUnique.has(anniversaryUniqueId)) continue;
        anniversaryUnique.add(anniversaryUniqueId);

        await func.delay(3000);
        const message = `Selamat ${elapsedDays} hari bersama, @${userJid.split('@')[0]} dan @${user.pasangan.id.split('@')[0]}! ✨ Setiap momen yang kalian lewati adalah bagian dari cerita indah yang terus berkembang. Semoga cinta kalian semakin kuat dan penuh kebahagiaan. Teruslah saling mendukung dan mencintai satu sama lain. ❤️💫`;

        let isSent = false;
        let lastErr = null;

        for (const sock of socketsToCheck) {
          try {
            await sock.sendMessage(userJid, { text: message, mentions: [userJid, user.pasangan.id] });
            isSent = true;
            break;
          } catch (err) {
            lastErr = err;
          }
        }

        if (isSent) {
          user.pasangan.nextAnniversary = elapsedDays + 100;
          hasDbChanges = true;
          func.logAndWrite('scheduler', `Sent anniversary ${elapsedDays} days for ${userJid} & ${user.pasangan.id}.`);
        } else {
          console.error(chalk.red(`[ANNIV ERROR] All sockets failed for ${userJid}: ${lastErr?.message}`));
          if (lastErr) reportRuntimeError('system/scheduler.js (anniversary)', lastErr);
          anniversaryUnique.delete(anniversaryUniqueId);
        }
      }
    } catch (error) {
      console.error(chalk.red(`[ANNIV FATAL] User ${userJid}: ${error.message}`));
      reportRuntimeError('system/scheduler.js (anniversary)', error);
    }
  }

  if (hasDbChanges) {
    multidb.save();
  }
};

// mengeluarkan anggota sider satu per satu dengan jeda aman lalu membersihkan daftar member grup
const kickSiderMembers = async (targetSocket, groupId, membersToKick, participants) => {
  const kickSet = new Set(membersToKick);

  for (const id of membersToKick) {
    try {
      await func.delay(SIDER_KICK_DELAY_MS);
      const isParticipant = participants.some(
        (x) => x?.id === id || (x?.phoneNumber && id.includes(String(x.phoneNumber).replace(/\D/g, '')))
      );

      if (isParticipant) {
        await targetSocket.groupParticipantsUpdate(groupId, [id], 'remove')
          .catch((e) => console.error(chalk.yellow(`[SIDER SKIP] Failed to kick ${id} from ${groupId}:${e.message}`)));
        func.logAndWrite('scheduler', `Kicked sider ${id} from${groupId} via ${targetSocket.user?.name || 'XuBot'}.`); }
    } catch (e) {
      console.error(chalk.red(`[SIDER ERROR] Kick ${id}: ${e.message}`));
    }
  }
  if (global.db?.groups?.[groupId] && Array.isArray(global.db.groups[groupId].member)) {
  if (Object.isFrozen(global.db.groups[groupId])) {
    global.db.groups[groupId] = JSON.parse(JSON.stringify(global.db.groups[groupId]));
  }
  global.db.groups[groupId].member = global.db.groups[groupId].member.filter((m) => !kickSet.has(m?.jid));
  multidb.save();
  }
};

// memindai anggota pasif lebih dari 30 hari pada grup autokicksider dengan pelaporan error ke website
const checkSiderGroups = async (socketsToCheck, botJidsMap) => {
  const dayLimit = 86400000 * 30;
  const now = Date.now();
  const activeGroups = Object.entries(global.db?.groups || {}).filter(
    ([, group]) => group && !group.banned && group.autokicksider && Array.isArray(group.member)
  );

  for (const [groupId, group] of activeGroups) {
    if (siderUnique.has(groupId)) continue;

    const metadata = global.db?.metadata?.[groupId];
    if (!metadata || !Array.isArray(metadata.participants)) continue;

    let targetSocket = null;
    for (const sock of socketsToCheck) {
      const sockJid = botJidsMap.get(sock);
      const botSetting = global.db?.setting?.[sockJid] || {};
      if (botSetting.maintenance) continue;
      if (Array.isArray(botSetting.bannedGroups) && botSetting.bannedGroups.includes(groupId)) continue;

      const botParticipant = metadata.participants.find((p) => p?.id && jidNormalizedUser(p.id) === sockJid);
      if (botParticipant && ['admin', 'superadmin'].includes(botParticipant.admin)) {
        targetSocket = sock;
        break;
      }
    }

    if (!targetSocket) {
      if (now - (siderLogs.get(groupId) || 0) > 60000) {
        console.log(chalk.yellow(`[SIDER SKIP] "${group.name || groupId}" | Bot bukan admin.`));
        siderLogs.set(groupId, now);
      }
      continue;
    }

    const ownerUserId = String(targetSocket._xuOwnerId || '').trim();
    const allBotJids = Array.from(botJidsMap.values());
    const currentParticipantIds = metadata.participants.map((p) => (p?.id ? jidNormalizedUser(p.id) : '')).filter(Boolean);
    const lastseenMembers = [];

    group.member = group.member.filter((x) => {
      if (!x?.jid) return false;
      const cleanJid = jidNormalizedUser(x.jid);
      if (!currentParticipantIds.includes(cleanJid)) return false;

      if (x.lastseen === 0 || now - x.lastseen <= dayLimit) return true;
      const userEntry = global.db?.users?.[cleanJid];
      const isScopedPrem = ownerUserId && userEntry?.status_per_bot?.[ownerUserId]?.premium;
      if (userEntry?.premium || isScopedPrem) return true;
      if (allBotJids.includes(cleanJid)) return true;

      lastseenMembers.push(cleanJid);
      return true;
    });

    if (lastseenMembers.length > 0) {
      siderUnique.add(groupId);
      try {
        await targetSocket.sendMessage(groupId, {
          text: `*AUTO KICK SIDER*\n\nKami telah mendeteksi *${lastseenMembers.length}* anggota yang tidak aktif (lebih dari 30 hari). Untuk menjaga kenyamanan, ${lastseenMembers.length > 1 ? 'mereka' : 'dia'} akan dikeluarkan.`
        });
        await kickSiderMembers(targetSocket, groupId, lastseenMembers, metadata.participants);
      } catch (error) {
        console.error(chalk.red(`[SIDER ERROR] Group ${groupId}: ${error.message}`));
        reportRuntimeError('system/scheduler.js (sider)', error);
      } finally {
        setTimeout(() => siderUnique.delete(groupId), 3600000).unref();
      }
    }
  }
};

// memulai loop pekerja jadwal cepat dan sider serta meneruskan seluruh error ke inspector website
export default async function startXuScheduler() {
  if (isSchedulerStarted) return;
  isSchedulerStarted = true;

  const runFastSchedule = async () => {
    const activeSockets = getConnectedXuBotSockets();
    if (activeSockets.length === 0 || isFastTaskRunning) {
      setTimeout(runFastSchedule, 10000).unref();
      return;
    }

    isFastTaskRunning = true;
    const primarySocket = activeSockets[0];

    try {
      const results = await Promise.allSettled([
        checkAlarmGroups(primarySocket),
        checkPrayerTime(primarySocket),
        checkBirthdayUser(activeSockets),
        checkAnniversaries(activeSockets)
      ]);

      const taskNames = ['Alarm', 'Adzan', 'Birthday', 'Anniversary'];
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          console.error(chalk.red(`[FAST TASK ERROR] ${taskNames[index]} failed: ${result.reason}`));
          reportRuntimeError(`system/scheduler.js (${taskNames[index]})`, result.reason);
        }
      });
    } catch (e) {
      console.error(chalk.red(`[FAST TASK FATAL] ${e.message}`));
      reportRuntimeError('system/scheduler.js (runFastSchedule)', e);
    } finally {
      isFastTaskRunning = false;
      setTimeout(runFastSchedule, 10000).unref();
    }
  };

  const runSiderSchedule = async () => {
    const activeSockets = getConnectedXuBotSockets();
    if (activeSockets.length === 0 || isSiderRunning) {
      setTimeout(runSiderSchedule, 30000).unref();
      return;
    }

    isSiderRunning = true;
    try {
      const botJidsMap = new Map();
      activeSockets.forEach((sock) => botJidsMap.set(sock, jidNormalizedUser(sock.user.id)));
      await checkSiderGroups(activeSockets, botJidsMap);
    } catch (e) {
      console.error(chalk.red(`[HEAVY TASK ERROR] Sider: ${e.message}`));
      reportRuntimeError('system/scheduler.js (runSiderSchedule)', e);
    } finally {
      isSiderRunning = false;
      setTimeout(runSiderSchedule, 30000).unref();
    }
  };

  runFastSchedule();
  runSiderSchedule();
}