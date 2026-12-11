// modul frontend statistik gateway global real-time dengan animasi gulir digit (odometer rolling)
const GATEWAY_STATS_ENDPOINT = '/api/gateway/stats';
const ROLL_DIGIT_HEIGHT_EM = 1.15;

const widgetState = {
  isInitialized: false,
  clockTimer: null,
  pollTimer: null,
  boundSocket: null,
  lastPayload: null,
  renderedValues: new Map()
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

// menggerakkan digit yang berubah secara halus dengan transisi gulir vertikal
export function animateGatewayCounter(elementId, nextRawValue, { suffix = '' } = {}) {
  const containerEl = document.getElementById(elementId);
  if (!containerEl) return;

  const nextValue = Math.max(0, Math.round(Number(nextRawValue) || 0));
  const formattedText = formatIdNumber(nextValue, suffix);
  const prevFormatted = widgetState.renderedValues.get(elementId);

  containerEl.setAttribute('aria-label', formattedText);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (prefersReducedMotion) {
    containerEl.textContent = formattedText;
    widgetState.renderedValues.set(elementId, formattedText);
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

  if (!prevFormatted && pendingTargets.length > 0) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        pendingTargets.forEach(({ trackEl, targetDigit }) => {
          if (trackEl) {
            trackEl.style.transform = `translate3d(0, -${targetDigit * ROLL_DIGIT_HEIGHT_EM}em, 0)`;
          }
        });
      });
    });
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

  const dotEl = document.getElementById('gwStatLiveDot');
  if (dotEl) {
    dotEl.classList.remove('opacity-40');
    dotEl.classList.add('opacity-100');
  }
}

// memperbarui jam digital real-time zona asia/jakarta pada pil atas kartu
function updateGatewayLiveClockNow() {
  const clockEl = document.getElementById('gwStatLiveClock');
  if (!clockEl) return;

  try {
    const formattedTime = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(new Date()).replaceAll('.', ':');
    clockEl.textContent = formattedTime;
  } catch {
    const now = new Date();
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    const s = String(now.getSeconds()).padStart(2, '0');
    clockEl.textContent = `${h}:${m}:${s}`;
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

  if (!widgetState.clockTimer) {
    updateGatewayLiveClockNow();
    widgetState.clockTimer = setInterval(updateGatewayLiveClockNow, 1000);
  }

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

  // aktifkan polling ringan bila halaman tidak memakai koneksi socket.io (misal login/landing)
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
