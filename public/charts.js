// modul grafik real-time dashboard xu core (velocity, cpu heartbeat, dan trafik 7 hari)
import { MAX_CPU_POINTS, appState, getEl } from './shared.js';

let cpuChartInstance = null;
let trafficChartInstance = null;
let trafficVelocityChartInstance = null;

// mengonversi warna hex aksen ke format rgba untuk gradien area grafik
function hexToRgba(hexColor, alpha) {
  const cleanHex = String(hexColor || '').replace('#', '').trim();
  const fullHex = cleanHex.length === 3 ? cleanHex.split('').map((char) => char + char).join('') : cleanHex;
  const num = parseInt(fullHex, 16);
  if (Number.isNaN(num)) return `rgba(16, 185, 129, ${alpha})`;
  return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

// membaca warna aksen aktif dari variabel css root
function getActiveAccentColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--accent-main').trim() || '#fafafa';
}

// menyusun gradien vertikal halus untuk grafik cpu heartbeat
function buildCpuGradient(ctx, accentHex) {
  const gradient = ctx.createLinearGradient(0, 0, 0, 176);
  gradient.addColorStop(0, hexToRgba(accentHex, 0.32));
  gradient.addColorStop(0.65, hexToRgba(accentHex, 0.08));
  gradient.addColorStop(1, hexToRgba(accentHex, 0.0));
  return gradient;
}

// menginisialisasi grafik garis request velocity real-time
export function initTrafficVelocityChart() {
  const canvas = getEl('trafficVelocityChart');
  if (!canvas || typeof window.Chart === 'undefined' || trafficVelocityChartInstance) return;

  const ctx = canvas.getContext('2d');
  const areaGradient = ctx.createLinearGradient(0, 0, 0, 260);
  areaGradient.addColorStop(0, 'rgba(52, 211, 153, 0.22)');
  areaGradient.addColorStop(0.65, 'rgba(52, 211, 153, 0.05)');
  areaGradient.addColorStop(1, 'rgba(52, 211, 153, 0.0)');

  trafficVelocityChartInstance = new window.Chart(ctx, {
    type: 'line',
    data: {
      labels: ['-18s', '-15s', '-12s', '-9s', '-6s', '-3s', 'Now'],
      datasets: [{
        label: 'Throughput',
        data: [0, 0, 0, 0, 0, 0, 0],
        borderColor: '#34d399',
        borderWidth: 2.4,
        backgroundColor: areaGradient,
        fill: true,
        tension: 0.28,
        pointRadius: 4,
        pointHoverRadius: 6.5,
        pointBackgroundColor: '#34d399',
        pointBorderColor: '#09090b',
        pointBorderWidth: 1.5
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 220 },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: 'rgba(17, 17, 20, 0.96)',
          titleColor: '#a1a1aa',
          bodyColor: '#fafafa',
          borderColor: 'rgba(255, 255, 255, 0.14)',
          borderWidth: 1,
          displayColors: false,
          callbacks: { label: (ctxItem) => `${ctxItem.parsed.y} req / 3s` }
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(255, 255, 255, 0.06)' },
          border: { display: false },
          ticks: { color: 'rgba(161, 161, 170, 0.78)', font: { family: 'JetBrains Mono', size: 10 } }
        },
        y: {
          min: 0,
          max: 3,
          border: { display: false },
          grid: { color: 'rgba(255, 255, 255, 0.07)', drawTicks: false },
          ticks: {
            precision: 0,
            maxTicksLimit: 5,
            color: 'rgba(161, 161, 170, 0.72)',
            font: { family: 'JetBrains Mono', size: 10 }
          }
        }
      }
    }
  });
}

