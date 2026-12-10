// pengelola pesan welcome, goodbye, filter antiluar, dan blacklist peserta grup lintas sesi xu bot
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import func from './functions.js';
import utils from './utils.js';
import mapping from './mapping.js';
import store from './store.js';
import lid from './lid.js';
import models from './models.js';
import { renderGroupBanner } from '../lib/canvas.js';
import mapping, { reportRuntimeError } from './mapping.js';

global.registered = global.registered || {};

export default class Groups {
  constructor() {
    this.expiration = 86400;
    this.timeout = 1000 * 60 * 5;
    this.fchannel = null;
    this.cover = 'https://files.catbox.moe/39hmb8.jpg';
    this.sentMessages = new Set();
  }

  // menormalkan jid peserta grup agar wajib menggunakan format pn jika pemetaan lid tersedia
  resolveParticipantPn(rawJid) {
    if (!rawJid || typeof rawJid !== 'string') return '';
    const normalized = jidNormalizedUser(rawJid);
    if (lid.isLidUser(normalized)) {
      const mappedPn = lid.get(normalized);
      return mappedPn ? jidNormalizedUser(mappedPn) : normalized;
    }
    return normalized;
  }

  // menghapus data anggota ganda pada daftar member grup di database
  removeDuplicate(members, groupId) {
    if (!Array.isArray(members)) return;
    const uniqueMembers = [];
    const seenJids = new Set();
    for (const member of members) {
      if (member?.jid && !seenJids.has(member.jid)) {
        seenJids.add(member.jid);
        uniqueMembers.push(member);
      }
    }
    if (global.db?.groups?.[groupId]) {
      global.db.groups[groupId].member = uniqueMembers;
    }
  }

  // menangani anggota baru masuk grup dengan pelaporan error runtime ke inspector website
  groupAdd = async (client, extra = {}) => {
    try {
      const botId = jidNormalizedUser(client?.user?.jid || client?.user?.id || '');
      const setting = botId ? (global.db?.setting?.[botId] || {}) : {};
      if (setting.maintenance) return;

      const { from, subject = 'Group', desc = '', jid: rawJid, metadata } = extra;
      const jid = this.resolveParticipantPn(rawJid);
      if (!jid || !from) return;
      if (typeof global.db?.groups?.[from] === 'undefined' || utils.isAnyBot(jid)) return;

      const groups = global.db.groups[from];
      if (groups?.banned || (Array.isArray(setting.bannedGroups) && setting.bannedGroups.includes(from))) {
        return;
      }

      if (!Array.isArray(groups.member)) groups.member = [];
      if (!groups.member.some((v) => v?.jid === jid)) {
        groups.member.push({ jid, lastseen: Date.now(), toxic: 0, warn: 0 });
      }

      const uniqueId = `welcome-${from}-${jid}`;
      if (this.sentMessages.has(uniqueId)) return;
      this.sentMessages.add(uniqueId);
      setTimeout(() => this.sentMessages.delete(uniqueId), this.timeout);

      if (groups.antiluar && lid.isPnUser(jid) && !jid.startsWith('62')) {
        await client.sendMessage(
          from,
          {
            text: `Maaf @${jid.split('@')[0]}, grup ini hanya untuk warga Indonesia. Anda akan otomatis dikeluarkan.`,
            mentions: [jid]
          },
          { ephemeralExpiration: this.expiration }
        ).catch(() => {});
        await client.updateBlockStatus(jid, 'block').catch(() => {});
        await func.delay(2000);
        await client.groupParticipantsUpdate(from, [jid], 'remove').catch(() => {});
        return;
      }

      const isBlacklist = Array.isArray(groups.blacklist) && groups.blacklist.includes(jid);
      if (isBlacklist && !groups.detect) {
        await client.sendMessage(
          from,
          {
            text: `Maaf @${jid.split('@')[0]}, Anda telah masuk daftar hitam grup ini.`,
            mentions: [jid]
          },
          { ephemeralExpiration: this.expiration }
        ).catch(() => {});
        await func.delay(2000);
        await client.groupParticipantsUpdate(from, [jid], 'remove').catch(() => {});
        return;
      }

      if (groups.verification && !global.db?.users?.[jid]?.register) {
        return false;
      }

      const rawTemplate = String(groups.welcomeText || models.groups?.welcomeText || 'Hello, +user welcome to +group');
      const caption = rawTemplate
        .replace('+user', `@${jid.split('@')[0]}`)
        .replace('+group', subject)
        .replace('+desc', desc || '');

      const ownerJid = mapping.cfg?.owner || '';
      if (groups.welcome && !isBlacklist && !(groups.detect && ownerJid && jid === ownerJid)) {
        try {
          const userName = (global.db?.users?.[jid] || store.contacts?.[jid] || {}).name || `@${jid.split('@')[0]}`;
          const memberCount = metadata?.participants?.length || groups.member.length;
          const ppUrl = await client.profilePictureUrl(jid, 'image').catch(() => this.cover);
          const imageBuffer = await renderGroupBanner('WELCOME', userName, subject, memberCount, ppUrl);
          await client.sendMessage(
            from,
            { image: imageBuffer, caption, mentions: [jid] },
            { ephemeralExpiration: this.expiration }
          );
        } catch (error) {
          console.error(`[GROUPS] Error sending welcome banner for ${jid} in ${from}:`, error.message);
          reportRuntimeError('system/groups.js (welcome banner)', error);
          await client.sendMessage(
            from,
            { text: caption, mentions: [jid] },
            { ephemeralExpiration: this.expiration }
          ).catch(() => {});
        }
      }
    } catch (err) {
      console.error('[GROUPS ADD ERROR]', err?.stack || err?.message || err);
      reportRuntimeError('system/groups.js (groupAdd)', err);
    }
  };

