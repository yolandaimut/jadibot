// kumpulan fungsi utilitas terpadu untuk xu bot dan private bot
import fs from 'fs';
import { promises as fsp } from 'fs';
import chalk from 'chalk';
import ms from 'parse-ms';
import path from 'path';
import os from 'os';
import util from 'util';
import axios from 'axios';
import * as cheerio from 'cheerio';
import fetch from 'node-fetch';
import crypto from 'crypto';
import moment from 'moment-timezone';
import archiver from 'archiver';
import performanceNow from 'performance-now';
import retry from 'async-retry';
import FormData from 'form-data';
import sharp from 'sharp';
import { exec, spawn } from 'child_process';
import { pathToFileURL } from 'url';
import pkg from 'file-type';
import mapping from './mapping.js';
import { SESSIONS_VOLUME_ROOT } from '../core/config.js';

const { fromBuffer } = pkg;
const LOGS_DIR = path.join(SESSIONS_VOLUME_ROOT, 'logs');

class Function {
  readmore = String.fromCharCode(8206).repeat(4001);

  fpayment = {
    key: {
      remoteJid: '0@s.whatsapp.net',
      fromMe: false,
      id: 'XuCore Multi Device',
      participant: '0@s.whatsapp.net'
    },
    message: {
      requestPaymentMessage: {
        currencyCodeIso4217: 'USD',
        amount1000: 2026,
        requestFrom: '0@s.whatsapp.net',
        noteMessage: {
          extendedTextMessage: {
            text: 'Copyright © 2026 SuryaDev, Xu Core'
          }
        },
        expiryTimestamp: 2026,
        amount: {
          value: 1000000000000000,
          offset: 1000,
          currencyCode: 'USD'
        }
      }
    }
  };

  // mencatat log operasional ke berkas di dalam volume
  logFile = async (log, filename = 'bot') => {
    let logString;
    if (log === null || log === undefined) {
      logString = String(log);
    } else if (typeof log === 'object') {
      try {
        logString = JSON.stringify(log, null, 2);
      } catch (err) {
        logString = `[Unserializable: ${err.message}] ${String(log)}`;
      }
    } else {
      logString = String(log);
    }

    try {
      await fsp.mkdir(LOGS_DIR, { recursive: true });
      const logfilePath = path.join(LOGS_DIR, `${filename}.log`);
      await fsp.appendFile(logfilePath, `[${moment().tz('Asia/Jakarta').format('DD/MM/YY HH:mm:ss')}] - ${logString}\n`);
    } catch (error) {
      console.error(`[LOGFILE ERROR] ${filename}.log:`, error.message);
    }
  };

  // menampilkan log berwarna ke konsol sekaligus menulisnya ke berkas log
  logAndWrite = (logName, content, warna = 'green') => {
    const timeLabel = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date());

    let displayContent;
    let fileContent;

    if (content === null || content === undefined) {
      displayContent = String(content);
      fileContent = displayContent;
    } else if (typeof content === 'object') {
      try {
        fileContent = JSON.stringify(content, null, 2);
        displayContent = JSON.stringify(content);
      } catch {
        displayContent = String(content);
        fileContent = displayContent;
      }
    } else {
      displayContent = String(content);
      fileContent = displayContent;
    }

    const trimmedDisplay = displayContent.trim();
    if (!trimmedDisplay) return;

    const colorMap = {
      green: chalk.greenBright,
      red: chalk.redBright,
      blue: chalk.blueBright,
      yellow: chalk.yellowBright,
      purple: chalk.magentaBright,
      cyan: chalk.cyanBright
    };
    const colorizer = colorMap[warna.toLowerCase()] || chalk.greenBright;

