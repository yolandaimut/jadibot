// detektor event stub grup, verifikasi masuk, bonus referral, dan anti-hacked berbasis pn
import { getContentType, WAMessageStubType, jidNormalizedUser } from '@whiskeysockets/baileys';
import NodeCache from 'node-cache';
import func from './functions.js';
import utils from './utils.js';
import lid from './lid.js';
import models from './models.js';
import metadataHandler from './metadata.js';
import handleAntiHacked from './antihacked.js';
import socket from './socket.js';
import multidb from './multidb.js';
import { initVerification } from './verification.js';
import mapping, { reportRuntimeError } from './mapping.js';

const processedDetectsCache = new NodeCache({ stdTTL: 300, checkperiod: 60 });
const formatter = new Intl.NumberFormat('id-ID', { notation: 'compact', compactDisplay: 'short' });

const messages = {
  subject: '@admin telah mengubah subject grup menjadi @subject',
  profile: '@admin telah mengubah icon grup ini.',
  open: '✓ @admin telah membuka grup ini, sekarang member dapat mengirim pesan ke grup ini.',
  close: '✗ @admin telah menutup grup ini, sekarang member tidak dapat mengirim pesan ke grup ini.',
  allowEdit: '✓ @admin telah mengubah setelan grup ini, sekarang member dapat mengedit info grup ini.',
  disallowEdit: '✗ @admin telah mengubah setelan grup ini, sekarang member tidak dapat mengedit info grup ini.',
  joinApprovalModeOn: '✓ @admin menyalakan persetujuan admin untuk bergabung ke grup ini.',
  joinApprovalModeOff: '✗ @admin mematikan persetujuan admin untuk bergabung ke grup ini.',
  memberAddModeOn: '✓ @admin mengubah pengaturan grup ini untuk mengizinkan semua anggota menambahkan orang lain ke grup ini.',
  memberAddModeOff: '✗ @admin mengubah pengaturan grup ini untuk mengizinkan hanya admin yang bisa menambahkan orang lain ke grup ini.',
  promote: '✓ @admin telah menaikkan jabatan @user menjadi admin.',
  demote: '✗ @admin telah menurunkan jabatan @user menjadi member biasa.',
  addAdmin: '✓ @admin telah menambahkan @user ke dalam grup ini.',
  accAdmin: '✓ @admin telah menyetujui @user bergabung ke dalam grup ini.',
  addLink: '@user bergabung ke grup ini menggunakan tautan.',
  addInv: '@user telah bergabung dengan grup menggunakan undangan bot.',
  leave: '✗ @user telah keluar dari grup ini\n- kalau udah keluar jangan harap bisa balik lagi.',
  kick: '✗ @admin telah mengeluarkan @user dari grup ini.',
  ephemeralOn: '✓ @admin telah menetapkan pesan sementara pada grup ini @duration',
  ephemeralOff: '✗ @admin telah mematikan pesan sementara pada grup ini.'
};

// memastikan entri grup baru terbentuk lengkap mengikuti skema models.groups
function ensureGroupEntry(groupId) {
  global.db = global.db || {};
  global.db.groups = global.db.groups || {};

  if (!global.db.groups[groupId]) {
    const metadata = global.db.metadata?.[groupId] || {};
    global.db.groups[groupId] = {
      ...JSON.parse(JSON.stringify(models.groups || {})),
      jid: groupId,
      name: metadata.subject || '',
      owner: metadata.owner || '',
      sewa: { status: true, notice: false, vip: false, expired: Date.now() + 2592000000 },
      invitedMembers: []
    };
    func.logAndWrite('info', `Group data for ${groupId} created with default schema.`);
  } else {
    if (!Array.isArray(global.db.groups[groupId].invitedMembers)) {
      global.db.groups[groupId].invitedMembers = [];
    }
    if (!Array.isArray(global.db.groups[groupId].blacklist)) {
      global.db.groups[groupId].blacklist = [];
    }
  }
  return global.db.groups[groupId];
}

// memastikan entri user pn lengkap sesuai models.users saat mencatat joinTime
function ensureXuUserForJoinTime(userJid) {
  if (!/^\d+@s\.whatsapp\.net$/i.test(userJid)) return null;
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
  return global.db.users[userJid];
}

