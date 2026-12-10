// registri singleton soket baileys aktif bersama untuk xu bot dan private bot
import { jidNormalizedUser } from '@whiskeysockets/baileys';

class SocketRegistry {
  constructor() {
    this.socketMap = new Map();
    this.metaMap = new Map();
    this.ownerIndex = new Map();
  }

  // menormalkan nomor atau jid sebagai kunci registri soket
  _normalizeKey(number) {
    if (!number) return '';
    let str = String(number).trim();
    if (!str.includes('@')) str += '@s.whatsapp.net';
    return jidNormalizedUser(str);
  }

  // mendaftarkan soket aktif beserta metadata pemilik dan tipe bot
  set(number, socket, meta = {}) {
    const key = this._normalizeKey(number);
    if (!key || !socket) return;

    const ownerId = String(meta.googleUserId || meta.ownerId || socket?._xuOwnerId || '').trim();
    const botType = (meta.botType || socket?._xuBotType) === 'private_bot' ? 'private_bot' : 'xu_bot';

    if (ownerId) {
      const prevKey = this.ownerIndex.get(ownerId);
      if (prevKey && prevKey !== key) {
        this.socketMap.delete(prevKey);
        this.metaMap.delete(prevKey);
      }
      this.ownerIndex.set(ownerId, key);
    }

    this.socketMap.set(key, socket);
    this.metaMap.set(key, {
      jid: key,
      number: key.split('@')[0],
      googleUserId: ownerId,
      botType,
      sessionName: String(meta.sessionName || '').trim(),
      connectedAt: Number(meta.connectedAt || Date.now())
    });
  }

  // mengambil instance soket berdasarkan nomor telepon atau jid
  get(number) {
    const key = this._normalizeKey(number);
    return key ? (this.socketMap.get(key) || null) : null;
  }

  // mengambil instance soket aktif berdasarkan googleUserId pemilik akun
  getByOwner(googleUserId) {
    const cleanOwner = String(googleUserId || '').trim();
    if (!cleanOwner) return null;
    const key = this.ownerIndex.get(cleanOwner);
    return key ? (this.socketMap.get(key) || null) : null;
  }

  // mengambil metadata lengkap soket berdasarkan nomor atau jid
  getMeta(number) {
    const key = this._normalizeKey(number);
    return key ? (this.metaMap.get(key) || null) : null;
  }

  // menghapus soket berdasarkan nomor atau jid sekaligus membersihkan indeks pemilik
  delete(number) {
    const key = this._normalizeKey(number);
    if (!key) return false;
    const meta = this.metaMap.get(key);
    if (meta?.googleUserId && this.ownerIndex.get(meta.googleUserId) === key) {
      this.ownerIndex.delete(meta.googleUserId);
    }
    this.metaMap.delete(key);
    return this.socketMap.delete(key);
  }

  // menghapus soket aktif berdasarkan googleUserId saat sesi disconnect atau logout
  deleteByOwner(googleUserId) {
    const cleanOwner = String(googleUserId || '').trim();
    if (!cleanOwner) return false;
    const key = this.ownerIndex.get(cleanOwner);
    this.ownerIndex.delete(cleanOwner);
    if (!key) return false;
    this.metaMap.delete(key);
    return this.socketMap.delete(key);
  }

  cek(number) {
    const key = this._normalizeKey(number);
    return key ? this.socketMap.has(key) : false;
  }

  size() {
    return this.socketMap.size;
  }

  clear() {
    this.socketMap.clear();
    this.metaMap.clear();
    this.ownerIndex.clear();
  }

  getAllSockets() {
    return Array.from(this.socketMap.values());
  }

  // mengembalikan daftar seluruh soket aktif lengkap dengan metadata pemilik dan tipe bot
  listActive(filterBotType = '') {
    const cleanType = String(filterBotType || '').trim();
    const list = [];
    for (const [key, sock] of this.socketMap.entries()) {
      const meta = this.metaMap.get(key) || { jid: key, number: key.split('@')[0], googleUserId: '', botType: 'xu_bot' };
      if (cleanType && meta.botType !== cleanType) continue;
      list.push({ ...meta, socket: sock });
    }
    return list;
  }

  getSocketByIndex(index) {
    if (index < 0 || index >= this.socketMap.size) {
      throw new Error('Index out of range.');
    }
    return Array.from(this.socketMap.values())[index];
  }
}

export default new SocketRegistry();