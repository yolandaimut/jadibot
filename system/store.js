// penyimpanan pesan sementara hemat ram dan kontak persisten di volume xu core
import fsp from 'fs/promises';
import fs from 'fs';
import path from 'path';
import { proto } from '@whiskeysockets/baileys';
import { SESSIONS_VOLUME_ROOT } from '../core/config.js';
import serialize from './serialize.js';

class Store {
  constructor() {
    this.storeMap = new Map();
    this.contacts = {};
    this.presences = {};
    this.CONTACT_FILE = path.join(SESSIONS_VOLUME_ROOT, 'contacts.json');
    this.maxMessages = 3000;
    this.saveContactTimer = null;
    this.dtFormat = null;
    this.loadContact();
  }

  set(id, storeEntry) {
    if (!id) return;
    this.storeMap.set(id, storeEntry);
    if (this.storeMap.size > this.maxMessages) {
      const firstKey = this.storeMap.keys().next().value;
      if (firstKey) this.storeMap.delete(firstKey);
    }
  }

  get(id) {
    return this.storeMap.get(id) || null;
  }

  delete(id) {
    this.storeMap.delete(id);
  }

  cek(id) {
    return this.storeMap.has(id);
  }

  size() {
    return this.storeMap.size;
  }

  clear() {
    this.storeMap.clear();
  }

  getAllStores() {
    return Array.from(this.storeMap.values());
  }

  // menyimpan properti inti pesan baileys agar konsumsi ram tetap terkendali
  saveMessage(messages, botId = null) {
    if (!messages?.key?.id) return;
    if (!this.cek(messages.key.id)) {
      const cleanMessage = {
        key: messages.key,
        message: messages.message,
        messageTimestamp: messages.messageTimestamp,
        pushName: messages.pushName
      };

      if (botId) {
        cleanMessage.botId = botId;
      }

      this.set(messages.key.id, cleanMessage);
    }
  }

  // mengambil raw message untuk fitur retry, antidelete, dan polling
  loadMessage(messageID) {
    return this.get(messageID);
  }

  // menserialisasi ulang pesan mentah dari store secara aman tanpa loader legacy
  async loadMessageSerialized(client, messageID) {
    const rawMsg = this.get(messageID);
    if (!client || !rawMsg) return null;

    try {
      const buffer = proto.WebMessageInfo.encode(rawMsg).finish();
      const clonedMsg = proto.WebMessageInfo.decode(buffer);
      if (typeof serialize === 'function') {
        return await serialize(client, clonedMsg, this);
      }
      return clonedMsg;
    } catch (error) {
      console.error('[STORE ERROR] Gagal serialisasi pesan:', error.message);
      return null;
    }
  }

  // memuat file contacts.json dari volume persisten saat startup
  loadContact() {
    try {
      fs.mkdirSync(path.dirname(this.CONTACT_FILE), { recursive: true });
      if (fs.existsSync(this.CONTACT_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(this.CONTACT_FILE, 'utf8'));
        this.contacts = parsed && typeof parsed === 'object' ? parsed : {};
      } else {
        this.contacts = {};
        this.saveContact();
      }
    } catch (err) {
      console.error('[STORE ERROR] Gagal memuat contacts.json:', err.message);
      this.contacts = {};
    }
  }

  // menyimpan contacts.json secara atomic dengan debounce 2 detik
  saveContact() {
    if (this.saveContactTimer) {
      clearTimeout(this.saveContactTimer);
    }

    this.saveContactTimer = setTimeout(async () => {
      const tempPath = `${this.CONTACT_FILE}.${process.pid}.${Date.now()}.tmp`;
      try {
        await fsp.mkdir(path.dirname(this.CONTACT_FILE), { recursive: true });
        await fsp.writeFile(tempPath, JSON.stringify(this.contacts), 'utf8');
        await fsp.rename(tempPath, this.CONTACT_FILE);
      } catch (error) {
        await fsp.unlink(tempPath).catch(() => {});
        console.error('[STORE ERROR] Gagal menyimpan contacts.json:', error.message);
      } finally {
        this.saveContactTimer = null;
      }
    }, 2000);
  }

  // menambah atau memperbarui nama kontak berbasis jid pn valid
  addContact(id, obj) {
    if (!id || !/^\d+@s\.whatsapp\.net$/.test(id)) return;

    const cleanObj = obj && typeof obj === 'object' ? { ...obj } : { id };
    if (cleanObj.name === '-') {
      delete cleanObj.name;
    }

    if (this.contacts[id]) {
      let currentName = this.contacts[id].name;
      if (currentName === '-') currentName = undefined;

      if (cleanObj.name && (!currentName || currentName !== cleanObj.name)) {
        this.contacts[id].name = cleanObj.name;
        this.saveContact();
      }
    } else {
      this.contacts[id] = cleanObj;
      this.saveContact();
    }
  }

  addContactArray(contactArray) {
    if (!Array.isArray(contactArray)) return;
    for (const contact of contactArray) {
      if (contact && contact.id) {
        this.addContact(contact.id, contact);
      }
    }
  }

  getContact(id) {
    return this.contacts[id] || null;
  }

  getAllContacts() {
    return this.contacts;
  }

  // mencatat status kehadiran kontak dengan formatter zona waktu Asia/Jakarta
  addPresence(id, presences) {
    if (!id) return;

    if (!this.dtFormat) {
      this.dtFormat = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
    }

    const time = this.dtFormat.format(new Date());
    this.presences[id] = this.presences[id] || {};
    Object.assign(this.presences[id], {
      last: time,
      ...presences
    });
  }

  getPresence(id) {
    return this.presences[id] || null;
  }

  getAllPresences() {
    return this.presences;
  }
}

export default new Store();