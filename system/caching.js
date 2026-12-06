// manajemen cache memori berbasis ttl bersama untuk grup dan foto profil
class Caching {
  constructor(cacheTtl = 180000, nullCacheTtl = 60000) {
    this.cache = new Map();
    this.cacheTtl = cacheTtl;
    this.nullCacheTtl = nullCacheTtl;
  }

  setCache(key, value, ttl = this.cacheTtl) {
    this.cache.set(key, {
      value,
      timestamp: Date.now() + ttl
    });
  }

  getCache(key) {
    if (!this.cache.has(key)) return null;
    const entry = this.cache.get(key);
    if (Date.now() < entry.timestamp) {
      return entry.value;
    }
    this.cache.delete(key);
    return null;
  }

  async cacheFunction(key, fetchFn) {
    try {
      const result = await fetchFn();
      if (result === null || result === undefined) {
        const cachedValue = this.getCache(key);
        if (cachedValue !== null) {
          this.setCache(key, cachedValue, this.cacheTtl);
          return cachedValue;
        }
        return result;
      }
      this.setCache(key, result, this.cacheTtl);
      return result;
    } catch (error) {
      console.error('[CACHING ERROR]', error.message);
      return this.getCache(key);
    }
  }
}

const groupCache = new Caching(180000);
const ppCache = new Caching(3600000);

export { groupCache, ppCache };
export default Caching;
