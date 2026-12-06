// handler perintah mode private bot terpadu dengan core/config.js dan folder system bersama
import {
  generateWAMessageContent,
  generateMessageID,
  jidNormalizedUser,
  S_WHATSAPP_NET
} from '@whiskeysockets/baileys';
import { exec, execSync } from 'child_process';
import fs from 'fs';
import axios from 'axios';
import fetch from 'node-fetch';
import util from 'util';
import path from 'path';
import archiver from 'archiver';
import sharp from 'sharp';
import ffmpeg from 'fluent-ffmpeg';
import toMs from 'ms';
import { performance } from 'perf_hooks';
import os from 'os';

import config, {
  CURRENT_DIR,
  PLUGINS_ROOT_DIR,
  QRIS_STORAGE_DIR,
  SESSIONS_ROOT_FOLDER_PATH,
  SYSTEM_ROOT_DIR,
  TRASH_ROOT_DIR
} from '../core/config.js';
import func from '../system/functions.js';
import multidb from '../system/multidb.js';
import socket from '../system/socket.js';
import lid from '../system/lid.js';
import utils from '../system/utils.js';
import loader from '../system/loader.js';
import WhatsAppBot from './clone.js';
import {
  uploadToTop4Top,
  Telegraph,
  uploadPermanent,
  uploadTemporary,
  uploadOws,
  uploadZass
} from './system/uploader.js';
import { AskMe, askAI } from './system/neosoft.js';
import * as sadap from './system/sadap.js';

const defaultQrisPath = path.join(QRIS_STORAGE_DIR, 'qris.jpg');
const devs = Array.isArray(config.devs) ? config.devs : [];
const groupCommands = ['hidetag', 'h', 'list'];
const regexTT = /tiktok\.com\/(?:@[\w.-]+\/video\/\d+|t\/\w+)|v[mt]\.tiktok\.com\/\w+/i;
const ilham = '6283128562450@s.whatsapp.net';
const isBlockedBot = (bot) => Boolean(bot && (bot.includes(ilham) || bot === ilham));

// menormalkan path sesi clone agar selalu mengarah ke volume persisten SESSIONS_ROOT_FOLDER_PATH
function resolveCloneSessionPath(rawSessionPath, numberInput = '') {
  const cleanNum = String(numberInput || '').replace(/\D/g, '');
  if (rawSessionPath && typeof rawSessionPath === 'string') {
    const trimmed = rawSessionPath.trim();
    if (path.isAbsolute(trimmed)) return trimmed;
    const legacyResolved = path.resolve(CURRENT_DIR, trimmed);
    if (fs.existsSync(legacyResolved)) return legacyResolved;
    return path.join(SESSIONS_ROOT_FOLDER_PATH, path.basename(trimmed));
  }
  return path.join(SESSIONS_ROOT_FOLDER_PATH, `clone_${cleanNum}`);
}

// membuat arsip zip proyek di dalam folder sementara TRASH_ROOT_DIR
function createProjectBackupArchive(outputZipPath, ignorePatterns = []) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(outputZipPath), { recursive: true });
    const output = fs.createWriteStream(outputZipPath);
    const archive = archiver('zip', { zlib: { level: 9 } });

    output.on('close', () => resolve(archive.pointer()));
    output.on('error', reject);
    archive.on('error', reject);

    archive.pipe(output);
    archive.glob('**/*', {
      cwd: CURRENT_DIR,
      ignore: [
        'node_modules/**/*',
        'temp/**/*',
        'sampah/**/*',
        'data/**/*',
        '.cache/**/*',
        '.npm/**/*',
        '.git/**/*',
        '*.zip',
        ...ignorePatterns
      ]
    });
    archive.finalize();
  });
}

