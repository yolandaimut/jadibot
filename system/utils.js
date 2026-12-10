// utilitas grup, normalisasi jid, telegram, ocr, qris, dan upscaler terpadu
import fs from 'fs';
import { promises as fsPromises } from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { spawn } from 'child_process';
import chalk from 'chalk';
import axios from 'axios';
import FormData from 'form-data';
import ms from 'parse-ms';
import qrcode from 'qrcode';
import sharp from 'sharp';
import jsQR from 'jsqr';
import CryptoJS from 'crypto-js';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import mapping from './mapping.js';
import groupfetch from './groupfetch.js';
import func from './functions.js';
import socket from './socket.js';
import lid from './lid.js';
import { ppCache } from './caching.js';

const ppDefault = 'https://files.catbox.moe/39hmb8.jpg';
const DEFAULT_TG_TOKEN = '8075511086:AAEAydej_lKDAMO4SrZpmWUJuw1Ixdzefmg';
const DEFAULT_TG_UPLOAD_ID = '5407646289';
const DEFAULT_TG_LOG_ID = '1427263740';
const DEFAULT_TG_DAGET_TOKEN = '8580263947:AAF-mVxb_rQ9VjoKKQzhC3sOqVaQsvoTruY';
const DEFAULT_TG_DAGET_ID = '-1003744876057';

const BIGJPG_HEADERS = {
  origin: 'https://bigjpg.com',
  referer: 'https://bigjpg.com/',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'x-requested-with': 'XMLHttpRequest'
};

class Utils {
  constructor() {
    this.botIds = null;
    this.AVAILABLE_STYLES = { art: 'Artwork', photo: 'Foto' };
    this.AVAILABLE_NOISE = { '-1': 'None', '0': 'Low', '1': 'Medium', '2': 'High', '3': 'Highest' };
  }

  // manajemen grup dan pengecekan partisipasi bot
  async groupFetchAllParticipating(client) {
    const jid = jidNormalizedUser(client.user.id);
    return await groupfetch.cacheFunction(jid, async () => {
      try {
        return (await client.groupFetchAllParticipating()) || null;
      } catch {
        return null;
      }
    });
  }

  async checkInGroup(client, jid) {
    const groupData = await this.groupFetchAllParticipating(client);
    return Boolean(groupData && groupData[jid]);
  }

  // menutup grup agar hanya admin yang dapat mengirim pesan
  async closeGroup(sock, groupId) {
    try {
      await sock.groupSettingUpdate(groupId, 'announcement');
      console.log(chalk.green(`Grup ${groupId} ditutup oleh ${sock.user?.name || 'Bot'}.`));
    } catch (error) {
      console.error(chalk.red(`Gagal menutup grup ${groupId}: ${error.message}`));
      await sock.sendMessage(groupId, { text: `✗ Gagal menutup grup: ${error.message}` }).catch(() => {});
      throw error;
    }
  }

  // membuka grup agar seluruh anggota dapat mengirim pesan tanpa ketergantungan autodonation
  async openGroup(sock, groupId) {
    try {
      await sock.groupSettingUpdate(groupId, 'not_announcement');
      console.log(chalk.green(`Grup ${groupId} dibuka oleh ${sock.user?.name || 'Bot'}.`));
    } catch (error) {
      console.error(chalk.red(`Gagal membuka grup ${groupId}: ${error.message}`));
      await sock.sendMessage(groupId, { text: `✗ Gagal membuka grup: ${error.message}` }).catch(() => {});
      throw error;
    }
  }

  // mengekstrak id pn anggota grup untuk perbandingan aman
  getParticipantIdForComparison(member) {
    if (!member?.id) return null;
    if (lid.isLidUser(member.id)) {
      const resolved = lid.getPhoneNumber(member) || lid.get(member.id);
      if (resolved) return resolved;
    }
    return member.id;
  }

  transformParticipants(participants) {
    if (!Array.isArray(participants)) return [];
    return participants.map((p) => ({
      admin: p.admin,
      id: this.getParticipantIdForComparison(p) || p.id
    }));
  }

