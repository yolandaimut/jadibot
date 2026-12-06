// jembatan sesi baileys multifungsi menuju engine private bot berbasis config.js terpadu
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import CONFIG from './config.js';
import { registerExtra } from '../system/extra.js';
import serialize from '../system/serialize.js';
import lid from '../system/lid.js';
import store from '../system/store.js';
import initIncomingMessageDatabase from '../system/database.js';

let cachedPrivateHandlerFn = null;

// mengambil konfigurasi bawaan private bot langsung dari core/config.js
export function getPrivateBotDefaultConfig() {
  return {
    owner: CONFIG.owner,
    ownername: CONFIG.ownername,
    botname: CONFIG.botname,
    prefix: CONFIG.privateDefaults?.prefix || '#',
    storename: CONFIG.privateDefaults?.storename || 'XU STORE',
    emoticon: CONFIG.emoticon,
    api: CONFIG.api,
    mess: CONFIG.mess
  };
}