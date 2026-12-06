// registri singleton soket baileys aktif bersama untuk xu bot dan private bot
import { jidNormalizedUser } from '@whiskeysockets/baileys';

class SocketRegistry {
  constructor() {
    this.socketMap = new Map();
  }

  // menormalkan nomor atau jid sebagai kunci registri soket
  _normalizeKey(number) {
    if (!number) return '';
    let str = String(number).trim();
    if (!str.includes('@')) str += '@s.whatsapp.net';
    return jidNormalizedUser(str);
  }

  set(number, socket) {
    const key = this._normalizeKey(number);
    if (key) this.socketMap.set(key, socket);
  }

  get(number) {
    const key = this._normalizeKey(number);
    return key ? (this.socketMap.get(key) || null) : null;
  }

  delete(number) {
    const key = this._normalizeKey(number);
    if (key) this.socketMap.delete(key);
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
  }

  getAllSockets() {
    return Array.from(this.socketMap.values());
  }

  getSocketByIndex(index) {
    if (index < 0 || index >= this.socketMap.size) {
      throw new Error('Index out of range.');
    }
    return Array.from(this.socketMap.values())[index];
  }
}

export default new SocketRegistry();
