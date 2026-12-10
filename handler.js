// handler terpadu xu bot versi web multi-sesi terhubung penuh dengan global_messages dan mapping dinamis
import path from 'node:path';
import { CONFIG } from './core/config.js';
import { GLOBAL_MESSAGES, formatMsg } from './core/messages.js';
import lid from './system/lid.js';
import socket from './system/socket.js';
import multidb from './system/multidb.js';
import func from './system/functions.js';
import utils from './system/utils.js';
import mapping, { getEffectiveSessionConfig, reportRuntimeError } from './system/mapping.js';
import { initVerification, processVerification } from './system/verification.js';
import spamDetector from './lib/spamdetector.js';

const DEVELOPER_JID = CONFIG.owner || '6285702691440@s.whatsapp.net';
const COOLDOWN_WRONG_PREFIX_MS = 5 * 60 * 1000;
const NEW_MEMBER_WINDOW_MS = 30 * 60 * 1000;
const BANNED_NOTICE_TTL_MS = 5 * 60 * 1000;

const commandCooldowns = new Map();
const wrongPrefixCooldowns = new Map();
const newMemberUsage = new Map();
const notifiedBannedUsers = new Map();

const EXCEPT_PLUGINS = new Set([
  'register.js', 'unregister.js', 'owner.js', 'rules.js', 'donate.js',
  'premium.js', 'sewabot.js', 'cekpanel.js', 'buypanel.js', 'renewalpanel.js', 'buyscript.js',
  'suit.js', 'tictactoe.js', 'werewolf.js',
  'topup.js', 'listharga.js', 'saldo.js', 'payment.js',
  'sticker.js', 'menu.js', 'menfes.js', 'script.js',
  'jadibot.js', 'listbot.js', 'stopbot.js', 'delsesibot.js'
]);

const EXCEPT_EVENTS = new Set([
  '_antihidetag.js', '_antitoxic.js', '_antilink.js', '_antivirtex.js',
  '_antiedited.js', '_response.js', '_antilinkch.js'
]);

const EXCEPT_COMMAND_REGEX = /^(sewa|sewabot|prem|buyprem|premium|vote|ww|werewolf|batu|gunting|kertas)$/i;

global.registered = global.registered || {};

// memuat modul opsional non-wajib secara aman agar tidak menyebabkan error bila file tidak tersedia
const optionalModulesCache = {};
async function loadOptionalModule(relPath) {
  if (relPath in optionalModulesCache) return optionalModulesCache[relPath];
  try {
    const mod = await import(relPath);
    optionalModulesCache[relPath] = mod?.default ?? mod;
  } catch {
    optionalModulesCache[relPath] = null;
  }
  return optionalModulesCache[relPath];
}

// membersihkan cache map sementara secara berkala untuk mencegah memory leak jangka panjang
setInterval(() => {
  const nowMs = Date.now();
  for (const [k, exp] of commandCooldowns.entries()) {
    if (exp <= nowMs) commandCooldowns.delete(k);
  }
  for (const [k, exp] of wrongPrefixCooldowns.entries()) {
    if (exp <= nowMs) wrongPrefixCooldowns.delete(k);
  }
  for (const [k, exp] of notifiedBannedUsers.entries()) {
    if (exp <= nowMs) notifiedBannedUsers.delete(k);
  }
  for (const [k, entry] of newMemberUsage.entries()) {
    if (nowMs - entry.updatedAt > NEW_MEMBER_WINDOW_MS) newMemberUsage.delete(k);
  }
}, 120000).unref();

// memeriksa apakah perintah masuk daftar blokir global
function checkBlocked(command) {
  const list = Array.isArray(global.db?.blockcmd) ? global.db.blockcmd : [];
  const blocked = list.find((v) => v && v.command === command && v.blocked);
  return blocked ? { status: true, system: Boolean(blocked.system) } : { status: false, system: false };
}