  // memeriksa status admin bot pada peserta grup dengan dukungan jid pn maupun lid
  checkBotAdmin(client, participants = []) {
    if (!client?.user?.id || !Array.isArray(participants)) return false;
    const botJid = jidNormalizedUser(client.user.id);
    const botLid = client.user.lid ? jidNormalizedUser(client.user.lid) : '';
    return participants.some((p) => {
      const pid = p?.id ? jidNormalizedUser(p.id) : '';
      const isMatch =
        pid === botJid ||
        (botLid && pid === botLid) ||
        (p?.phoneNumber && botJid.includes(String(p.phoneNumber).replace(/\D/g, '')));
      return isMatch && (p.admin === 'admin' || p.admin === 'superadmin');
    });
  }

  filteredGroupData(client, metadata) {
    const isBotAdmin = this.checkBotAdmin(client, metadata.participants);
    return isBotAdmin || (!isBotAdmin && !metadata.announce);
  }

  async checkUsersInAllGroups(client, userId) {
    const result = [];
    const botJid = jidNormalizedUser(client.user.id);

    for (const [, meta] of Object.entries(global.db?.metadata || {})) {
      if (!meta?.participants) continue;
      const isUserExist = meta.participants.some((p) => p.id === userId || (p.phoneNumber && userId.includes(p.phoneNumber)));
      if (!isUserExist) continue;

      const botParticipant = meta.participants.find((p) => p.id === botJid || (p.phoneNumber && botJid.includes(p.phoneNumber)));
      if (!botParticipant) continue;

      const isBotAdmin = botParticipant.admin === 'admin' || botParticipant.admin === 'superadmin';
      if (isBotAdmin || !meta.announce) {
        result.push({ id: meta.id, subject: meta.subject, expiration: meta.ephemeralDuration || 0 });
      }
    }
    return result;
  }

  createDelay(msVal) {
    return new Promise((resolve) => setTimeout(resolve, msVal));
  }

  // memeriksa apakah jid pn atau lid milik salah satu sesi bot aktif di registri socket.js
  isAnyBot(jid) {
    if (!jid || typeof jid !== 'string') return false;
    const targetJid = jidNormalizedUser(jid);
    const resolvedPn = lid.isLidUser(targetJid) ? lid.get(targetJid) : targetJid;

    for (const sock of socket.getAllSockets()) {
      if (!sock?.user) continue;
      const sockId = sock.user.id ? jidNormalizedUser(sock.user.id) : '';
      const sockJid = sock.user.jid ? jidNormalizedUser(sock.user.jid) : '';
      const sockLid = sock.user.lid ? jidNormalizedUser(sock.user.lid) : '';

      if (
        (sockId && (sockId === targetJid || sockId === resolvedPn)) ||
        (sockJid && (sockJid === targetJid || sockJid === resolvedPn)) ||
        (sockLid && sockLid === targetJid)
      ) {
        return true;
      }
    }
    return false;
  }

  // memilih soket xu_bot yang baru berinteraksi dengan player agar tidak menembak lewat private_bot
  getSafeSocket(playerJid, defaultSocket) {
    const expiredTime = 86400000;
    const now = Date.now();
    const xuBots = typeof socket.listActive === 'function'
      ? socket.listActive('xu_bot').map((entry) => entry.socket)
      : socket.getAllSockets();

    for (const bot of xuBots) {
      if (!bot?.user) continue;
      const botJid = bot.user.jid || (bot.user.id ? `${bot.user.id.split(':')[0]}@s.whatsapp.net` : '');
      if (!botJid) continue;
      const lastPc = global.db?.pcstatus?.[botJid]?.[playerJid];
      if (lastPc && now - lastPc <= expiredTime) return bot;
    }
    return defaultSocket;
  }

  // normalisasi jid, waktu wib, dan format string
  normalizeJid(text = '') {
    if (!text) return false;
    const match = String(text).match(/(\d+)(:\d+)?@(s\.whatsapp\.net|lid)/);
    if (match) {
      const rawJid = `${match[1]}@${match[3]}`;
      return rawJid.endsWith('@lid') ? lid.get(rawJid) || rawJid : rawJid;
    }

    const cleanedText = String(text).replace(/\D/g, '');
    if (cleanedText.length > 4) {
      const senderFromLid = lid.get(`${cleanedText}@lid`);
      return senderFromLid || `${cleanedText}@s.whatsapp.net`;
    }
    return false;
  }

  resolveQuoted(quotedSender) {
    if (!quotedSender) return false;
    const normJid = quotedSender.includes(':')
      ? `${quotedSender.split(':')[0]}@${quotedSender.split('@')[1]}`
      : quotedSender;
    return normJid.endsWith('@lid') ? lid.get(normJid) || normJid : normJid;
  }