const formatParticipantsAsMentions = (arr) =>
  !Array.isArray(arr) || arr.length === 0 ? '' : arr.map((jid) => `@${String(jid).split('@')[0]}`).join(', ');
const isMstubOff = (stub) => (Array.isArray(stub) ? stub.includes('off') : String(stub).toLowerCase() === 'off');
const getEphemeralDurationText = (d) =>
  d === 7776000 ? '90 Hari' : d === 604800 ? '7 Hari' : d === 86400 ? '24 Jam' : 'Waktu Tidak Dikenal';

// mengumpulkan persetujuan anggota oleh admin dalam jendela 10 detik agar tidak spam pesan
function addAccToApproval(memberJid, uniqueId, client) {
  if (!mapping.approvalData.has(uniqueId)) mapping.approvalData.set(uniqueId, []);
  mapping.approvalData.get(uniqueId).push(memberJid);
  clearTimeout(mapping.timeoutApproval);
  mapping.timeoutApproval = setTimeout(() => {
    sendApprovalNotification(uniqueId, client);
    mapping.approvalData.delete(uniqueId);
  }, 10000);
}

// mengirim notifikasi gabungan anggota yang baru disetujui admin grup
function sendApprovalNotification(uniqueId, client) {
  const accData = mapping.approvalData.get(uniqueId);
  if (!accData || accData.length < 1) return;

  const [targetGroupId, adminJid = ''] = uniqueId.split('-');
  const usersMention = formatParticipantsAsMentions(accData);
  const adminIdentifier = `@${adminJid.split('@')[0]}`;
  const textMsg = messages.accAdmin.replace('@user', usersMention).replace('@admin', adminIdentifier);
  const mentions = typeof client.ments === 'function' ? client.ments(textMsg) : [...accData, adminJid].filter(Boolean);

  client.sendMessage(
    targetGroupId,
    { text: textMsg, mentions },
    { quoted: func.fstatus('SYSTEM NOTIFICATION'), ephemeralExpiration: 86400 }
  ).catch(() => {});
}

// menormalkan item parameter stub grup ke jid pn @s.whatsapp.net jika berbentuk lid atau objek
async function resolveStubParameterItem(client, item) {
  let parsed = item;
  if (typeof item === 'string') {
    try {
      parsed = JSON.parse(item);
    } catch {
      parsed = item;
    }
  }

  if (parsed && typeof parsed === 'object' && ('id' in parsed || 'lid' in parsed || 'phoneNumber' in parsed || 'pn' in parsed)) {
    const pn = lid.getPhoneNumber(parsed);
    const lidVal = lid.isLidUser(parsed.id) ? parsed.id : (lid.isLidUser(parsed.lid) ? parsed.lid : null);
    if (pn && lidVal) lid.add(pn, lidVal);
    if (pn) return pn;
    if (lidVal) return (await lid.resolveLidToPn(client, lidVal)) || jidNormalizedUser(lidVal);
    return parsed.id ? jidNormalizedUser(parsed.id) : '';
  }

  if (typeof parsed === 'string') {
    if (lid.isLidUser(parsed)) {
      return (await lid.resolveLidToPn(client, parsed)) || jidNormalizedUser(parsed);
    }
    if (lid.isPnUser(parsed)) {
      return jidNormalizedUser(parsed);
    }
  }

  return parsed;
}