// memperbarui grafik request velocity real-time tanpa top active endpoints di dashboard
export function updateLiveTrafficVelocityUI(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  window._xuLatestTrafficVelocity = snapshot;

  const reqPerSecEl = getEl('liveReqPerSecValue');
  if (reqPerSecEl && snapshot.reqPerSec !== undefined) {
    reqPerSecEl.textContent = Number(snapshot.reqPerSec || 0).toFixed(1);
  }

  const liveContainer = getEl('liveApplicationContainer');
  const isContainerVisible = !liveContainer || !liveContainer.classList.contains('hidden');

  if (getEl('trafficVelocityChart') && isContainerVisible) {
    if (!trafficVelocityChartInstance) initTrafficVelocityChart();

    if (trafficVelocityChartInstance && Array.isArray(snapshot.series)) {
      const numericSeries = snapshot.series.map((val) => Math.max(0, Number(val || 0)));
      const minVal = Math.min(...numericSeries);
      const maxVal = Math.max(...numericSeries);
      const spread = maxVal - minVal;

      const dynamicMin = minVal > 1 && spread > 0 ? Math.max(0, Math.floor(minVal - Math.max(1, spread * 0.15))) : 0;
      const dynamicMax = maxVal === 0 ? 2 : Math.max(dynamicMin + 2, Math.ceil(maxVal + Math.max(1, spread * 0.12)));

      trafficVelocityChartInstance.data.labels = Array.isArray(snapshot.labels)
        ? snapshot.labels
        : ['-18s', '-15s', '-12s', '-9s', '-6s', '-3s', 'Now'];
      trafficVelocityChartInstance.data.datasets[0].data = numericSeries;
      trafficVelocityChartInstance.options.scales.y.min = dynamicMin;
      trafficVelocityChartInstance.options.scales.y.max = dynamicMax;
      trafficVelocityChartInstance.update('active');
    }
  }
}

// menginisialisasi grafik real-time cpu heartbeat
export function initCpuHeartbeatChart() {
  const canvas = getEl('cpuHeartbeatChart');
  if (!canvas || typeof window.Chart === 'undefined' || cpuChartInstance) return;

  const ctx = canvas.getContext('2d');
  const accentColor = getActiveAccentColor();

  cpuChartInstance = new window.Chart(ctx, {
    type: 'line',
    data: {
      labels: Array(MAX_CPU_POINTS).fill(''),
      datasets: [{
        label: 'CPU %',
        data: Array(MAX_CPU_POINTS).fill(0),
        borderColor: accentColor,
        borderWidth: 2.2,
        backgroundColor: buildCpuGradient(ctx, accentColor),
        fill: true,
        tension: 0.22,
        pointRadius: 0,
        pointHoverRadius: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 200 },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: {
        x: { display: false },
        y: {
          min: 0,
          max: 15,
          border: { display: false },
          grid: { color: 'rgba(255, 255, 255, 0.07)', drawTicks: false },
          ticks: {
            maxTicksLimit: 4,
            color: 'rgba(161, 161, 170, 0.65)',
            font: { family: 'JetBrains Mono', size: 9 },
            callback: (val) => `${Math.round(val)}%`
          }
        }
      }
    }
  });
}

// memasukkan satu titik metrik cpu, ram, dan ukuran volume disk ke grafik real-time
export function pushSystemMetricsPoint(payload) {
  if (!getEl('cpuHeartbeatChart')) return;
  const cpuPercentage = typeof payload === 'number' ? payload : (payload?.usage ?? 0);

  if (cpuChartInstance) {
    const clampedValue = Math.max(0, Math.min(100, Number(cpuPercentage) || 0));
    const dataset = cpuChartInstance.data.datasets[0];
    cpuChartInstance.data.labels.shift();
    cpuChartInstance.data.labels.push('');
    dataset.data.shift();
    dataset.data.push(clampedValue);

    const peakCpu = Math.max(...dataset.data, 1);
    const floorCpu = Math.min(...dataset.data);
    const cpuSpread = peakCpu - floorCpu;
    const nextMin = floorCpu > 4 && cpuSpread > 0 ? Math.max(0, Math.floor(floorCpu - Math.max(1.5, cpuSpread * 0.2))) : 0;
    const nextMax = Math.min(100, Math.max(nextMin + 4, Math.ceil(peakCpu * 1.18)));

    cpuChartInstance.options.scales.y.min = nextMin;
    cpuChartInstance.options.scales.y.max = nextMax;
    cpuChartInstance.update('none');

    const valueEl = getEl('cpuUsageValue');
    const sourceEl = getEl('cpuSourceBadge');
    if (valueEl) valueEl.textContent = `${clampedValue.toFixed(1)}%`;
    if (sourceEl) {
      sourceEl.textContent = 'LIVE';
      sourceEl.className = 'px-1.5 py-0.5 rounded accent-soft-bg accent-text border accent-border';
    }
  }

  if (payload && typeof payload === 'object') {
    const ramEl = getEl('ramUsageValue');
    const diskEl = getEl('volumeDiskValue');
    if (ramEl && payload.ramRssMb !== undefined) {
      ramEl.textContent = `${payload.ramRssMb} MB`;
      ramEl.title = `Heap: ${payload.ramHeapMb} MB / Total OS: ${payload.ramTotalMb} MB`;
    }
    if (diskEl && payload.volumeSizeLabel) diskEl.textContent = payload.volumeSizeLabel;
  }
}

// menginisialisasi grafik batang trafik 7 hari dengan warna hijau masuk dan merah keluar
export function initTrafficHistoryChart() {
  const canvas = getEl('trafficHistoryChart');
  if (!canvas || typeof window.Chart === 'undefined' || trafficChartInstance) return;

  trafficChartInstance = new window.Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: [],
      datasets: [
        { label: 'Masuk', data: [], backgroundColor: '#10b981', borderColor: '#059669', borderRadius: 5 },
        { label: 'Keluar', data: [], backgroundColor: '#ef4444', borderColor: '#dc2626', borderRadius: 5 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: true,
          labels: { color: '#a1a1aa', boxWidth: 10, font: { family: 'JetBrains Mono', size: 9 } }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: 'rgba(161, 161, 170, 0.7)', font: { family: 'JetBrains Mono', size: 9 } } },
        y: { beginAtZero: true, border: { display: false }, grid: { color: 'rgba(255, 255, 255, 0.06)' }, ticks: { precision: 0, color: 'rgba(161, 161, 170, 0.6)', font: { family: 'JetBrains Mono', size: 9 } } }
      }
    }
  });
}

