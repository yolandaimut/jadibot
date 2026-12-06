// cache memori ttl bersama dan state konfigurasi global xu bot serta private bot
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CONFIG } from '../core/config.js';

class SweepCache {
  static instances = [];
  static sweeperStarted = false;

  constructor(ttlMs = 60000) {
    this.cache = new Map();
    this.ttl = ttlMs;
    SweepCache.instances.push(this);

    if (!SweepCache.sweeperStarted) {
      SweepCache.sweeperStarted = true;
      setInterval(() => {
        const now = Date.now();
        for (const instance of SweepCache.instances) {
          for (const [key, time] of instance.cache.entries()) {
            if (now - time > instance.ttl) {
              instance.cache.delete(key);
            } else {
              break;
            }
          }
        }
      }, 10000).unref();
    }
  }

  add(key) {
    this.cache.set(key, Date.now());
    return this;
  }

  has(key) {
    return this.cache.has(key);
  }

  delete(key) {
    return this.cache.delete(key);
  }

  get size() {
    return this.cache.size;
  }

  clear() {
    this.cache.clear();
  }

  forEach(callbackFn, thisArg) {
    this.cache.forEach((_, key) => {
      callbackFn.call(thisArg, key, key, this);
    });
  }

  keys() {
    return this.cache.keys();
  }

  values() {
    return this.cache.keys();
  }

  entries() {
    const keys = this.cache.keys();
    function* generator() {
      for (const key of keys) {
        yield [key, key];
      }
    }
    return generator();
  }

  [Symbol.iterator]() {
    return this.values();
  }
}

const defaultTrashDir = path.join(os.tmpdir(), 'surya-core-trash');
fs.mkdirSync(defaultTrashDir, { recursive: true });

class Mapping {
  constructor() {
    this.retry = new Map();
    this.sessions = new Map();

    // cache anti duplikasi dan fitur private bot berbasis ttl
    this.processedMessages = new SweepCache(300000);
    this.processedRevoke = new SweepCache(300000);
    this.statusReactionCache = new SweepCache(300000);
    this.uniqueViewOnce = new SweepCache(600000);
    this.voHistory = new SweepCache(1800000);
    this.gfMediaCache = new SweepCache(600000);
    this.processedMsgs = new SweepCache(300000);

    this.cfg = CONFIG;
    this.plugins = {};
    this.detects = new Set();
    this.approvalData = new Map();
    this.timeoutApproval = null;

    this.processedAlarms = new Map();
    this.alarmLogs = new Map();
    this.sentAdzans = new Map();
    this.adzanLogs = new Map();
    this.siderLogs = new Map();

    this.anniversaryUnique = new Set();
    this.siderUnique = new Set();
    this.birthdayUnique = new Set();
    this.activeBotUsers = new Set();

    this.teleBotInstance = null;
    this.telePlugins = {};
    this.unoPacks = {};
    this.timeoutData = {};
  }
}

const mapping = new Mapping();

// menjalankan simulasi fluktuasi harga pasar pada global.db
export const startMarketInterval = () => {
  if (!global.db) {
    return setTimeout(startMarketInterval, 5000);
  }

  if (!global.db.market) {
    global.db.market = {
      goldPrice: 1500000,
      trend: 'up',
      history: [1500000]
    };
  }

  setInterval(() => {
    const market = global.db.market;
    const isUp = market.trend === 'up';
    const moveUp = Math.random() < (isUp ? 0.6 : 0.4);
    const percentChange = Math.random() * 1.5 + 0.5;
    const multiplier = moveUp ? 1 + percentChange / 100 : 1 - percentChange / 100;

    let newPrice = Math.floor(market.goldPrice * multiplier);
    if (newPrice < 500000) newPrice = 500000;
    if (newPrice > 3000000) newPrice = 3000000;

    market.goldPrice = newPrice;
    market.trend = moveUp ? 'up' : 'down';
    market.history.push(market.goldPrice);
    if (market.history.length > 5) market.history.shift();
  }, 5 * 60 * 1000).unref();
};

export default mapping;

export const {
  cfg,
  plugins,
  retry,
  sessions,
  processedMessages,
  processedRevoke,
  statusReactionCache,
  uniqueViewOnce,
  voHistory,
  gfMediaCache,
  processedMsgs,
  detects,
  approvalData,
  timeoutApproval,
  processedAlarms,
  alarmLogs,
  sentAdzans,
  adzanLogs,
  siderLogs,
  anniversaryUnique,
  siderUnique,
  birthdayUnique,
  activeBotUsers,
  teleBotInstance,
  telePlugins,
  unoPacks,
  timeoutData
} = mapping;

export { SweepCache };
