// pemetaan lid ke phone number terpadu untuk semua akun dan kedua tipe bot
import fs from 'fs';
import path from 'path';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import { SESSIONS_VOLUME_ROOT } from '../core/config.js';

const SNET = '@s.whatsapp.net';
const LID = '@lid';

class Lid {
  constructor() {
    this.lidMap = new Map();
    this.filepath = path.join(SESSIONS_VOLUME_ROOT, 'lid.json');
    this.loadData();
  }

  // memuat pasangan lid dan nomor telepon dari volume bersama
  loadData() {
    fs.mkdirSync(path.dirname(this.filepath), { recursive: true });
    if (fs.existsSync(this.filepath)) {
      try {
        const parsedData = JSON.parse(fs.readFileSync(this.filepath, 'utf-8'));
        if (Array.isArray(parsedData)) {
          parsedData.forEach((item) => {
            if (item?.lid && item?.jid) this.lidMap.set(item.lid, item.jid);
          });
          this.saveData();
        } else if (parsedData && typeof parsedData === 'object') {
          for (const [lidKey, jidVal] of Object.entries(parsedData)) {
            if (lidKey && typeof jidVal === 'string') {
              const lid = lidKey.includes(LID) ? lidKey : `${lidKey}${LID}`;
              const jid = jidVal.includes(SNET) ? jidVal : `${jidVal}${SNET}`;
              this.lidMap.set(lid, jid);
            }
          }
        }
      } catch (error) {
        console.error('[LID ERROR] Gagal memuat lid.json:', error.message);
      }
    } else {
      this.saveData();
    }
  }

