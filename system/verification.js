// alur verifikasi registrasi user baru dengan pemetaan pn dan sinkronisasi status_per_bot xu core
import phoneNumber from 'awesome-phonenumber';
import fs from 'fs';
import path from 'path';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import { MAIN_DATABASE_FILE_PATH } from '../core/config.js';
import store from './store.js';
import utils from './utils.js';
import lid from './lid.js';
import models from './models.js';
import multidb from './multidb.js';
import { renderGroupBanner } from '../lib/canvas.js';
import mapping, { reportRuntimeError } from './mapping.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// daftar nomor bot resmi yang diizinkan menerima salinan notifikasi database registrasi
export const BOT_NUMBER = [
  '6285700408187', '6289504842184', '6285602467071', '6285702691440',
  '6285168677467', '6285168677468', '6285168677469', '6285126904780',
  '6285126904781', '6285126904782', '6285126904783', '6285126904785'
];

// menormalkan jid target verifikasi ke pn @s.whatsapp.net bila pemetaan lid tersedia
function normalizeTargetPn(rawJid) {
  if (!rawJid || typeof rawJid !== 'string') return '';
  const normalized = jidNormalizedUser(rawJid);
  if (lid.isLidUser(normalized)) {
    const mappedPn = lid.get(normalized);
    return mappedPn ? jidNormalizedUser(mappedPn) : normalized;
  }
  return normalized;
}

// memastikan objek user dan status_per_bot tersedia sebelum menulis hasil verifikasi
function ensureVerifiedUserEntry(userJid, ownerUserId = '') {
  global.db = global.db || {};
  global.db.users = global.db.users || {};

  if (!global.db.users[userJid] || typeof global.db.users[userJid] !== 'object') {
    const jakartaDate = new Date().toLocaleDateString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
    global.db.users[userJid] = {
      ...JSON.parse(JSON.stringify(models.users || {})),
      id: userJid,
      jid: userJid,
      name: userJid.split('@')[0],
      date: jakartaDate
    };
  }

  const userObj = global.db.users[userJid];
  if (ownerUserId) {
    if (!userObj.status_per_bot || typeof userObj.status_per_bot !== 'object') {
      userObj.status_per_bot = {};
    }
    if (!userObj.status_per_bot[ownerUserId]) {
      userObj.status_per_bot[ownerUserId] = {
        limit: Number(userObj.limit ?? models.users?.limit ?? 15),
        premium: Boolean(userObj.premium),
        banned: Boolean(userObj.banned),
        updatedAt: Date.now()
      };
    }
  }

  return userObj;
}

// mengirim stiker lokal dari folder media jika berkas tersedia tanpa menimbulkan crash
async function sendMediaStickerSafe(client, chat, fileName, quoted, expiration) {
  const stickerPath = path.resolve('media', fileName);
  if (!fs.existsSync(stickerPath)) return;
  try {
    await client.sendMessage(
      chat,
      { sticker: fs.readFileSync(stickerPath) },
      { quoted, ephemeralExpiration: expiration }
    );
  } catch (err) {
    console.log('[VERIFY] Gagal kirim stiker:', err.message);
  }
}

// mengirim balasan teks aman baik melalui client.reply maupun fallback client.sendMessage
async function sendReplySafe(client, chat, textMsg, quoted, expiration) {
  if (typeof client.reply === 'function') {
    return client.reply(chat, textMsg, quoted, { expiration });
  }
  return client.sendMessage(chat, { text: textMsg }, { quoted, ephemeralExpiration: expiration });
}