// menyusun kamus pesan aktif dengan prioritas customMessages dashboard, config sesi, dan global_messages
function resolveEffectiveMessages(botDatabase, effectiveCfg) {
  const custom = botDatabase?.settings?.customMessages || {};
  const cfgMess = effectiveCfg?.mess || {};

  return {
    wait: custom.wait || cfgMess.wait,
    limit: custom.limit || cfgMess.limit,
    premium: custom.premium || cfgMess.premium,
    owner: custom.owner || cfgMess.owner,
    devs: cfgMess.devs,
    group: custom.group || cfgMess.group,
    private: custom.private || cfgMess.private,
    admin: custom.admin || cfgMess.admin,
    botAdmin: custom.botAdmin || cfgMess.botAdmin,
    cooldown: cfgMess.cooldown,
    antispam: cfgMess.antispam,
    antispam2: cfgMess.antispam2,
    banned2: cfgMess.banned2,
    restrict: cfgMess.restrict,
    notverified: cfgMess.notverified,
    block: {
      system: cfgMess.block?.system,
      owner: cfgMess.block?.owner,
    }
  };
}

// meneruskan status whatsapp milik kontak yang terdaftar di global.db.stories ke developer
async function forwardTrackedStoryToDeveloper(client, m) {
  const devSock = socket.get(DEVELOPER_JID) || client;
  if (!devSock || typeof devSock.sendMessage !== 'function') return;

  const senderJid = lid.getSenderJid(client, m.key) || m.key?.participant || m.key?.remoteJid || m.sender || '';
  const senderNumber = String(senderJid).split('@')[0];
  const captionText = String(m.budy || '').trim();
  const infoMsg = formatMsg(GLOBAL_MESSAGES.handler.storyAutoDownload, {
    sender: senderNumber,
    caption: captionText || '-'
  });

  try {
    if (/image/.test(m.mtype) && typeof m.download === 'function') {
      const buffer = await m.download();
      await devSock.sendMessage(DEVELOPER_JID, { image: buffer, caption: infoMsg, mentions: [senderJid] }, { quoted: m });
    } else if (/video/.test(m.mtype) && typeof m.download === 'function') {
      const buffer = await m.download();
      await devSock.sendMessage(DEVELOPER_JID, { video: buffer, caption: infoMsg, mentions: [senderJid] }, { quoted: m });
    } else if (/audio/.test(m.mtype) && typeof m.download === 'function') {
      const buffer = await m.download();
      const sw = await devSock.sendMessage(DEVELOPER_JID, { text: infoMsg, mentions: [senderJid] });
      await devSock.sendMessage(DEVELOPER_JID, { audio: buffer, mimetype: 'audio/mp4', ptt: true }, { quoted: sw });
    } else {
      await devSock.sendMessage(DEVELOPER_JID, { text: infoMsg, mentions: [senderJid] }, { quoted: m });
    }
  } catch (storyErr) {
    console.error('[STORY FORWARD ERROR]', storyErr?.message || storyErr);
  }
}