    console.log(`${chalk.cyan(`[${timeLabel}]`)} ${chalk.yellow(logName)}: ${colorizer(trimmedDisplay)}`);
    this.logFile(fileContent, logName).catch(() => {});
  };

  checkError = (err) => {
    const e = String(err);
    const ignoredKeywords = [
      'rate-overlimit',
      'internal-server-error',
      'this.isZero',
      'Connection Closed',
      'Timed Out',
      'Value not found',
      'service-unavailable',
      'Maximum call stack size exceeded'
    ];
    this.logFile(util.format(err), 'error').catch(() => {});
    return ignoredKeywords.some((keyword) => e.includes(keyword));
  };

  // pemformatan mata uang, angka, ukuran berkas, dan waktu
  rupiah = (x) => {
    let str = String(x ?? 0);
    const pattern = /(-?\d+)(\d{3})/;
    while (pattern.test(str)) {
      str = str.replace(pattern, '$1.$2');
    }
    return str;
  };

  toRupiah = (angka) => this.rupiah(angka);

  formatNumber = (integer) => Number(parseInt(integer, 10) || 0).toLocaleString('id-ID');

  formatSize = (bytes, decimals = 2) => {
    const num = Number(bytes) || 0;
    if (num === 0) return '0 Bytes';
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
    const i = Math.floor(Math.log(num) / Math.log(1024));
    return `${parseFloat((num / Math.pow(1024, i)).toFixed(dm))} ${sizes[i]}`;
  };

  sizeString = (bytes, des = 2) => this.formatSize(bytes, des);
  bytesToSize = (bytes, decimals = 2) => this.formatSize(bytes, decimals);
  fileSize = (bytes) => this.formatSize(bytes, 1);

  h2k = (number) => {
    const postfixes = ['', ' Ribu', ' Juta', ' Miliar', ' Triliun', ' P', ' E'];
    const tier = (Math.log10(Math.abs(number)) / 3) | 0;
    if (tier === 0) return number;
    const scaled = number / Math.pow(10, tier * 3);
    return `${scaled.toFixed(1).replace(/\.0$/, '')}${postfixes[tier]}`;
  };

  sizeLimit = (str, max) => {
    const matches = String(str).match(/(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)/i);
    if (!matches) return { oversize: false, msg: 'Invalid size format' };

    const value = parseFloat(matches[1]);
    const unit = matches[2].toUpperCase();
    const factorMap = {
      B: 1 / (1024 * 1024),
      KB: 1 / 1024,
      MB: 1,
      GB: 1024,
      TB: 1024 * 1024
    };
    const sizeInMB = value * (factorMap[unit] || 0);

    if (sizeInMB > max) {
      return { oversize: true, msg: `Size ${str} melebihi batas ${max} MB` };
    }
    return { oversize: false };
  };

  getSize = async (str) => {
    if (!isNaN(str)) return this.formatSize(str);
    try {
      const response = await axios.head(str);
      const contentLength = response.headers['content-length'];
      return this.formatSize(contentLength ? parseInt(contentLength, 10) : 0);
    } catch {
      return 'Unknown Size';
    }
  };

  getCurrentTimeInZone = (timeZone) => {
    const validZones = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'];
    const resolvedZone = validZones.includes(timeZone) ? timeZone : 'Asia/Jakarta';
    const date = moment.tz(resolvedZone);
    const zoneLabel = resolvedZone === 'Asia/Makassar' ? 'WITA' : resolvedZone === 'Asia/Jayapura' ? 'WIT' : 'WIB';

    return {
      date: `${date.format('dddd')}, ${date.format('DD MMMM YYYY')}`,
      time: `${date.format('HH:mm')} ${zoneLabel}`
    };
  };

  getAgeFromDate = (userBirthday) => {
    const parts = String(userBirthday || '').split('/');
    if (parts.length < 3) return 'invalid birthday date';
    const [day, month, year] = parts.map(Number);
    const date = new Date(year, month - 1, day);
    const today = new Date();
    let age = today.getFullYear() - date.getFullYear();
    const months = today.getMonth() - date.getMonth();
    if (months < 0 || (months === 0 && today.getDate() < date.getDate())) age -= 1;
    return age;
  };

  expiration = (duration) => {
    return duration === 7776000
      ? 7776000
      : duration === 604800
        ? 604800
        : duration === 86400
          ? 86400
          : duration === 0
            ? 0
            : 86400;
  };

  formatDuration = (duration) => {
    if (!duration) return '30 days';
    if (duration.endsWith('y')) return duration.replace(/y/gi, ' years');
    if (duration.endsWith('d')) return duration.replace(/d/gi, ' days');
    if (duration.endsWith('h')) return duration.replace(/h/gi, ' hours');
    if (duration.endsWith('m')) return duration.replace(/m/gi, ' minutes');
    if (duration.endsWith('s')) return duration.replace(/s/gi, ' seconds');
    return duration;
  };

  afkTime = (msVal) => {
    if (isNaN(msVal)) return '--';
    const d = Math.floor(msVal / 86400000);
    const h = Math.floor(msVal / 3600000) % 24;
    const m = Math.floor(msVal / 60000) % 60;
    const s = Math.floor(msVal / 1000) % 60;
    return `${d > 0 ? `${d} hari, ` : ''}${h > 0 ? `${h} jam, ` : ''}${m > 0 ? `${m} menit, ` : ''}${s > 0 ? `${s} detik` : ''}`.trim();
  };

  expireTime = (time) => {
    const cek = ms(time - Date.now());
    return `${cek.days} hari ${cek.hours} jam ${cek.minutes} menit ${cek.seconds} detik`;
  };

  toTime = (time) => {
    const cek = ms(time);
    return `${cek.days ? `${cek.days} hari, ` : ''}${cek.hours ? `${cek.hours} jam, ` : ''}${cek.minutes ? `${cek.minutes} menit, ` : ''}${cek.seconds ? `${cek.seconds} detik` : ''}`.trim();
  };

  timeReverse = (duration) => {
    const cek = ms(duration - Date.now());
    return `${cek.days}D ${cek.hours}H ${cek.minutes}M ${cek.seconds}S`;
  };

  toDate = (msVal) => {
    const days = Math.floor(msVal / 86400000);
    const hours = Math.floor((msVal % 86400000) / 3600000);
    const minutes = Math.floor((msVal % 3600000) / 60000);
    return days === 0 && hours === 0 && minutes === 0 ? 'Baru-baru ini' : `${days}D ${hours}H ${minutes}M`;
  };

  formatDate = (epochSec, locale = 'id-ID') => {
    const d = new Date(Number(epochSec) * 1000);
    return d.toLocaleDateString(locale, {
      timeZone: 'Asia/Jakarta',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric'
    });
  };

  clockString = (msVal) => {
    const h = isNaN(msVal) ? '--' : Math.floor(msVal / 3600000);
    const m = isNaN(msVal) ? '--' : Math.floor(msVal / 60000) % 60;
    const s = isNaN(msVal) ? '--' : Math.floor(msVal / 1000) % 60;
    return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
  };

  msToTime = (msVal) => this.clockString(msVal);
  runtime = (seconds) => this.afkTime(Number(seconds) * 1000);

  countdown = (tanggal, bulan, tahun) => {
    const distance = new Date(`${bulan} ${tanggal}, ${tahun} 00:00:00`).getTime() - Date.now();
    const days = Math.floor(distance / 86400000);
    const hours = Math.floor((distance % 86400000) / 3600000);
    const minutes = Math.floor((distance % 3600000) / 60000);
    const seconds = Math.floor((distance % 60000) / 1000);
    return `${days} hari ${hours} jam ${minutes} menit ${seconds} detik`;
  };

  // helper pesan, validasi string, dan utilitas umum bot
  messageId = (length = 6) => `SURYA${crypto.randomBytes(length).toString('hex').toUpperCase()}`;
  uuid = () => crypto.randomUUID();
  delay = (msVal) => new Promise((res) => setTimeout(res, msVal));
  wa = (number) => `${String(number || '').replace(/[^0-9]/g, '')}@s.whatsapp.net`;
  tag = (number) => `@${this.wa(number).replace(/@.+/, '')}`;
  example = (command, query) => `_Example :_ ${command} ${query}`;
  escapeRegExp = (string) => String(string || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  isUrl = (url) => String(url || '').match(/https?:\/\/(www\.)?[-a-zA-Z0-9@:%.+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%+.~#?&/=]*)/gi);
  generateLink = (text) => String(text || '').match(/(https?:\/\/(?:www\.|(?!www))[^\s.]+\.[^\s]{2,}|www\.[^\s]+\.[^\s]{2,})/gi) || [];
  ttFixed = (url) => (!String(url || '').match(/(tiktok\.com\/t\/)/g) ? url : `https://vm.tiktok.com/${String(url).split('/t/')[1]}`);
  filterDuplicates = (array) => [...new Set(array)];

  isNumber = (number) => {
    if (!number && number !== 0) return false;
    const parsed = parseInt(number, 10);
    return typeof parsed === 'number' && !isNaN(parsed);
  };

  somematch = (data, id) => Array.isArray(data) && data.includes(id);
  pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];
  findAdmin = (arr) => (Array.isArray(arr) ? arr.filter((v) => v.admin !== null).map((i) => i.id) : []);
  enumGetKey = (a) => a.jid;
  arrayJoin = (arr) => arr.reduce((acc, item) => acc.concat(item), []);
  removeDuplicateLetters = (array) => array.map((word) => word.replace(/(.)\1+/g, '$1'));
  ucword = (str) => String(str || '').replace(/^([a-z])|\s+([a-z])/g, (text) => text.toUpperCase());
  toFirstCase = (str) => this.ucword(str);
  filename = (ext) => `${Date.now()}_${Math.floor(Math.random() * 10000)}.${ext}`;
  color = (text, color) => chalk.keyword(color || 'green').bold(text);
  bgcolor = (text, bgcolor) => (!bgcolor ? chalk.green(text) : chalk.bgKeyword(bgcolor)(text));
  getDevice = (id) => (id.length > 21 ? 'Android' : id.substring(0, 2) === '3A' ? 'IOS' : 'WhatsApp Web');

  ranNumb = (min, max = null) => {
    if (max !== null) {
      const low = Math.ceil(min);
      const high = Math.floor(max);
      return Math.floor(Math.random() * (high - low + 1)) + low;
    }
    return Math.floor(Math.random() * min) + 1;
  };

  random = (min, max = null) => this.ranNumb(min, max);
  randomNomor = (min, max = null) => this.ranNumb(min, max);
  hadiah = (reward) => this.ranNumb(reward?.min || 1000, reward?.max || 3000);

  makeid = (length) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i += 1) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  };

  texted = (type, text) => {
    if (type === 'bold') return `*${text}*`;
    if (type === 'italic') return `_${text}_`;
    if (type === 'monospace') return `\`\`\`${text}\`\`\``;
    return text;
  };

  createClue = (word = '') => {
    let clue = '';
    for (let i = 0; i < word.length; i += 1) {
      clue += i % 2 === 0 ? word[i] : '-';
    }
    return this.texted('monospace', clue);
  };

  jsonFormat = (obj) => {
    try {
      return obj && (obj.constructor?.name === 'Object' || obj.constructor?.name === 'Array')
        ? util.format(JSON.stringify(obj, null, 2))
        : util.format(obj);
    } catch {
      return util.format(obj);
    }
  };

  ping = (length = 4) => {
    const start = performanceNow();
    return (performanceNow() - start).toFixed(length);
  };

  ceklimit = (jid, limit = 1) => {
    const users = global.db?.users?.[jid];
    if (users && users.limit < limit && !users.premium) return true;
    if (users) users.limit -= limit;
    return false;
  };

  totalFeature = (plugins) => {
    let totalUsage = 0;
    for (const key in plugins) {
      const cmd = plugins[key]?.cmd;
      if (Array.isArray(cmd)) totalUsage += cmd.length;
      else if (typeof cmd === 'string') totalUsage += 1;
    }
    return totalUsage;
  };

  addcommand = (cmd) => {
    if (/bot|test/.test(cmd)) return;
    global.db = global.db || {};
    global.db.statistic = global.db.statistic || {};
    if (!global.db.statistic[cmd]) {
      global.db.statistic[cmd] = { name: cmd, hit: 1, hittoday: 1, lastused: Date.now() };
    } else {
      global.db.statistic[cmd].hittoday += 1;
      global.db.statistic[cmd].hit += 1;
      global.db.statistic[cmd].lastused = Date.now();
    }
  };

  removeEmptyObjects = (currentData, key) => {
    const filteredData = {};
    for (const obj of Object.values(currentData).filter((item) => Object.keys(item).length > 0)) {
      if (typeof obj[key] === 'undefined') continue;
      filteredData[obj[key]] = obj;
    }
    return filteredData;
  };

  removeDirSync = (dirPath) => {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  };

  copyDirSync = (source, target) => {
    fs.mkdirSync(target, { recursive: true });
    for (const item of fs.readdirSync(source)) {
      const srcPath = path.join(source, item);
      const destPath = path.join(target, item);
      if (fs.lstatSync(srcPath).isDirectory()) this.copyDirSync(srcPath, destPath);
      else fs.copyFileSync(srcPath, destPath);
    }
  };

  formatBotName = () => {
    const raw = (mapping.cfg?.botName || 'Xu Core').split(' ').shift().replace(/bot/gi, '') || 'Xu';
    return this.ucword(raw.trim());
  };

  fstatus = (text = '') => ({
    key: { fromMe: false, remoteJid: 'status@broadcast', participant: '0@s.whatsapp.net' },
    message: { extendedTextMessage: { text } }
  });

  fverified = (name) => ({
    key: { participant: '0@s.whatsapp.net', remoteJid: '0@s.whatsapp.net' },
    message: { conversation: `${name ?? this.formatBotName()} Verified by WhatsApp` }
  });

  ftroli = (text = '', thumb) => ({
    key: { fromMe: false, remoteJid: 'status@broadcast', participant: '0@s.whatsapp.net' },
    message: {
      orderMessage: {
        itemCount: 1000000,
        status: 1,
        surface: 1,
        message: text,
        orderTitle: 'Xu Core',
        thumbnail: thumb,
        sellerJid: '0@s.whatsapp.net'
      }
    }
  });

  removeEmojis = (string) => {
    const regex = /(?:[\u2700-\u27bf]|(?:\ud83c[\udde6-\uddff]){2}|[\ud800-\udbff][\udc00-\udfff]|[\u0023-\u0039]\ufe0f?\u20e3|\u3299|\u3297|\u303d|\u3030|\u24c2|\ud83c[\udd70-\udd71]|\ud83c[\udd7e-\udd7f]|\ud83c\udd8e|\ud83c[\udd91-\udd9a]|\ud83c[\udde6-\uddff]|\ud83c[\ude01-\ude02]|\ud83c\ude1a|\ud83c\ude2f|\ud83c[\ude32-\ude3a]|\ud83c[\ude50-\ude51]|\u203c|\u2049|[\u25aa-\u25ab]|\u25b6|\u25c0|[\u25fb-\u25fe]|\u00a9|\u00ae|\u2122|\u2139|\ud83c\udc04|[\u2600-\u26FF]|\u2b05|\u2b06|\u2b07|\u2b1b|\u2b1c|\u2b50|\u2b55|\u231a|\u231b|\u2328|\u23cf|[\u23e9-\u23f3]|[\u23f8-\u23fa]|\ud83c\udccf|\u2934|\u2935|[\u2190-\u21ff])/g;
    return String(string || '').replace(regex, '');
  };

  isEmoji = (emo) => {
    const regex = /(?:[\u2700-\u27bf]|(?:\ud83c[\udde6-\uddff]){2}|[\ud800-\udbff][\udc00-\udfff]|[\u0023-\u0039]\ufe0f?\u20e3|\u3299|\u3297|\u303d|\u3030|\u24c2|\ud83c[\udd70-\udd71]|\ud83c[\udd7e-\udd7f]|\ud83c\udd8e|\ud83c[\udd91-\udd9a]|\ud83c[\udde6-\uddff]|\ud83c[\ude01-\ude02]|\ud83c\ude1a|\ud83c\ude2f|\ud83c[\ude32-\ude3a]|\ud83c[\ude50-\ude51]|\u203c|\u2049|[\u25aa-\u25ab]|\u25b6|\u25c0|[\u25fb-\u25fe]|\u00a9|\u00ae|\u2122|\u2139|\ud83c\udc04|[\u2600-\u26FF]|\u2b05|\u2b06|\u2b07|\u2b1b|\u2b1c|\u2b50|\u2b55|\u231a|\u231b|\u2328|\u23cf|[\u23e9-\u23f3]|[\u23f8-\u23fa]|\ud83c\udccf|\u2934|\u2935|[\u2190-\u21ff])/gi;
    return String(emo || '').match(regex);
  };

  // pencocokan kemiripan perintah berbasis jarak levenshtein
  matcher = (string, array, options) => {
    const levenshtein = (value, other, insensitive) => {
      if (value === other) return 0;
      const length = value.length;
      const lengthOther = other.length;
      if (length === 0) return lengthOther;
      if (lengthOther === 0) return length;

      const a = insensitive ? value.toLowerCase() : value;
      const b = insensitive ? other.toLowerCase() : other;
      const cache = [];
      const codes = [];

      for (let i = 0; i < length; i += 1) {
        codes[i] = a.charCodeAt(i);
        cache[i] = i + 1;
      }

      let result = 0;
      for (let j = 0; j < lengthOther; j += 1) {
        const code = b.charCodeAt(j);
        let distance = j;
        result = j + 1;
        for (let i = 0; i < length; i += 1) {
          const distanceOther = code === codes[i] ? distance : distance + 1;
          distance = cache[i];
          cache[i] = result =
            distance > result
              ? distanceOther > result ? result + 1 : distanceOther
              : distanceOther > distance ? distance + 1 : distanceOther;
        }
      }
      return result;
    };

    const insensitive = !(options || {}).sensitive;
    const list = Array.isArray(array) ? array : [array];
    return list
      .map((v) => {
        const left = string || '';
        const right = v || '';
        const longest = Math.max(left.length, right.length);
        const accuracy = longest === 0 ? 100 : ((longest - levenshtein(left, right, insensitive)) / longest) * 100;
        return { string: v, accuracy: parseFloat(accuracy.toFixed(1)) };
      })
      .sort((a, b) => b.accuracy - a.accuracy);
  };

  // utilitas jaringan, konversi media, dan layanan uploader
  mimeToExt = (mimeType) => {
    if (!mimeType || typeof mimeType !== 'string') return null;
    const mimeMap = {
      'application/pdf': 'pdf',
      'text/plain': 'txt',
      'text/csv': 'csv',
      'image/jpeg': 'jpeg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'audio/mpeg': 'mp3',
      'audio/wav': 'wav',
      'audio/ogg': 'ogg',
      'video/mp4': 'mp4',
      'video/webm': 'webm',
      'application/json': 'json',
      'application/zip': 'zip',
      'application/octet-stream': 'bin'
    };
    return mimeMap[mimeType.toLowerCase().trim()] || mimeType.split('/')[1] || null;
  };

  getExt = async (buffer) => {
    try {
      const { ext } = (await fromBuffer(buffer)) || { ext: 'txt' };
      return ext;
    } catch {
      return 'txt';
    }
  };

  WAVersion = async () => {
    const res = await fetch('https://web.whatsapp.com/check-update?version=1&platform=web');
    const data = await res.json();
    return [String(data?.currentVersion || '2.3000.1015901307').replace(/[.]/g, ', ')];
  };

  fetchText = async (url, options) => {
    const response = await fetch(url, options);
    if (!response.ok) throw new Error(`HTTP error ${response.status}`);
    return await response.text();
  };

  fetchJson = async (url, options = {}) => {
    try {
      const res = await axios({
        method: 'GET',
        url,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        ...options
      });
      return res.data;
    } catch {
      return null;
    }
  };

  fetchBuffer = async (file, options = {}) => {
    try {
      if (Buffer.isBuffer(file)) return file;
      if (ArrayBuffer.isView(file) || file instanceof ArrayBuffer) return Buffer.from(file);
      if (typeof file === 'string' && this.isUrl(file)) {
        const res = await axios.get(file, { responseType: 'arraybuffer', headers: options });
        return Buffer.from(res.data);
      }
      return await fsp.readFile(file);
    } catch {
      return null;
    }
  };

  getBuffer = async (url, options = {}) => {
    try {
      const res = await axios({
        url,
        method: 'GET',
        headers: { DNT: 1, 'Upgrade-Insecure-Request': 1 },
        ...options,
        responseType: 'arraybuffer'
      });
      return Buffer.from(res.data);
    } catch {
      return null;
    }
  };

  ffmpeg = (buffer, args = [], ext = '', ext2 = '') => {
    return new Promise(async (resolve, reject) => {
      const trashDir = mapping.cfg?.path?.trash || path.join(os.tmpdir(), 'surya-core-trash');
      const tmp = path.join(trashDir, `${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`);
      const out = `${tmp}.${ext2}`;
      try {
        await fsp.mkdir(trashDir, { recursive: true });
        await fsp.writeFile(tmp, buffer);
        spawn('ffmpeg', ['-y', '-i', tmp, ...args, out])
          .on('error', reject)
          .on('close', async (code) => {
            try {
              await fsp.unlink(tmp).catch(() => {});
              if (code !== 0) return reject(new Error(`FFmpeg exited with code ${code}`));
              const outputBuffer = await fsp.readFile(out);
              await fsp.unlink(out).catch(() => {});
              resolve(outputBuffer);
            } catch (e) {
              reject(e);
            }
          });
      } catch (e) {
        reject(e);
      }
    });
  };

  toPTT = (buffer, ext) => {
    return this.ffmpeg(buffer, ['-vn', '-c:a', 'libopus', '-b:a', '128k', '-vbr', 'on', '-compression_level', '10'], ext, 'opus');
  };

  google = async (query) => {
    try {
      const apiKey = process.env.GOOGLE_CSE_KEY || 'AIzaSyB6HpEVkEvrexlhUFiwZii9R7dCqVEkBjk';
      const cx = process.env.GOOGLE_CSE_CX || 'a3a45013127e34795';
      const res = await axios.get(`https://www.googleapis.com/customsearch/v1?key=${apiKey}&cx=${cx}&q=${encodeURIComponent(query)}`);
      if (Array.isArray(res.data?.items) && res.data.items.length > 0) {
        return {
          status: true,
          results: res.data.items.map((item) => ({
            title: item.title,
            link: item.link,
            snippet: item.snippet
          }))
        };
      }
      return { status: false, message: 'Page Not found :/' };
    } catch (error) {
      return { status: false, message: error.message };
    }
  };

  tiktokDl = async (url) => {
    try {
      const res = await axios.post(
        'https://www.tikwm.com/api/',
        {},
        {
          headers: {
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            Origin: 'https://www.tikwm.com',
            Referer: 'https://www.tikwm.com/',
            'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36'
          },
          params: { url, count: 12, cursor: 0, web: 1, hd: 1 }
        }
      );
      const dataRes = res.data?.data;
      if (!dataRes) {
        return { status: false, message: 'Gagal mengambil data TikTok atau video tidak ditemukan.' };
      }

      const mediaData = [];
      if (dataRes.duration === 0 && Array.isArray(dataRes.images)) {
        dataRes.images.forEach((v) => mediaData.push({ type: 'photo', url: v }));
      } else {
        mediaData.push(
          { type: 'watermark', url: `https://www.tikwm.com${dataRes.wmplay || '/undefined'}` },
          { type: 'nowatermark', url: `https://www.tikwm.com${dataRes.play || '/undefined'}` },
          { type: 'nowatermark_hd', url: `https://www.tikwm.com${dataRes.hdplay || '/undefined'}` }
        );
      }

      return {
        status: true,
        title: dataRes.title,
        taken_at: this.formatDate(dataRes.create_time).replace('1970', ''),
        region: dataRes.region,
        id: dataRes.id,
        durations: dataRes.duration,
        duration: `${dataRes.duration} Seconds`,
        cover: `https://www.tikwm.com${dataRes.cover}`,
        size_wm: dataRes.wm_size,
        size_nowm: dataRes.size,
        size_nowm_hd: dataRes.hd_size,
        data: mediaData,
        music_info: {
          id: dataRes.music_info?.id,
          title: dataRes.music_info?.title,
          author: dataRes.music_info?.author,
          album: dataRes.music_info?.album || null,
          url: `https://www.tikwm.com${dataRes.music || dataRes.music_info?.play || ''}`
        },
        stats: {
          views: this.formatNumber(dataRes.play_count),
          likes: this.formatNumber(dataRes.digg_count),
          comment: this.formatNumber(dataRes.comment_count),
          share: this.formatNumber(dataRes.share_count),
          download: this.formatNumber(dataRes.download_count)
        },
        author: {
          id: dataRes.author?.id,
          fullname: dataRes.author?.unique_id,
          nickname: dataRes.author?.nickname,
          avatar: `https://www.tikwm.com${dataRes.author?.avatar || ''}`
        }
      };
    } catch (e) {
      return { status: false, message: `Terjadi kesalahan: ${e.message}` };
    }
  };

  createThumb = async (source) => {
    try {
      const imgBuffer = await this.fetchBuffer(source);
      if (!imgBuffer) return null;
      return await sharp(imgBuffer).resize(200).toFormat('jpeg', { quality: 90 }).toBuffer();
    } catch {
      return null;
    }
  };

  reSize = async (image, width = 200, height = 200) => {
    try {
      return await sharp(image).resize(width, height).toFormat('jpeg').toBuffer();
    } catch {
      return image;
    }
  };

  getFile = async (source, filename, options = {}) => {
    try {
      let dataBuffer;
      let filePath = null;

      if (Buffer.isBuffer(source)) {
        dataBuffer = source;
      } else if (ArrayBuffer.isView(source) || source instanceof ArrayBuffer) {
        dataBuffer = Buffer.from(source);
      } else if (typeof source === 'string' && fs.existsSync(source)) {
        filePath = source;
        dataBuffer = await fsp.readFile(source);
      } else if (typeof source === 'string' && this.isUrl(source)) {
        const res = await axios.get(source, { responseType: 'arraybuffer', ...options });
        dataBuffer = Buffer.from(res.data);
      } else {
        return { status: false, msg: 'Invalid source type or file not found.' };
      }

      const { ext, mime } = (await fromBuffer(dataBuffer)) || { ext: 'bin', mime: 'application/octet-stream' };
      const size = Buffer.byteLength(dataBuffer);

      if (!filePath) {
        const trashDir = mapping.cfg?.path?.trash || path.join(os.tmpdir(), 'surya-core-trash');
        await fsp.mkdir(trashDir, { recursive: true });
        filePath = path.join(trashDir, `${this.uuid()}.${ext}`);
        await fsp.writeFile(filePath, dataBuffer);
      }

      const result = {
        status: true,
        file: filePath,
        filename: filename || path.basename(filePath),
        mime,
        extension: ext,
        size: this.formatSize(size),
        bytes: size
      };

      if (/image/.test(mime)) {
        try {
          result.thumbnail = await sharp(dataBuffer).resize(100).toFormat('jpeg').toBuffer();
        } catch {
          // abaikan error thumbnail jika format gambar tidak didukung sharp
        }
      }

      return result;
    } catch (e) {
      return { status: false, msg: e.message };
    }
  };

  // membuat arsip zip cadangan source code dan menghapus arsip backup lama
  backupSC = async (ignore = []) => {
    try {
      const backupName = `backup_${new Date().toISOString().replace(/:/g, '-')}.zip`;
      const cwd = process.cwd();
      const oldBackups = await fsp.readdir(cwd);
      await Promise.all(
        oldBackups
          .filter((item) => item.startsWith('backup_') && item.endsWith('.zip') && item !== backupName)
          .map((file) => fsp.unlink(path.join(cwd, file)).catch(() => {}))
      );

      return await new Promise((resolve, reject) => {
        const output = fs.createWriteStream(backupName);
        const archive = archiver('zip', { zlib: { level: 9 } });

        output.on('close', () => {
          resolve({
            name: backupName,
            size: (archive.pointer() / (1024 * 1024)).toFixed(2)
          });
        });

        archive.on('warning', (err) => {
          if (err.code === 'ENOENT') console.warn(err);
          else reject(err);
        });
        archive.on('error', (err) => reject(err));

        archive.pipe(output);
        archive.glob('**/*', {
          cwd,
          ignore: ['node_modules/**/*', 'sampah/**/*', 'core/**', '.cache/**', '.npm/**', backupName, ...ignore]
        });
        archive.finalize();
      });
    } catch (error) {
      console.error('Error creating backup:', error);
      throw error;
    }
  };

  // membuat arsip zip cadangan statis beserta durasi pembuatannya
  createBackup = async (ignore = []) => {
    const start = Date.now();
    const projectPath = process.cwd();
    const backupFilePath = path.join(projectPath, 'lullibot_backup.zip');

    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(backupFilePath);
      const archive = archiver('zip', { zlib: { level: 9 } });

      output.on('close', () => {
        const duration = ((Date.now() - start) / 1000).toFixed(3);
        resolve({
          path: backupFilePath,
          time: `${duration} seconds`,
          size: (archive.pointer() / (1024 * 1024)).toFixed(2)
        });
      });

      archive.on('error', (err) => reject(err));
      archive.pipe(output);
      archive.glob('**/*', {
        cwd: projectPath,
        ignore: ['node_modules/**/*', 'temp/**/*', 'core/**', '.cache/**', '.npm/**', backupFilePath, ...ignore]
      });
      archive.finalize();
    });
  };

  // memulai ulang proses aplikasi sesuai konfigurasi script start di package.json
  restart = () => {
    const packageJsonPath = path.join(process.cwd(), 'package.json');
    const mainScript = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')).scripts?.start;

    try {
      if (mainScript === 'pm2 start main.js && pm2 save && pm2 logs') {
        exec('pm2 restart main', () => {});
      } else if (mainScript === 'node index.js' || mainScript === 'node main.js') {
        process.exit(0);
      } else {
        process.exit(1);
      }
    } catch (error) {
      console.error('Error during restart:', error);
    }
  };

  // membaca dan menghapus berkas penanda notifikasi restart terakhir
  restarting = () => {
    const fileName = 'restarting.txt';
    try {
      if (fs.existsSync(fileName)) {
        const fileContent = JSON.parse(fs.readFileSync(fileName, 'utf-8'));
        fs.unlinkSync(fileName);
        return fileContent;
      }
      return null;
    } catch {
      return null;
    }
  };

  // memeriksa ketersediaan modul npm dan menginstalnya otomatis jika belum terpasang
  checkAndInstallModule = async (moduleName, version = null) => {
    const fullModule = version ? `${moduleName}@${version}` : moduleName;
    try {
      await import(moduleName);
      console.log(chalk.green(`[✔] Module '${moduleName}' sudah terinstal.`));
    } catch {
      console.log(chalk.yellow(`[⚠] Module '${moduleName}' tidak ditemukan. Menginstal...`));
      await new Promise((resolve, reject) => {
        const install = spawn('npm', ['install', fullModule], { stdio: 'inherit', shell: true });
        install.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`Gagal menginstal module '${moduleName}'`));
        });
      });
      await import(`${moduleName}?${Date.now()}`);
      console.log(chalk.green(`[✔] Module '${moduleName}' berhasil diinstal.`));
    }
  };

  // memantau perubahan berkas lokal dan memuat ulang modul esm secara dinamis
  reloadFile = (filePath) => {
    fs.watchFile(filePath, async () => {
      fs.unwatchFile(filePath);
      console.log(
        chalk.greenBright.bold('[ UPDATE ]'),
        chalk.whiteBright(moment().format('DD/MM/YY HH:mm:ss')),
        chalk.cyan.bold(`➠ ${path.basename(filePath)}`)
      );
      try {
        await import(`${pathToFileURL(filePath).href}?cachebust=${Date.now()}`);
      } catch (err) {
        console.error('Failed to reload module:', err.message);
      }
      this.reloadFile(filePath);
    });
  };

  // mengambil bacaan ayat, latin, terjemahan, tafsir, dan audio al-quran per surah dan ayat
  alquran = async (surah, ayat) => {
    try {
      const res = await fetch(`https://kalam.sindonews.com/ayat/${ayat}/${surah}`);
      if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
      const html = await res.text();
      const $$ = cheerio.load(html);

      const fullTitle = $$('h1.judul-surat').text();
      const Surah = fullTitle.split(' Ayat ke-')[0].trim();
      const arab = $$('div.wrap-ayat-tafsir > div.list-ayat > div.arabic-ayat').text().trim();
      const latin = $$('div.wrap-ayat-tafsir > div.list-ayat > div.wrap-detail-ayat > div.wrap-ayat > div.latin-ayat').text().trim();
      const terjemahan = $$('div.wrap-ayat-tafsir > div.list-ayat > div.wrap-detail-ayat > div.wrap-ayat > div.arti-ayat').text().trim();

      const tafsirRaw = $$('div.tafsir > div.desc-tafsir').html();
      let tafsir = '';
      if (tafsirRaw) {
        tafsir = tafsirRaw
          .replace(/<br\s*\/?>/g, '\n')
          .replace(/<\/?small[^>]*>/g, '')
          .replace(/\*\*\*/g, '')
          .trim()
          .replace(/\n\s*\n/g, '\n\n');
      }

      const keteranganRaw = $$('div.tafsir > div.keterangan').html();
      let keterangan = '';
      if (keteranganRaw) {
        keterangan = keteranganRaw
          .replace(/<br\s*\/?>/g, '\n')
          .replace(/<\/?strong[^>]*>/g, '')
          .trim()
          .replace(/\n\s*\n/g, '\n\n');
      }

      const sPadded = String(parseInt(surah, 10)).padStart(3, '0');
      const aPadded = String(parseInt(ayat, 10)).padStart(3, '0');
      const audio = `https://quran.kemenag.go.id/cmsq/source/s01/${sPadded}${aPadded}.mp3`;

      return {
        developer: 'SuryaDev.',
        surah: Surah,
        arab,
        latin,
        terjemahan,
        tafsir,
        audio,
        keterangan
      };
    } catch (e) {
      console.error(`[ALQURAN] Error fetching surah ${surah} ayat ${ayat}: ${e.message}`);
      throw e;
    }
  };

  // mengambil daftar audio voice line hero mobile legends berdasarkan bahasa dan nama hero
  MLSound = async (language, query) => {
    const bahasa = ['id', 'en', 'ja'];
    const lang = bahasa.includes(language) ? language : bahasa[0];
    try {
      const baseUrl = 'https://mobile-legends.fandom.com/wiki/';
      const targetUrl = lang === 'en' ? `${baseUrl}${query}/Audio` : `${baseUrl}${query}/Audio/${lang}`;
      const res = await axios.get(targetUrl);
      if (!res || res.status !== 200) throw new Error(`Failed to fetch data, status: ${res?.status}`);

      const $ = cheerio.load(res.data);
      const result = [];
      $('audio').each((_i, el) => {
        const url = $(el).attr('src');
        const text = $(el).parent().parent().text().split('.ogg')[1]?.trim();
        if (url && text) result.push({ url, text });
      });

      return { status: true, developer: 'SuryaDev', result };
    } catch (error) {
      console.error(`[MLSOUND] Error fetching sound for '${query}': ${error.message}`);
      return { status: false, developer: 'SuryaDev', message: 'Failed to fetch data' };
    }
  };

  // mengunggah berkas lokal ke layanan uguu.se
  uploadFileUgu = async (inputPath) => {
    if (!fs.existsSync(inputPath)) throw new Error(`File not found: ${inputPath}`);
    const form = new FormData();
    form.append('files[]', fs.createReadStream(inputPath));
    const { data } = await axios({
      url: 'https://uguu.se/upload.php',
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        ...form.getHeaders()
      },
      data: form
    });
    return data.files[0];
  };

  // mengunggah buffer gambar ke layanan mirror telegraph
  telegraPh = async (buffer) => {
    try {
      const { ext } = (await fromBuffer(buffer)) || { ext: 'bin' };
      const formData = new FormData();
      formData.append('images', buffer, `file.${ext}`);

      const response = await fetch('https://telegraph.zorner.men/upload', {
        method: 'POST',
        headers: { ...formData.getHeaders() },
        body: formData
      });
      if (!response.ok) throw new Error(`Upload gagal (${response.status} ${response.statusText})`);

      const json = await response.json();
      if (!json || !Array.isArray(json.links) || json.links.length < 1) {
        return { status: false, msg: 'Failed to upload!' };
      }
      return { status: true, url: json.links[0] };
    } catch (e) {
      console.error(`[TELEGRAPH] Error uploading: ${e.message}`);
      return { status: false, msg: e.message };
    }
  };

  // mengunggah gambar dari path lokal melalui server neoxr
  uploadImage = async (inputPath) => {
    if (!fs.existsSync(inputPath)) throw new Error('File not Found');
    try {
      const server = await axios.get('https://neoxr.my.id/srv').then((res) => res.data);
      if (!server?.api_path) throw new Error('Could not get upload server from neoxr.my.id');

      const form = new FormData();
      form.append('someFiles', fs.createReadStream(inputPath));
      const json = await axios.post(server.api_path, form, { headers: form.getHeaders() }).then((res) => res.data);
      if (!json?.data?.url) throw new Error('Upload response invalid or no URL found.');

      return { developer: 'SuryaDev.', status: true, url: json.data.url };
    } catch (e) {
      console.error(`[UPLOADIMAGE] Error uploading ${inputPath}: ${e.message}`);
      return { developer: 'SuryaDev.', status: false, msg: e.message };
    }
  };

  // mengunggah buffer atau url gambar ke freeimage.host
  uploadImageV2 = async (input) => {
    try {
      let imageBuffer;
      if (Buffer.isBuffer(input)) {
        imageBuffer = input;
      } else if (typeof input === 'string' && input.startsWith('http')) {
        imageBuffer = await axios.get(input, { responseType: 'arraybuffer' }).then((res) => Buffer.from(res.data));
      } else {
        return { developer: 'SuryaDev.', status: false, msg: 'Invalid input for uploadImageV2.' };
      }

      const form = new FormData();
      form.append('source', imageBuffer, 'image.jpg');
      form.append('type', 'file');
      form.append('action', 'upload');
      form.append('timestamp', String(Date.now()));
      form.append('auth_token', '3b0ead89f86c3bd199478b2e14afd7123d97507f');
      form.append('nsfw', '0');

      const { data: json } = await axios.post('https://freeimage.host/json', form, {
        headers: {
          Accept: '*/*',
          'User-Agent': 'Mozilla/5.0 (Linux; Android 6.0.1; SM-J500G) AppleWebKit/537.36',
          Origin: 'https://freeimage.host',
          Referer: 'https://freeimage.host/',
          ...form.getHeaders()
        }
      });

      if (json.status_code !== 200 || !json.image?.url) {
        return { developer: 'SuryaDev.', status: false, msg: 'Failed to Upload or invalid response!' };
      }
      return { developer: 'SuryaDev.', status: true, original: json, data: { url: json.image.url } };
    } catch (e) {
      console.error(`[UPLOADIMAGEV2] Error: ${e.message}`);
      return { developer: 'SuryaDev.', status: false, msg: e.message };
    }
  };

  // mengunggah berkas lokal sementara ke file.io berlaku 30 hari
  fileio = async (inputPath) => {
    if (!fs.existsSync(inputPath)) throw new Error(`File not found: ${inputPath}`);
    try {
      const form = new FormData();
      form.append('file', fs.createReadStream(inputPath));
      const res = await fetch('https://file.io/?expires=30d', { method: 'POST', body: form });
      const json = await res.json();
      if (!json?.link) throw new Error('Invalid response from file.io');

      return {
        developer: 'SuryaDev.',
        status: json.success || false,
        name: json.name,
        mimetype: json.mimetype,
        size: json.size,
        url: json.link
      };
    } catch (e) {
      console.error(`[FILEIO] Error uploading ${inputPath}: ${e.message}`);
      return { developer: 'SuryaDev.', status: false, msg: e.message };
    }
  };

  // mengunduh tautan media tiktok melalui endpoint savetik.co
  tiktok = async (url) => {
    const bodyForm = new FormData();
    bodyForm.append('q', url);
    bodyForm.append('lang', 'id');
    try {
      const { data } = await axios('https://savetik.co/api/ajaxSearch', {
        method: 'POST',
        data: bodyForm,
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'User-Agent': 'PostmanRuntime/7.32.2'
        }
      });
      const $ = cheerio.load(data.data);
      const result = {
        status: 200,
        developer: 'SuryaDev.',
        result: {
          caption: $('div.video-data > div > .tik-left > div > .content > div > h3').text(),
          thumbnail: $('.image-tik.open-popup img').attr('src'),
          low: $('div.video-data > div > .tik-right > div > p:nth-child(1) > a').attr('href'),
          medium: $('div.video-data > div > .tik-right > div > p:nth-child(2) > a').attr('href'),
          hd: $('div.video-data > div > .tik-right > div > p:nth-child(3) > a').attr('href'),
          audio: $('div.video-data > div > .tik-right > div > p:nth-child(4) > a').attr('href')
        }
      };
      if (!result.result.low && !result.result.medium && !result.result.hd && !result.result.audio) {
        throw new Error('No download links found for the given TikTok URL.');
      }
      return result;
    } catch (e) {
      console.error(`[TIKTOK] Error downloading ${url}: ${e.message}`);
      return { status: 400, developer: 'SuryaDev.', message: e.message };
    }
  };

  // mengunggah buffer berkas permanen ke catbox.moe
  catbox = async (buffer) => {
    try {
      const ext = await this.getExt(buffer);
      const bodyForm = new FormData();
      bodyForm.append('fileToUpload', buffer, `file.${ext}`);
      bodyForm.append('reqtype', 'fileupload');

      const res = await fetch('https://catbox.moe/user/api.php', { method: 'POST', body: bodyForm });
      if (!res.ok) throw new Error(`Upload to Catbox failed: ${res.status} ${res.statusText}`);
      const url = await res.text();
      if (!url.startsWith('https://')) throw new Error(`Catbox returned invalid URL: ${url}`);

      return { status: true, url };
    } catch (error) {
      console.error(`[CATBOX] Error uploading: ${error.message}`);
      return { status: false, message: error.message };
    }
  };

  // mengunggah buffer berkas sementara ke tmpfiles.org
  tmpfiles2 = async (buffer) => {
    const { ext, mime } = (await fromBuffer(buffer)) || { ext: 'bin', mime: 'application/octet-stream' };
    const form = new FormData();
    form.append('file', buffer, { filename: `tmp.${ext}`, contentType: mime });
    try {
      const { data } = await axios.post('https://tmpfiles.org/api/v1/upload', form, { headers: form.getHeaders() });
      const match = /https?:\/\/tmpfiles.org\/(.*)/.exec(data?.data?.url || '');
      if (!match?.[1]) throw new Error('Invalid response from tmpfiles.org');
      return `https://tmpfiles.org/dl/${match[1]}`;
    } catch (error) {
      console.error(`[TMPFILES] Error uploading: ${error.message}`);
      return false;
    }
  };

  // mengunggah buffer berkas sementara ke litterbox.catbox.moe dengan batas waktu kedaluwarsa
  tmpfiles = async (buffer, mimeType = null, expire = '1h') => {
    try {
      let ext = 'jpg';
      let finalMime = mimeType;

      if (!finalMime) {
        const fileType = await fromBuffer(buffer);
        if (fileType) {
          finalMime = fileType.mime;
          ext = fileType.ext;
        }
      } else {
        ext = finalMime.split('/')[1] || 'jpg';
      }

      const form = new FormData();
      form.append('reqtype', 'fileupload');
      form.append('time', expire);
      form.append('fileToUpload', buffer, { filename: `upload.${ext}`, contentType: finalMime });

      const { data } = await axios.post('https://litterbox.catbox.moe/resources/internals/api.php', form, {
        headers: { ...form.getHeaders(), 'User-Agent': 'Mozilla/5.0' },
        maxBodyLength: Infinity,
        maxContentLength: Infinity
      });

      if (data && typeof data === 'string' && data.startsWith('http')) {
        return data;
      }
      return false;
    } catch (error) {
      console.error('[LITTERBOX ERROR]', error.message);
      return false;
    }
  };

  // mengunggah buffer berkas ke qu.ax dengan percobaan ulang otomatis
  quax = async (buffer) => {
    try {
      const ext = await this.getExt(buffer);
      const form = new FormData();
      form.append('files[]', Buffer.from(buffer), `${Date.now()}.${ext}`);
      form.append('expiry', '-1');

      const response = await retry(
        async () => {
          const json = await axios
            .post('https://qu.ax/upload.php', form, {
              headers: {
                Origin: 'https://qu.ax',
                Referer: 'https://qu.ax/',
                ...form.getHeaders(),
                'User-Agent': 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36'
              }
            })
            .then((res) => res.data);
          if (!json.success) throw new Error('Failed to upload!');
          return json;
        },
        { retries: 5, factor: 2, minTimeout: 1000, maxTimeout: 5000 }
      );

      if (!response.success) return { status: false, message: 'Upload failed!' };
      return { status: true, data: response.files[0] };
    } catch (e) {
      console.error(`[QUAX] Error uploading: ${e.message}`);
      return { status: false, message: e.message };
    }
  };
}

export default new Function();