// memulai sesi verifikasi nama, umur, dan jenis kelamin dengan pelaporan error ke website
export const initVerification = async (client, rawJid, chat, options = {}) => {
  const { isWelcome = false, subject = '', quoted, isAdded = false } = options;
  const jid = normalizeTargetPn(rawJid);
  if (!client || !jid || !chat) return;

  global.registered = global.registered || {};
  global.db = global.db || {};
  global.db.verification = global.db.verification || {};

  if (global.registered[jid] || global.db.verification[jid]) return;

  try {
    const username = jid.split('@')[0];
    const welcomeBase =
      `Selamat bergabung @${username} di *${subject}* 👋🏻\n\n` +
      `‼️ *WAJIB VERIFIKASI*\n` +
      `Balas pesan ini dengan *NAMA* Anda.\n\n` +
      `⚠️ *HANYA KETIK NAMA*\n` +
      `✅ Ryaa\n` +
      `❌ Halo namaku Ryaa`;

    const caption = isWelcome
      ? (isAdded ? welcomeBase : `${welcomeBase}\n\n⏳ *Waktu: 10 menit atau otomatis KICK.*`)
      : `Silahkan verifikasi, balas pesan ini dengan *NAMA* kamu.\n⚠️ *HANYA KETIK NAMA*\n✅ Ryaa\n❌ Halo namaku Ryaa`;

    const result = await client.sendMessage(
      chat,
      { text: caption, mentions: [jid] },
      { quoted, ephemeralExpiration: 86400 }
    );

    const sessionData = {
      id: jid,
      chatId: chat,
      keyId: result?.key || null,
      welcome: isWelcome,
      state: 'name',
      failedAttempts: 0,
      isAdded
    };

    if (isAdded) {
      global.db.verification[jid] = sessionData;
      multidb.save();
    } else {
      const timeoutMinutes = isWelcome ? 10 : 5;
      sessionData.timeout = setTimeout(async () => {
        const reg = global.registered[jid];
        if (reg) {
          if (isWelcome) {
            await client.sendMessage(chat, {
              text: `@${jid.split('@')[0]}, waktu verifikasi habis nih. Otomatis dikeluarkan ya. Bye!`,
              mentions: [jid]
            }).catch(() => {});
            await client.groupParticipantsUpdate(chat, [jid], 'remove').catch(() => {});
          }
          delete global.registered[jid];
        }
      }, 60 * 1000 * timeoutMinutes);
      global.registered[jid] = sessionData;
    }
  } catch (error) {
    console.error('[VERIFY INIT ERROR]', error?.stack || error?.message || error);
    reportRuntimeError('system/verification.js (initVerification)', error);
    delete global.registered[jid];
    if (global.db.verification) delete global.db.verification[jid];
    if (client && chat) {
      await client.sendMessage(chat, { text: `Aduh error pas verifikasi: ${error.message}` }).catch(() => {});
    }
  }
};

// memproses kegagalan verifikasi dengan kick grup atau ban terisolasi per sesi bot
async function handleFailedVerification(client, isWelcomeState, message, banReason, users, registerData, ownerUserId) {
  const { chat, expiration } = message;
  const sender = normalizeTargetPn(message.sender);

  await sendMediaStickerSafe(client, chat, 'verify_failed.webp', message, expiration);
  await delay(1000);

  if (isWelcomeState) {
    await client.sendMessage(
      chat,
      {
        text: `Maaf @${sender.split('@')[0]}, verifikasi gagal karena ${banReason}.\nKamu otomatis dikeluarkan ya.`,
        mentions: [sender]
      },
      { quoted: message, ephemeralExpiration: expiration }
    ).catch(() => {});
    await delay(1000);
    await client.groupParticipantsUpdate(chat, [sender], 'remove').catch(() => {});
  } else {
    await client.sendMessage(
      chat,
      {
        text: `Maaf @${sender.split('@')[0]}, akun kamu kena banned dari verifikasi.\nAlasan: ${banReason}\nKalau mau dibuka lagi ada biayanya ya.`,
        mentions: [sender]
      },
      { quoted: message, ephemeralExpiration: expiration }
    ).catch(() => {});

    users.banned = true;
    users.expired = users.expired || {};
    users.expired.banned = 'PERMANENT';
    if (ownerUserId && users.status_per_bot?.[ownerUserId]) {
      users.status_per_bot[ownerUserId].banned = true;
      users.status_per_bot[ownerUserId].updatedAt = Date.now();
    }
  }

  if (registerData?.timeout) clearTimeout(registerData.timeout);
  delete global.registered[sender];
  if (global.db?.verification) delete global.db.verification[sender];
  multidb.save();
}

