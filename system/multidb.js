// manajer inisialisasi global.db dengan isolasi Proxy per googleUserId untuk users, groups, dan chats
import LocalDB from './localdb.js';
import { reportRuntimeError } from './mapping.js';
import {
  getCurrentTenantId,
  installScopedGlobalDbProxies,
  scheduleTenantRuntimeSave,
  setLegacyGlobalDbSnapshot
} from './tenant-context.js';

class MultiDB {
  constructor() {
    this.dbInstance = new LocalDB();
    this.isSaving = false;
    this.hasPendingSave = false;
  }

  // memuat database global non-tenant lalu memasang Proxy dinamis pada global.db.users, groups, dan chats
  initDatabase = async () => {
    global.registered = global.registered || {};
    global.abcdata = global.abcdata || {};

    const content = await this.dbInstance.read().catch(() => null);
    if (content && typeof content === 'object') {
      setLegacyGlobalDbSnapshot(content);
    }

    const {
      users: legacyUsers,
      groups: legacyGroups,
      chats: legacyChats,
      ...sharedGlobalContent
    } = content && typeof content === 'object' ? content : {};

    const baseGlobalDb = {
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
      server: {},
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
      ...sharedGlobalContent
    };

    installScopedGlobalDbProxies(baseGlobalDb, {
      users: {},
      groups: {},
      chats: {}
    });

    global.db = baseGlobalDb;

    Object.defineProperty(global.db, 'unoMap', {
      value: global.db.unoMap || {},
      enumerable: false,
      writable: true
    });

    await this.save();
  };

  // menyimpan data tenant aktif ke tenants/<googleUserId>.json dan data global bersama ke surya-db.json
  save = async () => {
    if (!global.db) return;

    const activeTenantId = getCurrentTenantId();
    if (activeTenantId) {
      scheduleTenantRuntimeSave(activeTenantId);
    }

    if (this.isSaving) {
      this.hasPendingSave = true;
      return;
    }

    this.isSaving = true;
    try {
      do {
        this.hasPendingSave = false;
        const globalOnlyPayload = {};
        for (const [key, val] of Object.entries(global.db)) {
          if (key === 'users' || key === 'groups' || key === 'chats') continue;
          globalOnlyPayload[key] = val;
        }
        await this.dbInstance.save(globalOnlyPayload);
      } while (this.hasPendingSave);
    } catch (error) {
      console.error('[MULTIDB ERROR] Gagal menyimpan database lokal:', error.message);
      reportRuntimeError('system/multidb.js', error);
    } finally {
      this.isSaving = false;
    }
  };
}

export default new MultiDB();