// mengeksekusi alur moderasi, proteksi, verifikasi, event, dan perintah xu bot dengan pelacakan error ke website
const handler = async (client, ctx = {}) => {
  const {
    store,
    m,
    cfg: rawCfg = {},
    plugins = {},
    commands = [],
    events = {},
    database = multidb,
    botDatabase = null,
    googleUserId = '',
    executeDynamicPluginsFn = null,
    coreModules = {},
    io = null,
    emitLog = null,
    onRuntimeError = null
  } = ctx;

  // meneruskan error runtime ke inspector website baik lewat callback maupun mapping global
  const forwardRuntimeError = (sourceLabel, errObj) => {
    if (typeof onRuntimeError === 'function') {
      onRuntimeError(sourceLabel, errObj);
    } else {
      reportRuntimeError(sourceLabel, errObj);
    }
  };

  if (!m) return { handled: false };

  const ownerUserId = String(googleUserId || client?._xuOwnerId || '').trim();
  const effectiveCfg = {
    ...getEffectiveSessionConfig(ownerUserId),
    ...(rawCfg || {})
  };

  const {
    setting = {},
    chat = '',
    sender = '',
    budy = '',
    prefix = '.',
    command = '',
    allcommand = '',
    text = '',
    mtype = '',
    reply,
    expiration,
    fromMe = false,
    isDevs = false,
    isOwner = false,
    isVIP = false,
    isPrefix = false,
    isBot = false,
    isPc = false,
    isGc = false,
    isAdmin = false,
    isBotAdmin = false
  } = m;

  if (/status@broadcast/.test(chat) && Array.isArray(global.db?.stories) && global.db.stories.includes(sender)) {
    await forwardTrackedStoryToDeveloper(client, m);
    return { handled: true };
  }

  try {
    global.db = global.db || {};
    global.db.users = global.db.users || {};
    global.db.groups = global.db.groups || {};
    global.db.chats = global.db.chats || {};
    global.db.setting = global.db.setting || {};
    global.db.pcstatus = global.db.pcstatus || {};
    global.db.blockcmd = Array.isArray(global.db.blockcmd) ? global.db.blockcmd : [];
    global.db.error = Array.isArray(global.db.error) ? global.db.error : [];
    global.db.stories = Array.isArray(global.db.stories) ? global.db.stories : [];
    global.db.verification = global.db.verification || {};
    global.registered = global.registered || {};
    global.abcdata = global.abcdata || {};

    const users = global.db.users[sender];
    const groups = isGc ? global.db.groups[chat] : null;
    if (!users || (isGc && !groups)) return { handled: false };

    const scopedStatus = ownerUserId && users.status_per_bot?.[ownerUserId]
      ? users.status_per_bot[ownerUserId]
      : null;

    const effectiveBanned = scopedStatus ? Boolean(scopedStatus.banned) : Boolean(users.banned);
    const effectivePrem = Boolean(m.isPrem || (scopedStatus ? scopedStatus.premium : users.premium));
    const effectiveLimit = scopedStatus ? Number(scopedStatus.limit ?? 15) : Number(users.limit ?? 15);

    const sessionSettings = botDatabase?.settings || {};
    const mergedSetting = {
      ...setting,
      maintenance: sessionSettings.maintenance ?? setting.maintenance ?? false,
      antispam: sessionSettings.antispam ?? setting.antispam ?? true,
      autoblockcmd: sessionSettings.autoblockcmd ?? setting.autoblockcmd ?? false,
      groupmode: sessionSettings.groupmode ?? setting.groupmode ?? false,
      verify: sessionSettings.verify ?? setting.verify ?? false,
      multiprefix: sessionSettings.multiprefix ?? setting.multiprefix ?? true,
      button: sessionSettings.button ?? setting.button ?? true,
      self: sessionSettings.publicMode === false ? true : Boolean(setting.self)
    };

    const isGroupBannedInSession =
      isGc &&
      Array.isArray(sessionSettings.bannedGroups) &&
      sessionSettings.bannedGroups.includes(chat);

    if (isGroupBannedInSession || groups?.banned) return { handled: false };

    /*const [consoleMod, ytMod] = await Promise.all([
      loadOptionalModule('./system/console.js'),
      loadOptionalModule('./lib/savetube.js')
    ]);

    if (typeof consoleMod === 'function') {
      try {
        consoleMod(client, m, groups);
      } catch (consoleErr) {
        console.error('[CONSOLE ERROR]', consoleErr?.stack || consoleErr);
        forwardRuntimeError('system/console.js', consoleErr);
      }
    }*/

    const { date, time } = func.getCurrentTimeInZone('Asia/Jakarta');
    const senderNum = String(sender).split('@')[0];
    const senderName = users.name || senderNum;
    const packname = String(sessionSettings.packname || mergedSetting.packname || CONFIG.platformName)
      .replaceAll('+date', date)
      .replaceAll('+time', time)
      .replaceAll('+name', senderName);
    const author = String(sessionSettings.author || mergedSetting.author || CONFIG.ownername || 'Xu Core')
      .replaceAll('+date', date)
      .replaceAll('+time', time)
      .replaceAll('+name', senderName);

    const mess = resolveEffectiveMessages(botDatabase, effectiveCfg);

    if (mergedSetting.maintenance && !isDevs && !fromMe) return { handled: false };

    if (global.registered[sender] || global.db.verification[sender]) {
      try {
        await processVerification(client, m);
      } catch (verifErr) {
        forwardRuntimeError('system/verification.js', verifErr);
      }
      return { handled: true };
    }

    if ((mergedSetting.groupmode || sessionSettings.allowedPc === false) && isPc && !isOwner && !isDevs && !fromMe) {
      return { handled: false };
    }

    const isABC = Boolean(global.abcdata[chat] && /^[a-d]$/i.test(String(command || '').replace(prefix, '')));
    const userScopeKey = `${ownerUserId || 'global'}:${sender}`;

    const setScopedBan = (isBanState, expireValue = 0) => {
      if (scopedStatus) {
        scopedStatus.banned = Boolean(isBanState);
        scopedStatus.updatedAt = Date.now();
      } else {
        users.banned = Boolean(isBanState);
      }
      if (expireValue) {
        users.expired = users.expired || {};
        users.expired.banned = expireValue;
      }
      if (database && typeof database.save === 'function') database.save();
    };

    // deteksi anti-spam terisolasi per sesi bot dan per pengirim
    const spamCfg = sessionSettings.prefixConfig || {};
    if (
      !isABC &&
      mergedSetting.antispam &&
      (isPc || (isGc && groups?.antispam && isBotAdmin && !isAdmin)) &&
      !/protocolMessage|reactionMessage|pollUpdateMessage/.test(mtype) &&
      !effectivePrem &&
      !isOwner &&
      !isDevs &&
      !isBot &&
      !fromMe &&
      !effectiveBanned
    ) {
      const maxWarnings = Number(effectiveCfg.spam?.warning || 3);
      const cooldownSec = Number(spamCfg.spamCooldownSeconds || effectiveCfg.spam?.cooldown || 10);
      const spamRes = spamDetector.detectSpam(userScopeKey, {
        limit: Number(spamCfg.spamLimit || effectiveCfg.spam?.limit || 5),
        cooldown: cooldownSec,
        maxWarnings
      });

      if (spamRes?.status === 'warning') {
        const warnText = mess.antispam
          .replace('@sender', `@${senderNum}`)
          .replace('@warning', String(spamRes.warning || 1))
          .replace('@cooldown', String(cooldownSec))
          .replace('@maxwarning', String(maxWarnings));
        if (typeof reply === 'function') await reply(warnText).catch(() => {});
        return { handled: true };
      }

      if (spamRes?.status === 'blocked') {
        const blockText = mess.antispam2.replace('@sender', `@${senderNum}`);
        if (typeof reply === 'function') await reply(blockText).catch(() => {});
        const spamAction = String(effectiveCfg.spam?.action || 'block').toLowerCase();
        if (/kick|both/.test(spamAction) && isGc && isBotAdmin) {
          await client.groupParticipantsUpdate(chat, [sender], 'remove').catch(() => {});
        }
        if (/block|both/.test(spamAction)) {
          setScopedBan(true, 'PERMANENT');
          await client.updateBlockStatus(sender, 'block').catch(() => {});
        }
        return { handled: true };
      }
    }

    // hapus pesan otomatis jika pengirim berada pada daftar blacklist grup
    if (
      isGc &&
      Array.isArray(groups?.blacklist) &&
      groups.blacklist.includes(sender) &&
      isBotAdmin &&
      !isAdmin &&
      !effectivePrem &&
      !isOwner &&
      !isDevs
    ) {
      await client.sendMessage(chat, {
        delete: { remoteJid: chat, fromMe: false, id: m.key.id, participant: sender }
      }).catch(() => {});
      return { handled: true };
    }

    // proteksi deteksi bot lain di grup ketika antibot aktif
    if (isBot) {
      const excludedBotIds = /^(MECHA|LULLI|SADAP|XUCORE)/.test(String(m.key?.id || '')) || utils.isAnyBot(sender);
      if (isGc && groups?.antibot && isBotAdmin && !excludedBotIds && !isOwner && !effectivePrem && !isAdmin && !fromMe) {
        if (typeof reply === 'function') {
          await reply(GLOBAL_MESSAGES.handler.botDetectedKick).catch(() => {});
        }
        await client.groupParticipantsUpdate(chat, [sender], 'remove').catch(() => {});
      }
      return { handled: true };
    }

    const activeCommands = Array.isArray(commands) ? commands : [];

    // peringatan salah prefix ketika mode multiprefix nonaktif
    if (budy && allcommand && activeCommands.includes(allcommand) && !isBot && !fromMe) {
      const rawFirstChar = m.arg?.[0]?.charAt(0) || '';
      const prefixPattern = effectiveCfg.prefixes || /^[.!#/]/;
      const matchedOtherPrefix = rawFirstChar && rawFirstChar.match(prefixPattern);

      if (!mergedSetting.self && matchedOtherPrefix && rawFirstChar !== prefix && !mergedSetting.multiprefix) {
        const nowMs = Date.now();
        const cdUntil = wrongPrefixCooldowns.get(userScopeKey) || 0;
        if (nowMs < cdUntil) return { handled: true };

        wrongPrefixCooldowns.set(userScopeKey, nowMs + COOLDOWN_WRONG_PREFIX_MS);
        const suggestedCmd = `${prefix}${allcommand} ${text || ''}`.trim();
        const hintMsg = formatMsg(GLOBAL_MESSAGES.handler.wrongPrefixHint, {
          prefix,
          suggestedCmd
        });

        if (mergedSetting.button && typeof client.sendbut === 'function') {
          await client.sendbut(
            chat,
            hintMsg,
            GLOBAL_MESSAGES.handler.wrongPrefixButtonFooter,
            [[GLOBAL_MESSAGES.handler.wrongPrefixButtonLabel, suggestedCmd]],
            m
          ).catch(() => {});
        } else if (typeof reply === 'function') {
          await reply(hintMsg).catch(() => {});
        }
        return { handled: true };
      }
    }

    // validasi anti-spam member baru, cooldown perintah per user, dan blockcmd
    if (command && activeCommands.includes(command)) {
      if (isGc && isBotAdmin && !isAdmin && !isOwner && !isDevs && !effectivePrem && users.joinTime) {
        const elapsedJoin = Date.now() - Number(users.joinTime || 0);
        if (elapsedJoin < NEW_MEMBER_WINDOW_MS) {
          const usageKey = `${userScopeKey}:${command}`;
          const prevEntry = newMemberUsage.get(usageKey) || { count: 0, updatedAt: Date.now() };
          if (prevEntry.count >= 5) {
            const kickText = formatMsg(GLOBAL_MESSAGES.handler.newMemberSpamKick, {
              sender: senderNum,
              fullCommand: `${prefix}${command}`
            });
            await client.sendMessage(
              chat,
              { text: kickText, mentions: [sender] },
              { quoted: m, ephemeralExpiration: expiration }
            ).catch(() => {});
            await client.groupParticipantsUpdate(chat, [sender], 'remove').catch(() => {});
            newMemberUsage.delete(usageKey);
            return { handled: true };
          }
          newMemberUsage.set(usageKey, { count: prevEntry.count + 1, updatedAt: Date.now() });
        } else {
          delete users.joinTime;
        }
      }

      if (!EXCEPT_COMMAND_REGEX.test(command) && !/pollUpdateMessage|pollCreationMessage/.test(mtype) && !isDevs && !isOwner && !effectivePrem && !isBot) {
        const cmdCdKey = `${userScopeKey}:${command}`;
        const cdMs = Math.max(0, Number(spamCfg.cooldownSeconds ?? 3) * 1000);
        if (cdMs > 0) {
          const existingCd = commandCooldowns.get(cmdCdKey) || 0;
          if (existingCd > Date.now()) {
            const remSec = Math.ceil((existingCd - Date.now()) / 1000);
            if (typeof reply === 'function') {
              await reply(mess.cooldown.replace('@detik', String(remSec))).catch(() => {});
            }
            return { handled: true };
          }
          commandCooldowns.set(cmdCdKey, Date.now() + cdMs);
        }
      }

      const blockedInfo = checkBlocked(command);
      if ((isPc || (isGc && !groups?.mute)) && blockedInfo.status && !mergedSetting.self && !/^(blockcmd|unblockcmd)/.test(command)) {
        if (typeof reply === 'function') {
          await reply(mess.block[blockedInfo.system ? 'system' : 'owner']).catch(() => {});
        }
        return { handled: true };
      }

      if (isGc && Array.isArray(groups?.blockcmd) && groups.blockcmd.includes(command)) {
        return { handled: true };
      }
    }

    // mengirim laporan error perintah ke whatsapp developer melalui soket aktif
    const sendDeveloperErrorReport = async (errObj) => {
      const targetSock = socket.get(DEVELOPER_JID) || client;
      if (!targetSock || typeof targetSock.sendMessage !== 'function') return null;
      const errDetail = func.jsonFormat(errObj);
      const errorText = formatMsg(GLOBAL_MESSAGES.handler.systemErrorReport, {
        fullCommand: `${prefix}${command}`,
        sender: senderNum,
        chatLabel: isGc ? (groups?.name || chat) : GLOBAL_MESSAGES.handler.privateChatLabel,
        errorDetail: String(errDetail).slice(0, 1500)
      });
      return targetSock.sendMessage(DEVELOPER_JID, { text: errorText, mentions: [sender] }).catch(() => null);
    };

    const destructuring = {
      func,
      cfg: effectiveCfg,
      socket,
      utils,
      mapping,
      plugins,
      commands: activeCommands,
      events,
      database,
      store,
      users,
      groups,
      setting: mergedSetting,
      date,
      time,
      packname,
      author,
      isBot,
      isBanned: effectiveBanned,
      quoted: m.quoted || m,
      froms: utils.resolveQuoted(m.quoted?.sender) || utils.normalizeJid(text) || '',
      errorMessage: sendDeveloperErrorReport,
      // YT: ytMod,
      lid
    };

    // menjalankan plugin berbasis event berprioritas
    for (const [name, eventPlugin] of Object.entries(events || {})) {
      if (!eventPlugin || typeof eventPlugin.main !== 'function') continue;
      const basename = path.basename(name);

      if (isPc && Array.isArray(effectiveCfg.blocks) && effectiveCfg.blocks.some((no) => sender.startsWith(no))) {
        await client.updateBlockStatus(sender, 'block').catch(() => {});
        return { handled: true };
      }

      if (
        !EXCEPT_EVENTS.has(basename) &&
        ((effectiveBanned && !effectivePrem && !isOwner && !isDevs) ||
          (groups?.mute && !effectivePrem && !isAdmin && !isOwner && !isDevs))
      ) {
        continue;
      }

      if (eventPlugin.devs && !isDevs) continue;
      if (eventPlugin.owner && !isOwner) continue;
      if (eventPlugin.group && !isGc) continue;
      if (eventPlugin.limit && effectiveLimit < 1 && !effectivePrem && !isVIP) continue;
      if (eventPlugin.botAdmin && !isBotAdmin) continue;
      if (eventPlugin.admin && !isAdmin) continue;
      if (eventPlugin.private && isGc) continue;

      const eventResult = await eventPlugin.main(m, client, destructuring).catch((err) => {
        forwardRuntimeError(`event:${name}`, err);
        if (func.checkError(err)) return false;
        console.error(`[EVENT ERROR] ${name}:`, err?.stack || err);
        return false;
      });

      if (eventResult === 'BLOCK') {
        return { handled: true };
      }
    }

    // memprioritaskan eksekusi plugin dinamis web xu-core beserta proteksi verifikasi dan banned
    if (typeof executeDynamicPluginsFn === 'function') {
      if (effectiveBanned && !isOwner && command && !/^(me|owner|rules|qris|payment)$/i.test(command)) {
        const noticeKey = `${userScopeKey}:${chat}`;
        const prevNotice = notifiedBannedUsers.get(noticeKey) || 0;
        if (Date.now() > prevNotice && (isPc || (isGc && !groups?.mute))) {
          notifiedBannedUsers.set(noticeKey, Date.now() + BANNED_NOTICE_TTL_MS);
          const expRaw = users.expired?.banned;
          const expLabel = expRaw === 'PERMANENT'
            ? 'PERMANENT'
            : (expRaw ? func.toTime(expRaw - Date.now()) : GLOBAL_MESSAGES.handler.bannedTemporaryLabel);
          if (typeof reply === 'function') await reply(mess.banned2.replace('@expire', expLabel)).catch(() => {});
        }
        return { handled: true };
      }

      if (
        mergedSetting.verify &&
        command &&
        activeCommands.includes(command) &&
        !users.register &&
        !EXCEPT_COMMAND_REGEX.test(command) &&
        !effectivePrem &&
        !isOwner &&
        !isVIP
      ) {
        await initVerification(client, sender, chat, { isWelcome: false, quoted: m });
        return { handled: true };
      }

      if (isGc && groups?.mute && command && !isAdmin && !effectivePrem && !isOwner && !/^(vote)$/i.test(command)) {
        return { handled: true };
      }

      await executeDynamicPluginsFn({
        googleUserId: ownerUserId,
        m,
        client,
        botDatabase,
        coreModules,
        io,
        emitLog
      });
    }

    // menjalankan plugin gaya objek langsung bila disediakan melalui ctx.plugins
    let legacyExecuted = false;
    if (command && Object.keys(plugins || {}).length > 0) {
      for (const [name, plugin] of Object.entries(plugins)) {
        if (!plugin || !plugin.cmd || typeof plugin.run !== 'function') continue;

        const basename = path.basename(name);
        const usage = Array.isArray(plugin.cmd) ? plugin.cmd.includes(command) : plugin.cmd === command;
        const hidden = Array.isArray(plugin.alias) ? plugin.alias.includes(command) : plugin.alias === command;
        if (!usage && !hidden) continue;

        if (chat.endsWith('broadcast') || /pollUpdate/.test(mtype)) continue;
        if (mergedSetting.self && !isOwner && !fromMe) return { handled: true };
        if (isGc && groups?.mute && !isAdmin && !effectivePrem && !isOwner && !/^(vote)$/i.test(command)) return { handled: true };

        if (mergedSetting.verify && !users.register && !EXCEPT_PLUGINS.has(basename) && !effectivePrem && !isOwner && !isVIP) {
          await initVerification(client, sender, chat, { isWelcome: false, quoted: m });
          continue;
        }

        if (
          plugin.restrict &&
          text &&
          Array.isArray(mergedSetting.toxic) &&
          mergedSetting.toxic.length > 0 &&
          new RegExp(`\\b(${mergedSetting.toxic.map((w) => func.escapeRegExp(w)).join('|')})\\b`, 'i').test(text.toLowerCase()) &&
          !isOwner &&
          !effectivePrem
        ) {
          const menit = Math.round((Number(mergedSetting.timer || 1800000) / 1000) / 60);
          if (typeof reply === 'function') await reply(mess.restrict.replace('@menit', String(menit))).catch(() => {});
          setScopedBan(true, Date.now() + Number(mergedSetting.timer || 1800000));
          continue;
        }

        if (plugin.devs && !isDevs) { if (typeof reply === 'function') await reply(mess.devs); continue; }
        if (plugin.owner && !isOwner) { if (typeof reply === 'function') await reply(mess.owner); continue; }
        if (plugin.premium && !isOwner && !effectivePrem && !isVIP) { if (typeof reply === 'function') await reply(mess.premium); continue; }
        if (plugin.register && !users.register) { if (typeof reply === 'function') await reply(mess.notverified.replace('@command', `${prefix}register`)); continue; }

        if (plugin.limit && !effectivePrem && !isVIP) {
          const limitAmount = typeof plugin.limit === 'number' ? plugin.limit : 1;
          if (effectiveLimit < limitAmount) {
            if (typeof reply === 'function') await reply(mess.limit).catch(() => {});
            return { handled: true };
          }
          users.limitUsed = Number(users.limitUsed || 0) + limitAmount;
          if (scopedStatus) {
            scopedStatus.limit = Math.max(0, effectiveLimit - limitAmount);
            scopedStatus.updatedAt = Date.now();
          } else {
            users.limit = Math.max(0, effectiveLimit - limitAmount);
          }
          if (database && typeof database.save === 'function') database.save();
        }

        if (plugin.group && !isGc) { if (typeof reply === 'function') await reply(mess.group); continue; }
        if (plugin.botAdmin && !isBotAdmin) { if (typeof reply === 'function') await reply(mess.botAdmin); continue; }
        if (plugin.admin && !isAdmin && !isOwner) { if (typeof reply === 'function') await reply(mess.admin); continue; }
        if (plugin.private && isGc) { if (typeof reply === 'function') await reply(mess.private); continue; }

        func.addcommand(command);
        legacyExecuted = true;

        await plugin.run(m, client, destructuring).catch(async (err) => {
          forwardRuntimeError(`handler:${name}`, err);
          if (func.checkError(err)) return;
          console.error(`[PLUGIN ERROR] ${name}:`, err?.stack || err);

          if (mergedSetting.autoblockcmd) {
            let blockEntry = global.db.blockcmd.find((v) => v.command === command);
            if (!blockEntry) {
              global.db.blockcmd.push({ command, amount: 1, system: true, blocked: false });
            } else {
              blockEntry.amount += 1;
              if (blockEntry.amount >= 5 && !blockEntry.blocked) {
                blockEntry.blocked = true;
                blockEntry.system = true;
                if (typeof reply === 'function') {
                  const warnMsg = formatMsg(GLOBAL_MESSAGES.handler.autoBlockCmdWarning, {
                    command,
                    amount: blockEntry.amount
                  });
                  await reply(warnMsg).catch(() => {});
                }
              }
            }
          }

          if (!DEVELOPER_JID.includes(chat)) {
            await client.sendMessage(
              chat,
              { text: GLOBAL_MESSAGES.handler.pluginErrorUserNotice },
              { quoted: m, ephemeralExpiration: expiration }
            ).catch(() => {});
          }
          await sendDeveloperErrorReport(err);
        });
      }
    }

    // menampilkan saran typo perintah bila memakai prefix tetapi perintah tidak ditemukan
    if (
      !legacyExecuted &&
      isPrefix &&
      command &&
      activeCommands.length > 0 &&
      !activeCommands.includes(command) &&
      !/pollUpdateMessage|pollCreationMessage/.test(mtype) &&
      !/(batu|gunting|kertas)/i.test(command) &&
      !mergedSetting.self &&
      (isPc || (isGc && !groups?.mute)) &&
      !effectiveBanned
    ) {
      const matches = func.matcher(command, activeCommands).filter((v) => v.accuracy >= 70).slice(0, 5);
      if (matches.length > 0) {
        const formattedItems = matches
          .map((v) =>
            formatMsg(GLOBAL_MESSAGES.handler.commandSuggestionItem, {
              prefix,
              command: v.string,
              accuracy: v.accuracy
            })
          )
          .join('\n');
        const suggestText = formatMsg(GLOBAL_MESSAGES.handler.commandSuggestionHeader, {
          suggestions: formattedItems
        });
        await client.sendMessage(
          chat,
          { text: suggestText },
          { quoted: m, ephemeralExpiration: expiration }
        ).catch(() => {});
        return { handled: true };
      }
    }

    return { handled: legacyExecuted };
  } catch (err) {
    console.error('[HANDLER ERROR]', err?.stack || err?.message || err);
    forwardRuntimeError('handler.js', err);
    return { handled: false };
  }
};

export default handler;