// memproses jawaban berjenjang user selama tahapan verifikasi aktif dengan pelaporan error ke website
export const processVerification = async (client, message) => {
  try {
    if (!client || !message || message.isBot) return;

    const { chat, budy, prefix, isPrefix, expiration } = message;
    const sender = normalizeTargetPn(message.sender);
    const ownerUserId = String(client?._xuOwnerId || '').trim();

    global.registered = global.registered || {};
    global.db = global.db || {};
    global.db.verification = global.db.verification || {};

    const registerData = global.registered[sender] || global.db.verification[sender];
    if (!registerData) return;
    if (registerData.chatId && registerData.chatId !== chat) return;

    const isWelcomeState = Boolean(registerData.welcome);
    if (!budy || isPrefix) {
      if (isPrefix) {
        await sendReplySafe(client, chat, `Input salah, coba balas tanpa awalan (${prefix}) ya`, message, expiration);
      }
      return;
    }

    const msgKeyId = message?.key?.id;
    if (msgKeyId && registerData.lastProcessedKeyId === msgKeyId) return;
    registerData.lastProcessedKeyId = msgKeyId;

    const users = ensureVerifiedUserEntry(sender, ownerUserId);

    const sendAndStoreKey = async (chatId, textMsg, type) => {
      let result = null;
      if (type === 'confirm' && typeof client.sendbut === 'function') {
        result = await client.sendbut(
          chatId,
          textMsg,
          'Pilih konfirmasi di bawah ya',
          [['Ya', 'ya'], ['Tidak', 'tidak']],
          message,
          { expiration }
        );
      } else if (type === 'gender' && typeof client.sendbut === 'function') {
        result = await client.sendbut(
          chatId,
          textMsg,
          'Pilih salah satu di bawah ya',
          [['Cewek', 'cewek'], ['Cowok', 'cowok']],
          message,
          { expiration }
        );
      } else if (type === 'age' && typeof client.sendButton === 'function') {
        const ageRows = [];
        for (let i = 11; i <= 50; i += 1) {
          ageRows.push({ title: `${i} tahun`, id: `${i}` });
        }
        const sections = [{ title: 'Pilih umur kamu di bawah', rows: ageRows }];
        const buttons = [['list', 'Klik disini', sections]];
        result = await client.sendButton(chatId, '', textMsg, 'Pilih umur kamu di bawah ya', buttons, message, {
          expiration,
          mentions: [sender]
        });
      } else {
        result = await client.sendMessage(
          chatId,
          { text: textMsg, mentions: [sender] },
          { quoted: message, ephemeralExpiration: expiration }
        );
      }
      if (result?.key) registerData.keyId = result.key;
    };

    switch (registerData.state) {
      case 'name': {
        if (/^(halo|hai|namaku|nama ku|hi|p\b|assalamu)/i.test(budy)) return;

        if (budy.length > 15) {
          registerData.failedAttempts += 1;
          await sendReplySafe(client, chat, 'Nama kepanjangan! max 15 huruf aja ya. e.g., Ryaa', message, expiration);
          return;
        }

        registerData.tempName = budy.replace(/\b\w/g, (char) => char.toUpperCase());
        registerData.state = 'confirm_name';
        await sendAndStoreKey(chat, `Yakin nama kamu *${registerData.tempName}*?`, 'confirm');
        break;
      }

      case 'confirm_name': {
        const confirmInput = budy.toLowerCase().trim();
        if (/^(tidak|tdk|ngga|nggak|bukan|salah|g|gk|gak)$/.test(confirmInput)) {
          registerData.state = 'name';
          await sendAndStoreKey(chat, 'Oke, silahkan ketik ulang nama kamu ya.', 'text');
          return;
        }
        if (!/^(ya|y|yoi|bener|benar)$/.test(confirmInput)) {
          registerData.failedAttempts += 1;
          await sendReplySafe(client, chat, 'Pilih *Ya* atau *Tidak* lewat tombol aja ya', message, expiration);
          return;
        }

        registerData.name = registerData.tempName;
        registerData.state = 'age';
        await sendAndStoreKey(chat, `Oke @${sender.split('@')[0]}, umur kamu sekarang berapa? jawab jujur ya 😉`, 'age');
        break;
      }

      case 'age': {
        const cleanText = budy.trim();
        if (cleanText.startsWith('@')) return;

        const matchAge = cleanText.length > 10
          ? null
          : (cleanText.match(/\b(\d{1,3})\s*(?:tahun|thun|thn|th)?\b/i) || [])[1];

        if (!matchAge) {
          registerData.failedAttempts += 1;
          await sendReplySafe(client, chat, 'Format umur salah! balas pake angka aja ya, e.g., 18', message, expiration);
          return;
        }

        const age = Number(matchAge);
        if (!Number.isInteger(age) || age <= 0) {
          registerData.failedAttempts += 1;
          await sendReplySafe(client, chat, 'Umur harus angka bulat ya. e.g., 18', message, expiration);
          return;
        }

        registerData.age = age;
        registerData.state = 'gender';
        await sendAndStoreKey(chat, `Oke @${sender.split('@')[0]}, terakhir nih. kamu cewek apa cowok?`, 'gender');
        break;
      }

      case 'gender': {
        const genderInput = budy.toLowerCase().trim();
        const finalGender = /^(cowo|cowok|laki|laki-laki|lanang|male|bro)$/.test(genderInput)
          ? 'L'
          : (/^(cewe|cewek|perempuan|female|sis)$/.test(genderInput) ? 'P' : null);

        if (!finalGender) {
          registerData.failedAttempts += 1;
          await sendReplySafe(client, chat, 'Pilih cewek atau cowok aja ya', message, expiration);
          return;
        }

        const { name, age: userAge, failedAttempts } = registerData;
        await sendMediaStickerSafe(client, chat, 'try_verify.webp', message, expiration);
        await delay(2500);

        let isFailed = false;
        let finalBanReason = '';

        if (failedAttempts >= 3) {
          isFailed = true;
          finalBanReason = 'terlalu sering salah format (lebih dari 3x)';
        } else if (userAge > 60) {
          isFailed = true;
          finalBanReason = 'umur di atas batas wajar';
        } else if (userAge < 11 && failedAttempts > 0) {
          isFailed = true;
          finalBanReason = 'di bawah umur dan gagal mengikuti format';
        }

        if (isFailed) {
          await handleFailedVerification(client, isWelcomeState, message, finalBanReason, users, registerData, ownerUserId);
          return;
        }

        let userNumber = sender.split('@')[0];
        try {
          userNumber = phoneNumber(`+${sender.replace('@s.whatsapp.net', '')}`).getNumber('international');
        } catch {
          // gunakan nomor mentah jika parser nomor internasional gagal
        }

        users.name = name;
        users.age = userAge;
        users.gender = finalGender;
        users.register = true;
        users.limit = Number(users.limit || 0);

        const userGender = finalGender === 'L' ? 'Cowok' : 'Cewek';
        let verifiedText = 'Verifikasi berhasil! 🎉\n\n';
        verifiedText += isWelcomeState
          ? `Halo *${name}*, selamat bergabung!\n`
          : `Halo *${name}*, data kamu diperbarui:\n`;
        verifiedText += `Umur: ${userAge} tahun\nJenis Kelamin: ${userGender}\nNomor: ${userNumber}\n`;

        const isFirstTime = !users.registergift;
        if (isFirstTime) {
          verifiedText += 'Kamu dapat +35 limit gratis ya!\n';
          users.limit += 35;
          users.registergift = true;
          if (ownerUserId && users.status_per_bot?.[ownerUserId]) {
            users.status_per_bot[ownerUserId].limit = Number(users.status_per_bot[ownerUserId].limit || 0) + 35;
            users.status_per_bot[ownerUserId].updatedAt = Date.now();
          }
        }

        await sendMediaStickerSafe(client, chat, 'verify_success.webp', message, expiration);

        if (isWelcomeState || isFirstTime) {
          try {
            const userName = (global.db.users[sender] || store.contacts?.[sender] || {}).name || `@${sender.split('@')[0]}`;
            const ppUrl = await utils.getCachedPP(client, sender, 1300);
            const metadata = global.db?.metadata?.[chat] || {};
            const subject = metadata.subject || 'Group';
            const memberCount = metadata.participants?.length || 0;
            const imageBuffer = await renderGroupBanner('WELCOME', userName, subject, memberCount, ppUrl);

            await client.sendMessage(
              chat,
              { image: imageBuffer, caption: verifiedText, mentions: [sender] },
              { ephemeralExpiration: expiration }
            );
          } catch (bannerErr) {
            reportRuntimeError('system/verification.js (banner)', bannerErr);
            await client.sendMessage(
              chat,
              { text: verifiedText, mentions: [sender] },
              { ephemeralExpiration: expiration }
            );
          }
        }

        if (registerData.timeout) clearTimeout(registerData.timeout);
        delete global.registered[sender];
        if (global.db.verification) delete global.db.verification[sender];
        multidb.save();

        const botNumber = String(client.user?.jid || client.user?.id || '').split(':')[0].split('@')[0];
        if (botNumber && BOT_NUMBER.includes(botNumber) && fs.existsSync(MAIN_DATABASE_FILE_PATH)) {
          const ownerTarget = mapping.cfg?.owner || '6285702691440@s.whatsapp.net';
          await client.sendMessage(ownerTarget, {
            document: fs.readFileSync(MAIN_DATABASE_FILE_PATH),
            caption: `Users Registered:\nName: ${name}\nAge: ${userAge}\nGender: ${finalGender}`,
            mimetype: 'application/json',
            fileName: 'database.json'
          }).catch(() => {});
        }
        break;
      }

      default:
        break;
    }
  } catch (err) {
    console.error('[VERIFY PROCESS ERROR]', err?.stack || err?.message || err);
    reportRuntimeError('system/verification.js (processVerification)', err);
  }
};