  // menyimpan lid.json secara atomic ke volume
  saveData() {
    try {
      fs.mkdirSync(path.dirname(this.filepath), { recursive: true });
      const compactData = {};
      for (const [lid, jid] of this.lidMap.entries()) {
        if (jid && typeof jid === 'string') {
          compactData[lid] = jid.split('@')[0];
        }
      }
      const tempPath = `${this.filepath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(compactData), 'utf-8');
      fs.renameSync(tempPath, this.filepath);
    } catch (error) {
      console.error('[LID ERROR] Gagal menyimpan lid.json:', error.message);
    }
  }

  isLidUser(jid) {
    return typeof jid === 'string' && jid.endsWith(LID);
  }

  isPnUser(jid) {
    return typeof jid === 'string' && jid.endsWith(SNET);
  }

  isGroup(jid) {
    return typeof jid === 'string' && jid.endsWith('@g.us');
  }

  // mengekstrak jid pn valid dari objek participant metadata grup
  getPhoneNumber(user) {
    const raw = user?.phoneNumber || user?.pn || user?.jid || user?.id;
    if (!raw || typeof raw !== 'string') return null;
    if (this.isLidUser(raw)) return null;
    const digits = raw.split(':')[0].split('@')[0].replace(/\D/g, '');
    return digits ? `${digits}${SNET}` : null;
  }

  // menggabungkan entri user @lid lama ke kunci pn @s.whatsapp.net agar tidak duplikat di global.db
  mergeLidUserIntoPn(lidKey, pnJid) {
    if (!global.db?.users || !this.isLidUser(lidKey) || !this.isPnUser(pnJid)) return;
    const lidEntry = global.db.users[lidKey];
    if (!lidEntry || typeof lidEntry !== 'object') return;

    const pnEntry = global.db.users[pnJid];
    const isMinimalOnly =
      Object.keys(lidEntry).every((k) => k === 'id' || k === 'name') &&
      (!pnEntry || Object.keys(pnEntry).every((k) => k === 'id' || k === 'name'));

    if (isMinimalOnly) {
      const pnFallback = pnJid.split('@')[0];
      const resolvedName = (pnEntry?.name && pnEntry.name !== pnFallback ? pnEntry.name : lidEntry.name) || pnFallback;
      global.db.users[pnJid] = { id: pnJid, name: resolvedName };
    } else if (!pnEntry || typeof pnEntry !== 'object') {
      global.db.users[pnJid] = { ...lidEntry, id: pnJid, jid: pnJid };
    } else {
      const mergedStatus = {
        ...(lidEntry.status_per_bot && typeof lidEntry.status_per_bot === 'object' ? lidEntry.status_per_bot : {}),
        ...(pnEntry.status_per_bot && typeof pnEntry.status_per_bot === 'object' ? pnEntry.status_per_bot : {})
      };
      global.db.users[pnJid] = {
        ...lidEntry,
        ...pnEntry,
        id: pnJid,
        jid: pnJid,
        ...(Object.keys(mergedStatus).length > 0 ? { status_per_bot: mergedStatus } : {})
      };
    }
    delete global.db.users[lidKey];
  }

  // menambahkan pasangan jid pn dan lid ke cache, menyimpannya, dan menggabungkan entri @lid lama
  add(jid, lid) {
    if (!this.isLidUser(lid) || !jid || typeof jid !== 'string') return false;
    const normalizedJid = jidNormalizedUser(jid);
    if (!this.isPnUser(normalizedJid)) return false;

    this.mergeLidUserIntoPn(lid, normalizedJid);
    if (this.lidMap.get(lid) === normalizedJid) return false;

    this.lidMap.set(lid, normalizedJid);
    this.saveData();
    return true;
  }

  // alias penyimpanan langsung dengan urutan argumen lid lalu jid pn
  set(lid, jid) {
    return this.add(jid, lid);
  }

  // mengambil nomor asli di latar belakang melalui signal repository baileys
  backgroundFetchRealJid(lid, client) {
    if (!client?.signalRepository?.lidMapping) return;
    (async () => {
      try {
        const pnEntry = await client.signalRepository.lidMapping.getPNForLID(lid);
        if (pnEntry && typeof pnEntry === 'string') {
          const digits = pnEntry.split(':')[0].split('@')[0].replace(/\D/g, '');
          if (digits) this.add(`${digits}${SNET}`, lid);
        }
      } catch {
        // abaikan kegagalan resolve lid sementara
      }
    })();
  }

  // meresolusi jid @lid menjadi pn @s.whatsapp.net secara wajib lewat cache, metadata grup, atau signalRepository
  async resolveLidToPn(client, rawLid) {
    const cleanId = String(rawLid || '').trim();
    if (!cleanId) return null;
    if (this.isPnUser(cleanId)) return jidNormalizedUser(cleanId);
    if (!this.isLidUser(cleanId)) return null;

    const normalizedLid = jidNormalizedUser(cleanId);
    const cachedPn = this.get(normalizedLid);
    if (cachedPn && this.isPnUser(cachedPn)) {
      this.mergeLidUserIntoPn(normalizedLid, cachedPn);
      return jidNormalizedUser(cachedPn);
    }

    if (global.db?.metadata && typeof global.db.metadata === 'object') {
      for (const meta of Object.values(global.db.metadata)) {
        if (!Array.isArray(meta?.participants)) continue;
        const found = meta.participants.find(
          (p) => p && (p.id === normalizedLid || p.lid === normalizedLid)
        );
        if (found) {
          const metaPn = this.getPhoneNumber(found);
          if (metaPn && this.isPnUser(metaPn)) {
            this.add(metaPn, normalizedLid);
            return metaPn;
          }
        }
      }
    }

    if (client?.signalRepository?.lidMapping?.getPNForLID) {
      try {
        const pnEntry = await Promise.race([
          client.signalRepository.lidMapping.getPNForLID(normalizedLid),
          new Promise((resolve) => setTimeout(() => resolve(null), 2000))
        ]);
        if (pnEntry && typeof pnEntry === 'string') {
          const digits = pnEntry.split(':')[0].split('@')[0].replace(/\D/g, '');
          if (digits) {
            const resolvedPn = `${digits}${SNET}`;
            this.add(resolvedPn, normalizedLid);
            return resolvedPn;
          }
        }
      } catch {
        // abaikan kegagalan lookup signalRepository sementara
      }
    }

    return null;
  }

  // meresolusi identitas chat dan pengirim ke pn @s.whatsapp.net pada private chat maupun grup
  async resolveMessageIdentity(client, key) {
    if (!key) {
      return { isGroup: false, chatJid: '', senderJid: '', senderPn: null, phoneNumber: '' };
    }

    const rawRemoteJid = String(key.remoteJid || '').trim();
    const isGroup = this.isGroup(rawRemoteJid);
    const rawBotId = client?.user?.jid || client?.user?.id || '';
    const botDigits = rawBotId && !this.isLidUser(rawBotId)
      ? String(rawBotId).split(':')[0].split('@')[0].replace(/\D/g, '')
      : '';
    const botPn = botDigits ? `${botDigits}${SNET}` : null;

    if (botPn) {
      const botLid = client?.user?.lid ? jidNormalizedUser(client.user.lid) : '';
      if (botLid && this.isLidUser(botLid)) {
        this.add(botPn, botLid);
      }
      if (key.fromMe && isGroup && this.isLidUser(key.participant)) {
        this.add(botPn, jidNormalizedUser(key.participant));
      }
    }

    if (isGroup) {
      const chatJid = jidNormalizedUser(rawRemoteJid);
      if (key.fromMe) {
        const senderPn = botPn || (await this.resolveLidToPn(client, key.participant));
        const senderJid = senderPn || jidNormalizedUser(key.participant || '');
        return {
          isGroup: true,
          chatJid,
          senderJid,
          senderPn: this.isPnUser(senderJid) ? senderJid : null,
          phoneNumber: this.isPnUser(senderJid) ? senderJid.split('@')[0].replace(/\D/g, '') : ''
        };
      }

      const groupLid = [key.participant, key.participantLid, key.participantAlt].find((id) => this.isLidUser(id));
      let groupPn = [key.participantPn, key.participantAlt, key.senderPn, key.participant].find((id) => this.isPnUser(id));
      if (groupPn) groupPn = jidNormalizedUser(groupPn);

      if (groupPn && groupLid) {
        this.add(groupPn, jidNormalizedUser(groupLid));
      } else if (!groupPn && groupLid) {
        groupPn = await this.resolveLidToPn(client, groupLid);
      }

      const senderJid = groupPn || jidNormalizedUser(key.participant || '');
      return {
        isGroup: true,
        chatJid,
        senderJid,
        senderPn: this.isPnUser(senderJid) ? senderJid : null,
        phoneNumber: this.isPnUser(senderJid) ? senderJid.split('@')[0].replace(/\D/g, '') : ''
      };
    }

    const privateLid = [key.remoteJid, key.remoteJidAlt, key.senderLid].find((id) => this.isLidUser(id));
    let privatePn = [key.remoteJidAlt, key.senderPn, key.remoteJid].find((id) => this.isPnUser(id));
    if (privatePn) privatePn = jidNormalizedUser(privatePn);

    if (privatePn && privateLid) {
      this.add(privatePn, jidNormalizedUser(privateLid));
    } else if (!privatePn && privateLid) {
      privatePn = await this.resolveLidToPn(client, privateLid);
    }

    const chatJid = privatePn || jidNormalizedUser(rawRemoteJid);
    const senderJid = key.fromMe ? (botPn || chatJid) : chatJid;
    return {
      isGroup: false,
      chatJid,
      senderJid,
      senderPn: this.isPnUser(senderJid) ? senderJid : null,
      phoneNumber: this.isPnUser(senderJid) ? senderJid.split('@')[0].replace(/\D/g, '') : ''
    };
  }

  get(lid) {
    return this.lidMap.get(lid) || null;
  }

  getLid(jid) {
    for (const [lid, mappedJid] of this.lidMap.entries()) {
      if (mappedJid === jid) return lid;
    }
    return null;
  }

  delete(id) {
    let deleted = false;
    if (this.isLidUser(id)) {
      deleted = this.lidMap.delete(id);
    } else {
      const lid = this.getLid(id);
      if (lid) deleted = this.lidMap.delete(lid);
    }
    if (deleted) {
      this.saveData();
      return true;
    }
    return false;
  }

  // menyimpan daftar pasangan lid dan jid secara massal
  saveLidArray(lidArray = []) {
    if (!Array.isArray(lidArray)) return false;
    let hasChanges = false;
    lidArray.forEach((user) => {
      if (this.isLidUser(user?.lid) && typeof user?.jid === 'string' && this.isPnUser(user.jid)) {
        const normPn = jidNormalizedUser(user.jid);
        this.mergeLidUserIntoPn(user.lid, normPn);
        if (this.lidMap.get(user.lid) !== normPn) {
          this.lidMap.set(user.lid, normPn);
          hasChanges = true;
        }
      }
    });
    if (hasChanges) this.saveData();
    return true;
  }

  // mengekstrak dan menyimpan seluruh pasangan lid dari metadata grup
  saveLidFromMetadata(metadata = {}) {
    let hasChanges = false;
    if (Array.isArray(metadata?.participants)) {
      metadata.participants.forEach((user) => {
        const pn = this.getPhoneNumber(user);
        const lidVal = this.isLidUser(user?.id) ? user.id : (this.isLidUser(user?.lid) ? user.lid : null);
        if (lidVal && pn && this.isPnUser(pn)) {
          this.mergeLidUserIntoPn(lidVal, pn);
          if (this.lidMap.get(lidVal) !== pn) {
            this.lidMap.set(lidVal, pn);
            hasChanges = true;
          }
        }
      });
    }
    if (hasChanges) this.saveData();
    return true;
  }

  convertLidParticipants(metadata = {}) {
    if (Array.isArray(metadata?.participants)) {
      metadata.participants = metadata.participants.map((user) =>
        this.isLidUser(user.id)
          ? { id: this.getPhoneNumber(user) || this.get(user.id) || user.id, admin: user.admin }
          : user
      );
    }
  }

  formatGroupParticipants(groupMetadata) {
    if (!groupMetadata || !groupMetadata.participants) return [];
    this.saveLidFromMetadata(groupMetadata);
    this.convertLidParticipants(groupMetadata);
    return groupMetadata.participants;
  }

  convertLidArray(arrays) {
    if (!Array.isArray(arrays)) return arrays;
    return arrays.map((lid) => (this.isLidUser(lid) ? this.get(lid) || lid : lid));
  }

  updateParticipantsToPN(metadata) {
    for (const key in metadata) {
      if (Array.isArray(metadata[key]?.participants)) {
        metadata[key].participants.forEach((participant) => {
          const pn = this.getPhoneNumber(participant) || this.get(participant.id);
          if (this.isLidUser(participant.id) && pn) {
            participant.lid = participant.id;
            participant.id = pn;
            delete participant.pn;
            delete participant.phoneNumber;
          }
        });
      }
    }
    return metadata;
  }

  convertTextLid(text) {
    if (!text || typeof text !== 'string') return text;
    const lidArray = [...text.matchAll(/@([0-9]{5,16}|0)/g)].map((v) => v[1] + LID);
    if (lidArray.length === 0) return text;

    let newText = text;
    for (const lid of lidArray) {
      const jid = this.get(lid);
      if (jid && typeof jid === 'string') {
        newText = newText.replace(new RegExp(`@${lid.split('@')[0]}`, 'g'), `@${jid.split('@')[0]}`);
      }
    }
    return newText;
  }

  // memprioritaskan jid pn dari seluruh properti key termasuk fallback addressingMode lama
  getWhatsappJid(key) {
    if (!key) return null;

    const pnCandidates = [
      key.participantPn,
      key.senderPn,
      key.participantAlt,
      key.remoteJidAlt,
      key.participant,
      key.remoteJid
    ];

    for (const candidate of pnCandidates) {
      if (candidate && this.isPnUser(candidate)) {
        return jidNormalizedUser(candidate);
      }
    }

    if (key.addressingMode === 'lid') {
      if (this.isGroup(key.remoteJid) && this.isPnUser(key.participantAlt)) return jidNormalizedUser(key.participantAlt);
      if (this.isPnUser(key.remoteJidAlt)) return jidNormalizedUser(key.remoteJidAlt);
    }

    const lidCandidates = [
      key.participantLid,
      key.senderLid,
      key.participant,
      key.remoteJid
    ];

    for (const candidate of lidCandidates) {
      if (candidate && this.isLidUser(candidate)) {
        return jidNormalizedUser(candidate);
      }
    }

    return key.participant || key.remoteJid || null;
  }

  // mengubah jid chat pribadi dari @lid menjadi @s.whatsapp.net jika tersedia
  resolveChatJid(client, key) {
    if (!key?.remoteJid) return '';
    const remoteJid = key.remoteJid;

    if (this.isGroup(remoteJid) || this.isPnUser(remoteJid) || remoteJid === 'status@broadcast') {
      return jidNormalizedUser(remoteJid);
    }

    if (this.isLidUser(remoteJid)) {
      const altPn = [key.remoteJidAlt, key.senderPn, key.participantPn, key.participantAlt].find((id) =>
        this.isPnUser(id)
      );

      if (altPn) {
        const normalizedPn = jidNormalizedUser(altPn);
        this.add(normalizedPn, remoteJid);
        return normalizedPn;
      }

      const cachedPn = this.get(remoteJid);
      if (cachedPn && this.isPnUser(cachedPn)) {
        return jidNormalizedUser(cachedPn);
      }

      this.backgroundFetchRealJid(remoteJid, client);
      return jidNormalizedUser(remoteJid);
    }

    return jidNormalizedUser(remoteJid);
  }

  // mengambil jid pn pengirim dengan dukungan pemetaan lid milik bot sendiri saat fromMe
  getSenderJid(client, key) {
    if (!key) return '';

    const rawBot = client?.user?.jid || client?.user?.id || '';
    const botPn = rawBot && !this.isLidUser(rawBot) ? jidNormalizedUser(rawBot) : '';

    if (key.fromMe && botPn) {
      if (this.isGroup(key.remoteJid) && this.isLidUser(key.participant)) {
        this.add(botPn, jidNormalizedUser(key.participant));
      }
      if (client?.user?.lid && this.isLidUser(client.user.lid)) {
        this.add(botPn, jidNormalizedUser(client.user.lid));
      }
      return botPn;
    }

    let rawSender = this.getWhatsappJid(key);

    const extractedLid = [
      key.participantLid,
      key.senderLid,
      key.participant,
      key.remoteJid,
      key.participantAlt,
      key.remoteJidAlt
    ].find((id) => this.isLidUser(id));

    if (this.isPnUser(rawSender) && extractedLid) {
      this.add(rawSender, jidNormalizedUser(extractedLid));
    }

    if (this.isLidUser(rawSender)) {
      const cachedJid = this.get(rawSender);
      if (cachedJid) {
        rawSender = cachedJid;
      } else {
        this.backgroundFetchRealJid(rawSender, client);
      }
    }

    return rawSender ? jidNormalizedUser(rawSender) : '';
  }

  getUserJid(lid) {
    if (!this.isLidUser(lid)) return lid;
    return this.get(lid) || jidNormalizedUser(lid);
  }

  getQuotedSenderJid(contextInfo, key, client) {
    let jid = contextInfo?.participant || key?.remoteJid;
    if (!jid) return '';
    jid = jidNormalizedUser(jid);

    if (!this.isLidUser(jid)) return jid;
    const cacheUser = this.get(jid);
    if (cacheUser) return jidNormalizedUser(cacheUser);

    this.backgroundFetchRealJid(jid, client);
    return jid;
  }

  extractLid(key) {
    if (!key || !this.isGroup(key.remoteJid)) {
      return key?.remoteJid ? this.getLid(key.remoteJid) : null;
    }

    let targetLid = null;
    if (key.participantAlt) {
      if (this.isLidUser(key.participantAlt)) targetLid = key.participantAlt;
      else if (this.isPnUser(key.participantAlt)) targetLid = key.participant || this.getLid(key.participantAlt);
    }

    if (!targetLid && key.participant) {
      if (this.isLidUser(key.participant)) targetLid = key.participant;
      else if (this.isPnUser(key.participant)) targetLid = key.participantAlt || this.getLid(key.participant);
    }

    return targetLid;
  }

  senderLid(client, key) {
    if (!key) return null;
    let jid = this.extractLid(key);
    if (key.fromMe && client?.user) {
      jid = client.user.jid || (client.user.id ? `${client.user.id.split(':')[0]}${SNET}` : null);
    }
    return jid && this.isLidUser(jid) ? jidNormalizedUser(jid) : null;
  }

  getQuotedSenderLid(contextInfo, key) {
    if (!contextInfo && !key) return null;
    const jid = contextInfo?.participant || this.extractLid(key);
    return jid && this.isLidUser(jid) ? jidNormalizedUser(jid) : null;
  }
}

export default new Lid();