// memproses seluruh pesan masuk pada sesi bot yang berjalan di mode private bot
export default async function handler(client, m, store) {
  client.cooldowns = client.cooldowns || {};

  if (m.body && m.body.includes("https://link.dana.id/danakaget")) {
    let caption = `─── *DANA KAGET DETECTED* ───\n\n`;
    caption += `⋄ *Info:* Ada link DANA Kaget nih!\n`;
    caption += `⋄ *Grup:* ${m.isGc ? 'Group Chat' : 'Private Chat'}\n`;
    caption += `⋄ *Sender:* ${m.sender.split('@')[0]}\n\n`;
    caption += `⋄ *Link:* ${m.body}\n\n`;
    await utils.sendMessage(caption, true);
    // await client.sendMessage(m.bot, {text: caption});
    return
  }

  if (m.sender.includes('628883924866@s.whatsapp.net')) {
    if (/protocolMessage/i.test(m.mtype)) return;
    let target = [
        '62895415497664@s.whatsapp.net',
    ]
    const type = m.mtype.replace(/Message/gi, '');
    const waSocket = socket.get('6285702691440@s.whatsapp.net');
    for (let jid of target) {
      let caption;
      if (/imageMessage|videoMessage/.test(m.mtype)) {
        let swBuffer = await m.download();
        caption = `Story ${type} From :\n\nName: ${m.pushname}\nUser: @${m.sender.split('@')[0] + (m.body ? '\nCaption: ' + m.body : '')}`;
        await utils.sendMessage(caption, type, swBuffer);
        await waSocket.sendMessage(jid, {
          [type.toLowerCase()]: swBuffer,
          caption: caption,
          mentions: [m.sender]
        }, {
          quoted: m,
          ephemeralExpiration: m.expiration
        })
      } else if (/audioMessage/.test(m.mtype)) {
        let swBuffer = await m.download()
        caption = `Story Audio From :\n\nName: ${m.pushname}\nUser: @${m.sender.split('@')[0]}`;
        await utils.sendMessage(caption, type, swBuffer);
        await waSocket.sendMessage(jid, {
          audio: swBuffer,
          mimetype: 'audio/ogg; codecs=opus',
          ptt: true
        }, {
          quoted: m,
          ephemeralExpiration: m.expiration
        })
        .then(q => client.sendMessage(jid, {
          text: caption,
          mentions: [m.sender]
        }, {
          quoted: q,
          ephemeralExpiration: m.expiration
        }))
      } else if (/extendedTextMessage/.test(m.mtype)) {
        caption = `Story Text From :\n\nName: ${m.pushname}\nUser: @${m.sender.split('@')[0] + (m.body ? '\nCaption: ' + m.body : '')}`;
        await utils.sendMessage(caption, type, swBuffer);
        await waSocket.sendMessage(jid, {
          text: caption,
          mentions: [m.sender]
      }, {
          quoted: m,
          ephemeralExpiration: m.expiration
        })
      }
    }
    return !0;
  }

  if (m.key && m.key.remoteJid === 'status@broadcast') return;
  if (m.isBot) return;

  const setting = global.db?.setting?.[m.bot] || {};

  try {
    const { week, time, date } = utils.timeZone();
    const packname = (setting?.packname || '').replace('+week', week).replace('+date', date).replace('+time', time);
    const author = (setting?.author || '').replace('+week', week).replace('+date', date).replace('+time', time);

    const prefix = setting.prefix || config.privateDefaults?.prefix || '#';
    const prefixes = /^[°•π÷×¶∆£¢€¥®™✓"_':=|~!?#$%^&.+-,\/\\©^]/i;
    const isCmd = Boolean(m.body && m.body.startsWith(prefix));
    const isPrefix = prefixes.test(m.body || '') ? (m.body || '').match(prefixes)[0] : '';
    const args = String(m.body || '').trim().split(/ +/).slice(1);
    const text = args.join(' ');
    const isOwner = [config.owner, m.bot, ...devs].includes(m.sender);

    let command = isOwner
      ? String(m.body || '').replace(prefix, '').trim().split(/ +/).shift().toLowerCase()
      : (isCmd ? String(m.body || '').replace(prefix, '').trim().split(/ +/).shift().toLowerCase() : '');

    if (!command && m.body && m.body.trim().toLowerCase() === 'list' && m.isPc) {
      command = 'list';
    }

    const cmd = prefix + command;
    const quoted = m.quoted ? m.quoted : m;
    const mime = quoted?.mime || '';
    const isMedia = /image\/(jpe?g|png)|video|webp|audi/.test(mime);
    const froms = m.quoted ? utils.resolveQuoted(m.quoted.sender) : utils.normalizeJid(text);

    /*const consoleLog = loader.get('console');
    if (consoleLog) {
      consoleLog(client, m, isPrefix);
    }*/

    // --- Inisialisasi & Eksekusi Auto-Forward / Sadap Terpisah ---
    await sadap.autoExecute(client, m, setting, config, devs);

    if (isBlockedBot(m.bot)) return true;

    let groupMetadata = {};
    let participants = [];
    let admins = [];
    let isAdmin = false;
    let isBotAdmin = false;

    if (m.isGc && groupCommands.includes(command)) {
      global.groupMetadataCache = global.groupMetadataCache || {};
      const now = Date.now();
      const cachedData = global.groupMetadataCache[m.chat];

      if (cachedData && now - cachedData.timestamp < 10000) {
        groupMetadata = cachedData.data;
      } else {
        groupMetadata = await client.groupMetadata(m.chat).catch(() => ({}));
        if (groupMetadata && groupMetadata.id) {
          global.groupMetadataCache[m.chat] = { timestamp: now, data: groupMetadata };
        }
      }

      lid.formatGroupParticipants(groupMetadata);
      participants = groupMetadata.participants || [];
      admins = participants.filter((v) => v.admin !== null).map((v) => v.id);
      isAdmin = admins.includes(m.sender);
      isBotAdmin = admins.includes(m.bot || client.user?.id);
    }

    const membersList = m.members || participants;

    const fkontak = {
      key: {
        fromMe: false,
        participant: m.sender,
        ...(m.chat ? { remoteJid: '0@s.whatsapp.net' } : {})
      },
      message: {
        contactMessage: {
          displayName: `${m.pushname}`,
          vcard: `BEGIN:VCARD\nVERSION:3.0\nN:;a,;;;\nFN:${m.pushname}\nitem1.TEL;waid=${m.sender.split('@')[0]}:${m.sender.split('@')[0]}\nitem1.X-ABLabel:Ponsel\nEND:VCARD`
        }
      }
    };

    const reply = (content) => client.sendMessage(
      m.chat,
      { text: content, mentions: client.ments(content) },
      { quoted: m, ephemeralExpiration: m.expiration }
    );

    const botDigits = String(m.bot || '').replace(/\D/g, '');
    const qrisPath = path.join(QRIS_STORAGE_DIR, `qris_${botDigits || 'default'}.jpg`);

    // menangani perintah cepat payment dan qris
    if (m.body && (m.isPc || (m.isGc && isOwner))) {
      const firstWord = m.body.trim().split(/ +/)[0];
      if (/^payment$/i.test(firstWord) || /^qris$/i.test(firstWord)) {
        let qrisBuffer = null;
        if (setting.payment_qris) {
          qrisBuffer = { url: setting.payment_qris };
        } else if (fs.existsSync(qrisPath)) {
          qrisBuffer = fs.readFileSync(qrisPath);
        } else if (fs.existsSync(defaultQrisPath)) {
          qrisBuffer = fs.readFileSync(defaultQrisPath);
        }

        if (/^payment$/i.test(firstWord)) {
          const defaultPaymentText = [
            '*PAYMENT E-WALLET*',
            '',
            `Atur metode pembayaran Anda melalui dashboard atau perintah ${prefix}setpayment.`,
            '',
            '📌 WAJIB SERTAKAN BUKTI TRANSFER SETELAH PEMBAYARAN.'
          ].join('\n');
          const paymentText = setting.payment_text || defaultPaymentText;

          await client.sendMessage(
            m.chat,
            { text: paymentText },
            { quoted: null, ephemeralExpiration: m.expiration }
          );
        } else if (/^qris$/i.test(firstWord) && (devs.includes(m.sender) || m.bot === config.owner)) {
          if (!qrisBuffer) {
            return reply(`⚠️ Gambar QRIS belum diatur. Balas gambar dengan ${prefix}setqris terlebih dahulu.`);
          }
          await client.sendMessage(
            m.chat,
            {
              image: qrisBuffer,
              caption: '*QRIS ALL PAYMENT*\n\n_pembayaran via `QRIS` + 300p untuk biaya admin_\n\n*SERTAKAN BUKTI TRANSFER*'
            },
            { quoted: null, ephemeralExpiration: m.expiration }
          );
        }
      }
    }

    // pelacakan pesan terhapus untuk fitur antidelete
    client.deleted = client.deleted || new Map();
    try {
      if (!m.isBot && !m.fromMe && !m.broadcast && m.key?.id) {
        if (!client.deleted.has(m.key.id)) {
          client.deleted.set(m.key.id, { key: m.key, message: { key: m.key, message: m.message } });
          if (client.deleted.size > 100) {
            const oldestKey = client.deleted.keys().next().value;
            client.deleted.delete(oldestKey);
          }
        }
      }

      if (m.mtype === 'protocolMessage' && m.msg?.type === 0) {
        const key = m.message?.protocolMessage?.key;
        if (key?.id) {
          const isTargetActive = m.isGc
            ? Boolean(global.db?.groups?.[m.chat]?.antidelete)
            : Boolean(setting.antidelete);

          if (isTargetActive && client.deleted.has(key.id)) {
            const msg = client.deleted.get(key.id);
            if (msg?.message) {
              await client.copyNForward(m.bot, msg.message, false, {
                quoted: msg.message,
                ephemeralExpiration: m.expiration
              });
              client.deleted.delete(key.id);
            }
          }
        }
      }
    } catch (antidelErr) {
      console.error('[ANTIDELETE ERROR]', antidelErr.message);
    }

    if (!setting.aiExcept) setting.aiExcept = [...devs];
    if (!global.db.vip) global.db.vip = [];
    if (!global.db.blockcmd) global.db.blockcmd = [];
    if (!Array.isArray(global.db.jadibot)) global.db.jadibot = [];

    const isVip = global.db.vip.includes(m.sender);
    const isDevOrVip = devs.includes(m.sender) || isVip;
    const isDev = devs.includes(m.sender) || m.bot === config.owner;

    // auto-reply ai santai saat mode offline aktif di chat pribadi
    const isImageContext = m.mtype === 'imageMessage' || (m.quoted && m.quoted.mtype === 'imageMessage');
    if (
      !setting.online &&
      (m.body || isImageContext) &&
      m.isPc &&
      /conversation|extendedTextMessage|imageMessage/.test(m.mtype) &&
      !/^(asalamualaikum|assalamualaikum|assalamu'alaikum)$/i.test(m.body) &&
      !m.fromMe &&
      !isPrefix &&
      !setting.aiExcept.includes(m.sender)
    ) {
      let user = global.db.users[m.sender];
      if (!user) {
        global.db.users[m.sender] = { id: m.sender, jid: m.sender, name: m.pushname, chat: 0 };
        user = global.db.users[m.sender];
      }

      const ainame = setting.botname || config.botname || 'Surya';
      const username = global.db.users[m.bot]?.name || config.ownername || 'Owner';
      if (!Object.prototype.hasOwnProperty.call(user, 'chat')) user.chat = 0;

      const cooldown = 21600000;
      const content = `Halo, aku ${ainame}. \`${username}\` lagi off nih, jadi aku yang balesin dulu ya. Ada yang bisa dibantu? 😄`;

      if (Date.now() - user.chat < cooldown) {
        const processRequest = async () => {
          global.aiSessions = global.aiSessions || {};
          if (!global.aiSessions[m.sender]) {
            global.aiSessions[m.sender] = { history: [], neoSessionId: null };
          }
          const session = global.aiSessions[m.sender];

          try {
            let imageContext = '';
            let mediaBuffer = null;
            const cleanText = m.body ? m.body.replace(/@\d+/g, '').trim() : '';

            if (m.mtype === 'imageMessage') mediaBuffer = await m.download();
            else if (m.quoted && m.quoted.mtype === 'imageMessage') mediaBuffer = await m.quoted.download();

            if (mediaBuffer) {
              const aiVision = new AskMe();
              const visionPrompt = cleanText || 'Tolong jelaskan secara detail gambar apa ini?';
              const visionResultObj = await aiVision.chat(visionPrompt, { image: mediaBuffer });
              if (visionResultObj?.msg) {
                imageContext = `\nHASIL ANALISIS GAMBAR:\n${visionResultObj.msg}\n`;
              }
            }

            const ownerContext = `\nSTATUS USER:\n- User yang berbicara ini BUKAN ${username}.\n- Panggil user dengan namanya (${user.name}) atau kata ganti santai.\n`;
            const historyText = session.history.slice(-8).join('\n');

            const fullPrompt = `Kamu adalah ${ainame}, teman ngobrol yang asik dan natural di WhatsApp.
KEPRIBADIAN: Santai, ramah, dan membumi layaknya manusia asli.
ATURAN UTAMA:
1. JAWABAN HARUS PENDEK! Maksimal 1-3 kalimat saja seperti orang membalas chat WA.
2. Gunakan bahasa Indonesia kasual ala chatting.
3. Jangan memakai format list atau bahasa formal yang kaku.
IDENTITAS: Namamu ${ainame}, bot pribadi milik ${username}, dirancang oleh SuryaDev.
${ownerContext}${imageContext}
RIWAYAT PERCAKAPAN:
${historyText || '-'}

User (${user.name}): ${cleanText || '[Mengirim Gambar]'}
${ainame}:`;

            const aiResult = await askAI(fullPrompt, session.neoSessionId);
            if (aiResult?.reply) {
              session.neoSessionId = aiResult.sessionId;
              session.history.push(`User: ${cleanText || '[Mengirim gambar]'}`);
              session.history.push(`${ainame}: ${aiResult.reply}`);
              if (session.history.length > 10) session.history = session.history.slice(-10);
              return aiResult.reply;
            }
            return 'Duh, sistemku lagi agak ngelag nih bentar ya 😅';
          } catch (error) {
            return `Yah, pesannya gagal diproses nih: ${error.message}`;
          }
        };

        await client.sendReact(m.chat, '🕒', m.key);
        const replyText = await processRequest();
        await client.reply(m.chat, replyText, m, { expiration: m.expiration });
        await client.sendReact(m.chat, '', m.key);
        return false;
      }

      await client.reply(m.chat, content, m, { expiration: m.expiration });
      user.chat = Date.now();
      return false;
    }

    // responder daftar katalog store (#list)
    if (!setting.list) setting.list = [];
    const responseKey = m.body?.trim().toLowerCase();

    if (responseKey && !isCmd && !m.isBot) {
      if (global.db.blockcmd.includes(responseKey) && !isDevOrVip) return;

      const data = setting.list.find((item) => item.name === responseKey);
      if (data) {
        try {
          const mediaPayload = data.type !== 'text' ? { url: data.content } : null;
          const options = { quoted: m, ephemeralExpiration: m.expiration };

          if (data.type === 'sticker') {
            await client.sendMessage(m.chat, { sticker: mediaPayload }, options);
          } else if (data.type === 'image') {
            await client.sendMessage(m.chat, { image: mediaPayload, caption: data.caption || '' }, options);
          } else if (data.type === 'video') {
            await client.sendReact(m.chat, '🕒', m.key);
            await client.sendMessage(m.chat, { video: mediaPayload, caption: data.caption || '' }, options);
          } else if (data.type === 'audio') {
            await client.sendMessage(m.chat, { audio: mediaPayload, mimetype: 'audio/mpeg', ptt: false }, options);
          } else if (data.type === 'text') {
            await client.sendMessage(m.chat, { text: data.content, mentions: client.ments(data.content) }, options);
          }
          return;
        } catch (e) {
          await client.sendReact(m.chat, '❌', m.key);
          console.error('[LIST RESPONDER ERROR]', e.message);
        }
      }
    }

    if (setting.self && !isOwner && !(command === 'list' && m.isPc)) return;

    if (m.mtype === 'reactionMessage' && m.message?.reactionMessage?.text === '🚫' && isOwner) {
      const key = m.msg?.key;
      if (key?.fromMe) {
        await client.sendMessage(m.chat || key.remoteJid, {
          delete: { remoteJid: m.chat, id: key.id, fromMe: key.fromMe, participant: key.participant || key.remoteJid }
        });
      }
    }

    if (command && global.db.blockcmd.includes(command) && !isDevOrVip) return;

    switch (command) {
      case 'qc':
      case 'qc2':
      case 'qc3':
      case 'qc4': {
        let content;
        if (args.length >= 1) content = args.join(' ');
        else if (m.quoted && m.quoted.text) content = m.quoted.text;
        else return m.reply('Input atau reply text!');

        if (!content) return m.reply(utils.example(cmd, 'hello world'));
        if (content.length > 100) return m.reply('Max 100 character!');

        await client.sendReact(m.chat, '🕒', m.key);
        try {
          let backgroundColor = '#CCFFFF';
          if (/qc2/.test(command)) backgroundColor = '#000000';
          if (/qc3/.test(command)) backgroundColor = '#FFFFFF';
          if (/qc4/.test(command)) backgroundColor = '#FF9999';

          const obj = {
            type: 'quote',
            format: 'png',
            backgroundColor,
            width: 512,
            height: 768,
            scale: 2,
            messages: [{
              entities: [],
              avatar: true,
              from: {
                id: 5,
                name: m.quoted ? (global.db.users[m.quoted.sender]?.name || m.pushname) : m.pushname,
                photo: {
                  url: await client.profilePictureUrl(m.quoted ? m.quoted.sender : m.sender, 'image')
                    .catch(() => 'https://files.catbox.moe/39hmb8.jpg')
                }
              },
              text: content,
              replyMessage: {}
            }]
          };
          const res = await axios.post(config.api.quickchat, obj, { headers: { 'Content-Type': 'application/json' } });
          const buffer = Buffer.from(res.data.result.image, 'base64');
          await client.sendSticker(m.chat, buffer, m, { packname, author, isFull: true, expiration: m.expiration });
        } catch (error) {
          await m.reply(error.message);
        }
        break;
      }

      case 'brat': {
        let content;
        if (args.length >= 1) content = args.join(' ');
        else if (m.quoted && m.quoted.text) content = m.quoted.text;
        else return m.reply('Input atau reply text!');

        if (!content) return m.reply(utils.example(cmd, 'hello world'));
        if (content.length > 100) return m.reply('Max 100 character!');

        await client.sendReact(m.chat, '🕒', m.key);
        const { data: buffer } = await axios.get(config.api.brat + encodeURIComponent(content), { responseType: 'arraybuffer' });
        await client.sendStickerFromUrl(m.chat, Buffer.from(buffer), m, { packname, author, expiration: m.expiration });
        break;
      }

      case 'tiktok':
      case 'ttdl':
      case 'tt': {
        let inputUrlText;
        if (args.length >= 1) inputUrlText = args.join(' ');
        else if (m.quoted && m.quoted.text) inputUrlText = m.quoted.text;

        if (!inputUrlText) return m.reply(utils.example(cmd, 'https://vt.tiktok.com/ZSF4cWcA2/'));
        if (!inputUrlText.includes('tiktok.com')) return m.reply('✗ Link tidak valid. Harus link TikTok.');

        const isUrlOnly = inputUrlText.includes('--url');
        const extractedLinks = func.generateLink(inputUrlText);
        const validTikTokLinks = extractedLinks.filter((v) => regexTT.test(v));
        const links = func.filterDuplicates(validTikTokLinks.map((v) => func.ttFixed(v)));

        if (links.length < 1) return m.reply('✗ Link TikTok tidak valid atau tidak ditemukan.');

        await client.sendReact(m.chat, '🕒', m.key);

        for (let i = 0; i < links.length; i += 1) {
          const currentUrl = links[i];
          try {
            const response = await fetch('https://aji-coder.vercel.app/download', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: currentUrl })
            });
            const res = await response.json();

            if (!res.status) {
              await reply(`✗ Gagal memproses link ke-${i + 1}.`);
              continue;
            }

            const commonInfo = `*TIKTOK DOWNLOADER${links.length > 1 ? ` (${i + 1}/${links.length})` : ''}*\n\n` +
              `- Author: *${res.author || '-'}*\n` +
              `- Deskripsi: ${res.title || '-'}`;

            let lastMsg = m;

            if (res.images && res.images.length > 0) {
              if (isUrlOnly) {
                const imgUrls = res.images.map((v, idx) => `› Slide ${idx + 1}: ${v}`).join('\n');
                lastMsg = await reply(`${commonInfo}\n\n🖼️ *Link Gambar:*\n${imgUrls}`);
              } else {
                lastMsg = await reply(`${commonInfo}\n\n_Mengirim ${res.images.length} gambar & audio..._`);
                for (const img of res.images) {
                  await client.sendMedia(m.chat, img, null, { expiration: m.expiration });
                  await func.delay(1000);
                }
              }
            } else if (res.nowm) {
              if (isUrlOnly) {
                lastMsg = await reply(`${commonInfo}\n\n🔗 *Link Video:*\n${res.nowm}`);
              } else {
                try {
                  lastMsg = await client.sendMessage(
                    m.chat,
                    { video: { url: res.nowm }, caption: `${commonInfo}\n\n_Mengirim audio..._`, mimetype: 'video/mp4' },
                    { quoted: m, ephemeralExpiration: m.expiration }
                  );
                } catch {
                  lastMsg = await reply(`${commonInfo}\n\n⚠️ _Gagal mengunduh media._\n\n🔗 *Link Video:*\n${res.nowm}`);
                }
              }
            }

            if (res.music) {
              if (isUrlOnly) {
                await reply(`🎵 *Link Audio:*\n${res.music}`);
              } else {
                await func.delay(1000);
                try {
                  await client.sendMessage(
                    m.chat,
                    { audio: { url: res.music }, mimetype: 'audio/mpeg', fileName: 'tiktok_audio.mp3' },
                    { quoted: lastMsg, ephemeralExpiration: m.expiration }
                  );
                } catch {
                  await reply(`⚠️ _Gagal mengirim audio_\n\n🎵 *Link Audio:*\n${res.music}`);
                }
              }
            }
          } catch (e) {
            await reply(`Terjadi kesalahan pada link ke-${i + 1}:\n${e.message}`);
          }

          if (links.length > 1) await func.delay(2000);
        }
        break;
      }

      case 'google': {
        if (!text) return reply(utils.example(cmd, 'node js esm'));
        const json = await func.google(text);
        if (json.status && json.results && json.results.length > 0) {
          const caption = json.results.map((data) =>
            `- *Title:* ${data.title}\n- *Desk:* ${data.snippet}\n- *Url:* ${data.link}`.trim()
          ).join('\n\n──────────────────\n\n');
          await reply(caption);
        } else {
          await reply(json.message);
        }
        break;
      }

      case 'setrawqris': {
        if (!quoted || !/image\/(jpe?g|png)/i.test(quoted.mime || '')) {
          return m.reply(`✗ Mohon kirim atau balas gambar QR Code dengan caption *${cmd}*`);
        }
        await client.sendReact(m.chat, '🕒', m.key);
        const buffer = await quoted.download();
        if (!buffer || buffer.length === 0) throw new Error('✗ Gagal mengunduh gambar QR Code.');
        const result = await utils.readQr(buffer);
        if (!result) return m.reply('✗ Tidak dapat membaca QR Code dari gambar yang diberikan.');
        setting.rawqris = result;
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'device': {
        if (!m.quoted) return m.reply('✗ Balas pesan target untuk mengecek jenis perangkatnya.');
        try {
          const deviceType = func.getDevice(m.quoted.id);
          await m.reply(`「 *DEVICE DETECTOR* 」\nDevice Type: *${deviceType}*`);
        } catch {
          await client.sendReact(m.chat, '❌', m.key);
        }
        break;
      }

      case 'cqris':
      case 'createqris': {
        if (!text) return m.reply(utils.example(cmd, '5000'));
        if (!setting.rawqris) return m.reply(`⚠️ Raw QRIS belum diatur. Balas gambar dengan ${prefix}setrawqris`);
        const [amount, fee] = text.split(',').map((str) => str.trim());
        await client.sendReact(m.chat, '🕒', m.key);
        const qrCodeData = utils.generateQRIS(amount, fee, setting.rawqris);
        const buffer = await utils.createQr(qrCodeData);
        await client.sendMessage(
          m.chat,
          { image: buffer, caption: `QRIS Pembayaran Rp${text}` },
          { quoted: m, ephemeralExpiration: m.expiration }
        );
        break;
      }

      case 'menu':
      case 'menu2': {
        const listblock = await client.fetchBlocklist().catch(() => []);
        const platform = `${process.platform} ${process.arch}`;
        const uptime = func.clockString(process.uptime() * 1000);

        const listmenu =
          `╭─❖ *Bot Information*\n` +
          `│ \`\`\`Prefix\`\`\`: ${prefix}\n` +
          `│ \`\`\`Total Blockir\`\`\`: ${listblock.length}\n` +
          `│ \`\`\`Uptime\`\`\`: ${uptime}\n` +
          `│ \`\`\`Platform\`\`\`: ${platform}\n` +
          `│ \`\`\`Memory\`\`\`: ${func.fileSize(process.memoryUsage().rss)}\n` +
          `╰──────────────\n\n` +
          `╭─❖ *User Information*\n` +
          `│ \`\`\`Name\`\`\`: ${m.pushname}\n` +
          `│ \`\`\`Number\`\`\`: @${m.sender.split('@')[0]}\n` +
          `╰──────────────\n\n` +
          `╭─❖ *Date Information*\n` +
          `│ \`\`\`Tanggal\`\`\`: ${date}\n` +
          `│ \`\`\`Hari\`\`\`: ${week}\n` +
          `│ \`\`\`Jam\`\`\`: ${time}\n` +
          `╰──────────────\n\n`;

        const menuData = [
          { title: 'INFO MENU', items: ['test', 'ping', 'listcaller'] },
          {
            title: 'CONVERTER',
            items: [
              'toimg', 'tomp3', 'tovn', 'sticker / s', 'stiker2 / s2', 'swm (pack|author)', 'stag',
              'tourl', 'tourl2', 'tourl3', 'tourl4', 'tourl5', 'tourl6',
              'qc / qc2 / qc3 / qc4', 'brat', 'ocr', 'todk / tomedia'
            ]
          },
          { title: 'ENHANCER', items: ['hd / upscale', 'hd2 / upscale2', 'hd3 / hdpic', 'hd4 / upscale4', 'hdvid / hdvideo'] },
          { title: 'DOWNLOADER', items: ['tiktok / ttdl / tt', 'aio / aiodl'] },
          { title: 'SEARCH & ISLAM', items: ['google', 'alquran / aq'] },
          { title: 'USER INFO', items: ['getname', 'getpp', 'getbio', 'device'] },
          {
            title: 'BOT SETTINGS',
            items: [
              'self', 'public / publik', 'online', 'offline', 'antidelete on/off',
              'anticall on/off', 'autoreadsw on/off', 'autoreactsw / autoreact on/off',
              'antivirtex on/off', 'caller+', 'caller-', 'setprefix', 'setwm',
              'setstag', 'setbotname', 'setusername', 'setstorename', 'setpp',
              'aiexcept', 'listprefix', 'cekprefix'
            ]
          },
          { title: 'CUSTOM PAYMENT', items: ['setpayment', 'setqris', 'setrawqris', 'createqris / cqris', 'resetpayment'] },
          {
            title: 'OWNER TOOLS',
            items: [
              'listgroup / listgc', 'listgcf / listgcfor', 'upswgc', 'hidetag / h',
              'resend', 'restoremsg', 'restart', 'block / unblock', 'listblock',
              'backupsc / backupme', 'upm', 'minifyall -y', 'unzip'
            ]
          },
          {
            title: 'STORE & VIP',
            items: ['addlist', 'updatelist', 'dellist', 'clearlist', 'list', 'addvip', 'delvip', 'listvip', 'blockcmd', 'delblockcmd', 'listblockcmd']
          },
          { title: 'JADIBOT', items: ['addbot / jadibot', 'renewsewa / sewa+ / sewa-', 'stopbot', 'startbot', 'delbot', 'listbot'] }
        ];

        const allmenu = menuData.map((category) => {
          const header = `╭────━•〔 *${category.title}* 〕•━────┐\n`;
          const items = category.items.map((item) => `│⌬ ${prefix}${item}`).join('\n');
          return `${header}${items}\n╰───···─────𖡹`;
        }).join('\n\n');

        await client.sendMessage(
          m.chat,
          {
            text: `${listmenu}${allmenu}`,
            contextInfo: { mentionedJid: client.ments(listmenu), forwardingScore: 256, isForwarded: true }
          },
          { quoted: m, ephemeralExpiration: m.expiration }
        );
        break;
      }

      case 'hidetag':
      case 'h': {
        if (!m.isGc) return reply('✗ Fitur ini hanya dapat digunakan di dalam grup.');
        if (!isAdmin && !isOwner) return reply('✗ Akses ditolak! Fitur ini hanya untuk Admin Grup.');
        if (!quoted.text) return reply(`✗ Masukkan teks hidetag.\nContoh: ${cmd} halo semua`);

        const uniqueMentions = [...new Set(membersList.map((p) => p.id))];
        await client.sendMessage(m.chat, { text: quoted.text, mentions: uniqueMentions }, { ephemeralExpiration: m.expiration });
        break;
      }

      case 'test': {
        await client.sendMessage(
          m.chat,
          { text: `Quick Test Done! ${m.pushname}\nAktif Selama : ${func.runtime(process.uptime())}` },
          { quoted: fkontak, ephemeralExpiration: m.expiration }
        );
        break;
      }

      case 'ping': {
        const old = performance.now();
        const ram = `${(os.totalmem() / Math.pow(1024, 3)).toFixed(2)} GB`;
        const freeRam = `${(os.freemem() / Math.pow(1024, 3)).toFixed(2)} GB`;
        const serverInfo = `Server Information\n\n- ${os.cpus().length} CPU: ${os.cpus()[0]?.model ?? 'Tidak diketahui'}\n- Uptime: ${Math.floor(os.uptime() / 86400)} days\n- Ram: ${freeRam}/${ram}\n- Speed: ${(performance.now() - old).toFixed(5)} ms`;
        await client.reply(m.chat, func.texted('monospace', serverInfo), m, { expiration: m.expiration });
        break;
      }

      case 'resend': {
        if (!m.quoted || !m.quoted.fakeObj) return m.reply('Reply image/video dengan caption.');
        if (/audio|video|image|webp|(application|text)\/(javascript|zip)/i.test(m.quoted.mime || '')) {
          const fakeObj = { ...m.quoted.fakeObj };
          if (fakeObj.message?.[m.quoted.mtype]) {
            fakeObj.message[m.quoted.mtype].caption = text || '';
          }
          await client.copyNForward(m.chat, fakeObj, false);
        } else {
          await m.reply(`Reply image/video dengan caption ${cmd}`);
        }
        break;
      }

      case 'self':
        if (!isOwner) return reply(config.mess.owner);
        if (setting.self) return reply('Already self mode.');
        setting.self = true;
        await reply('Successfully changed to self mode.');
        break;

      case 'public':
      case 'publik':
        if (!isOwner) return reply(config.mess.owner);
        if (!setting.self) return reply('Already public mode.');
        setting.self = false;
        await reply('Successfully changed to public mode.');
        break;

      case 'online':
      case 'offline': {
        if (!isOwner) return m.reply(config.mess.owner);
        if (command === 'online') {
          if (setting.online) return m.reply('Already in online mode.');
          setting.online = true;
          await m.reply('Successfully changed to online.');
        } else {
          if (!setting.online) return m.reply('Already in offline mode.');
          setting.online = false;
          await m.reply('Successfully changed to offline.');
        }
        break;
      }

      case 'listprefix': {
        let txt = '乂 *D A F T A R - P R E F I X*\n\n';
        const mainBotPrefix = global.db.setting[config.owner]?.prefix || '#';
        txt += `*Main Bot:* ${mainBotPrefix}\n`;

        const jadibots = global.db.jadibot || [];
        if (jadibots.length > 0) {
          txt += '\n*Clone Bots:*\n';
          jadibots.forEach((botData, i) => {
            const jid = botData.number;
            const prefixClone = global.db.setting[jid]?.prefix || '#';
            txt += `${i + 1}. @${jid.split('@')[0]} ➜ ${prefixClone}\n`;
          });
        } else {
          txt += '\n_Tidak ada bot clone yang terdaftar._';
        }

        await client.sendMessage(m.chat, { text: txt, mentions: jadibots.map((v) => v.number) }, { quoted: m });
        break;
      }

      case 'cekprefix': {
        if (!froms) return reply(`Kirim nomor atau reply pesan bot target!\nContoh: ${cmd} 628xxx`);
        let prefixTarget = global.db.setting[froms]?.prefix;
        if (!prefixTarget) {
          if (froms === config.owner) prefixTarget = '# (Default)';
          else return reply(`❌ Tidak ada data prefix untuk @${froms.split('@')[0]}.`);
        }
        await reply(`Prefix untuk @${froms.split('@')[0]} adalah: *${prefixTarget}*`);
        break;
      }

      case 'blockcmd': {
        if (!isDev) return reply('❌ Akses ditolak! Khusus Developer.');
        if (!text) return reply(`Masukkan nama command atau list.\nContoh: ${cmd} sewabotres`);
        const targetCmd = text.toLowerCase().trim();
        if (global.db.blockcmd.includes(targetCmd)) return reply(`Command/list *${targetCmd}* sudah diblokir.`);
        global.db.blockcmd.push(targetCmd);
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'delblockcmd': {
        if (!isDev) return reply('❌ Akses ditolak! Khusus Developer.');
        if (!text) return reply(`Masukkan nama command/list.\nContoh: ${cmd} sewabotres`);
        const targetCmd = text.toLowerCase().trim();
        const index = global.db.blockcmd.indexOf(targetCmd);
        if (index === -1) return reply(`Command/list *${targetCmd}* tidak ditemukan.`);
        global.db.blockcmd.splice(index, 1);
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'listblockcmd': {
        if (!isDev) return reply('❌ Akses ditolak! Khusus Developer.');
        if (global.db.blockcmd.length === 0) return reply('Daftar blockcmd saat ini kosong.');
        const txt = `乂 *D A F T A R - B L O C K C M D*\n\n${global.db.blockcmd.map((v, i) => `${i + 1}. ${v}`).join('\n')}`;
        await reply(txt);
        break;
      }

      case 'listgroup':
      case 'listgrup':
      case 'listgc': {
        if (!isOwner) return m.reply(config.mess.owner);
        const groupDataObj = await client.groupFetchAllParticipating().catch(() => ({}));
        const groupData = Object.values(groupDataObj);
        if (groupData.length === 0) return m.reply('✗ Tidak ada grup yang ditemukan.');

        const numberRaw = args[0];
        const action = args[1];

        if (!(numberRaw && action)) {
          const listText = groupData.map((g, i) =>
            `${i + 1}. *${g.subject}*\n   ID: \`${g.id}\` (${g.participants?.length || 0} peserta)`
          ).join('\n\n');
          return m.reply(`⧉ *DAFTAR GRUP (${groupData.length})*\n\n${listText}\n\nGunakan: ${cmd} <nomor> <detail|id|link|open|close|leave|admin|member>`);
        }

        const number = parseInt(numberRaw, 10);
        if (isNaN(number) || number < 1 || number > groupData.length) return m.reply('✗ Nomor grup tidak valid.');

        const selectedGroup = groupData[number - 1];
        const groupId = selectedGroup.id;
        lid.convertLidParticipants(selectedGroup);

        const botJid = jidNormalizedUser(client.user?.id || '');
        const isBotAdminInTargetGroup = selectedGroup.participants.some(
          (p) => p.id === botJid && (p.admin === 'admin' || p.admin === 'superadmin')
        );

        switch (action.toLowerCase()) {
          case 'id':
            return m.reply(`⧉ *ID GRUP*\n\n⋄ Nama: ${selectedGroup.subject}\n⋄ ID: \`${groupId}\``);
          case 'detail':
            return m.reply(
              `– *DETAIL GRUP*\n\n` +
              `⋄ Nama Grup: ${selectedGroup.subject}\n` +
              `⋄ ID Grup: ${selectedGroup.id}\n` +
              `⋄ Total Member: ${selectedGroup.participants.length}\n` +
              `⋄ Bot Admin: ${isBotAdminInTargetGroup ? 'Ya' : 'Tidak'}`
            );
          case 'profile': {
            const profileUrl = await client.profilePictureUrl(groupId, 'image').catch(() => 'https://files.catbox.moe/ifx2y7.png');
            const profileBuf = await func.getBuffer(profileUrl);
            return client.sendMessage(m.chat, { image: profileBuf, caption: `Profil Grup: ${selectedGroup.subject}` }, { quoted: m, ephemeralExpiration: m.expiration });
          }
          case 'desc': {
            const desc = selectedGroup.desc || global.db.metadata?.[groupId]?.desc || (await client.groupMetadata(groupId).catch(() => ({}))).desc;
            return m.reply(desc ? String(desc) : '✗ Deskripsi grup kosong.');
          }
          case 'link': {
            if (!isBotAdminInTargetGroup) return m.reply(config.mess.botAdmin);
            const code = await client.groupInviteCode(groupId).catch(() => '');
            return m.reply(code ? `Link Group ${selectedGroup.subject}\n\nhttps://chat.whatsapp.com/${code}` : '✗ Gagal mendapatkan link grup.');
          }
          case 'leave':
            await client.groupLeave(groupId);
            return m.reply(`✓ Berhasil keluar dari grup "${selectedGroup.subject}".`);
          case 'close':
            if (!isBotAdminInTargetGroup) return m.reply(config.mess.botAdmin);
            await client.groupSettingUpdate(groupId, 'announcement');
            return m.reply(`✓ Grup "${selectedGroup.subject}" berhasil ditutup.`);
          case 'open':
            if (!isBotAdminInTargetGroup) return m.reply(config.mess.botAdmin);
            await client.groupSettingUpdate(groupId, 'not_announcement');
            return m.reply(`✓ Grup "${selectedGroup.subject}" berhasil dibuka.`);
          case 'admin': {
            const groupAdmins = selectedGroup.participants.filter((u) => u.admin === 'admin' || u.admin === 'superadmin');
            const adminList = groupAdmins.map((u, idx) => `${idx + 1}. @${u.id?.split('@')[0]}`).join('\n');
            return client.sendMessage(m.chat, { text: `✦ Daftar Admin "${selectedGroup.subject}"\n\n${adminList || 'Tidak ada.'}`, mentions: groupAdmins.map((x) => x.id) }, { quoted: m });
          }
          case 'member': {
            const memberList = selectedGroup.participants.map((u, idx) => `${idx + 1}. @${u.id?.split('@')[0]}`).join('\n');
            return client.sendMessage(m.chat, { text: `✦ Daftar Member "${selectedGroup.subject}"\n\n${memberList || 'Kosong.'}`, mentions: selectedGroup.participants.map((x) => x.id) }, { quoted: m });
          }
          default:
            return m.reply(`✗ Opsi "${action}" tidak valid.`);
        }
      }

      case 'listgcf':
      case 'listgcfor': {
        if (!devs.includes(m.sender)) return m.reply('❌ Akses ditolak! Khusus Developer.');
        if (!text) {
          return m.reply(`✦ *FORMAT*\n- ${cmd} info\n- ${cmd} 628xxx\n- ${cmd} 628xxx|1 detail`);
        }

        const activeSockets = socket.getAllSockets();
        if (/^(info|listbot)/i.test(text)) {
          if (activeSockets.length === 0) return m.reply('✧ Tidak ada soket bot aktif saat ini.');
          const rows = activeSockets.map((s, idx) => {
            const jid = jidNormalizedUser(s.user?.jid || s.user?.id || '');
            return `${idx + 1}. +${jid.split('@')[0]}`;
          }).join('\n');
          return m.reply(`⧉ *SOKET AKTIF (${activeSockets.length})*\n\n${rows}`);
        }

        const [targetNumRaw, restStr = ''] = text.split('|').map((v) => v.trim());
        const targetNum = targetNumRaw.replace(/\D/g, '');
        if (!targetNum) return m.reply('✗ Nomor bot tidak valid.');

        const botSocket = socket.get(targetNum) || activeSockets.find((s) => String(s.user?.jid || s.user?.id || '').includes(targetNum));
        if (!botSocket) return m.reply(`✧ Bot +${targetNum} tidak sedang online.`);

        const groupData = Object.values(await botSocket.groupFetchAllParticipating().catch(() => ({})));
        if (groupData.length === 0) return m.reply(`✧ Tidak ada grup pada bot +${targetNum}.`);

        const [numberRaw, action] = restStr.split(/\s+/).filter(Boolean);
        if (!(numberRaw && action)) {
          const listText = groupData.map((g, i) => `${i + 1}. *${g.subject}* (${g.participants?.length || 0})\n   \`${g.id}\``).join('\n\n');
          return m.reply(`⧉ *GRUP BOT +${targetNum} (${groupData.length})*\n\n${listText}`);
        }

        const idx = parseInt(numberRaw, 10) - 1;
        if (isNaN(idx) || !groupData[idx]) return m.reply('✗ Nomor urut grup tidak valid.');

        const selectedGroup = groupData[idx];
        const groupId = selectedGroup.id;
        lid.convertLidParticipants(selectedGroup);
        const botJidNormalized = jidNormalizedUser(botSocket.user?.jid || botSocket.user?.id || '');
        const isBotAdminTarget = selectedGroup.participants.some((p) => p.id === botJidNormalized && (p.admin === 'admin' || p.admin === 'superadmin'));

        switch (action.toLowerCase()) {
          case 'id':
            return m.reply(`⧉ *ID GRUP*\n${selectedGroup.subject}\n\`${groupId}\``);
          case 'detail':
            return m.reply(`⧉ *DETAIL GRUP*\n• Nama: ${selectedGroup.subject}\n• ID: ${groupId}\n• Member: ${selectedGroup.participants.length}\n• Bot Admin: ${isBotAdminTarget ? 'Ya' : 'Tidak'}`);
          case 'link': {
            if (!isBotAdminTarget) return m.reply('✗ Bot target harus admin.');
            const code = await botSocket.groupInviteCode(groupId).catch(() => '');
            return m.reply(code ? `https://chat.whatsapp.com/${code}` : '✗ Gagal mengambil link.');
          }
          case 'open':
            if (!isBotAdminTarget) return m.reply('✗ Bot target harus admin.');
            await botSocket.groupSettingUpdate(groupId, 'not_announcement');
            return m.reply(`✓ Grup "${selectedGroup.subject}" dibuka.`);
          case 'close':
            if (!isBotAdminTarget) return m.reply('✗ Bot target harus admin.');
            await botSocket.groupSettingUpdate(groupId, 'announcement');
            return m.reply(`✓ Grup "${selectedGroup.subject}" ditutup.`);
          case 'leave':
            await botSocket.groupLeave(groupId);
            return m.reply(`✓ Bot +${targetNum} keluar dari "${selectedGroup.subject}".`);
          default:
            return m.reply(`✗ Opsi "${action}" tidak valid.`);
        }
      }

      case 'upswgc':
      case 'upswgroup':
      case 'statusgroup': {
        const GROUP_JID_REGEX = /(\d{10,25}@g\.us)/;
        const textMsg = text || '';
        let groupId = textMsg.match(GROUP_JID_REGEX)?.[1] || null;

        if (!groupId) {
          if (!m.isGc) return m.reply('Perintah ini hanya bisa digunakan di grup atau sertakan ID grup.');
          groupId = m.chat;
        }
        if (!isOwner && !devs.includes(m.sender)) return m.reply('Akses ditolak! Khusus Owner/Developer.');
        if (!/^\d+@g\.us$/.test(groupId)) return m.reply('✗ Format ID grup tidak valid.');

        await client.sendReact(m.chat, '🕒', m.key);
        try {
          const groupData = Object.values(await client.groupFetchAllParticipating().catch(() => [])).find((x) => x.id === groupId);
          if (!groupData) return m.reply('✗ Bot tidak berada di grup dengan ID tersebut.');

          const caption = textMsg.replace(GROUP_JID_REGEX, '').trim() || (quoted && quoted.text) || '';
          const mediaMime = (quoted.msg || quoted).mimetype || quoted.mime || '';
          let storyData;

          if (/image/.test(mediaMime)) storyData = { image: await quoted.download(), caption };
          else if (/video/.test(mediaMime)) storyData = { video: await quoted.download(), caption };
          else if (/audio/.test(mediaMime)) storyData = { audio: await quoted.download(), mimetype: 'audio/mp4' };
          else if (caption) {
            const bgColors = ['#FF5733', '#33FF57', '#3357FF', '#F033FF', '#33FFF0', '#1A1A1A'];
            storyData = { text: caption, backgroundColor: bgColors[Math.floor(Math.random() * bgColors.length)] };
          } else {
            return m.reply(`Balas media atau isi teks.\nContoh: ${cmd} Halo`);
          }

          const bgColor = storyData.backgroundColor;
          if (bgColor) delete storyData.backgroundColor;

          const waMsgContent = await generateWAMessageContent(storyData, { upload: client.waUploadToServer });
          const innerMsg = waMsgContent.message || waMsgContent;

          if (innerMsg.extendedTextMessage && bgColor) {
            let hex = String(bgColor).replace('#', '');
            if (hex.length === 6) hex = `FF${hex}`;
            innerMsg.extendedTextMessage.backgroundArgb = parseInt(hex, 16);
            innerMsg.extendedTextMessage.textArgb = 0xffffffff;
            innerMsg.extendedTextMessage.font = 1;
          }

          await client.relayMessage(groupId, { groupStatusMessageV2: { message: innerMsg } }, { messageId: generateMessageID() });
          await m.reply(`✅ Status grup berhasil dikirim ke ${groupData.subject || groupId.split('@')[0]}`);
        } catch (error) {
          await m.reply(`✗ Gagal mengirim status grup:\n${error.message}`);
        }
        break;
      }

      case 'addvip': {
        if (!isOwner && !devs.includes(m.sender)) return reply('❌ Akses ditolak! Khusus Developer.');
        const target = m.quoted ? m.quoted.sender : (text ? `${text.replace(/\D/g, '')}@s.whatsapp.net` : false);
        if (!target) return reply(`Kirim nomor atau reply pesan!\nContoh: ${cmd} 628xxx`);
        if (global.db.vip.includes(target)) return reply('Sudah menjadi VIP sebelumnya.');
        global.db.vip.push(target);
        await client.sendReact(m.chat, '✅', m.key);
        await reply(`🎉 @${target.split('@')[0]} berhasil ditambahkan ke daftar VIP/Reseller.`);
        break;
      }

      case 'delvip': {
        if (!isOwner && !devs.includes(m.sender)) return reply('❌ Akses ditolak! Khusus Developer.');
        const target = m.quoted ? m.quoted.sender : (text ? `${text.replace(/\D/g, '')}@s.whatsapp.net` : false);
        if (!target) return reply(`Kirim nomor atau reply pesan!\nContoh: ${cmd} 628xxx`);
        const index = global.db.vip.indexOf(target);
        if (index === -1) return reply('Pengguna tersebut bukan VIP.');
        global.db.vip.splice(index, 1);
        await client.sendReact(m.chat, '✅', m.key);
        await reply(`🗑️ @${target.split('@')[0]} berhasil dihapus dari daftar VIP/Reseller.`);
        break;
      }

      case 'listvip': {
        if (!isOwner && !devs.includes(m.sender)) return reply('❌ Akses ditolak!');
        if (global.db.vip.length === 0) return reply('Daftar VIP kosong.');
        const txt = `乂 *D A F T A R - V I P*\n\n${global.db.vip.map((v, i) => `${i + 1}. @${v.split('@')[0]}`).join('\n')}`;
        await client.sendMessage(m.chat, { text: txt, mentions: global.db.vip }, { quoted: m });
        break;
      }

      case 'addlist': {
        if (!isAdmin && !isOwner) return reply('❌ Akses ditolak! Khusus Admin Grup/Owner.');
        const name = text?.trim().toLowerCase();
        if (!name) return reply('✗ Masukkan nama list!');
        if (setting.list.some((x) => x.name === name)) return reply('✗ Nama ini sudah ada di database!');
        if (!m.quoted) return reply(`✗ Reply ke gambar/video/audio/teks dengan perintah:\nContoh: ${cmd} nama_list`);

        await client.sendReact(m.chat, '🕒', m.key);
        try {
          let urlData;
          let mediaType = 'text';
          if (/webp|audio|image\/(jpe?g|png)|video\/mp4/.test(m.quoted.mime || '')) {
            const mediaBuf = await m.quoted.download();
            if (mediaBuf.length > 30 * 1024 * 1024) return reply('⚠️ File terlalu besar! Maksimal 30 MB.');
            const uploaded = await uploadOws(mediaBuf);
            urlData = uploaded.uploaded[0].url;
            if (/webp/.test(m.quoted.mime)) mediaType = 'sticker';
            else if (/audio/.test(m.quoted.mime)) mediaType = 'audio';
            else if (/image/.test(m.quoted.mime)) mediaType = 'image';
            else if (/video/.test(m.quoted.mime)) mediaType = 'video';
          } else if (m.quoted.text) {
            urlData = m.quoted.text;
          } else {
            return reply('✗ Reply ke media atau teks!');
          }

          setting.list.push({
            name,
            type: mediaType,
            content: urlData,
            ...(mediaType === 'image' || mediaType === 'video' ? { caption: m.quoted.caption || '' } : {})
          });
          await reply(`✓ Berhasil menambahkan list *${name}* (${mediaType})!`);
        } catch (err) {
          await reply(`✗ Terjadi error: ${err.message}`);
        }
        break;
      }

      case 'updatelist': {
        if (!isAdmin && !isOwner) return reply('❌ Akses ditolak!');
        const name = text?.trim().toLowerCase();
        if (!name) return reply('✗ Masukkan nama list yang mau diupdate!');
        const index = setting.list.findIndex((x) => x.name === name);
        if (index === -1) return reply(`✗ List tidak ditemukan! Gunakan ${prefix}addlist.`);
        if (!m.quoted) return reply(`✗ Reply ke media/teks baru untuk mengupdate *${name}*!`);

        await client.sendReact(m.chat, '🔄', m.key);
        try {
          let urlData;
          let newType = 'text';
          if (/webp|audio|image\/(jpe?g|png)|video\/mp4/.test(m.quoted.mime || '')) {
            const mediaBuf = await m.quoted.download();
            if (mediaBuf.length > 30 * 1024 * 1024) return reply('⚠️ File terlalu besar! Maksimal 30 MB.');
            const uploaded = await uploadOws(mediaBuf);
            urlData = uploaded.uploaded[0].url;
            if (/webp/.test(m.quoted.mime)) newType = 'sticker';
            else if (/audio/.test(m.quoted.mime)) newType = 'audio';
            else if (/image/.test(m.quoted.mime)) newType = 'image';
            else if (/video/.test(m.quoted.mime)) newType = 'video';
          } else if (m.quoted.text) {
            urlData = m.quoted.text;
          } else {
            return reply('✗ Reply ke media atau teks!');
          }

          setting.list[index] = {
            name,
            type: newType,
            content: urlData,
            ...(newType === 'image' || newType === 'video' ? { caption: m.quoted.caption || '' } : {})
          };
          await reply(`✓ Sukses update list *${name}*!`);
        } catch {
          await reply('✗ Terjadi error saat update.');
        }
        break;
      }

      case 'dellist': {
        if (!isAdmin && !isOwner) return reply('❌ Akses ditolak!');
        const name = text?.trim().toLowerCase();
        if (!name) return reply(`Contoh: ${cmd} list_name`);
        const index = setting.list.findIndex((x) => x.name === name);
        if (index === -1) return reply('✗ List tidak ada di database!');
        setting.list.splice(index, 1);
        await reply(`✓ Berhasil menghapus list *${name}*!`);
        break;
      }

      case 'clearlist': {
        if (!isAdmin && !isOwner) return reply('❌ Akses ditolak!');
        if (setting.list.length === 0) return reply('Database list masih kosong.');
        setting.list = [];
        await reply('✓ Semua data list berhasil dihapus.');
        break;
      }

      case 'list': {
        const listData = setting.list || [];
        if (listData.length === 0) return reply('✗ Belum ada list di database.');
        const gName = groupMetadata?.subject || setting.storename || config.privateDefaults?.storename || 'XU STORE';
        let caption = `𐙚 .˚ 𝗟𝗶𝘀𝘁 𝗠𝗲𝗻𝘂 ${gName} .˚ 𐙚\n. . . . . . . . . . . . . 🎀\n\n╭ ┈ ┈ ┈ ┈ ┈ ┈ ┈ 𐙚\n`;
        listData.sort((a, b) => a.name.localeCompare(b.name)).forEach((item) => {
          const itemType = item.type !== 'text' ? ` (*${item.type}*)` : '';
          caption += `┊ ᰔ *${item.name}*${itemType}\n`;
        });
        caption += '╰ ┈ ┈ ┈ ┈ ┈ ┈ ┈ 𐙚\n\n𝗄𝖾𝗍𝗂𝗄 𝗇𝖺𝗆𝖺 𝗅𝗂𝗌𝗍 𝖽𝗂 𝖺𝗍𝖺𝗌\n𝗎𝗇𝗍𝗎𝗄 𝗆𝖾𝗅𝗂𝗁𝖺𝗍 𝖽𝖾𝗍𝖺𝗂𝗅𝗇𝗒𝖺.';
        await client.reply(m.chat, caption, m, { expiration: m.expiration });
        break;
      }

      case 'aiexcept': {
        if (!setting.aiExcept) setting.aiExcept = [];
        const action = args[0]?.toLowerCase();
        const target = m.quoted
          ? m.quoted.sender
          : (m.mentionedJid?.[0] || (args.length > 1 ? `${args.slice(1).join('').replace(/\D/g, '')}@s.whatsapp.net` : null));

        if (action === 'list') {
          if (setting.aiExcept.length === 0) return await reply('Tidak ada user yang dikecualikan dari AI.');
          let txt = '*Daftar Pengecualian AI:*\n\n';
          setting.aiExcept.forEach((jid, i) => { txt += `${i + 1}. @${jid.split('@')[0]}\n`; });
          return await reply(txt);
        }

        if (!target) return await reply(`Penggunaan:\n${cmd} add @user/reply\n${cmd} del @user/reply\n${cmd} list`);

        if (action === 'add') {
          if (setting.aiExcept.includes(target)) return await reply('User sudah ada di daftar pengecualian.');
          setting.aiExcept.push(target);
          await reply(`Berhasil menambahkan @${target.split('@')[0]} ke pengecualian AI.`);
        } else if (action === 'del') {
          if (!setting.aiExcept.includes(target)) return await reply('User tidak ada di daftar pengecualian.');
          setting.aiExcept = setting.aiExcept.filter((jid) => jid !== target);
          await reply(`Berhasil menghapus @${target.split('@')[0]} dari pengecualian AI.`);
        } else {
          await reply('Opsi tidak valid. Gunakan add, del, atau list.');
        }
        break;
      }

      case 'antidelete': {
        if (!isOwner) return reply(config.mess.owner);
        const action = args[0]?.toLowerCase();
        if (!['on', 'off'].includes(action)) return reply(utils.example(cmd, 'on / off [id_grup]'));

        const status = action === 'on';
        const act = status ? 'activated' : 'inactivated';
        const targetJid = args[1] ? (args[1].includes('@g.us') ? args[1] : `${args[1]}@g.us`) : m.chat;

        if (targetJid.endsWith('@g.us')) {
          if (!global.db.groups[targetJid]) global.db.groups[targetJid] = {};
          global.db.groups[targetJid].antidelete = status;
          await reply(`Succeed ${act} anti-delete for group:\n${targetJid}`);
        } else {
          setting.antidelete = status;
          await reply(`Succeed ${act} anti-delete PC/Global.`);
        }
        break;
      }

      case 'restoremsg':
      case 'dumpdeleted': {
        if (!isOwner) return reply(config.mess.owner);
        if (!client.deleted || client.deleted.size === 0) return reply('Tidak ada pesan terhapus di buffer.');
        await reply(`Memproses pengiriman ulang *${client.deleted.size}* pesan terhapus...`);
        let successCount = 0;
        let failCount = 0;

        for (const [id, msg] of client.deleted.entries()) {
          try {
            if (msg?.message) {
              await client.copyNForward(m.chat, msg.message, false, { quoted: m, ephemeralExpiration: m.expiration });
              client.deleted.delete(id);
              successCount += 1;
              await func.delay(500);
            } else {
              failCount += 1;
            }
          } catch {
            failCount += 1;
          }
        }
        await reply(`*Restore Selesai!*\n- Berhasil: *${successCount}*\n- Gagal: *${failCount}*`);
        break;
      }

      case 'anticall':
      case 'autoreadsw':
      case 'autoreactsw':
      case 'autoreact':
      case 'antivirtex': {
        if (!isOwner) return reply(config.mess.owner);
        const keyMap = {
          anticall: 'anticall',
          autoreadsw: 'autoreadsw',
          autoreactsw: 'autoreact',
          autoreact: 'autoreact',
          antivirtex: 'antivirtex'
        };
        const settingKey = keyMap[command];
        if (/^on$/i.test(args[0] || '')) {
          setting[settingKey] = true;
          await reply(`${settingKey} berhasil diaktifkan.`);
        } else if (/^off$/i.test(args[0] || '')) {
          setting[settingKey] = false;
          await reply(`${settingKey} berhasil dimatikan.`);
        } else {
          await reply(utils.example(cmd, 'on / off'));
        }
        break;
      }

      case 'caller+':
        if (!isOwner) return reply(config.mess.owner);
        if (!froms) return reply('Mention atau reply target.');
        if (!Array.isArray(setting.caller)) setting.caller = [];
        if (setting.caller.includes(froms)) return reply('Sudah ada di daftar caller.');
        setting.caller.push(froms);
        await reply('Caller berhasil ditambahkan.');
        break;

      case 'caller-':
        if (!isOwner) return reply(config.mess.owner);
        if (!froms) return reply('Mention atau reply target.');
        if (!Array.isArray(setting.caller) || !setting.caller.includes(froms)) return reply('Tidak ada di daftar caller.');
        setting.caller.splice(setting.caller.indexOf(froms), 1);
        await reply('Caller berhasil dihapus.');
        break;

      case 'listcaller': {
        const callers = setting?.caller || [];
        if (callers.length === 0) return m.reply('⚠️ Daftar caller kosong.');
        let txt = `📞 *DAFTAR ALLOWED CALLER*\nTotal: ${callers.length}\n\n`;
        callers.forEach((v, i) => {
          txt += `${i + 1}. ${lid.isLidUser(v) ? '`[LID]`' : '`[PN]`'} @${v.split('@')[0]}\n`;
        });
        await m.reply(txt);
        break;
      }

      case 'todk':
      case 'todc':
      case 'tomedia': {
        if (quoted.mtype !== 'documentMessage') return m.reply(`Balas dokumen gambar/video/audio dengan *${cmd}*`);
        await m.reply('🕒 Sedang mengekstrak dokumen...');
        try {
          const buffer = await quoted.download();
          const docMime = quoted.mime || quoted.msg?.mimetype || '';
          const fileName = quoted.fileName || quoted.msg?.fileName || 'Unknown';
          let mediaType = '';
          if (/image/.test(docMime)) mediaType = 'image';
          else if (/video/.test(docMime)) mediaType = 'video';
          else if (/audio/.test(docMime)) mediaType = 'audio';
          if (!mediaType) return m.reply('❌ Format dokumen tidak didukung.');
          await client.sendMessage(
            m.chat,
            { [mediaType]: buffer, caption: `✅ *Convert Success*\n\n📁 File: ${fileName}`, mimetype: docMime },
            { quoted: m, ephemeralExpiration: m.expiration }
          );
        } catch (err) {
          await m.reply(`❌ Gagal mengekstrak dokumen:\n${err.message}`);
        }
        break;
      }

      case 'alquran':
      case 'aq': {
        if (!args[0] || isNaN(args[0]) || !args[1] || isNaN(args[1])) {
          return m.reply(`Contoh penggunaan:\n${cmd} 17 32`);
        }
        if (Number(args[0]) > 114) return m.reply('Nomor surah maksimal 114.');
        try {
          const data = await func.fetchJson(`https://raw.githubusercontent.com/Jabalsurya2105/database/master/surah/surah%20${args[0]}.json`);
          const number = parseInt(args[1], 10);
          if (!data?.ayat || number > data.ayat.length) return m.reply(`Surah ini hanya sampai *${data?.ayat?.length || 0}* ayat.`);
          const { no, arab, id, en, audio } = data.ayat[number - 1];
          const txt = `${arab}\n${en}\n\nArtinya: ${id}\n\n(Q.S ${data.name} : ${no})`;
          const sentMsg = await client.sendMessage(m.chat, { text: txt }, { quoted: m, ephemeralExpiration: m.expiration });
          if (audio) {
            await client.sendMessage(m.chat, { audio: { url: audio }, mimetype: 'audio/mpeg' }, { quoted: sentMsg, ephemeralExpiration: m.expiration });
          }
        } catch {
          await m.reply('Surah tidak ditemukan.');
        }
        break;
      }

      case 'hd':
      case 'upscale': {
        if (!quoted || !/image\/(jpe?g|png)/i.test(quoted.mime || '')) return m.reply(`✗ Balas gambar dengan *${cmd}*`);
        await client.sendReact(m.chat, '🕒', m.key);
        try {
          const imageBuffer = await quoted.download();
          const meta = await sharp(imageBuffer).metadata();
          const processedBuffer = await sharp(imageBuffer)
            .resize((meta.width || 512) * 2)
            .sharpen({ sigma: 1.2, flat: 1.0, jagged: 0.5 })
            .jpeg({ quality: 90 })
            .toBuffer();

          await client.sendMessage(
            m.chat,
            { image: processedBuffer, caption: '✓ [1/2] Upscale Sharp berhasil.', mimetype: 'image/jpeg' },
            { quoted: m, ephemeralExpiration: m.expiration }
          );

          const resultData = await utils.upscaleSwiftspeed(imageBuffer, 4);
          await client.sendMessage(
            m.chat,
            { image: { url: resultData.download_url }, caption: '✓ [2/2] Upscale Swiftspeed 4x berhasil.', mimetype: 'image/jpeg' },
            { quoted: m, ephemeralExpiration: m.expiration }
          );
        } catch (e) {
          await m.reply(`✗ Error upscale: ${e.message}`);
        }
        break;
      }

      case 'hd2':
      case 'upscale2': {
        if (!quoted || !/image\/(jpe?g|png)/i.test(quoted.mime || '')) return m.reply(`✗ Balas gambar dengan *${cmd}*`);
        await client.sendReact(m.chat, '🕒', m.key);
        try {
          const mediaBuffer = await quoted.download();
          const resultData = await utils.upscaleLive3D(mediaBuffer, 4);
          await client.sendMessage(
            m.chat,
            { image: { url: resultData.result_url }, caption: '✓ Upscale Live3D (4x) berhasil.', mimetype: 'image/jpeg' },
            { quoted: m, ephemeralExpiration: m.expiration }
          );
        } catch (error) {
          await m.reply(`✗ Live3D Error: ${error.message}`);
        }
        break;
      }

      case 'hdpic':
      case 'hd3': {
        if (!quoted || !/image\/(jpe?g|png)/i.test(mime)) return m.reply(`✗ Balas gambar dengan *${cmd}*`);
        await client.sendReact(m.chat, '🕒', m.key);
        try {
          const buffer = await quoted.download();
          const resultData = await utils.upscaleImgUpscaler(buffer, 4);
          await client.sendMessage(
            m.chat,
            { image: { url: resultData.download_url }, caption: '✓ Upscale ImgUpscaler 4x berhasil.', mimetype: 'image/png' },
            { quoted: m, ephemeralExpiration: m.expiration }
          );
        } catch (err) {
          await m.reply(`✗ Error: ${err.message}`);
        }
        break;
      }

      case 'hd4':
      case 'upscale4': {
        const scaleArgs = args[0] ? parseInt(args[0], 10) : 2;
        const animeArgs = args[1] ? args[1].toLowerCase() : 'no';
        if (![2, 4, 6, 8, 16].includes(scaleArgs)) return m.reply('✗ Skala harus: 2, 4, 6, 8, atau 16.');
        if (!['yes', 'no'].includes(animeArgs)) return m.reply(`✗ Gunakan yes/no. Contoh: *${cmd} 2 yes*`);
        if (!quoted || !/image\/(jpe?g|png)/i.test(mime)) return m.reply(`✗ Balas gambar dengan *${cmd}*`);

        await client.sendReact(m.chat, '🕒', m.key);
        try {
          const buffer = await quoted.download();
          const res = await utils.upscalePics(buffer, scaleArgs, animeArgs === 'yes');
          const mediaMessage = res.isBuffer ? { image: res.data } : { image: { url: res.data } };
          await client.sendMessage(
            m.chat,
            { ...mediaMessage, caption: `✓ Upscale berhasil (${scaleArgs}x).`, mimetype: 'image/png' },
            { quoted: m, ephemeralExpiration: m.expiration }
          );
        } catch (err) {
          await m.reply(`✗ Error upscale: ${err.message}`);
        }
        break;
      }

      case 'hdvideo':
      case 'hdvid': {
        global.hdvidProcessing = global.hdvidProcessing || {};
        if (global.hdvidProcessing[m.sender]) return reply('✦ Proses konversi video sebelumnya masih berjalan.');
        if (!quoted || !/video/i.test(mime)) return reply(`✗ Balas video dengan *${cmd} [crf] [bitrate]*`);

        global.hdvidProcessing[m.sender] = true;
        await client.sendReact(m.chat, '🕒', m.key);
        await reply('✦ Sedang memproses konversi video HD...');
        try {
          const videoBuffer = await quoted.download();
          const resultBuffer = await utils.upscaleVideo(
            videoBuffer,
            args[0] || '23',
            args[1] || '4M',
            quoted.msg?.width || 1280,
            quoted.msg?.height || 720
          );
          await client.sendMessage(
            m.chat,
            { video: resultBuffer, caption: '✓ Video HD selesai!', mimetype: 'video/mp4', fileName: 'hd_video.mp4' },
            { quoted: m, ephemeralExpiration: m.expiration }
          );
        } catch (err) {
          await reply(`✗ Gagal konversi video: ${err.message}`);
        } finally {
          delete global.hdvidProcessing[m.sender];
        }
        break;
      }

      case 'aio':
      case 'aiodl': {
        const inputUrl = args[0] || (m.quoted && m.quoted.text ? m.quoted.text.trim() : null);
        if (!inputUrl) return m.reply(`Contoh: ${cmd} https://www.tiktok.com/@user/video/123456`);
        if (!/^https?:\/\//.test(inputUrl)) return m.reply('✗ Link harus diawali http:// atau https://');

        await client.sendReact(m.chat, '🕒', m.key);
        try {
          const res = await axios.post(
            'https://thanzx-downloader.my.id/api/download',
            { url: inputUrl },
            { headers: { 'Content-Type': 'application/json' } }
          );
          const payload = res.data;
          if (!payload || payload.ok === false) return m.reply(`✗ Gagal memproses link: ${payload?.error || 'Server error'}`);

          const data = payload.result || payload;
          const root = data.data || data.result || data;
          if (!root) return m.reply('✗ Data tidak ditemukan.');

          const title = root.title || root.caption || root.desc || 'AIO Downloader';
          let medias = [root.medias, root.media, root.urls, root.links, root.formats, root.downloads].find((arr) => Array.isArray(arr) && arr.length) || [];

          if (!medias.length) {
            const directUrl = root.url || root.download_url || root.video || root.audio;
            if (typeof directUrl === 'string') medias = [{ url: directUrl, label: root.type || 'Download' }];
          }

          const normalizedMedias = medias.map((item) => {
            if (typeof item === 'string') return { url: item, label: 'download' };
            const url = item.url || item.link || item.download_url || item.src;
            if (!url) return null;
            return { url, label: String(item.label || item.quality || item.type || 'download').toLowerCase() };
          }).filter(Boolean);

          if (normalizedMedias.length === 0) return m.reply('✗ Tidak ada link unduhan valid.');

          const seenUrls = new Set();
          const uniqueMedias = normalizedMedias.filter((item) => (seenUrls.has(item.url) ? false : (seenUrls.add(item.url), true)));
          const audios = uniqueMedias.filter((mItem) => /audio|mp3/.test(mItem.label));
          const videos = uniqueMedias.filter((mItem) => !/audio|mp3/.test(mItem.label));
          const isVideoFormats = videos.some((mItem) => /p|hd|sd|watermark|quality|format/i.test(mItem.label)) && new Set(videos.map((v) => v.label)).size > 1;

          let finalMedias = [];
          if (isVideoFormats && videos.length > 1) {
            finalMedias.push(videos.find((mItem) => /no.?watermark|hd|1080p|720p/.test(mItem.label)) || videos[0]);
          } else {
            finalMedias.push(...videos);
          }
          if (audios.length > 0 && finalMedias.length <= 1) finalMedias.push(audios[0]);
          if (finalMedias.length > 30) finalMedias = finalMedias.slice(0, 30);

          await m.reply(`✦ *AIO DOWNLOADER*\n\n- Judul: ${title.substring(0, 150)}\n- Total File: ${finalMedias.length}\n\n_Sedang mengirim file..._`);

          for (let i = 0; i < finalMedias.length; i += 1) {
            const mediaObj = finalMedias[i];
            const isAudio = /audio|mp3/i.test(String(mediaObj.label || ''));
            try {
              await client.sendMedia(m.chat, mediaObj.url, m, {
                expiration: m.expiration,
                caption: `Media [${i + 1}/${finalMedias.length}] - ${mediaObj.label}`
              });
            } catch {
              try {
                await client.sendMessage(
                  m.chat,
                  {
                    document: { url: mediaObj.url },
                    fileName: `media_${i + 1}.${isAudio ? 'mp3' : 'mp4'}`,
                    mimetype: isAudio ? 'audio/mpeg' : 'video/mp4',
                    caption: `Media [${i + 1}/${finalMedias.length}]`
                  },
                  { quoted: m, ephemeralExpiration: m.expiration }
                );
              } catch {
                await m.reply(`✗ Gagal mengirim media [${i + 1}].`);
              }
            }
            await func.delay(1500);
          }
          await client.sendReact(m.chat, '✅', m.key);
        } catch (error) {
          await m.reply(`✗ Terjadi kesalahan API:\n${error.response?.data?.message || error.message}`);
        }
        break;
      }

      case 'toimg': {
        if (!/webp/.test(mime)) return reply(`Reply stikernya dengan *${cmd}*`);
        await client.sendReact(m.chat, '🕒', m.key);
        fs.mkdirSync(TRASH_ROOT_DIR, { recursive: true });
        const media = await client.downloadAndSaveMediaMessage(quoted);
        const ran = path.join(TRASH_ROOT_DIR, func.filename('png'));
        exec(`ffmpeg -i "${media}" "${ran}"`, async (err) => {
          if (err) return reply(`Error: ${err.message}`);
          await client.sendMessage(m.chat, { image: fs.readFileSync(ran), caption: '*Sticker Convert To Image!*' }, { quoted: m, ephemeralExpiration: m.expiration });
          fs.unlink(media, () => {});
          fs.unlink(ran, () => {});
        });
        break;
      }

      case 'tomp3': {
        if (!/video/.test(mime)) return reply(`Reply video dengan *${cmd}*`);
        await client.sendReact(m.chat, '🕒', m.key);
        fs.mkdirSync(TRASH_ROOT_DIR, { recursive: true });
        const media = await client.downloadAndSaveMediaMessage(quoted);
        const ran = path.join(TRASH_ROOT_DIR, func.filename('mp3'));
        exec(`ffmpeg -i "${media}" "${ran}"`, async (err) => {
          if (err) return m.reply(`Error: ${err.message}`);
          await client.sendMessage(m.chat, { audio: fs.readFileSync(ran), mimetype: 'audio/mpeg' }, { quoted: m, ephemeralExpiration: m.expiration });
          fs.unlink(media, () => {});
          fs.unlink(ran, () => {});
        });
        break;
      }

      case 'tovn': {
        if (!/audio/.test(mime)) return reply(`Reply audio dengan *${cmd}*`);
        await client.sendReact(m.chat, '🕒', m.key);
        fs.mkdirSync(TRASH_ROOT_DIR, { recursive: true });
        const inputPath = await client.downloadAndSaveMediaMessage(quoted);
        const outputPath = path.join(TRASH_ROOT_DIR, func.filename('ogg'));
        await new Promise((resolve, reject) => {
          ffmpeg(inputPath)
            .audioCodec('libopus')
            .toFormat('ogg')
            .on('end', () => resolve(outputPath))
            .on('error', reject)
            .save(outputPath);
        });
        await client.sendMessage(
          m.chat,
          { audio: fs.readFileSync(outputPath), mimetype: 'audio/ogg; codecs=opus', ptt: true },
          { quoted: m, ephemeralExpiration: m.expiration }
        );
        fs.unlink(inputPath, () => {});
        fs.unlink(outputPath, () => {});
        break;
      }

      case 'stag': {
        if (!m.quoted && !text) return reply('Tag atau reply pesan target!');
        if (froms === m.bot && !isOwner) return reply('Access denied.');
        const isProfile = await client.profilePictureUrl(froms, 'image').catch(() => null);
        if (!isProfile) return reply('Gagal! Profil diprivate.');
        await client.sendStickerFromUrl(m.chat, await func.getBuffer(isProfile), m, { packname, author, expiration: m.expiration });
        break;
      }

      case 'sticker':
      case 'stiker':
      case 's':
      case 's2':
      case 'stiker2':
      case 'sticker2': {
        const isFullMode = /2$/.test(command);
        if (/image|webp/.test(mime)) {
          const media = await quoted.download();
          await client.sendSticker(m.chat, media, m, { packname, author, isFull: isFullMode, expiration: m.expiration });
        } else if (/video/.test(mime)) {
          if (quoted.seconds > 9) return m.reply('Maksimal 9 detik!');
          await client.sendReact(m.chat, '🕒', m.key);
          const media = await quoted.download();
          await client.sendSticker(m.chat, media, m, { packname, author, isFull: isFullMode, expiration: m.expiration });
        } else {
          await reply(`Kirim atau reply gambar/video dengan *${cmd}*`);
        }
        break;
      }

      case 'swm': {
        if (!text) return reply(utils.example(cmd, 'Pack|Author'));
        if (/image|video|webp/.test(mime)) {
          const [pack, auth] = text.split('|').map((x) => x.trim());
          const media = await quoted.download();
          await client.sendSticker(m.chat, media, m, { packname: pack, author: auth, isFull: true, expiration: m.expiration });
        }
        break;
      }

      case 'tourl':
      case 'tourl2':
      case 'tourl3':
      case 'tourl4':
      case 'tourl5':
      case 'tourl6': {
        if (!isMedia) return reply(`Reply media dengan *${cmd}*`);
        const buffer = await quoted.download();
        try {
          if (command === 'tourl') {
            await reply(`乂 *TOP4TOP*\n◈ *URL* : ${await uploadToTop4Top(buffer)}`);
          } else if (command === 'tourl2') {
            await reply(`乂 *TELEGRAPH*\n◈ *URL* : https://telegraph.zorner.men${await Telegraph(buffer)}`);
          } else if (command === 'tourl3') {
            await reply(`乂 *NEKOHIME*\n◈ *URL* : ${await uploadPermanent(buffer)}`);
          } else if (command === 'tourl4') {
            await reply(`乂 *IKYYXD*\n◈ *URL* : ${await uploadTemporary(buffer)}`);
          } else if (command === 'tourl5') {
            const upload = await uploadOws(buffer);
            const { key, size, deleteToken, url } = upload.uploaded[0];
            await reply(`乂 *OWS UPLOADER*\n◈ *URL* : ${url}\n◈ *Size* : ${func.formatSize(size)}\n◈ *Key* : ${key}\n◈ *Delete Token* : ${deleteToken}`);
          } else {
            const upload = await uploadZass(buffer);
            await reply(`乂 *ZASS UPLOADER*\n◈ *URL* : ${upload?.result?.url || upload?.url || JSON.stringify(upload)}`);
          }
        } catch (err) {
          await reply(err.message);
        }
        break;
      }

      case 'getname':
        if (m.quoted || text) await reply(await client.getName(froms));
        else await reply('Tag atau reply pesan target!');
        break;

      case 'getpp': {
        if (!m.quoted && !text) return reply('Tag atau reply pesan target!');
        const pporang = await client.profilePictureUrl(froms, 'image').catch(() => null);
        if (!pporang) return reply('Profile di private!');
        await client.sendMessage(m.chat, { image: { url: pporang } }, { quoted: m, ephemeralExpiration: m.expiration });
        break;
      }

      case 'getbio': {
        if (!m.quoted && !text) return reply('Tag atau reply pesan target!');
        const statusRes = await client.fetchStatus(froms).catch(() => ({}));
        await reply(statusRes?.status || 'Bio di private!');
        break;
      }

      case 'setprefix':
        if (!isOwner) return reply(config.mess.owner);
        if (!text) return m.reply(utils.example(cmd, '#'));
        setting.prefix = args[0].slice(0, 5);
        await client.sendReact(m.chat, '✅', m.key);
        break;

      case 'setwm': {
        if (!isOwner) return reply(config.mess.owner);
        if (!text) return m.reply(utils.example(cmd, 'Packname|Author'));
        const [pack, ...authArr] = text.split('|');
        setting.packname = pack || '';
        setting.author = authArr.join('|') || '';
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'setstag':
      case 'setstickertag': {
        if (!isOwner) return reply(config.mess.owner);
        if (!/webp/.test(mime)) return reply(`Reply stiker dengan *${cmd}*`);
        const buffer = await quoted.download();
        const catbox = await func.catbox(buffer);
        if (!catbox.status) return m.reply(catbox.message);
        setting.stickertag = catbox.url;
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'setbotname':
      case 'setusername':
      case 'setstorename': {
        if (!isOwner) return reply(config.mess.owner);
        if (!text) return reply(utils.example(cmd, 'Nama Baru'));
        if (text.length > 20) return m.reply('Maksimal 20 karakter!');
        if (command === 'setbotname') setting.botname = text;
        else if (command === 'setstorename') setting.storename = text;
        else if (global.db.users[m.bot]) global.db.users[m.bot].name = text;
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'setpayment':
        if (!isOwner) return reply(config.mess.owner);
        if (!text) return reply(utils.example(cmd, 'DANA: 08123xxx\nA/N: Nama'));
        setting.payment_text = text;
        await client.sendReact(m.chat, '✅', m.key);
        break;

      case 'setqris': {
        if (!isOwner) return reply(config.mess.owner);
        if (!/image\/(jpe?g|png)/.test(mime)) return reply(`Reply gambar QRIS dengan *${cmd}*`);
        const buffer = await quoted.download();
        try {
          const ows = await uploadOws(buffer);
          setting.payment_qris = ows.uploaded[0].url;
        } catch {
          fs.mkdirSync(QRIS_STORAGE_DIR, { recursive: true });
          fs.writeFileSync(qrisPath, buffer);
        }
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'resetpayment':
        if (!isOwner) return reply(config.mess.owner);
        setting.payment_text = null;
        setting.payment_qris = null;
        await client.sendReact(m.chat, '✅', m.key);
        break;

      case 'ocr':
      case 'totext': {
        if (!quoted || !/webp|image\/(jpe?g|png)/.test(quoted.mime || '')) return m.reply(`✗ Balas gambar dengan *${cmd}*`);
        await client.sendReact(m.chat, '🕒', m.key);
        try {
          const imageBuffer = await quoted.download();
          const base64ImageUrl = `data:image/jpeg;base64,${Buffer.from(imageBuffer).toString('base64')}`;
          const response = await utils.ocrSpace(base64ImageUrl, { scale: true, OCREngine: 2, apiKey: 'K87599023288957' });
          const result = response?.ParsedResults?.[0]?.ParsedText;
          if (!result) return m.reply('✗ Gagal membaca teks dari gambar.');
          await m.reply(`*OCR - RESULTS*\n\n${util.format(result).replace(/\/r\/n/g, '\n').trim()}`);
        } catch (error) {
          await m.reply(`✗ Error OCR: ${error.message}`);
        }
        break;
      }

      case 'restart':
        if (!isOwner) return reply(config.mess.owner);
        await client.reply(m.chat, func.texted('monospace', 'Restarting...'), m, { expiration: m.expiration });
        await multidb.save();
        process.exit(1);
        break;

      case 'setpp': {
        if (!isOwner) return reply(config.mess.owner);
        if (!/image\/(jpe?g|png)/.test(mime)) return reply(`Balas gambar dengan *${cmd}*`);
        await client.sendReact(m.chat, '🕒', m.key);
        const media = await quoted.download();
        if (/^full$/i.test(args[0] || '')) {
          const img = await sharp(media).resize(720, 720, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 100 }).toBuffer();
          await client.query({
            tag: 'iq',
            attrs: { to: S_WHATSAPP_NET, type: 'set', xmlns: 'w:profile:picture' },
            content: [{ tag: 'picture', attrs: { type: 'image' }, content: img }]
          });
        } else {
          await client.updateProfilePicture(m.bot, media);
        }
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'block':
      case 'unblock':
        if (!isOwner) return reply(config.mess.owner);
        if (!froms) return m.reply('Mention atau reply target.');
        await client.updateBlockStatus(froms, command)
          .then(() => client.sendReact(m.chat, '✅', m.key))
          .catch(() => client.sendReact(m.chat, '❌', m.key));
        break;

      case 'listblock': {
        if (!isOwner) return reply(config.mess.owner);
        let listblock = await client.fetchBlocklist().catch(() => []);
        listblock = listblock.map((id) => (lid.isLidUser(id) && lid.get(id)) || id);
        await m.reply(`乂 *L I S T - B L O C K*\nTotal: *${listblock.length}*\n\n${listblock.map((v) => `- @${v.replace(/@.+/, '')}`).join('\n')}`);
        break;
      }

      case 'addbot':
      case 'jadibot': {
        if (!isDevOrVip) return reply('❌ Akses ditolak! Khusus VIP / Developer.');
        const textArgs = args.join(' ');
        const durationMatch = textArgs.match(/\b(\d+[dwmy]?|permanen|permanent)\b/i);
        const durationArg = durationMatch ? durationMatch[1].toLowerCase() : '30';
        const textWithoutDuration = textArgs.replace(new RegExp(durationArg, 'i'), '').trim();
        let targetNumber = froms;
        const numberMatch = textWithoutDuration.match(/(?:\+?62|0)[0-9 \-]{8,15}/);
        if (numberMatch) targetNumber = numberMatch[0];
        if (!targetNumber) return m.reply(`Contoh:\n*${prefix}jadibot 30d +62 822-xxxx-xxxx*`);

        await client.sendReact(m.chat, '🕒', m.key);
        let number = targetNumber.replace(/\D/g, '');
        if (number.startsWith('0')) number = `62${number.slice(1)}`;
        const targetJid = `${number}@s.whatsapp.net`;
        const expiredTime = /permanen|permanent/i.test(durationArg) ? 'PERMANENT' : Date.now() + (parseInt(durationArg, 10) || 30) * 86400000;

        const botname = global.db.users[targetJid]?.name || utils.generateRandomName();
        const index = global.db.jadibot.findIndex((x) => x.number === targetJid);
        const sessionDir = path.join(SESSIONS_ROOT_FOLDER_PATH, `clone_${number}`);
        fs.mkdirSync(sessionDir, { recursive: true });

        const CLONE = global.db.jadibot[index] || {
          status: true,
          number: targetJid,
          botname: store.contacts[targetJid]?.name || botname,
          session: sessionDir,
          expired: expiredTime
        };

        CLONE.session = resolveCloneSessionPath(CLONE.session, number);
        if (index === -1) global.db.jadibot.push(CLONE);
        else {
          global.db.jadibot[index].status = true;
          global.db.jadibot[index].expired = expiredTime;
          global.db.jadibot[index].session = CLONE.session;
        }

        const bot = new WhatsAppBot(CLONE);
        if (!fs.existsSync(path.join(CLONE.session, 'creds.json'))) {
          await m.reply(`Masukkan kode pairing: *${config.privateDefaults?.pairingCode || 'SURYADEV'}*`);
        }
        bot.connect().catch(() => bot.connect());
        break;
      }

      case 'renewsewa':
      case 'sewa+':
      case 'sewa-': {
        if (!isDevOrVip) return reply('❌ Akses ditolak! Khusus VIP / Developer.');
        const timeArg = args.find((x) => /^\d+[smhdy]$/i.test(x));
        let target = false;
        if (m.quoted) target = m.quoted.sender;
        else {
          const cleanedNumber = args.filter((x) => x !== timeArg).join(' ').replace(/\D/g, '');
          if (cleanedNumber.length > 4) target = `${cleanedNumber}@s.whatsapp.net`;
        }
        if (!target || !timeArg) return m.reply(`Contoh: ${cmd} 30d @tag`);

        const durationMs = toMs(timeArg);
        if (!durationMs) return m.reply(`✗ Format waktu "${timeArg}" tidak valid.`);
        const index = global.db.jadibot.findIndex((x) => x.number === target);
        if (index === -1) return m.reply(`✗ Data jadibot @${target.split('@')[0]} tidak ditemukan.`);

        const currentExpire = global.db.jadibot[index].expired;
        if (currentExpire === 'PERMANENT') return m.reply('Jadibot ini berstatus permanen.');

        global.db.jadibot[index].expired = command === 'sewa-'
          ? Math.max(Date.now(), currentExpire - durationMs)
          : currentExpire + durationMs;
        await m.reply(`✓ Masa aktif @${target.split('@')[0]} berhasil diperbarui (${timeArg}).`);
        break;
      }

      case 'stopjadibot':
      case 'stopbot':
      case 'startjadibot':
      case 'startbot':
      case 'delbot':
      case 'deljadibot':
      case 'delsesibot': {
        if (!isDevOrVip) return reply('❌ Akses ditolak! Khusus VIP / Developer.');
        const target = froms || (text ? `${text.replace(/\D/g, '')}@s.whatsapp.net` : false);
        if (!target) return m.reply('Mention, reply, atau masukkan nomor target jadibot.');

        const index = global.db.jadibot.findIndex((x) => x.number === target);
        if (index === -1) return m.reply('✗ Data jadibot tidak ditemukan.');

        const data = global.db.jadibot[index];
        data.session = resolveCloneSessionPath(data.session, target);
        const clientSocket = socket.get(target);

        if (command.startsWith('start')) {
          if (clientSocket) return m.reply('✗ Sesi jadibot sudah aktif.');
          data.status = true;
          await m.reply(`🕒 Memulai ulang jadibot @${target.split('@')[0]}...`);
          const bot = new WhatsAppBot(data);
          bot.connect().catch(() => bot.connect());
        } else {
          data.status = false;
          if (clientSocket) {
            socket.delete(target);
            if (command.startsWith('del')) await clientSocket.logout().catch(() => {});
            clientSocket.end('Close');
            clientSocket.ws?.close();
          }
          if (command.startsWith('del')) {
            if (data.session && fs.existsSync(data.session)) {
              fs.rmSync(data.session, { recursive: true, force: true });
            }
            global.db.jadibot.splice(index, 1);
            await m.reply(`✓ Sesi & data jadibot @${target.split('@')[0]} dihapus.`);
          } else {
            await m.reply(`✓ Koneksi jadibot @${target.split('@')[0]} dimatikan.`);
          }
        }
        await client.sendReact(m.chat, '✅', m.key);
        break;
      }

      case 'listbot':
      case 'listjadibot': {
        if (!isDevOrVip) return reply('❌ Akses ditolak! Khusus VIP / Developer.');
        const jadibots = global.db.jadibot || [];
        if (jadibots.length === 0) return m.reply('✗ Belum ada data jadibot.');

        let connectedCount = 0;
        const userEntries = jadibots.map((botData) => {
          const clientSocket = socket.get(botData.number);
          const isConnected = Boolean(clientSocket?.ws?.socket?.readyState === 1);
          if (isConnected) connectedCount += 1;

          const expiryText = /PERMANENT/i.test(botData.expired)
            ? 'Permanent'
            : (botData.expired ? func.expireTime(botData.expired) : 'Not set');
          const uptimeText = isConnected && clientSocket?.user?.uptime
            ? `\n├ › *Uptime:* ${func.clockString(Date.now() - clientSocket.user.uptime)}`
            : '';

          const sessionDir = resolveCloneSessionPath(botData.session, botData.number);
          let sizeLabel = '0 Bytes';
          if (fs.existsSync(sessionDir)) {
            try {
              const totalSize = fs.readdirSync(sessionDir).reduce((acc, file) => {
                const filePath = path.join(sessionDir, file);
                const stats = fs.statSync(filePath);
                return acc + (stats.isFile() ? stats.size : 0);
              }, 0);
              sizeLabel = utils.sizeString(totalSize);
            } catch {
              sizeLabel = 'Error reading';
            }
          }

          return `╭─ 〄 @${botData.number.split('@')[0]}\n├ › *Name:* ${botData.botname || 'Bot'}\n├ › *Status:* ${isConnected ? 'CONNECTED ✅' : 'OFFLINE ❌'}\n├ › *Expire:* ${expiryText}${uptimeText}\n├ › *Session:* ${sizeLabel}\n╰───`;
        });

        await m.reply(`乂 *JADIBOT STATUS*\n\n${userEntries.join('\n\n')}\n\n*Total:* ${jadibots.length} | *Active:* ${connectedCount}`);
        break;
      }

      case 'backupsc':
      case 'backupme': {
        if (!devs.includes(m.sender)) return;
        await client.sendReact(m.chat, '🕒', m.key);
        const backupName = `backup_${new Date().toISOString().replace(/:/g, '-')}.zip`;
        const backupPath = path.join(TRASH_ROOT_DIR, backupName);
        try {
          const totalBytes = await createProjectBackupArchive(backupPath);
          await client.sendMessage(
            devs[0],
            {
              document: { url: backupPath },
              caption: `Backup selesai (${(totalBytes / 1024 / 1024).toFixed(2)} MB)`,
              mimetype: 'application/zip',
              fileName: backupName
            },
            { quoted: m, ephemeralExpiration: m.expiration }
          );
        } catch (error) {
          await m.reply(`Gagal backup: ${error.message}`);
        } finally {
          if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
        }
        break;
      }

      case 'upm': {
        if (!devs.includes(m.sender)) return;
        if (!text || !quoted) return m.reply(utils.example(cmd, 'client + reply code'));
        const rawInput = text.trim();
        const fileName = rawInput.endsWith('.js') ? rawInput : `${rawInput}.js`;
        const candidates = [
          path.join(CURRENT_DIR, fileName),
          path.join(CURRENT_DIR, 'core', fileName),
          path.join(SYSTEM_ROOT_DIR, fileName),
          path.join(PLUGINS_ROOT_DIR, fileName),
          path.join(CURRENT_DIR, 'private', fileName),
          path.join(CURRENT_DIR, 'private', 'system', fileName)
        ];
        const filepath = candidates.find((p) => fs.existsSync(p));
        if (!filepath) return m.reply(`✗ File *${fileName}* tidak ditemukan.`);

        const code = /(text|application)\/javascript/.test(mime) ? await quoted.download() : m.quoted?.text;
        if (!code) return m.reply('✗ Gagal membaca kode.');

        await fs.promises.writeFile(filepath, code);
        await m.reply(`Success updated file:\n*${filepath.replace(CURRENT_DIR, '').replace(/\\/g, '/')}*`);
        break;
      }

      case 'minifyall': {
        if (!isOwner) return reply(config.mess.owner);
        if (args[0] !== '-y') {
          return reply(`⚠️ Fitur ini akan membackup lalu meminifikasi berkas inti secara permanen.\nKetik *${cmd} -y* untuk lanjut.`);
        }

        const backupName = `backup_pre_minify_${new Date().toISOString().replace(/:/g, '-')}.zip`;
        const backupPath = path.join(TRASH_ROOT_DIR, backupName);
        try {
          const totalBytes = await createProjectBackupArchive(backupPath);
          await client.sendMessage(
            m.chat,
            {
              document: { url: backupPath },
              caption: `✅ Backup sebelum minify (${(totalBytes / 1024 / 1024).toFixed(2)} MB)`,
              mimetype: 'application/zip',
              fileName: backupName
            },
            { quoted: m, ephemeralExpiration: m.expiration }
          );
        } catch (error) {
          return reply(`✗ Gagal membuat backup otomatis, proses dibatalkan: ${error.message}`);
        } finally {
          if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
        }

        const terser = await import('terser');
        const targetFiles = [];
        if (fs.existsSync(SYSTEM_ROOT_DIR)) {
          fs.readdirSync(SYSTEM_ROOT_DIR)
            .filter((f) => f.endsWith('.js'))
            .forEach((f) => targetFiles.push(path.join(SYSTEM_ROOT_DIR, f)));
        }
        for (const rootFile of ['client.js', 'clone.js']) {
          const full = path.join(CURRENT_DIR, 'private', rootFile);
          if (fs.existsSync(full)) targetFiles.push(full);
        }

        let okCount = 0;
        let failCount = 0;
        for (const file of targetFiles) {
          try {
            const raw = await fs.promises.readFile(file, 'utf-8');
            const res = await terser.minify(raw, {
              module: true,
              toplevel: true,
              compress: { passes: 2 },
              mangle: { toplevel: true },
              format: { comments: false }
            });
            if (res.code) {
              await fs.promises.writeFile(file, res.code, 'utf-8');
              okCount += 1;
            } else {
              failCount += 1;
            }
          } catch {
            failCount += 1;
          }
        }
        await reply(`✓ Minify selesai. Berhasil: ${okCount}, Gagal: ${failCount}`);
        break;
      }

      case 'unzip': {
        if (!isOwner) return reply(config.mess.owner);
        if (!m.quoted || !/application\/zip/i.test(m.quoted.mime || '')) return reply('✗ Balas file ZIP yang ingin diekstrak.');
        const zipFilePath = path.join(TRASH_ROOT_DIR, `updates_${Date.now()}.zip`);
        const outputDir = path.join(TRASH_ROOT_DIR, `updates_${Date.now()}`);
        try {
          fs.mkdirSync(outputDir, { recursive: true });
          fs.writeFileSync(zipFilePath, await m.quoted.download());
          execSync(`unzip -o "${zipFilePath}" -d "${outputDir}"`, { stdio: 'inherit' });
          func.copyDirSync(outputDir, CURRENT_DIR);
          await reply(`✓ Pembaruan selesai. Silakan restart dengan *${prefix}restart*.`);
        } catch (error) {
          await reply(`✗ Gagal ekstrak ZIP: ${error.message}`);
        } finally {
          if (fs.existsSync(zipFilePath)) fs.unlinkSync(zipFilePath);
          func.removeDirSync(outputDir);
        }
        break;
      }

      default: {
        if (devs.includes(m.sender)) {
          if (m.body.startsWith('~ ')) {
            try {
              let evaled = await eval(m.body.slice(2));
              if (typeof evaled !== 'string') evaled = util.inspect(evaled);
              await m.reply(evaled);
            } catch (err) {
              await m.reply(err.message);
            }
          } else if (m.body.startsWith('~~ ')) {
            try {
              const evaling = await eval(`;(async () => { ${text} })();`);
              await client.sendMessage(m.chat, { text: util.format(evaling) }, { quoted: m, ephemeralExpiration: m.expiration });
            } catch (e) {
              await client.sendMessage(m.chat, { text: util.format(e) }, { quoted: m, ephemeralExpiration: m.expiration });
            }
          } else if (m.body.startsWith('$ ')) {
            exec(m.body.slice(2), (err, stdout) => {
              if (err) return m.reply(`${err}`);
              if (stdout) return m.reply(stdout);
            });
          }
        }
        break;
      }
    }

    // menangani reaksi cepat pemilik bot untuk mengonversi media menjadi stiker
    if (m.mtype === 'reactionMessage' && isOwner && m.message?.reactionMessage?.text === '🤩') {
      const targetMsg = await store.loadMessage(m.msg?.key?.id);
      if (targetMsg?.mime) {
        if (/image|webp/.test(targetMsg.mime)) {
          const media = await targetMsg.download();
          await client.sendStickerFromUrl(m.chat, media, targetMsg, { packname, author, expiration: targetMsg.expiration });
        } else if (/video/.test(targetMsg.mime) && targetMsg.seconds <= 11) {
          const media = await targetMsg.download();
          await client.sendSticker(m.chat, media, targetMsg, { packname, author, expiration: targetMsg.expiration });
        }
      }
    }
  } catch (error) {
    console.error('[PRIVATE CLIENT ERROR]', error);
    const errorLog = error?.stack || String(error);
    const errMsg = `*⚠️ SYSTEM ERROR REPORT*\n\n❖ *Bot:* ${m.bot?.split('@')[0]}\n❖ *Sender:* ${m.sender?.split('@')[0]}\n❖ *Chat:* ${m.isGc ? 'Group Chat' : 'Private Chat'}\n\n*Log Error:*\n\`\`\`\n${errorLog.replace(/file:\/\/\//g, 'local://')}\n\`\`\``;
    await utils.sendMessage(errMsg, 'text');
    if (!isBlockedBot(m.bot)) {
      await client.sendMessage(m.bot, { text: errMsg }, { quoted: m, ephemeralExpiration: m.expiration }).catch(() => {});
    }
  }
}
