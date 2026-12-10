// manajer inisialisasi global.db lokal terpadu untuk xu bot dan private bot tanpa redis
import LocalDB from './localdb.js';

class MultiDB {
  constructor() {
    this.dbInstance = new LocalDB();
    this.isSaving = false;
    this.hasPendingSave = false;
  }

  // memuat database lokal dan menjamin seluruh koleksi dasar tersedia di global.db
  initDatabase = async () => {
    global.registered = global.registered || {};

    const content = await this.dbInstance.read().catch(() => null);

    global.db = {
      users: {},
      groups: {},
      statistic: {},
      sticker: {},
      stickercmd: {},
      setting: {},
      privateSetting: {},
      menfes: {},
      tictactoe: {},
      petakbom: {},
      werewolf: {},
      casino: {},
      metadata: {},
      premium: {},
      sewabot: {},
      owner: [],
      developer: [],
      blockcmd: [],
      error: [],
      newsletter: {},
      pcstatus: {},
      reminder: {},
      respon: {},
      stickerwarn: [],
      antihack_cache: {},
      ai_memory: {},
      redeem: {},
      deposit: {},
      verification: {},
      ignored: [],
      jadibot: [],
      viewonce: {},
      sadap: [],
      vip: [],
      forwardMap: {},
      ...(content || {})
    };

    Object.defineProperty(global.db, 'unoMap', {
      value: global.db.unoMap || {},
      enumerable: false,
      writable: true
    });

    await this.save();
  };

  // menyimpan state global.db ke berkas lokal dengan antrean ulang agar tidak ada perubahan yang terlewat
  save = async () => {
    if (!global.db) return;
    if (this.isSaving) {
      this.hasPendingSave = true;
      return;
    }

    this.isSaving = true;
    try {
      do {
        this.hasPendingSave = false;
        await this.dbInstance.save(global.db);
      } while (this.hasPendingSave);
    } catch (error) {
      console.error('[MULTIDB ERROR] Gagal menyimpan database lokal:', error.message);
    } finally {
      this.isSaving = false;
    }
  };
}

export default new MultiDB();