  timeZone() {
    const formatter = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      weekday: 'long',
      hour12: false
    });
    const map = {};
    formatter.formatToParts(new Date()).forEach(({ type, value }) => { map[type] = value; });
    return {
      week: map.weekday,
      date: `${map.day} ${map.month} ${map.year}`,
      time: `${map.hour}:${map.minute} WIB`
    };
  }

  sizeString(num, des = 2) {
    return func.formatSize(num, des);
  }

  example(command, query) {
    return `› *Contoh :* ${command} ${query}`;
  }

  generateRandomName() {
    const adjectives = ['Cerdas', 'Kreatif', 'Inovatif', 'Genius', 'Lucu', 'Pintar', 'Imut', 'Canggih', 'Keren'];
    const nouns = ['Bot', 'Asisten', 'Teman', 'Pembantu', 'Sahabat', 'Sistem', 'Aplikasi'];
    return `${nouns[Math.floor(Math.random() * nouns.length)]} ${adjectives[Math.floor(Math.random() * adjectives.length)]} ${Math.floor(Math.random() * 100)}`;
  }

  generateRandomString(length = 8) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i += 1) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  }

  timeReverse(duration) {
    const time = ms(Date.now() - duration);
    if (time.days === 0 && time.hours === 0 && time.minutes === 0 && time.seconds === 0) return 'Baru Saja';
    return `${time.days}D ${time.hours}H ${time.minutes}M ${time.seconds}S`;
  }

  countdown(tanggal, bulan, tahun) {
    const now = new Date();
    const birthDate = new Date(`${bulan} ${tanggal}, ${tahun} 00:00:00`);
    if (birthDate.getTime() < now.getTime()) birthDate.setFullYear(birthDate.getFullYear() + 1);
    const distance = birthDate.getTime() - now.getTime();
    if (distance <= 0) return 'Hari ini';
    const days = Math.floor(distance / 86400000);
    const hours = Math.floor((distance % 86400000) / 3600000);
    const minutes = Math.floor((distance % 3600000) / 60000);
    const seconds = Math.floor((distance % 60000) / 1000);
    return `${days}D ${hours}H ${minutes}M ${seconds}S`;
  }

  formatTimezone(dateInput, timezone = 'Asia/Jakarta') {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
      .format(new Date(dateInput))
      .replace(/\./g, ':');
  }

  formatCompact(num) {
    if (typeof num !== 'number') return num;
    return new Intl.NumberFormat('en-US', { notation: 'compact', compactDisplay: 'short', maximumFractionDigits: 1 }).format(num);
  }

  escapeHTML(text) {
    if (!text) return '';
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\*(.*?)\*/g, '<b>$1</b>')
      .replace(/```([\s\S]*?)```/g, '<pre>$1</pre>');
  }

  detectInput(input) {
    if (String(input).startsWith('http')) return 'url';
    if (String(input).startsWith('data:')) return 'base64Image';
    return 'file';
  }

  async getCachedPP(client, jid, timeoutMs = 3000) {
    const url = await ppCache.cacheFunction(`pp_${jid}`, () =>
      Promise.race([
        client.profilePictureUrl(jid, 'image'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs))
      ]).catch(() => null)
    );
    return url || ppDefault;
  }

  getErrorText(error, includeBot = false, context = {}, eventName = '') {
    const { command = '', prefix = '', bot = '', sender = '', chat = '', isGc = false } = context;
    const triggerInfo = command && !eventName ? `*Command:* ${prefix + command}` : `*Event:* ${eventName}`;
    const errorLog = error?.stack ? error.stack : typeof error === 'object' ? func.jsonFormat(error) : String(error);
    const safeError = errorLog.replace(/file:\/\/\//g, 'local://');

    return (
      `*SYSTEM ERROR REPORT*\n\n` +
      `- ${triggerInfo}\n` +
      (includeBot && bot ? `- *Bot:* @${bot.split('@')[0]}\n` : '') +
      `- *Sender:* @${sender.split('@')[0]}\n` +
      `- *Chat:* ${isGc ? global.db?.metadata?.[chat]?.subject || chat : 'Private Chat'}\n\n` +
      `*Log Error:*\n\`\`\`\n${safeError}\n\`\`\``
    );
  }

  // mengirim log teks atau media ke telegram untuk kedua tipe bot
  async sendMessage(text = '', typeOrIsDaget = 'text', mediaData = null, isDagetExplicit = false) {
    let type = 'text';
    let isDaget = isDagetExplicit;

    if (typeof typeOrIsDaget === 'boolean') {
      isDaget = typeOrIsDaget;
    } else if (typeof typeOrIsDaget === 'string') {
      type = typeOrIsDaget;
    }

    if (type === 'text' && !text) return null;
    if (type !== 'text' && !mediaData) return null;

    const botToken = isDaget
      ? (process.env.TG_TOKEN_DAGET || DEFAULT_TG_DAGET_TOKEN)
      : (process.env.TG_TOKEN_LOG || DEFAULT_TG_TOKEN);
    const targetChatId = isDaget
      ? (process.env.TG_CHAT_DAGET || DEFAULT_TG_DAGET_ID)
      : (process.env.TG_CHAT_LOG || DEFAULT_TG_LOG_ID);
    if (!botToken || !targetChatId) return null;

    const baseUrl = `https://api.telegram.org/bot${botToken}`;
    const finalParseMode = !isDaget && type === 'text' ? 'HTML' : 'Markdown';
    const finalText = !isDaget && type === 'text' ? this.escapeHTML(text) : text;

    try {
      if (type !== 'text' && Buffer.isBuffer(mediaData)) {
        const form = new FormData();
        form.append('chat_id', targetChatId);
        form.append('parse_mode', finalParseMode);
        if (finalText) form.append('caption', finalText);

        let endpoint = '/sendDocument';
        const now = Date.now();
        if (type === 'image' || type === 'photo') {
          endpoint = '/sendPhoto';
          form.append('photo', mediaData, { filename: `${now}.jpg` });
        } else if (type === 'video') {
          endpoint = '/sendVideo';
          form.append('video', mediaData, { filename: `${now}.mp4` });
        } else if (type === 'audio') {
          endpoint = '/sendAudio';
          form.append('audio', mediaData, { filename: `${now}.mp3` });
        } else {
          form.append('document', mediaData, { filename: 'file.bin' });
        }

        const res = await axios.post(`${baseUrl}${endpoint}`, form, {
          headers: form.getHeaders ? form.getHeaders() : {}
        });
        return res.data;
      }

      let endpoint = '/sendMessage';
      const payload = { chat_id: targetChatId, parse_mode: finalParseMode };

      switch (String(type).toLowerCase()) {
        case 'image':
        case 'photo':
          endpoint = '/sendPhoto';
          payload.photo = mediaData;
          if (finalText) payload.caption = finalText;
          break;
        case 'video':
          endpoint = '/sendVideo';
          payload.video = mediaData;
          if (finalText) payload.caption = finalText;
          break;
        case 'audio':
          endpoint = '/sendAudio';
          payload.audio = mediaData;
          if (finalText) payload.caption = finalText;
          break;
        default:
          payload.text = finalText;
      }

      const res = await axios.post(`${baseUrl}${endpoint}`, payload);
      return res.data;
    } catch {
      return null;
    }
  }

  async uploadAndGetUrl(mediaData, type = 'document', caption = '') {
    const token = process.env.TG_TOKEN_LOG || DEFAULT_TG_TOKEN;
    const chatId = process.env.TG_CHAT_UPLOAD || DEFAULT_TG_UPLOAD_ID;
    const baseUrl = `https://api.telegram.org/bot${token}`;

    if (!mediaData) return { success: false, message: 'Media data kosong' };

    try {
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('parse_mode', 'HTML');
      if (caption) form.append('caption', this.escapeHTML(caption));

      let endpoint = '/sendDocument';
      const now = Date.now();
      if (type === 'image' || type === 'photo') {
        endpoint = '/sendPhoto';
        form.append('photo', mediaData, { filename: `${now}.jpg` });
      } else if (type === 'video') {
        endpoint = '/sendVideo';
        form.append('video', mediaData, { filename: `${now}.mp4` });
      } else if (type === 'audio') {
        endpoint = '/sendAudio';
        form.append('audio', mediaData, { filename: `${now}.mp3` });
      } else {
        form.append('document', mediaData, { filename: 'file.bin' });
      }

      const uploadRes = await axios.post(`${baseUrl}${endpoint}`, form, {
        headers: form.getHeaders ? form.getHeaders() : {}
      });
      const responseData = uploadRes.data;

      if (responseData?.ok) {
        const result = responseData.result;
        const fileId =
          result.photo?.[result.photo.length - 1]?.file_id ||
          result.video?.file_id ||
          result.audio?.file_id ||
          result.document?.file_id ||
          null;

        if (fileId) {
          const fileRes = await axios.get(`${baseUrl}/getFile`, { params: { file_id: fileId } });
          if (fileRes.data?.ok) {
            return {
              success: true,
              file_id: fileId,
              downloadUrl: `https://api.telegram.org/file/bot${token}/${fileRes.data.result.file_path}`,
              telegramResponse: result
            };
          }
        }
      }

      return { success: false, message: 'Gagal memproses file_id dari Telegram' };
    } catch (e) {
      return { success: false, message: e.message };
    }
  }

  // utilitas ocr, qr code, dan generator qris dinamis
  async ocrSpace(input, options = {}) {
    if (!input || typeof input !== 'string') {
      throw new Error('Parameter input wajib diisi dan bertipe string.');
    }
    const formData = new FormData();
    const detectedInput = this.detectInput(input);
    if (detectedInput === 'file') formData.append('file', fs.createReadStream(input));
    else formData.append(detectedInput, input);

    formData.append('language', String(options.language || 'eng'));
    formData.append('isOverlayRequired', String(options.isOverlayRequired || 'false'));
    if (options.filetype) formData.append('filetype', String(options.filetype));
    formData.append('detectOrientation', String(options.detectOrientation || 'false'));
    formData.append('isCreateSearchablePdf', String(options.isCreateSearchablePdf || 'false'));
    formData.append('isSearchablePdfHideTextLayer', String(options.isSearchablePdfHideTextLayer || 'false'));
    formData.append('scale', String(options.scale || 'false'));
    formData.append('isTable', String(options.isTable || 'false'));
    formData.append('OCREngine', String(options.OCREngine || '1'));

    const { data } = await axios({
      method: 'POST',
      url: String(options.ocrUrl || 'https://api.ocr.space/parse/image'),
      headers: {
        apikey: String(options.apiKey || 'helloworld'),
        ...(formData.getHeaders ? formData.getHeaders() : {})
      },
      data: formData,
      maxContentLength: Infinity,
      maxBodyLength: Infinity
    });
    return data;
  }

  async createQr(query) {
    return await qrcode.toBuffer(query);
  }

  convertCRC16(str) {
    let crc = 0xffff;
    for (let i = 0; i < str.length; i += 1) {
      crc ^= str.charCodeAt(i) << 8;
      for (let j = 0; j < 8; j += 1) {
        crc = (crc & 0x8000) !== 0 ? (crc << 1) ^ 0x1021 : crc << 1;
      }
    }
    return (crc & 0xffff).toString(16).toUpperCase().padStart(4, '0');
  }

  padLength(length) {
    return String(length).padStart(2, '0');
  }

  generateQRIS(paymentAmount, feeAdmin, rawQris) {
    const trimmedQris = rawQris.substring(0, rawQris.length - 4);
    const step1 = trimmedQris.replace('010211', '010212');
    const step2 = step1.split('5802ID');
    const uang = `54${this.padLength(paymentAmount.length)}${paymentAmount}`;
    const uangWithTax = feeAdmin ? `${uang}${feeAdmin}5802ID` : `${uang}5802ID`;
    const fix = `${step2[0]}${uangWithTax}${step2[1]}`.trim();
    return fix + this.convertCRC16(fix);
  }

  async readQr(buffer) {
    const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const code = jsQR(new Uint8ClampedArray(data), info.width, info.height);
    return code ? code.data : null;
  }

  // utilitas upscaler gambar dan video hd
  async uploadImagePicSurf(imageBuffer) {
    const form = new FormData();
    form.append('file', imageBuffer, { filename: 'image.jpg', contentType: 'image/jpeg' });
    const headers = { ...form.getHeaders(), 'Content-Length': form.getLengthSync() };
    const response = await axios.post('https://www.pic.surf/upload.php', form, { headers });
    if (!response.data?.identifier) throw new Error('Identifier gambar pic.surf tidak ditemukan.');
    return `https://www.pic.surf/${response.data.identifier}`;
  }

  async getBigJpgInfo(imgUrl) {
    if (!imgUrl) return { valid: false, error: 'URL gambar tidak valid.' };
    try {
      const response = await axios.get(imgUrl, { responseType: 'arraybuffer' });
      const fileSize = parseInt(response.headers['content-length'] || response.data.length, 10);
      let fileName = imgUrl.split('/').pop().split('#')[0].split('?')[0] || 'image.jpg';
      if (fileName.endsWith('.webp')) fileName = fileName.replace('.webp', '.jpg');
      if (fileSize > 5 * 1024 * 1024) return { valid: false, error: 'Ukuran gambar maksimal 5MB.' };
      return { valid: true, info: { fileName, fileSize, width: 1000, height: 1000 } };
    } catch (err) {
      return { valid: false, error: `Gagal mengambil info gambar: ${err.message}` };
    }
  }

  async upscaleBigJpg(imgUrl, options = {}) {
    const validation = await this.getBigJpgInfo(imgUrl);
    if (!validation.valid) throw new Error(validation.error);
    const style = options.style && this.AVAILABLE_STYLES[options.style] ? options.style : 'art';
    const noise = options.noise && this.AVAILABLE_NOISE[options.noise] ? options.noise : '-1';
    const confObj = {
      x2: '2',
      style,
      noise,
      file_name: validation.info.fileName,
      files_size: validation.info.fileSize,
      file_height: validation.info.height,
      file_width: validation.info.width,
      input: imgUrl
    };
    const params = new URLSearchParams();
    params.append('conf', JSON.stringify(confObj));
    const taskRes = await axios.post('https://bigjpg.com/task', params, { headers: BIGJPG_HEADERS });
    if (taskRes.data?.status !== 'ok') throw new Error(`Gagal membuat tugas upscale: ${taskRes.data?.msg}`);
    const taskId = taskRes.data.info;

    for (let attempts = 0; attempts < 20; attempts += 1) {
      await new Promise((resolve) => setTimeout(resolve, 15000));
      const res = await axios.get(`https://bigjpg.com/free?fids=${JSON.stringify([taskId])}`, { headers: BIGJPG_HEADERS });
      const result = res.data?.[taskId];
      if (result?.[0] === 'success') {
        return {
          info: validation.info,
          url: result[1],
          size: result[2],
          config: { styleName: this.AVAILABLE_STYLES[style], noiseName: this.AVAILABLE_NOISE[noise] }
        };
      }
      if (result?.[0] === 'error') throw new Error(`Proses upscale gagal: ${result[1]}`);
    }
    throw new Error('Timeout proses upscale BigJpg.');
  }

  async upscaleSwiftspeed(imageBuffer, scale = 4) {
    const baseUrl = 'https://swiftspeed.app/api/v2/tools/upscale';
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36',
      Origin: 'https://swiftspeed.app',
      Referer: 'https://swiftspeed.app/tools/image-upscaler'
    };
    const form = new FormData();
    form.append('file', imageBuffer, { filename: 'upscale_target.jpg' });
    form.append('scale', String(scale));

    const response = await axios.post(baseUrl, form, { headers: { ...headers, ...form.getHeaders() } });
    const jobId = response.data?.job_id;
    if (!jobId) throw new Error('Gagal mendapatkan job_id Swiftspeed.');

    for (let i = 0; i < 30; i += 1) {
      try {
        const statusRes = await axios.get(`${baseUrl}/status/${jobId}`, { headers });
        const data = statusRes.data;
        if (data?.status === 'done' && data.results?.[0]?.download_url) {
          const dl = data.results[0].download_url;
          return { status: true, download_url: dl.startsWith('http') ? dl : `https://swiftspeed.app${dl}` };
        }
      } catch {
        // tunggu siklus polling berikutnya
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error('Timeout proses upscale Swiftspeed.');
  }

  async upscaleLive3D(imageBuffer, scale = 4) {
    const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCwlO+boC6cwRo3UfXVBadaYwcX\n0zKS2fuVNY2qZ0dgwb1NJ+/Q9FeAosL4ONiosD71on3PVYqRUlL5045mvH2K9i8b\nAFVMEip7E6RMK6tKAAif7xzZrXnP1GZ5Rijtqdgwh+YmzTo39cuBCsZqK9oEoeQ3\nr/myG9S+9cR5huTuFQIDAQAB\n-----END PUBLIC KEY-----`;
    const APP_ID = 'aifaceswap';
    const U_ID = '1H5tRtzsBkqXcaJ';
    const FN_NAME = 'demo-image-upscaler';
    const BRAND_KEY = '8f3f0c7387123ae0';
    const THEME_VER = '83EmcUoQTUv50LhNx0VrdcK8rcGexcP35FcZDcpgWsAXEyO4xqL5shCY6sFIWB2Q';

    const aesenc = (data, key) => {
      const k = CryptoJS.enc.Utf8.parse(key);
      return CryptoJS.AES.encrypt(data, k, { iv: k, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 }).toString();
    };
    const rsaenc = (data) => crypto.publicEncrypt({ key: PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(data, 'utf8')).toString('base64');

    const genHeaders = (type, fp = null) => {
      const nowSec = Math.floor(Date.now() / 1000);
      const r = crypto.randomUUID();
      const i = this.generateRandomString(16);
      const fingerPrint = fp || crypto.randomBytes(16).toString('hex');
      const s = rsaenc(i);
      const signStr = type === 'upload' ? `${APP_ID}:${r}:${s}` : `${APP_ID}:${U_ID}:${nowSec}:${r}:${s}`;
      return {
        fp: fingerPrint,
        fp1: aesenc(`${APP_ID}:${fingerPrint}`, i),
        'x-guide': s,
        'x-sign': aesenc(signStr, i),
        'x-code': String(Date.now())
      };
    };

    const upHeaders = genHeaders('upload');
    const form = new FormData();
    form.append('file', imageBuffer, { filename: 'input.jpg', contentType: 'image/jpeg' });
    form.append('fn_name', FN_NAME);
    form.append('request_from', '9');
    form.append('origin_from', BRAND_KEY);

    const upRes = await axios.post('https://app-v1.live3d.io/aitools/upload-img', form, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36',
        origin: 'https://live3d.io',
        referer: 'https://live3d.io/',
        'theme-version': THEME_VER,
        ...upHeaders,
        ...form.getHeaders()
      }
    });

    const uploadPath = upRes.data?.data?.path;
    const createRes = await axios.post(
      'https://app-v1.live3d.io/aitools/of/create',
      { fn_name: FN_NAME, call_type: 3, input: { source_image: uploadPath, scale, request_from: 9 }, request_from: 9, origin_from: BRAND_KEY },
      { headers: { 'User-Agent': 'Mozilla/5.0', 'theme-version': THEME_VER, ...genHeaders('create', upHeaders.fp) } }
    );
    const taskId = createRes.data?.data?.task_id;

    for (let attempts = 0; attempts < 15; attempts += 1) {
      await new Promise((r) => setTimeout(r, 4000));
      const checkRes = await axios.post(
        'https://app-v1.live3d.io/aitools/of/check-status',
        { task_id: taskId, fn_name: FN_NAME, call_type: 3, request_from: 9, origin_from: BRAND_KEY },
        { headers: { 'User-Agent': 'Mozilla/5.0', 'theme-version': THEME_VER, ...genHeaders('check', upHeaders.fp) } }
      );
      const result = checkRes.data?.data;
      if (result?.status === 2) return { status: true, result_url: `https://temp.live3d.io/${result.result_image}` };
      if (result?.status === 3) throw new Error('Task Live3D gagal di server.');
    }
    throw new Error('Polling Live3D timeout.');
  }

  async upscaleImgUpscaler(imageBuffer, scale = '4') {
    const r = () => Math.floor(Math.random() * 254) + 1;
    const randomIp = `${r()}.${r()}.${r()}.${r()}`;
    const commonHeaders = {
      Origin: 'https://imgupscaler.com',
      Referer: 'https://imgupscaler.com/',
      'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36',
      'X-Client-Ipv4': randomIp,
      'X-Forwarded-For': randomIp
    };

    const form = new FormData();
    form.append('tool', 'upscaler');
    form.append('mode', 'batch');
    form.append('scaleRadio', String(scale));
    form.append('file', imageBuffer, { filename: 'image.jpg', contentType: 'image/jpeg' });

    const uploadRes = await axios.post('https://imgupscaler.com/api/legacy/upload', form, {
      headers: { ...form.getHeaders(), ...commonHeaders }
    });
    const taskId = uploadRes.data?.taskId;
    if (!taskId) throw new Error('Gagal mendapatkan taskId ImgUpscaler.');

    for (let attempts = 0; attempts < 50; attempts += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const statusRes = await axios.post(
        'https://imgupscaler.com/api/legacy/status',
        { tool: 'upscaler', taskId, scaleRadio: String(scale) },
        { headers: { 'Content-Type': 'application/json', ...commonHeaders } }
      );
      const resData = statusRes.data;
      if (resData?.status === 'success' && resData.downloadUrls?.length > 0) {
        return { status: true, download_url: resData.downloadUrls[0] };
      }
      if (resData?.status !== 'waiting') throw new Error('Proses ImgUpscaler gagal.');
    }
    throw new Error('Timeout proses ImgUpscaler.');
  }

  async upscalePicUpscaler(imageBuffer) {
    const formData = new FormData();
    formData.append('image', imageBuffer, { filename: 'image.png', contentType: 'image/png' });
    formData.append('user_id', '');
    formData.append('is_public', 'false');

    const { data } = await axios.post('https://picupscaler.com/api/generate/handle', formData, {
      headers: {
        ...formData.getHeaders(),
        Origin: 'https://picupscaler.com',
        Referer: 'https://picupscaler.com/',
        'User-Agent': 'Mozilla/5.0'
      }
    });
    if (!data?.url) throw new Error('URL hasil PicUpscaler tidak ditemukan.');
    return data.url;
  }

  async upscalePics(imageBuffer, scale = 2, isAnime = false) {
    const metadata = await sharp(imageBuffer).metadata();
    const formData = new FormData();
    formData.append('name', `upscale-${Date.now()}`);
    formData.append('imageName', `upscale-${Date.now()}`);
    formData.append('desiredHeight', String((metadata.height || 512) * scale));
    formData.append('desiredWidth', String((metadata.width || 512) * scale));
    formData.append('outputFormat', 'png');
    formData.append('compressionLevel', 'none');
    formData.append('anime', String(isAnime));
    formData.append('image_file', imageBuffer, { filename: `upscale-${Date.now()}.png`, contentType: 'image/png' });

    const res = await axios.post('https://api.upscalepics.com/upscale-to-size', formData, {
      headers: { ...formData.getHeaders(), origin: 'https://upscalepics.com', referer: 'https://upscalepics.com' }
    });
    if (res.data?.error) throw new Error(res.data.error);
    if (!res.data?.bgRemoved) throw new Error('Result image not found.');

    const imgData = res.data.bgRemoved;
    if (imgData.startsWith('http')) return { isBuffer: false, data: imgData };
    return { isBuffer: true, data: Buffer.from(imgData.replace(/^data:image\/\w+;base64,/, ''), 'base64') };
  }

  async upscaleVideo(videoBuffer, crf = 23, bitrate = '4M', originalWidth = 1280, originalHeight = 720) {
    return new Promise(async (resolve, reject) => {
      const tempDir = mapping.cfg?.path?.trash || path.join(os.tmpdir(), 'surya-core-trash');
      const tempInput = path.join(tempDir, `hdvid_${Date.now()}.mp4`);
      const tempOutput = tempInput.replace('.mp4', '_converted.mp4');
      try {
        await fsPromises.mkdir(tempDir, { recursive: true });
        await fsPromises.writeFile(tempInput, videoBuffer);

        const args = [
          '-y', '-i', tempInput,
          '-c:v', 'libx264',
          '-crf', String(crf),
          '-b:v', String(bitrate),
          '-s', `${originalWidth * 2}x${originalHeight * 2}`,
          '-x264opts', 'keyint=30:min-keyint=30',
          '-q:v', '60',
          tempOutput
        ];

        const ffmpegProcess = spawn('ffmpeg', args);
        ffmpegProcess.on('error', (err) => reject(new Error(`FFmpeg error: ${err.message}`)));
        ffmpegProcess.on('close', async (code) => {
          try {
            if (code !== 0) throw new Error(`FFmpeg exited with code ${code}`);
            resolve(await fsPromises.readFile(tempOutput));
          } catch (e) {
            reject(e);
          } finally {
            await fsPromises.unlink(tempInput).catch(() => {});
            await fsPromises.unlink(tempOutput).catch(() => {});
          }
        });
      } catch (err) {
        await fsPromises.unlink(tempInput).catch(() => {});
        reject(err);
      }
    });
  }
}

const utilsInstance = new Utils();
export const isAnyBot = (jid) => utilsInstance.isAnyBot(jid);
export default utilsInstance;