// memperbarui deret data grafik trafik 7 hari terakhir
export function updateTrafficHistoryChart(trafficInput) {
  const canvas = getEl('trafficHistoryChart');
  if (!canvas) return;
  if (Array.isArray(trafficInput)) {
    appState.latestTrafficSeries = trafficInput;
  }
  if (!trafficChartInstance) initTrafficHistoryChart();
  if (!trafficChartInstance || !trafficInput) return;

  if (Array.isArray(trafficInput)) {
    trafficChartInstance.data.labels = trafficInput.map((item) => item.label || String(item.date || '').slice(5));
    trafficChartInstance.data.datasets[0].data = trafficInput.map((item) => Number(item.in || 0));
    trafficChartInstance.data.datasets[1].data = trafficInput.map((item) => Number(item.out || 0));
    trafficChartInstance.update('none');
    return;
  }

  if (typeof trafficInput === 'object') {
    const keys = Object.keys(trafficInput).sort();
    trafficChartInstance.data.labels = keys.map((dateKey) => dateKey.slice(5));
    trafficChartInstance.data.datasets[0].data = keys.map((dateKey) => Number(trafficInput[dateKey]?.in || 0));
    trafficChartInstance.data.datasets[1].data = keys.map((dateKey) => Number(trafficInput[dateKey]?.out || 0));
    trafficChartInstance.update('none');
  }
}

// memastikan seluruh grafik terinisialisasi dan menyesuaikan ulang ukuran setelah elemen tampil
export function ensureAndResizeDashboardCharts(initialVelocitySnapshot = null, trafficSeries = null) {
  if (!trafficVelocityChartInstance) initTrafficVelocityChart();
  else trafficVelocityChartInstance.resize();

  if (!cpuChartInstance) initCpuHeartbeatChart();
  else cpuChartInstance.resize();

  const trafficCanvas = getEl('trafficHistoryChart');
  const isTrafficVisible = Boolean(trafficCanvas && trafficCanvas.offsetParent !== null);
  if (isTrafficVisible) {
    if (!trafficChartInstance) initTrafficHistoryChart();
    else trafficChartInstance.resize();
  }

  if (initialVelocitySnapshot) updateLiveTrafficVelocityUI(initialVelocitySnapshot);
  if (Array.isArray(trafficSeries)) updateTrafficHistoryChart(trafficSeries);
  else if (isTrafficVisible && Array.isArray(appState.latestTrafficSeries)) {
    updateTrafficHistoryChart(appState.latestTrafficSeries);
  }
}

// menyesuaikan ulang ukuran seluruh grafik yang sedang terlihat
export function resizeDashboardCharts() {
  const velocityCanvas = getEl('trafficVelocityChart');
  if (trafficVelocityChartInstance && velocityCanvas && velocityCanvas.offsetParent !== null) {
    trafficVelocityChartInstance.resize();
  }
  const cpuCanvas = getEl('cpuHeartbeatChart');
  if (cpuChartInstance && cpuCanvas && cpuCanvas.offsetParent !== null) {
    cpuChartInstance.resize();
  }
  const trafficCanvas = getEl('trafficHistoryChart');
  if (trafficCanvas && trafficCanvas.offsetParent !== null) {
    if (!trafficChartInstance) initTrafficHistoryChart();
    if (trafficChartInstance) {
      trafficChartInstance.resize();
      if (Array.isArray(appState.latestTrafficSeries)) {
        updateTrafficHistoryChart(appState.latestTrafficSeries);
      }
    }
  }
}
