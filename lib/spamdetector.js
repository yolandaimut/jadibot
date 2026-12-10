// detektor anti-spam terisolasi per sesi bot dengan pembersihan memori berkala
import mapping from '../system/mapping.js';

class SpamDetection {
  constructor() {
    this.senderData = new Map();
    this.warningData = new Map();
    this.lastActivity = new Map();

    setInterval(() => {
      const now = Date.now();
      const idleCutoff = 10 * 60 * 1000;
      for (const [key, lastTs] of this.lastActivity.entries()) {
        if (now - lastTs > idleCutoff) {
          this.senderData.delete(key);
          this.warningData.delete(key);
          this.lastActivity.delete(key);
        }
      }
    }, 120000).unref();
  }

  // memeriksa frekuensi pesan per kunci sesi+pengirim dengan parameter adaptif
  detectSpam(senderKey, customOpts = {}) {
    const key = String(senderKey || '').trim();
    if (!key) return { status: 'safe', warning: 0 };

    const cfgSpam = mapping.cfg?.spam || {};
    const limit = Math.max(2, Number(customOpts.limit ?? cfgSpam.limit ?? 5) || 5);
    const cooldownMs = Math.max(3, Number(customOpts.cooldown ?? cfgSpam.cooldown ?? 10) || 10) * 1000;
    const maxWarnings = Math.max(1, Number(customOpts.maxWarnings ?? cfgSpam.warning ?? 3) || 3);

    const now = Date.now();
    this.lastActivity.set(key, now);

    const prevTimestamps = this.senderData.get(key) || [];
    const recentTimestamps = prevTimestamps.filter((ts) => now - ts <= cooldownMs);
    recentTimestamps.push(now);

    const currentWarnings = Number(this.warningData.get(key) || 0);

    if (recentTimestamps.length > limit) {
      const nextWarnings = currentWarnings + 1;
      this.senderData.set(key, []);

      if (nextWarnings >= maxWarnings) {
        this.warningData.set(key, 0);
        return { status: 'blocked', warning: nextWarnings };
      }

      this.warningData.set(key, nextWarnings);
      return { status: 'warning', warning: nextWarnings };
    }

    this.senderData.set(key, recentTimestamps);
    return { status: 'safe', warning: currentWarnings };
  }

  // mereset seluruh catatan spam milik satu sesi bot saat logout atau restart
  clearSession(ownerUserId) {
    const prefix = `${String(ownerUserId || '').trim()}:`;
    if (prefix === ':') return;
    for (const key of Array.from(this.lastActivity.keys())) {
      if (key.startsWith(prefix)) {
        this.senderData.delete(key);
        this.warningData.delete(key);
        this.lastActivity.delete(key);
      }
    }
  }
}

const spamDetector = new SpamDetection();
export default spamDetector;