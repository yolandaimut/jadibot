// modul frontend statistik gateway global real-time dengan animasi count-up mulus, text glow, dan border glow
const GATEWAY_STATS_ENDPOINT = '/api/gateway/stats';
const COUNT_ANIMATION_DURATION_MS = 680;

const widgetState = {
  isInitialized: false,
  pollTimer: null,
  boundSocket: null,
  lastPayload: null,
  currentValues: new Map(),
  activeFrames: new Map(),
  glowTimers: new Map(),
  cardGlowTimer: null
};

// memformat angka bulat ke format pemisah ribuan titik indonesia
function formatIdNumber(rawValue, suffix = '') {
  const safeNum = Math.max(0, Math.round(Number(rawValue) || 0));
  return `${safeNum.toLocaleString('id-ID')}${suffix}`;
}

// kurva easing halus untuk pergerakan lonjakan angka real-time
function easeOutQuart(progress) {
  return 1 - Math.pow(1 - progress, 4);
}

// memicu efek pendar cahaya text-shadow murni pada angka statistik gateway saat berubah
function triggerNumberTextGlow(elementId, targetEl) {
  if (!targetEl) return;

  const prevTimer = widgetState.glowTimers.get(elementId);
  if (prevTimer) clearTimeout(prevTimer);

  targetEl.classList.remove('xu-gw-glow-active', 'xu-session-num-glow');
  void targetEl.offsetWidth;
  targetEl.classList.add('xu-gw-glow-active', 'xu-session-num-glow');

  const cleanupTimer = setTimeout(() => {
    targetEl.classList.remove('xu-gw-glow-active', 'xu-session-num-glow');
    widgetState.glowTimers.delete(elementId);
  }, 1150);

  widgetState.glowTimers.set(elementId, cleanupTimer);
}

// memicu efek cahaya bingkai dan shimmer sweep pada kartu statistik gateway saat angka melonjak
function triggerCardBorderGlow() {
  const cardEl = document.getElementById('gwStatBentoCard');
  if (!cardEl) return;

  if (widgetState.cardGlowTimer) clearTimeout(widgetState.cardGlowTimer);

  cardEl.classList.remove('xu-gw-card-glow-active', 'xu-gw-card-shimmer');
  void cardEl.offsetWidth;
  cardEl.classList.add('xu-gw-card-glow-active', 'xu-gw-card-shimmer');

  widgetState.cardGlowTimer = setTimeout(() => {
    cardEl.classList.remove('xu-gw-card-glow-active', 'xu-gw-card-shimmer');
    widgetState.cardGlowTimer = null;
  }, 1200);
}

// menggerakkan angka naik atau turun secara halus dengan format ribuan titik tanpa kliping kotak
export function animateGatewayCounter(elementId, nextRawValue, { suffix = '' } = {}) {
  const containerEl = document.getElementById(elementId);
  if (!containerEl) return false;

  const nextValue = Math.max(0, Math.round(Number(nextRawValue) || 0));
  const hasPrev = widgetState.currentValues.has(elementId);
  const prevValue = hasPrev ? widgetState.currentValues.get(elementId) : null;

  if (hasPrev && prevValue === nextValue) {
    return false;
  }

  const runningFrame = widgetState.activeFrames.get(elementId);
  if (runningFrame) {
    cancelAnimationFrame(runningFrame);
    widgetState.activeFrames.delete(elementId);
  }

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (prefersReducedMotion) {
    const finalText = formatIdNumber(nextValue, suffix);
    containerEl.textContent = finalText;
    containerEl.setAttribute('aria-label', finalText);
    widgetState.currentValues.set(elementId, nextValue);
    return true;
  }

  // tentukan nilai awal transisi agar animasi saat initial load tetap terasa halus dan natural
  const startValue = hasPrev
    ? prevValue
    : Math.max(0, nextValue - Math.min(35, Math.max(1, Math.round(nextValue * 0.04))));

  widgetState.currentValues.set(elementId, nextValue);

  if (startValue === nextValue) {
    const exactText = formatIdNumber(nextValue, suffix);
    containerEl.textContent = exactText;
    containerEl.setAttribute('aria-label', exactText);
    return false;
  }

  triggerNumberTextGlow(elementId, containerEl);

  const startedAt = performance.now();
  const delta = nextValue - startValue;

  const stepFrame = (nowMs) => {
    const elapsed = nowMs - startedAt;
    const rawProgress = Math.min(1, elapsed / COUNT_ANIMATION_DURATION_MS);
    const easedProgress = easeOutQuart(rawProgress);
    const currentDisplayNum = rawProgress >= 1
      ? nextValue
      : Math.round(startValue + delta * easedProgress);

    const formattedNow = formatIdNumber(currentDisplayNum, suffix);
    if (containerEl.textContent !== formattedNow) {
      containerEl.textContent = formattedNow;
    }

    if (rawProgress < 1) {
      const nextFrameId = requestAnimationFrame(stepFrame);
      widgetState.activeFrames.set(elementId, nextFrameId);
    } else {
      containerEl.setAttribute('aria-label', formattedNow);
      widgetState.activeFrames.delete(elementId);
    }
  };

  const frameId = requestAnimationFrame(stepFrame);
  widgetState.activeFrames.set(elementId, frameId);
  return true;
}

