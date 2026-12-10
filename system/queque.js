// manajer antrean pesan sequential terisolasi per sesi dan per ruang chat dengan pengaman memori
class Queue {
  constructor(options = {}) {
    this.queues = new Map();
    this.processing = new Map();
    this.maxQueueSize = Math.max(5, Number(options.maxQueueSize || 20));
    this.itemTimeoutMs = Math.max(5000, Number(options.itemTimeoutMs || 45000));
  }

  // menambahkan item ke antrean dengan batas maksimal agar aman dari memory leak saat spam
  add(id, item) {
    const key = String(id || '').trim();
    if (!key) return false;

    let list = this.queues.get(key);
    if (!list) {
      list = [];
      this.queues.set(key, list);
      this.processing.set(key, false);
    }

    if (list.length >= this.maxQueueSize) {
      list.shift();
    }

    list.push({
      payload: item,
      enqueuedAt: Date.now()
    });
    return true;
  }

  // memeriksa apakah antrean untuk kunci tertentu kosong
  isEmpty(id) {
    const list = this.queues.get(String(id || '').trim());
    return !list || list.length === 0;
  }

  // memeriksa apakah antrean untuk kunci tertentu sedang diproses
  isProcessing(id) {
    return Boolean(this.processing.get(String(id || '').trim()));
  }

  // membatalkan dan membersihkan seluruh antrean milik satu sesi bot saat logout atau restart
  clearPrefix(prefix) {
    const cleanPrefix = String(prefix || '').trim();
    if (!cleanPrefix) return 0;
    let cleared = 0;
    for (const key of Array.from(this.queues.keys())) {
      if (key.startsWith(cleanPrefix)) {
        this.queues.delete(key);
        this.processing.delete(key);
        cleared += 1;
      }
    }
    return cleared;
  }

  // mengambil ringkasan ukuran antrean aktif untuk pemantauan beban
  getStats() {
    let totalPending = 0;
    for (const list of this.queues.values()) {
      totalPending += list.length;
    }
    return {
      activeBuckets: this.queues.size,
      totalPending
    };
  }

  // memproses antrean secara berurutan dengan timeout per item, drop pesan basi, dan jeda aman
  async processQueue(id, callback, delayMs = 0, opts = {}) {
    const key = String(id || '').trim();
    if (!key || this.processing.get(key) || this.isEmpty(key)) return;

    const maxAgeMs = Number(opts.maxAgeMs ?? 45000);
    const timeoutMs = Math.max(5000, Number(opts.itemTimeoutMs ?? this.itemTimeoutMs));
    this.processing.set(key, true);

    try {
      while (!this.isEmpty(key)) {
        const list = this.queues.get(key);
        if (!list || list.length === 0) break;

        const entry = list[0];
        const isStale = maxAgeMs > 0 && Date.now() - entry.enqueuedAt > maxAgeMs;

        try {
          if (!isStale) {
            await Promise.race([
              Promise.resolve(callback(entry.payload)),
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`Queue item timeout > ${timeoutMs}ms`)), timeoutMs)
              )
            ]);
          }
        } catch (error) {
          console.error(`[QUEUE ERROR] Memproses item untuk ID ${key}:`, error?.message || error);
        } finally {
          const activeList = this.queues.get(key);
          if (activeList && activeList.length > 0) {
            activeList.shift();
          }
        }

        if (delayMs > 0 && !this.isEmpty(key)) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    } finally {
      if (this.isEmpty(key)) {
        this.queues.delete(key);
        this.processing.delete(key);
      } else {
        this.processing.set(key, false);
      }
    }
  }
}

export default Queue;