// memproses seluruh event stub grup baileys dan meneruskan error runtime ke inspector website
const handleGroupEvents = async (client, chat) => {
  if (!client || !chat || !chat.key) return;
  if (chat.key.remoteJid === 'status@broadcast') return;

  const bot = jidNormalizedUser(client.user?.jid || client.user?.id || '');
  const msgId = chat.key.id;
  const cacheKey = msgId ? `${bot}:${msgId}` : '';

  if (cacheKey && processedDetectsCache.has(cacheKey)) return;
  if (cacheKey) processedDetectsCache.set(cacheKey, true);

  const botSetting = bot ? (global.db?.setting?.[bot] || {}) : {};
  if (botSetting.maintenance) return;

  try {
    const chatId = chat.key.remoteJid;
    if (!chatId || !chatId.endsWith('@g.us')) return;

    global.db = global.db || {};
    global.db.approval = global.db.approval || {};
    global.db.metadata = global.db.metadata || {};

    const mtype = chat.message ? getContentType(chat.message) : '';
    const msg = mtype && chat.message ? chat.message[mtype] : {};
    const groups = ensureGroupEntry(chatId);
    const isGroupBannedInSession =
      Boolean(groups.banned) ||
      (Array.isArray(botSetting.bannedGroups) && botSetting.bannedGroups.includes(chatId));

    const messageStubParameters = [];
    if (chat.messageStubParameters) {
      const itemsToProcess = Array.isArray(chat.messageStubParameters)
        ? chat.messageStubParameters
        : [chat.messageStubParameters];
      for (const rawItem of itemsToProcess) {
        const resolved = await resolveStubParameterItem(client, rawItem);
        if (resolved !== undefined && resolved !== null && resolved !== '') {
          messageStubParameters.push(resolved);
        }
      }
    }

    const identity = typeof lid.resolveMessageIdentity === 'function'
      ? await lid.resolveMessageIdentity(client, chat.key)
      : null;
    const rawActor = identity?.senderPn || identity?.senderJid || lid.getSenderJid(client, chat.key) || '';
    const jid = rawActor ? jidNormalizedUser(rawActor) : '';
    const adminIdentifier = jid ? `@${jid.split('@')[0]}` : '@admin';
    const expiration = Number(msg?.ephemeralExpiration || 86400 * 7);
    const affectedJids = messageStubParameters.filter(
      (val) => typeof val === 'string' && /(@s\.whatsapp\.net|@lid)$/i.test(val)
    );

    const replyMessage = (template, replacements) => {
      if (jid && utils.isAnyBot(jid)) return;
      let text = template;
      for (const [key, val] of Object.entries(replacements || {})) {
        text = text.replace(new RegExp(`@${key}`, 'g'), String(val ?? ''));
      }
      const detectId = `${chatId}-${text}`;
      if (mapping.detects.has(detectId)) return;
      mapping.detects.add(detectId);
      setTimeout(() => mapping.detects.delete(detectId), 60 * 1000);

      client.sendMessage(
        chatId,
        { text, mentions: [...affectedJids, jid].filter(Boolean) },
        { quoted: func.fstatus('SYSTEM NOTIFICATION'), ephemeralExpiration: expiration }
      ).catch(() => {});
    };

    if (messageStubParameters.length >= 3) {
      const [idParam, typeParam, methodParam] = messageStubParameters;
      if (typeParam === 'created' && methodParam === 'invite_link') {
        if (!global.db.approval[chatId]) global.db.approval[chatId] = { chatId, data: [idParam] };
        else if (!global.db.approval[chatId].data.includes(idParam)) global.db.approval[chatId].data.push(idParam);
      }
    }

    const relevantStubTypes = [
      WAMessageStubType.GROUP_CHANGE_SUBJECT,
      WAMessageStubType.GROUP_CHANGE_ICON,
      WAMessageStubType.GROUP_CHANGE_RESTRICT,
      WAMessageStubType.GROUP_CHANGE_ANNOUNCE,
      WAMessageStubType.GROUP_PARTICIPANT_ADD,
      WAMessageStubType.GROUP_PARTICIPANT_REMOVE,
      WAMessageStubType.GROUP_PARTICIPANT_LEAVE,
      WAMessageStubType.GROUP_PARTICIPANT_PROMOTE,
      WAMessageStubType.GROUP_PARTICIPANT_DEMOTE,
      WAMessageStubType.GROUP_PARTICIPANT_INVITE,
      WAMessageStubType.GROUP_MEMBERSHIP_JOIN_APPROVAL_MODE,
      WAMessageStubType.GROUP_MEMBER_ADD_MODE
    ];

    if (typeof metadataHandler === 'function') {
      await metadataHandler(client, chatId, false).catch(() => {});
      if (relevantStubTypes.includes(chat.messageStubType)) {
        await metadataHandler(client, chatId, true).catch(() => {});
      }
    }

    await handleAntiHacked(client, chat, {
      chatId,
      jid,
      affectedJids,
      bot,
      expiration,
      adminIdentifier,
      groups,
      formatParticipantsAsMentions
    });

    // pemicu verifikasi anggota baru, bonus referral, dan pencatatan joinTime
    if (!isGroupBannedInSession && chat.messageStubType === WAMessageStubType.GROUP_PARTICIPANT_ADD) {
      const isAdded = Boolean(chat.key.participant);
      const subject = global.db.metadata[chatId]?.subject || 'Grup';

      for (const userJid of affectedJids) {
        if (utils.isAnyBot(userJid)) continue;
        const isBlacklisted = groups.blacklist.includes(userJid);
        if (groups.verification && !isBlacklisted && !global.db.users?.[userJid]?.register) {
          await initVerification(client, userJid, chatId, { isWelcome: true, subject, isAdded });
        }
      }

      if (!affectedJids.includes(bot) && chat.key.participant) {
        const isBlacklisted = groups.blacklist.some((x) => affectedJids.includes(x));
        const isApprovalMode = Boolean(
          global.db.approval[chatId]?.data && affectedJids.some((id) => global.db.approval[chatId].data.includes(id))
        );

        if (groups.referral && !isBlacklisted && !isApprovalMode && jid && jid !== bot && global.db.users?.[jid]) {
          const validInvites = [];
          for (const invitedJid of affectedJids) {
            if (!groups.invitedMembers.includes(invitedJid)) {
              validInvites.push(invitedJid);
              groups.invitedMembers.push(invitedJid);
            }
          }
          if (validInvites.length > 0) {
            const rewardLimit = 50 * validInvites.length;
            const user = global.db.users[jid];
            const ownerUserId = String(client?._xuOwnerId || '').trim();
            user.limit = Number(user.limit || 0) + rewardLimit;
            if (ownerUserId && user.status_per_bot?.[ownerUserId]) {
              user.status_per_bot[ownerUserId].limit = Number(user.status_per_bot[ownerUserId].limit || 0) + rewardLimit;
              user.status_per_bot[ownerUserId].updatedAt = Date.now();
            }
            if (user.shareWarning !== undefined) user.shareWarning = 0;
            if (user.banned) {
              user.banned = false;
              if (user.expired) user.expired.banned = 0;
            }
            multidb.save();

            const totalIgnored = affectedJids.length - validInvites.length;
            const msgExtra = totalIgnored > 0
              ? `\n\n_${totalIgnored} member diabaikan karena sudah pernah diundang sebelumnya_`
              : '';
            await client.sendMessage(
              chatId,
              {
                text: `🎉 *Bonus Referral!*\n\nTerima kasih ${adminIdentifier} telah mengundang ${validInvites.length} member baru. Kamu otomatis mendapatkan bonus *+${rewardLimit} Limit*!\n\n_(Total limit saat ini: ${formatter.format(user.limit)})_${msgExtra}`,
                mentions: [jid]
              },
              { ephemeralExpiration: expiration }
            ).catch(() => {});
          }
        }
      }

      if (!chat.key.participant) {
        for (const userJid of affectedJids) {
          const userEntry = ensureXuUserForJoinTime(userJid);
          if (userEntry) userEntry.joinTime = Date.now();
        }
      }
    }

    // notifikasi perubahan pengaturan dan aktivitas peserta bila fitur detect grup aktif
    if (groups.detect && !isGroupBannedInSession) {
      switch (chat.messageStubType) {
        case WAMessageStubType.GROUP_CHANGE_SUBJECT: {
          const newSubject = messageStubParameters.join(' ') || 'Unknown Subject';
          replyMessage(messages.subject, { subject: newSubject, admin: adminIdentifier });
          break;
        }
        case WAMessageStubType.GROUP_CHANGE_ICON:
          replyMessage(messages.profile, { admin: adminIdentifier });
          break;
        case WAMessageStubType.GROUP_CHANGE_RESTRICT:
          replyMessage(isMstubOff(messageStubParameters) ? messages.allowEdit : messages.disallowEdit, { admin: adminIdentifier });
          break;
        case WAMessageStubType.GROUP_CHANGE_ANNOUNCE:
          if (jid !== bot) {
            replyMessage(isMstubOff(messageStubParameters) ? messages.open : messages.close, { admin: adminIdentifier });
          }
          break;
        case WAMessageStubType.GROUP_PARTICIPANT_ADD: {
          if (affectedJids.includes(bot)) return;

          if (groups.blacklist.some((x) => affectedJids.includes(x))) {
            await client.sendMessage(
              chatId,
              {
                text: `Sorry ${formatParticipantsAsMentions(affectedJids)}, you have been blacklisted from this group.`,
                mentions: affectedJids
              },
              { quoted: func.fstatus('SYSTEM NOTIFICATION'), ephemeralExpiration: expiration }
            ).catch(() => {});
            await func.delay(2000);
            await client.groupParticipantsUpdate(chatId, affectedJids, 'remove').catch(() => {});
            return;
          }

          if (!chat.key.participant) {
            replyMessage(messages.addLink, { user: formatParticipantsAsMentions(affectedJids) });
          } else {
            const uniqueId = `${chatId}-${jid}`;
            const membersApprovedByAdmin = [];
            if (Array.isArray(global.db.approval?.[chatId]?.data)) {
              global.db.approval[chatId].data = global.db.approval[chatId].data.filter((id) => {
                if (affectedJids.includes(id)) {
                  addAccToApproval(id, uniqueId, client);
                  membersApprovedByAdmin.push(id);
                  return false;
                }
                return true;
              });
            }
            if (membersApprovedByAdmin.length === 0) {
              replyMessage(messages.addAdmin, {
                user: formatParticipantsAsMentions(affectedJids),
                admin: adminIdentifier
              });
            }
          }
          break;
        }
        case WAMessageStubType.GROUP_PARTICIPANT_LEAVE: {
          const ownerJid = mapping.cfg?.owner || '';
          if (affectedJids.includes(bot) || (ownerJid && affectedJids.includes(ownerJid))) return;

          replyMessage(messages.leave, {
            admin: adminIdentifier,
            user: formatParticipantsAsMentions(affectedJids)
          });

          const mainGroupId = mapping.cfg?.id?.group || '';
          for (const userId of affectedJids) {
            if (!groups.blacklist.includes(userId)) groups.blacklist.push(userId);
            if (mainGroupId && mainGroupId === chatId) {
              const activeXuSockets = typeof socket.listActive === 'function'
                ? socket.listActive('xu_bot').map((entry) => entry.socket)
                : socket.getAllSockets();
              for (const sock of activeXuSockets) {
                if (!sock?.user) continue;
                await func.delay(1000);
                await sock.updateBlockStatus(userId, 'block').catch(() => {});
              }
            }
          }
          break;
        }
        case WAMessageStubType.GROUP_PARTICIPANT_REMOVE:
          if (affectedJids.includes(bot)) return;
          replyMessage(messages.kick, { admin: adminIdentifier, user: formatParticipantsAsMentions(affectedJids) });
          break;
        case WAMessageStubType.GROUP_PARTICIPANT_PROMOTE:
          if (affectedJids.includes(bot)) return;
          replyMessage(messages.promote, { admin: adminIdentifier, user: formatParticipantsAsMentions(affectedJids) });
          break;
        case WAMessageStubType.GROUP_PARTICIPANT_DEMOTE:
          if (affectedJids.includes(bot)) return;
          replyMessage(messages.demote, { admin: adminIdentifier, user: formatParticipantsAsMentions(affectedJids) });
          break;
        case WAMessageStubType.GROUP_PARTICIPANT_INVITE:
          if (affectedJids.includes(bot)) return;
          replyMessage(messages.addInv, { user: formatParticipantsAsMentions(affectedJids) });
          break;
        case WAMessageStubType.GROUP_MEMBERSHIP_JOIN_APPROVAL_MODE:
          replyMessage(
            isMstubOff(messageStubParameters) ? messages.joinApprovalModeOff : messages.joinApprovalModeOn,
            { admin: adminIdentifier }
          );
          break;
        case WAMessageStubType.GROUP_MEMBER_ADD_MODE:
          replyMessage(
            isMstubOff(messageStubParameters) ? messages.memberAddModeOff : messages.memberAddModeOn,
            { admin: adminIdentifier }
          );
          break;
        default: {
          const ephemeralDuration = msg?.ephemeralExpiration;
          if (mtype === 'protocolMessage' && msg?.type === 3) {
            replyMessage(
              ephemeralDuration !== 0
                ? messages.ephemeralOn.replace('@duration', getEphemeralDurationText(ephemeralDuration))
                : messages.ephemeralOff,
              { admin: adminIdentifier }
            );
          }
          break;
        }
      }
    }
  } catch (err) {
    console.error('[DETECTS ERROR]', err?.stack || err?.message || err);
    func.logAndWrite('error', `Error in group event handler: ${err.message}`, 'red');
    reportRuntimeError('system/detects.js', err);
  }
};

export default handleGroupEvents;