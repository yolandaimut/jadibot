// modul frontend statistik gateway global real-time dengan animasi gulir digit dan glow pulse
const GATEWAY_STATS_ENDPOINT = '/api/gateway/stats';
const ROLL_DIGIT_HEIGHT_EM = 1.15;

const widgetState = {
  isInitialized: false,
  pollTimer: null,
  boundSocket: null,
  lastPayload: null,
  renderedValues: new Map(),
  numericValues: new Map(),
  glowTimers: new Map()
};

// memformat angka bulat ke format pemisah ribuan titik indonesia
function formatIdNumber(rawValue, suffix = '') {
  const safeNum = Math.max(0, Math.round(Number(rawValue) || 0));
  return `${safeNum.toLocaleString('id-ID')}${suffix}`;
}

// membentuk satu kolom reel digit 0 sampai 9 untuk animasi gulir vertikal halus
function createDigitReelElement(initialDigit) {
  const slotEl = document.createElement('span');
  slotEl.className = 'xu-gw-roll-slot';
  slotEl.setAttribute('aria-hidden', 'true');

  const trackEl = document.createElement('span');
  trackEl.className = 'xu-gw-roll-track';
  for (let d = 0; d <= 9; d += 1) {
    const cellEl = document.createElement('span');
    cellEl.className = 'xu-gw-roll-digit';
    cellEl.textContent = String(d);
    trackEl.appendChild(cellEl);
  }

  trackEl.style.transform = `translate3d(0, -${initialDigit * ROLL_DIGIT_HEIGHT_EM}em, 0)`;
  slotEl.appendChild(trackEl);
  return slotEl;
}

// membentuk elemen karakter statis seperti tanda titik ribuan atau simbol plus
function createStaticCharElement(charText) {
  const charEl = document.createElement('span');
  charEl.className = 'xu-gw-roll-static';
  charEl.textContent = charText;
  return charEl;
}

// memicu efek cahaya glow menyala dan kilau shimmer pada angka dan kotak induknya
function triggerCounterGlowEffect(elementId, counterEl) {
  if (!counterEl) return;
  const parentBox = counterEl.closest('.xu-gw-hero-box, .xu-gw-stat-cell');

  const prevTimer = widgetState.glowTimers.get(elementId);
  if (prevTimer) clearTimeout(prevTimer);

  counterEl.classList.remove('xu-gw-glow-burst');
  if (parentBox) parentBox.classList.remove('xu-gw-cell-shimmer');

  // paksa reflow singkat agar animasi selalu berulang penuh saat angka naik berturut-turut
  void counterEl.offsetWidth;

  counterEl.classList.add('xu-gw-glow-burst');
  if (parentBox) parentBox.classList.add('xu-gw-cell-shimmer');

  const cleanupTimer = setTimeout(() => {
    counterEl.classList.remove('xu-gw-glow-burst');
    if (parentBox) parentBox.classList.remove('xu-gw-cell-shimmer');
    widgetState.glowTimers.delete(elementId);
  }, 980);

  widgetState.glowTimers.set(elementId, cleanupTimer);
}

// menggerakkan digit yang berubah secara halus dengan transisi gulir vertikal dan glow pulse
export function animateGatewayCounter(elementId, nextRawValue, { suffix = '' } = {}) {
  const containerEl = document.getElementById(elementId);
  if (!containerEl) return;

  const nextValue = Math.max(0, Math.round(Number(nextRawValue) || 0));
  const formattedText = formatIdNumber(nextValue, suffix);
  const prevFormatted = widgetState.renderedValues.get(elementId);
  const prevNumeric = widgetState.numericValues.get(elementId);
  const hasNumericChanged = prevNumeric === undefined ? nextValue > 0 : nextValue !== prevNumeric;

  containerEl.setAttribute('aria-label', formattedText);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (prefersReducedMotion) {
    containerEl.textContent = formattedText;
    widgetState.renderedValues.set(elementId, formattedText);
    widgetState.numericValues.set(elementId, nextValue);
    return;
  }

  if (prevFormatted === formattedText && containerEl.dataset.rollerReady === '1') {
    return;
  }

  const nextChars = Array.from(formattedText);
  const canReuseSlots =
    containerEl.dataset.rollerReady === '1' &&
    containerEl.children.length === nextChars.length &&
    nextChars.every((ch, idx) => {
      const child = containerEl.children[idx];
      const isDigit = ch >= '0' && ch <= '9';
      return isDigit
        ? child.classList.contains('xu-gw-roll-slot')
        : child.classList.contains('xu-gw-roll-static') && child.textContent === ch;
    });

  if (canReuseSlots) {
    nextChars.forEach((ch, idx) => {
      if (ch < '0' || ch > '9') return;
      const trackEl = containerEl.children[idx]?.firstElementChild;
      if (!trackEl) return;
      const digitNum = Number(ch);
      trackEl.style.transform = `translate3d(0, -${digitNum * ROLL_DIGIT_HEIGHT_EM}em, 0)`;
    });
    widgetState.renderedValues.set(elementId, formattedText);
    widgetState.numericValues.set(elementId, nextValue);
    if (hasNumericChanged) triggerCounterGlowEffect(elementId, containerEl);
    return;
  }

  // bangun ulang reel digit jika panjang digit berubah atau saat render awal
  const fragment = document.createDocumentFragment();
  const pendingTargets = [];

  nextChars.forEach((ch) => {
    if (ch >= '0' && ch <= '9') {
      const targetDigit = Number(ch);
      const startDigit = prevFormatted ? targetDigit : 0;
      const reelEl = createDigitReelElement(startDigit);
      fragment.appendChild(reelEl);
      pendingTargets.push({ trackEl: reelEl.firstElementChild, targetDigit });
    } else {
      fragment.appendChild(createStaticCharElement(ch));
    }
  });

  containerEl.innerHTML = '';
  containerEl.appendChild(fragment);
  containerEl.dataset.rollerReady = '1';
  widgetState.renderedValues.set(elementId, formattedText);
  widgetState.numericValues.set(elementId, nextValue);

  if (!prevFormatted && pendingTargets.length > 0) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        pendingTargets.forEach(({ trackEl, targetDigit }) => {
          if (trackEl) {
            trackEl.style.transform = `translate3d(0, -${targetDigit * ROLL_DIGIT_HEIGHT_EM}em, 0)`;
          }
        });
        if (hasNumericChanged) triggerCounterGlowEffect(elementId, containerEl);
      });
    });
  } else if (hasNumericChanged) {
    triggerCounterGlowEffect(elementId, containerEl);
  }
}

// menerapkan payload statistik gateway global ke seluruh angka kartu bento
export function applyGlobalGatewayStatsPayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  widgetState.lastPayload = payload;

  animateGatewayCounter('gwStatMessagesReceived', payload.totalMessagesReceived);
  animateGatewayCounter('gwStatMessagesSent', payload.totalMessagesSent);
  animateGatewayCounter('gwStatTotalUsers', payload.totalUsers);
  animateGatewayCounter('gwStatTotalFeatures', payload.totalFeatures, { suffix: '+' });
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