// menerapkan payload statistik gateway global ke seluruh angka dan memicu border glow kartu bila ada perubahan
export function applyGlobalGatewayStatsPayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  widgetState.lastPayload = payload;

  const changedReceived = animateGatewayCounter('gwStatMessagesReceived', payload.totalMessagesReceived);
  const changedSent = animateGatewayCounter('gwStatMessagesSent', payload.totalMessagesSent);
  const changedUsers = animateGatewayCounter('gwStatTotalUsers', payload.totalUsers);
  const changedFeatures = animateGatewayCounter('gwStatTotalFeatures', payload.totalFeatures, { suffix: '+' });

  if (changedReceived || changedSent || changedUsers || changedFeatures) {
    triggerCardBorderGlow();
  }
}

// mengambil data awal atau polling statistik gateway global dari endpoint http
export async function fetchGlobalGatewayStatsOnce() {
  try {
    const response = await fetch(GATEWAY_STATS_ENDPOINT, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin'
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    if (data?.isSuccess && data.stats) {
      applyGlobalGatewayStatsPayload(data.stats);
      return data.stats;
    }
  } catch {
    // abaikan gangguan jaringan sementara
  }
  return null;
}

// menginisialisasi kartu statistik gateway global baik lewat socket.io maupun polling http
export function initGlobalGatewayStatsWidget({ socket = null, pollIntervalMs = 5000 } = {}) {
  const sectionEl = document.getElementById('globalGatewayStatsSection');
  if (!sectionEl) return;

  if (socket && widgetState.boundSocket !== socket) {
    widgetState.boundSocket = socket;
    socket.on('gateway:stats:update', (statsPayload) => {
      applyGlobalGatewayStatsPayload(statsPayload);
    });
    socket.on('connect', () => {
      socket.emit('gateway:stats:request');
    });
    if (socket.connected) {
      socket.emit('gateway:stats:request');
    }
  }

  if (widgetState.isInitialized) return;
  widgetState.isInitialized = true;

  fetchGlobalGatewayStatsOnce();

  if (!socket) {
    widgetState.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchGlobalGatewayStatsOnce();
      }
    }, Math.max(3000, Number(pollIntervalMs) || 5000));
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (widgetState.boundSocket && widgetState.boundSocket.connected) {
      widgetState.boundSocket.emit('gateway:stats:request');
    } else {
      fetchGlobalGatewayStatsOnce();
    }
  });
}

// jalankan otomatis pada halaman standalone (seperti login.html) bila belum diinisialisasi modul lain
if (typeof document !== 'undefined') {
  const autoBootStandalone = () => {
    const sectionEl = document.getElementById('globalGatewayStatsSection');
    if (!sectionEl || widgetState.isInitialized) return;
    const isStandalone = sectionEl.getAttribute('data-standalone-poll') === 'true';
    if (isStandalone) {
      initGlobalGatewayStatsWidget({ socket: null, pollIntervalMs: 4000 });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoBootStandalone);
  } else {
    autoBootStandalone();
  }
}