  // menangani anggota keluar grup dengan pelaporan error runtime ke inspector website
  groupRemove = async (client, extra = {}) => {
    try {
      const botId = jidNormalizedUser(client?.user?.jid || client?.user?.id || '');
      const setting = botId ? (global.db?.setting?.[botId] || {}) : {};
      if (setting.maintenance) return;

      const { from, subject = 'Group', desc = '', jid: rawJid, metadata } = extra;
      const jid = this.resolveParticipantPn(rawJid);
      if (!jid || !from) return;
      if (typeof global.db?.groups?.[from] === 'undefined' || utils.isAnyBot(jid)) return;

      if (global.registered[jid]) {
        const { timeout } = global.registered[jid];
        if (timeout) clearTimeout(timeout);
        delete global.registered[jid];
      }

      if (global.db?.verification?.[jid]) {
        delete global.db.verification[jid];
      }

      const groups = global.db.groups[from];
      if (groups?.banned || (Array.isArray(setting.bannedGroups) && setting.bannedGroups.includes(from))) {
        return;
      }

      if (groups.goodbye) {
        const uniqueId = `goodbye-${from}-${jid}`;
        if (this.sentMessages.has(uniqueId)) return;
        this.sentMessages.add(uniqueId);
        setTimeout(() => this.sentMessages.delete(uniqueId), this.timeout);

        const rawTemplate = String(groups.goodbyeText || models.groups?.goodbyeText || 'Goodbye +user');
        const caption = rawTemplate
          .replace('+user', `@${jid.split('@')[0]}`)
          .replace('+group', subject)
          .replace('+desc', desc || '');

        try {
          const userName = (global.db?.users?.[jid] || store.contacts?.[jid] || {}).name || `@${jid.split('@')[0]}`;
          const memberCount = metadata?.participants?.length || (Array.isArray(groups.member) ? groups.member.length : 0);
          const ppUrl = await client.profilePictureUrl(jid, 'image').catch(() => this.cover);
          const imageBuffer = await renderGroupBanner('GOODBYE', userName, subject, memberCount, ppUrl);
          await client.sendMessage(
            from,
            { image: imageBuffer, caption, mentions: [jid] },
            { ephemeralExpiration: this.expiration }
          );
        } catch (error) {
          console.error(`[GROUPS] Error sending goodbye banner for ${jid} in ${from}:`, error.message);
          reportRuntimeError('system/groups.js (goodbye banner)', error);
          await client.sendMessage(
            from,
            { text: caption, mentions: [jid] },
            { ephemeralExpiration: this.expiration }
          ).catch(() => {});
        }
      }
    } catch (err) {
      console.error('[GROUPS REMOVE ERROR]', err?.stack || err?.message || err);
      reportRuntimeError('system/groups.js (groupRemove)', err);
    }
  };
}
