// modul utama halaman dashboard xu core (koneksi baileys, konsol, notifikasi, grafik, dan navigasi workspace)
import {
  READ_ANNOUNCEMENTS_STORAGE_KEY,
  appState,
  applyCachedUiBootHintImmediately,
  applyProfileIdentityToHeader,
  checkExclusiveAdminUser,
  copyTextToClipboard,
  escapeHtmlString,
  exposeToWindow,
  fetchCurrentProfileSettings,
  flashCopyButtonCheckmark,
  formatWibDateTime,
  formatWibTimeOnly,
  getEl,
  getSocketClient,
  initGlobalViewportClickSpark,
  initHeaderBrandTextCanvas,
  safeExecute,
  saveUiBootHint,
  showCyberToast,
  showTopToast,
  syncHeaderDropdownRoleHexBadge,
  toggleModalVisibility,
  updateButtonGroupState
} from './shared.js';
import {
  ensureAndResizeDashboardCharts,
  pushSystemMetricsPoint,
  resizeDashboardCharts,
  updateLiveTrafficVelocityUI,
  updateTrafficHistoryChart
} from './charts.js';
import {
  bindManageSocketListeners,
  initDeveloperIdeObservers,
  populateSettingsForm,
  renderCommandDirectoryList,
  renderFeatureCatalogUI,
  renderGatewayKeyUI,
  renderPluginsList,
  renderScheduledMessagesGrid,
  renderVisualAutoReplyRules,
  renderWebhookDeliveryLogs,
  requestManagedEntities,
  selectPluginForEditing,
  setPillSwitchState,
  setRefreshSpinState,
  setupBroadcastTemplatePreviewListener,
  setupCodeEditorEnhancements,
  syncGatewayAndWebhookAvailability,
  updateAiPersonaBadgesUI,
  updateCodeInspectorReport,
  updateWorkspaceSessionLabelUI
} from './manage.js';
import {
  closeCreateBotWizardModal,
  closeRestoreBackupModal,
  initDashboardUiEnhancements,
  openManageSubTab,
  renderHomeCapabilitiesShowcase,
  renderPairingCodeInAllPanels,
  renderQrCodeInAllPanels,
  showConnectionPanelState,
  stopAuthCountdownTimer,
  syncConnectionControlsUI,
  syncHomeProfileAndInstanceUI,
  toggleHamburgerDrawer,
  updateInstanceUptimeDisplay
} from './dashboard-ui.js';
import { initXuCsAiWidget } from './csai.js';
import { initGlobalGatewayStatsWidget } from './gateway-stats.js';

let vaultStatusPollTimer = null;
let isVaultStatusFetching = false;
let vaultStatusPollAttempts = 0;
let lastVaultStatusFetchAtMs = 0;

const sessionCounterValues = new Map();
const sessionCounterFrames = new Map();

// memperbarui durasi aktif bot pada statistik sesi dan kartu instans bot
export function updateBotUptimeDisplayNow() {
  const uptimeEl = getEl('statBotUptime');
  const liveDotEl = getEl('sessionStatLiveDot');
  const isOnline = appState.currentConnectionStatus === 'CONNECTED';

  if (liveDotEl) {
    liveDotEl.setAttribute('data-online', isOnline ? 'true' : 'false');
  }

  if (!isOnline) {
    if (uptimeEl) uptimeEl.textContent = '00:00:00';
    updateInstanceUptimeDisplay('00:00:00');
    return;
  }

  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - appState.botStartTimeMs) / 1000));
  const hours = String(Math.floor(elapsedSeconds / 3600)).padStart(2, '0');
  const minutes = String(Math.floor((elapsedSeconds % 3600) / 60)).padStart(2, '0');
  const seconds = String(elapsedSeconds % 60).padStart(2, '0');
  const formatted = `${hours}:${minutes}:${seconds}`;

  if (uptimeEl) uptimeEl.textContent = formatted;
  updateInstanceUptimeDisplay(formatted);
}

// menyinkronkan indikator pesan belum dibaca pada tombol navigasi chat
function syncDashboardChatUnreadBadge() {
  const validDmUnread = Array.isArray(appState.dmRoomsListCache)
    ? appState.dmRoomsListCache.reduce((sum, room) => {
        if (!room || !room.peerUserId) return sum;
        return sum + Math.max(0, Number(room.unreadCount || 0));
      }, 0)
    : 0;

  const validWaUnread = Array.isArray(appState.waLiveInboxCache)
    ? appState.waLiveInboxCache.reduce((sum, chat) => {
        const jid = String(chat?.jid || '').trim();
        if (!jid) return sum;
        const hasMsgs = Array.isArray(chat.messages) && chat.messages.length > 0;
        if (!hasMsgs && !String(chat.lastMessage || '').trim()) return sum;
        return sum + Math.max(0, Number(chat.unreadCount || 0));
      }, 0)
    : 0;

  const totalUnread = validDmUnread + validWaUnread;
  const unreadLabel = totalUnread > 99 ? '99+' : String(totalUnread);

  const fabBadge = getEl('floatingChatUnreadBadge');
  if (fabBadge) {
    if (totalUnread > 0) {
      fabBadge.textContent = unreadLabel;
      fabBadge.classList.remove('hidden');
    } else {
      fabBadge.textContent = '0';
      fabBadge.classList.add('hidden');
    }
  }
}

// membuka halaman chat secara seamless agar mode layar penuh tidak terputus
export function openLiveChatFullscreen(defaultMode = 'community') {
  if (typeof window.openSeamlessChatOverlay === 'function') {
    window.openSeamlessChatOverlay(defaultMode);
    return;
  }
  window.location.href = defaultMode === 'inbox' ? '/chat?tab=inbox' : '/chat';
}

// memasang pintasan tombol escape untuk menutup drawer dan seluruh modal dashboard
function setupDashboardHotkeys() {
  document.addEventListener('keydown', (event) => {
    if (String(event.key || '').toLowerCase() !== 'escape') return;

    toggleHamburgerDrawer(false);
    closeCreateBotWizardModal();
    closeRestoreBackupModal();
    toggleModalVisibility('backupSuccessModal', false);
    toggleModalVisibility('quickOwnerModal', false);
    toggleModalVisibility('quickBotTypeModal', false);
    toggleModalVisibility('quickBotNumberModal', false);
    toggleModalVisibility('quickConnectMethodModal', false);
    window.closeProfileSettingsModal?.();
    closeAnnouncementCenterModal();
    closeRenewModal();
    closeVoucherRedeemModal();
    closeAccountSecurityModal();
    closeLogoutConfirmationModal();
    closeSessionActionConfirmModal();
    window.closeDeleteUserModal?.();
    window.closeFeatureSuggestionModal?.();
    toggleModalVisibility('groupVisualConfigModal', false);
  });
}

// membaca himpunan id pengumuman yang sudah dibaca dari localStorage
function getReadAnnouncementIdsSet() {
  try {
    const raw = JSON.parse(localStorage.getItem(READ_ANNOUNCEMENTS_STORAGE_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

// menyimpan himpunan id pengumuman yang sudah dibaca ke localStorage
function saveReadAnnouncementIdsSet(idSet) {
  try {
    localStorage.setItem(READ_ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(Array.from(idSet).slice(-100)));
  } catch {}
}

// memilih warna badge kategori pengumuman
function getCategoryBadgeStyle(category) {
  const normalized = String(category || 'INFO').toUpperCase();
  const map = {
    INFO: 'bg-sky-500/15 text-sky-300 border border-sky-500/30',
    SUCCESS: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30',
    WARN: 'bg-amber-500/15 text-amber-300 border border-amber-500/30',
    DANGER: 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
  };
  return { label: map[normalized] ? normalized : 'INFO', cls: map[normalized] || map.INFO };
}

// merender daftar pengumuman resmi dan lencana jumlah belum dibaca
export function renderAnnouncementsCenterUI(listInput) {
  if (Array.isArray(listInput)) appState.announcementsCache = listInput;

  const readSet = getReadAnnouncementIdsSet();
  const unreadCount = appState.announcementsCache.filter((item) => !readSet.has(item.id)).length;
  const badgeEl = getEl('announcementUnreadBadge');

  if (badgeEl) {
    if (unreadCount > 0) {
      badgeEl.textContent = unreadCount > 9 ? '9+' : String(unreadCount);
      badgeEl.classList.remove('hidden');
    } else {
      badgeEl.classList.add('hidden');
    }
  }

  const modalListEl = getEl('announcementModalList');
  if (modalListEl) {
    if (appState.announcementsCache.length === 0) {
      modalListEl.innerHTML = '<div class="rounded-xl bg-[#111726] border border-dashed border-slate-800 p-4 text-center text-[11px] text-slate-500 font-mono-code">Belum ada pemberitahuan resmi saat ini.</div>';
    } else {
      modalListEl.innerHTML = appState.announcementsCache.map((item) => {
        const badge = getCategoryBadgeStyle(item.category);
        const isUnread = !readSet.has(item.id);
        return `
          <article class="rounded-xl bg-[#111726] border ${isUnread ? 'border-sky-500/35' : 'border-slate-800/90 opacity-85'} p-3 space-y-1.5 transition-all">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <span class="px-2 py-0.5 rounded font-mono-code text-[9px] font-bold uppercase tracking-wider ${badge.cls}">${badge.label}</span>
                ${isUnread ? '<span class="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse"></span>' : ''}
              </div>
            </div>
            <p class="text-[10px] font-mono-code text-slate-400 leading-none pt-0.5">${escapeHtmlString(formatWibDateTime(item.createdAt))}</p>
            <h4 class="text-xs font-bold text-white leading-snug">${escapeHtmlString(item.title || 'Pengumuman / Update Panel')}</h4>
            <div class="text-[11px] text-slate-300 leading-snug whitespace-pre-wrap break-words [overflow-wrap:anywhere]">${escapeHtmlString(item.text)}</div>
          </article>
        `;
      }).join('');
    }
  }
}

// menormalisasi payload pengumuman lama maupun array ke pusat pemberitahuan
function renderGlobalAnnouncementBanner(announcementPayload) {
  if (Array.isArray(announcementPayload)) {
    renderAnnouncementsCenterUI(announcementPayload);
    return;
  }
  if (announcementPayload && typeof announcementPayload === 'object') {
    const cleanText = String(announcementPayload.text || '').trim();
    if (!cleanText) {
      renderAnnouncementsCenterUI([]);
      return;
    }
    const updatedAt = Number(announcementPayload.updatedAt || Date.now());
    const legacyItem = {
      id: `ann_legacy_${updatedAt}`,
      title: String(announcementPayload.title || 'Pengumuman / Update Panel'),
      category: String(announcementPayload.level || announcementPayload.category || 'INFO').toUpperCase(),
      text: cleanText,
      createdAt: updatedAt
    };
    const existingWithoutLegacy = appState.announcementsCache.filter((item) => !String(item.id || '').startsWith('ann_legacy_'));
    const existsSameText = existingWithoutLegacy.some((item) => item.text === legacyItem.text);
    renderAnnouncementsCenterUI(existsSameText ? existingWithoutLegacy : [legacyItem, ...existingWithoutLegacy]);
    return;
  }
  renderAnnouncementsCenterUI(appState.announcementsCache);
}

// membuka dan menutup modal pusat pemberitahuan
export function openAnnouncementCenterModal() {
  syncBrowserNotifLabel();
  renderAnnouncementsCenterUI(appState.announcementsCache);
  toggleModalVisibility('announcementCenterModal', true);
}

export function closeAnnouncementCenterModal() {
  toggleModalVisibility('announcementCenterModal', false);
}

// menandai seluruh pengumuman saat ini sudah dibaca
export function markAllAnnouncementsAsRead() {
  const readSet = getReadAnnouncementIdsSet();
  appState.announcementsCache.forEach((item) => readSet.add(item.id));
  saveReadAnnouncementIdsSet(readSet);
  renderAnnouncementsCenterUI(appState.announcementsCache);
  showCyberToast('Notifikasi', 'Semua pemberitahuan ditandai sudah dibaca.', 'info');
}

// mengonversi kunci publik vapid base64url menjadi Uint8Array
function convertVapidKeyToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// mendaftarkan service worker dan mengirim subscription web push ke server
async function registerAndSubscribeWebPush(sendWelcomePush = false) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Browser ini tidak mendukung Web Push Service Worker.');
  }

  const keyRes = await fetch('/api/push/public-key', { credentials: 'same-origin' });
  const keyData = await keyRes.json().catch(() => ({}));
  if (!keyRes.ok || !keyData.publicKey) {
    throw new Error('Gagal mengambil kunci publik Web Push dari server.');
  }

  const registration = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: convertVapidKeyToUint8Array(keyData.publicKey)
    });
  }

  const saveRes = await fetch('/api/push/subscribe', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subscription: subscription.toJSON(),
      sendWelcomePush
    })
  });
  const saveData = await saveRes.json().catch(() => ({}));
  if (!saveRes.ok || !saveData.isSuccess) {
    throw new Error(saveData.errorMessage || 'Gagal menyimpan langganan Web Push.');
  }
  return subscription;
}

// menyinkronkan status tombol notifikasi dan memastikan langganan push tetap terdaftar
export function syncBrowserNotifLabel() {
  const modalBtn = getEl('modalEnableNotifBtn');
  const isGranted = typeof Notification !== 'undefined' && Notification.permission === 'granted';

  if (modalBtn) {
    modalBtn.textContent = isGranted ? 'Aktif' : 'Aktifkan';
    modalBtn.className = isGranted
      ? 'px-3 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 font-bold text-[11px] shrink-0'
      : 'px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-[11px] shrink-0 transition-all active:scale-95';
  }

  if (isGranted && !window._xuAutoPushSynced) {
    window._xuAutoPushSynced = true;
    registerAndSubscribeWebPush(false).catch(() => {});
  }
}

// meminta izin notifikasi dan mengaktifkan langganan web push di perangkat ini
export async function requestBrowserNotificationPermission() {
  if (typeof Notification === 'undefined') {
    showCyberToast('Tidak Didukung', 'Browser Anda tidak mendukung notifikasi.', 'danger');
    return;
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    syncBrowserNotifLabel();
    showCyberToast('Izin Ditolak', 'Aktifkan izin notifikasi di setelan browser Anda.', 'danger');
    return;
  }

  try {
    await registerAndSubscribeWebPush(true);
    syncBrowserNotifLabel();
    showCyberToast('Web Push Aktif', 'Notifikasi pengumuman & alert putus bot sudah aktif.', 'success');
  } catch (pushErr) {
    showCyberToast('Gagal Aktivasi Push', pushErr.message, 'danger');
  }
}

// mengirim notifikasi fallback lokal bila bot terputus saat tab di latar belakang
function notifyBotDisconnectIfAllowed(reasonText) {
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
    navigator.serviceWorker?.getRegistration?.('/sw.js').then((reg) => {
      reg?.showNotification?.('Xu Core — Koneksi Terputus', {
        body: reasonText || 'Sesi WhatsApp Anda terputus. Buka dashboard untuk memeriksa.',
        tag: 'xucore_disconnect_fallback'
      });
    }).catch(() => {});
  }
}

// membuka atau menutup popup menu dropdown profil di header
export function toggleUserDropdownMenu(event) {
  if (event) event.stopPropagation();
  const popupMenu = getEl('userDropdownMenuPopup');
  if (popupMenu) popupMenu.classList.toggle('hidden');
}

// menyalin user id akun saat ini ke clipboard
export function copyCurrentGoogleId() {
  copyTextToClipboard(appState.currentGoogleUserId, 'User ID Disalin', 'User ID belum tersedia.');
}

// memicu sinkronisasi ulang sesi dan statistik secara manual
export function triggerManualSessionSync() {
  const sock = getSocketClient();
  sock?.emit('session:sync');
  if (appState.isCurrentUserAdmin) sock?.emit('admin:sessions:list');
  showCyberToast('Sinkronisasi', 'Reload session state and statistics...', 'info');
}

// berpindah antar tab workspace serta menyembunyikan seluruh seksi eksklusif beranda di tab selain home
export function switchWorkspaceTab(targetTab) {
  if (targetTab === 'developer' && !appState.isCurrentUserAdmin) {
    showTopToast('Tab IDE khusus platform admin', true);
    return;
  }

  appState.activeWorkspaceTab = targetTab;
  const isDashboardTab = targetTab === 'dashboard';

  const views = {
    dashboard: getEl('workspaceDashboardView'),
    manage: getEl('workspaceManageView'),
    commands: getEl('workspaceCommandsView'),
    gateway: getEl('workspaceGatewayView'),
    developer: getEl('workspaceDeveloperView'),
    profile: getEl('workspaceProfileView')
  };

  const buttons = {
    dashboard: getEl('navTabDashboard'),
    manage: getEl('navTabManage'),
    commands: getEl('navTabCommands'),
    gateway: getEl('navTabGateway')
  };

  for (const [key, sectionEl] of Object.entries(views)) {
    if (!sectionEl) continue;
    sectionEl.classList.toggle('hidden', key !== targetTab);
    sectionEl.classList.toggle('grid', key === targetTab);
  }

  // pastikan wadah 4 seksi showcase & faq 100% hanya tampil di tab home
  const exclusiveOverview = getEl('dashboardExclusiveOverview');
  if (exclusiveOverview) {
    exclusiveOverview.classList.toggle('hidden', !isDashboardTab);
  }

  for (const [key, btnEl] of Object.entries(buttons)) {
    if (!btnEl) continue;
    const isActive = key === targetTab;
    btnEl.classList.toggle('accent-bg', isActive);
    btnEl.setAttribute('data-active', isActive ? 'true' : 'false');
  }

  window.scrollTo(0, 0);

  if (isDashboardTab) {
    syncHomeProfileAndInstanceUI();
    renderHomeCapabilitiesShowcase();
    requestAnimationFrame(() => resizeDashboardCharts());
  }
  if (targetTab === 'manage') {
    openManageSubTab();
    requestManagedEntities('all');
    getSocketClient()?.emit('schedule:list');
    renderFeatureCatalogUI();
    renderVisualAutoReplyRules();
  }
  if (targetTab === 'commands') {
    renderCommandDirectoryList();
  }
  if (targetTab === 'gateway') {
    window.updateGatewayPayloadPreview?.();
    renderWebhookDeliveryLogs(appState.webhookDeliveryLogsCache);
  }
  if (targetTab === 'profile') {
    fetchCurrentProfileSettings();
  }
}

// mengukur latensi ping server ke /health untuk badge kartu profil bot
export async function measureServerPingLatency() {
  const textEl = getEl('botLatencyText');
  const dotEl = getEl('botLatencyDot');
  const badgeEl = getEl('botLatencyBadge');
  if (!textEl) return;

  const startedMs = performance.now();
  try {
    const res = await fetch('/health', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const latencyMs = Math.max(1, Math.round(performance.now() - startedMs));
    textEl.textContent = `${latencyMs} ms`;

    if (latencyMs <= 150) {
      if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400';
      if (badgeEl) badgeEl.className = 'inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-slate-900 text-emerald-400 border border-slate-800 font-semibold cursor-pointer';
    } else if (latencyMs <= 400) {
      if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-amber-400';
      if (badgeEl) badgeEl.className = 'inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-slate-900 text-amber-300 border border-slate-800 font-semibold cursor-pointer';
    } else {
      if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-rose-400';
      if (badgeEl) badgeEl.className = 'inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-slate-900 text-rose-400 border border-slate-800 font-semibold cursor-pointer';
    }
  } catch {
    textEl.textContent = 'Offline';
    if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-rose-500';
  }
}

// mengambil status sinkronisasi supabase vault khusus admin
export async function refreshAdminVaultStatus(isManualPoll = false, forceNow = false) {
  const wrapEl = getEl('adminVaultStatusWrap');
  const labelEl = getEl('adminVaultStatusLabel');
  const dotEl = getEl('adminVaultStatusDot');
  if (!appState.isCurrentUserAdmin || !wrapEl) return;

  const nowMs = Date.now();
  if (isVaultStatusFetching) return;
  if (!isManualPoll && !forceNow && nowMs - lastVaultStatusFetchAtMs < 2500) return;

  if (!isManualPoll) vaultStatusPollAttempts = 0;
  if (vaultStatusPollTimer) {
    clearTimeout(vaultStatusPollTimer);
    vaultStatusPollTimer = null;
  }

  isVaultStatusFetching = true;
  lastVaultStatusFetchAtMs = nowMs;

  try {
    const res = await fetch('/api/admin/vault/status', { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.isSuccess || !data.vault) return;

    const vault = data.vault;
    wrapEl.classList.remove('hidden');
    const lastTs = Math.max(
      Number(vault.lastDbSyncAt || 0),
      Number(vault.lastSessionsSyncAt || 0),
      Number(vault.lastPluginsSyncAt || 0)
    );

    if (labelEl) {
      labelEl.textContent = vault.isSyncing
        ? 'Vault: Syncing...'
        : (lastTs > 0 ? `Vault: ${formatWibTimeOnly(lastTs)}` : 'Vault: Ready');
    }
    if (dotEl) {
      dotEl.className = vault.lastError
        ? 'w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0'
        : (vault.isSyncing
          ? 'w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping shrink-0'
          : 'w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0');
    }

    if (vault.isSyncing && vaultStatusPollAttempts < 6) {
      vaultStatusPollAttempts += 1;
      vaultStatusPollTimer = setTimeout(() => {
        vaultStatusPollTimer = null;
        refreshAdminVaultStatus(true, true);
      }, 4000);
    } else {
      vaultStatusPollAttempts = 0;
    }
  } catch {
    // abaikan error sementara saat memeriksa status vault
  } finally {
    isVaultStatusFetching = false;
  }
}

// memaksa sinkronisasi penuh ke supabase vault oleh admin
export async function triggerAdminVaultSyncNow() {
  if (!appState.isCurrentUserAdmin) return;
  const btn = getEl('adminVaultSyncNowBtn');
  const labelEl = getEl('adminVaultStatusLabel');
  if (btn) btn.disabled = true;
  if (labelEl) labelEl.textContent = 'Vault: Syncing...';

  try {
    const res = await fetch('/api/admin/vault/sync', { method: 'POST', credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.isSuccess) throw new Error(data.errorMessage || 'Sinkronisasi vault gagal.');
    showCyberToast('Supabase Vault', 'Database, plugin, dan sesi terenkripsi berhasil disinkronkan.', 'success');
    await refreshAdminVaultStatus(false, true);
  } catch (err) {
    showCyberToast('Vault Sync Gagal', err.message, 'danger');
    await refreshAdminVaultStatus(false, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// memperbarui indikator ukuran cache sesi dalam format ringkas
function updateClearPreKeysSizeIndicator(sizeBytes, sizeLabel) {
  const badgeEl = getEl('clearPreKeysSizeBadge');
  if (!badgeEl || !sizeLabel) return;
  const isHeavyCache = Number(sizeBytes || 0) >= 5 * 1024 * 1024;
  badgeEl.textContent = `(${sizeLabel})`;
  badgeEl.className = isHeavyCache
    ? 'font-mono-code text-amber-300 shrink-0 whitespace-nowrap'
    : 'font-mono-code text-slate-400 shrink-0 whitespace-nowrap';
}

// menyinkronkan angka metrik dan ukuran sesi dari snapshot monitor global
function syncFromGlobalMonitorSnapshot(monitorSnapshot) {
  if (!monitorSnapshot || typeof monitorSnapshot !== 'object') return;
  if (!Array.isArray(monitorSnapshot.sessions) || !appState.currentGoogleUserId) return;

  const mySessionRow = monitorSnapshot.sessions.find((row) => row.googleUserId === appState.currentGoogleUserId);
  if (!mySessionRow) return;

  animateMetricCounter('statMessagesReceived', mySessionRow.totalMessagesReceived || 0);
  animateMetricCounter('statMessagesSent', mySessionRow.totalMessagesSent || 0);
  animateMetricCounter('statUniqueUsers', mySessionRow.uniqueUsersCount || 0);
  if (getEl('instanceMessagesReceived')) {
    getEl('instanceMessagesReceived').textContent = Number(mySessionRow.totalMessagesReceived || 0).toLocaleString('id-ID');
  }
  updateAiPersonaBadgesUI(Boolean(mySessionRow.isAiEnabled));

  if (mySessionRow.sessionSizeLabel) {
    if (getEl('statSessionSizeSub')) getEl('statSessionSizeSub').textContent = `sesi: ${mySessionRow.sessionSizeLabel}`;
    const pill = getEl('botProfileSessionSizePill');
    if (pill) {
      pill.textContent = mySessionRow.sessionSizeLabel;
      pill.classList.remove('hidden');
    }
    updateClearPreKeysSizeIndicator(mySessionRow.sessionSizeBytes, mySessionRow.sessionSizeLabel);
  }

  if (mySessionRow.subscription) {
    appState.lastSubscriptionMeta = mySessionRow.subscription;
    syncHomeProfileAndInstanceUI();
  }
}

// memicu efek kilau angka, border glow, dan shimmer sweep pada kartu statistik sesi bot
export function triggerSessionMetricGlow(elementId, targetElement) {
  if (!targetElement) return;
  const cardEl = targetElement.closest('.xu-session-metric-card');
  window._xuSessionGlowTimers = window._xuSessionGlowTimers || new Map();

  const prevTimer = window._xuSessionGlowTimers.get(elementId);
  if (prevTimer) clearTimeout(prevTimer);

  targetElement.classList.remove('xu-session-num-glow');
  if (cardEl) cardEl.classList.remove('xu-session-card-glow', 'xu-session-card-shimmer');
  void targetElement.offsetWidth;

  targetElement.classList.add('xu-session-num-glow');
  if (cardEl) cardEl.classList.add('xu-session-card-glow', 'xu-session-card-shimmer');

  const cleanupTimer = setTimeout(() => {
    targetElement.classList.remove('xu-session-num-glow');
    if (cardEl) cardEl.classList.remove('xu-session-card-glow', 'xu-session-card-shimmer');
    window._xuSessionGlowTimers.delete(elementId);
  }, 1150);

  window._xuSessionGlowTimers.set(elementId, cleanupTimer);
}

// menganimasikan lonjakan angka metrik sesi bot dengan count-up mulus dan efek kilau menyala
export function animateMetricCounter(elementId, newValue) {
  const targetElement = getEl(elementId);
  if (!targetElement) return;

  const nextValue = Math.max(0, parseInt(newValue, 10) || 0);
  const hasPrev = sessionCounterValues.has(elementId);
  const prevValue = hasPrev ? sessionCounterValues.get(elementId) : null;

  if (hasPrev && prevValue === nextValue) return;

  const activeFrame = sessionCounterFrames.get(elementId);
  if (activeFrame) {
    cancelAnimationFrame(activeFrame);
    sessionCounterFrames.delete(elementId);
  }

  sessionCounterValues.set(elementId, nextValue);
  const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReducedMotion || (!hasPrev && nextValue === 0)) {
    targetElement.textContent = nextValue.toLocaleString('id-ID');
    return;
  }

  const startValue = hasPrev
    ? prevValue
    : Math.max(0, nextValue - Math.min(25, Math.max(1, Math.round(nextValue * 0.05))));
  if (startValue === nextValue) {
    targetElement.textContent = nextValue.toLocaleString('id-ID');
    return;
  }

  triggerSessionMetricGlow(elementId, targetElement);

  const startedAt = performance.now();
  const durationMs = 620;
  const delta = nextValue - startValue;

  const stepFrame = (nowMs) => {
    const progress = Math.min(1, (nowMs - startedAt) / durationMs);
    const eased = 1 - Math.pow(1 - progress, 4);
    const currentNum = progress >= 1 ? nextValue : Math.round(startValue + delta * eased);
    targetElement.textContent = currentNum.toLocaleString('id-ID');
    if (progress < 1) {
      sessionCounterFrames.set(elementId, requestAnimationFrame(stepFrame));
    } else {
      sessionCounterFrames.delete(elementId);
    }
  };

  sessionCounterFrames.set(elementId, requestAnimationFrame(stepFrame));
}

// menyinkronkan rincian kartu total user, total grup, dan total chat pada grid statistik sesi bot
export function syncSessionEntitiesMetricsUI() {
  const ownerId = String(appState.currentGoogleUserId || '').trim();
  const usersList = Array.isArray(appState.managedUsersCache) ? appState.managedUsersCache : [];
  const groupsList = Array.isArray(appState.managedGroupsCache) ? appState.managedGroupsCache : [];
  const inboxList = Array.isArray(appState.waLiveInboxCache) ? appState.waLiveInboxCache : [];

  let premiumCount = 0;
  let bannedCount = 0;
  for (const userItem of usersList) {
    const scoped = ownerId && userItem?.status_per_bot?.[ownerId] ? userItem.status_per_bot[ownerId] : userItem;
    if (scoped?.premium) premiumCount += 1;
    if (scoped?.banned) bannedCount += 1;
  }

  if (usersList.length > 0) {
    animateMetricCounter('statUniqueUsers', usersList.length);
  }
  if (getEl('statUsersBreakdown')) {
    getEl('statUsersBreakdown').textContent = `${premiumCount} Premium • ${bannedCount} Banned`;
  }

  const activeGroupsCount = groupsList.filter((grp) => !grp?.banned).length;
  animateMetricCounter('statTotalGroups', groupsList.length);
  if (getEl('statGroupsBreakdown')) {
    getEl('statGroupsBreakdown').textContent = `${activeGroupsCount} Grup Aktif →`;
  }

  animateMetricCounter('statTotalChats', inboxList.length);
}

// merender papan peringkat 5 perintah paling populer
function renderTopCommandsLeaderboard(list) {
  const container = getEl('topCommandsLeaderboardList');
  if (!container) return;
  if (!Array.isArray(list) || list.length === 0) {
    container.innerHTML = '<p class="text-slate-500">Belum ada statistik perintah.</p>';
    return;
  }
  const maxHit = Math.max(1, Number(list[0].hit || 1));
  container.innerHTML = list.map((item, idx) => {
    const pct = Math.min(100, Math.round((item.hit / maxHit) * 100));
    return `
      <div class="space-y-1">
        <div class="flex items-center justify-between font-mono-code">
          <span class="text-slate-200">#${idx + 1} .${escapeHtmlString(item.name)}</span>
          <span class="accent-text font-bold">${item.hit}x</span>
        </div>
        <div class="h-1.5 w-full rounded-full bg-slate-950 overflow-hidden">
          <div class="h-full accent-bg rounded-full" style="width: ${pct}%"></div>
        </div>
      </div>
    `;
  }).join('');
}

// memperbarui seluruh statistik sesi 6 kartu, saklar, gateway, profil, dan instans bot
function renderDatabaseStatistics(databaseObject, globalStatsObject, trafficSeriesArg) {
  if (databaseObject) {
    appState.lastKnownDatabaseSnapshot = databaseObject;
    animateMetricCounter('statMessagesReceived', databaseObject.totalMessagesReceived || 0);
    animateMetricCounter('statMessagesSent', databaseObject.totalMessagesSent || 0);
    animateMetricCounter('statUniqueUsers', Array.isArray(databaseObject.uniqueUsers) ? databaseObject.uniqueUsers.length : 0);

    if (databaseObject.subscription) {
      appState.lastSubscriptionMeta = databaseObject.subscription;
    }

    if (Array.isArray(trafficSeriesArg)) updateTrafficHistoryChart(trafficSeriesArg);
    else if (Array.isArray(appState.latestTrafficSeries)) updateTrafficHistoryChart(appState.latestTrafficSeries);
    else if (databaseObject.trafficHistory) updateTrafficHistoryChart(databaseObject.trafficHistory);

    const isAutoRead = databaseObject.settings?.autoRead ?? true;
    const isPublicMode = databaseObject.settings?.publicMode ?? true;
    setPillSwitchState('toggleAutoReadBtn', isAutoRead);
    setPillSwitchState('togglePublicModeBtn', isPublicMode);

    if (databaseObject.apiKey !== undefined || databaseObject.apiKeyStats) {
      renderGatewayKeyUI(databaseObject.apiKey, databaseObject.apiKeyStats);
    }
    if (Array.isArray(databaseObject.webhookLogs)) renderWebhookDeliveryLogs(databaseObject.webhookLogs);

    populateSettingsForm(databaseObject.settings, databaseObject.privateSettings, databaseObject.botType);
    syncHomeProfileAndInstanceUI(databaseObject);
    syncSessionEntitiesMetricsUI();
  }

  if (globalStatsObject) {
    if (getEl('globalActiveBotsCount')) getEl('globalActiveBotsCount').textContent = globalStatsObject.totalActiveBots || 0;
    if (getEl('globalTotalTrafficCount')) {
      const combinedTraffic = (globalStatsObject.globalMessagesReceived || 0) + (globalStatsObject.globalMessagesSent || 0);
      getEl('globalTotalTrafficCount').textContent = combinedTraffic.toLocaleString('id-ID');
    }
  }
}

// modal perpanjangan paket & kontak owner whatsapp
export function openRenewModal() { toggleModalVisibility('renewSubscriptionModal', true); }
export function closeRenewModal() { toggleModalVisibility('renewSubscriptionModal', false); }

export function orderPackageViaWhatsApp(durationLabel, priceLabel) {
  const text = `Halo Admin, saya ingin perpanjang paket Xu Core (${durationLabel} - ${priceLabel}).\nUser ID: ${appState.currentGoogleUserId}`;
  window.open(`https://wa.me/${appState.adminWhatsAppNumber}?text=${encodeURIComponent(text)}`, '_blank');
  closeRenewModal();
}

export function contactOwnerViaWhatsApp() {
  const text = `Halo Owner Xu Core, saya butuh bantuan terkait panel.\nUser ID: ${appState.currentGoogleUserId}`;
  window.open(`https://wa.me/${appState.adminWhatsAppNumber}?text=${encodeURIComponent(text)}`, '_blank');
}

// modal redeem voucher
export function openVoucherRedeemModal() {
  if (getEl('voucherCodeInput')) getEl('voucherCodeInput').value = '';
  toggleModalVisibility('voucherRedeemModal', true);
}

export function closeVoucherRedeemModal() { toggleModalVisibility('voucherRedeemModal', false); }

export function submitRedeemVoucher() {
  const code = String(getEl('voucherCodeInput')?.value || '').trim().toUpperCase();
  if (!code) {
    showCyberToast('Kode Kosong', 'Masukkan kode voucher terlebih dahulu.', 'danger');
    return;
  }
  const btn = getEl('voucherRedeemSubmitBtn');
  if (btn) btn.disabled = true;
  getSocketClient()?.emit('voucher:redeem', { code });
}

// modal keamanan akun & reset sandi otp whatsapp
export function openAccountSecurityModal() {
  if (getEl('secOtpEmailInput') && appState.currentUserEmail) getEl('secOtpEmailInput').value = appState.currentUserEmail;
  switchSecurityModalTab('change');
  toggleModalVisibility('accountSecurityModal', true);
}

export function closeAccountSecurityModal() { toggleModalVisibility('accountSecurityModal', false); }

export function switchSecurityModalTab(tab) {
  const isOtp = tab === 'otp';
  getEl('secChangePasswordPanel')?.classList.toggle('hidden', isOtp);
  getEl('secOtpResetPanel')?.classList.toggle('hidden', !isOtp);
  const activeCls = 'py-1.5 rounded-lg font-bold accent-bg transition-all';
  const inactiveCls = 'py-1.5 rounded-lg font-semibold text-slate-400 hover:text-white transition-all';
  if (getEl('secTabChangeBtn')) getEl('secTabChangeBtn').className = isOtp ? inactiveCls : activeCls;
  if (getEl('secTabOtpBtn')) getEl('secTabOtpBtn').className = isOtp ? activeCls : inactiveCls;
}

export async function submitChangeAccountPassword() {
  const currentPassword = String(getEl('secCurrentPasswordInput')?.value || '');
  const newPassword = String(getEl('secNewPasswordInput')?.value || '');
  const btn = getEl('secChangeSubmitBtn');

  if (!currentPassword || newPassword.length < 6) {
    showCyberToast('Validasi Gagal', 'Isi kata sandi lama dan sandi baru minimal 6 karakter.', 'danger');
    return;
  }

  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/auth/password/change', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.isSuccess) throw new Error(data.errorMessage || 'Gagal mengubah kata sandi.');

    if (getEl('secCurrentPasswordInput')) getEl('secCurrentPasswordInput').value = '';
    if (getEl('secNewPasswordInput')) getEl('secNewPasswordInput').value = '';
    closeAccountSecurityModal();
    showCyberToast('Sandi Diperbarui', data.message || 'Kata sandi akun berhasil diubah.', 'success');
  } catch (err) {
    showCyberToast('Gagal Mengubah Sandi', err.message, 'danger');
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function requestPasswordResetOtp() {
  const email = String(getEl('secOtpEmailInput')?.value || '').trim();
  const btn = getEl('secRequestOtpBtn');
  if (!email) {
    showCyberToast('Email Kosong', 'Masukkan alamat email akun lokal Anda.', 'danger');
    return;
  }

  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/auth/password/request-otp', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.isSuccess) throw new Error(data.errorMessage || 'Gagal mengirim OTP WhatsApp.');
    showCyberToast('OTP Terkirim', data.message || 'Kode OTP 6 digit telah dikirim ke WhatsApp owner.', 'success');
  } catch (err) {
    showCyberToast('Gagal Kirim OTP', err.message, 'danger');
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function submitVerifyPasswordOtp() {
  const email = String(getEl('secOtpEmailInput')?.value || '').trim();
  const otpCode = String(getEl('secOtpCodeInput')?.value || '').trim();
  const newPassword = String(getEl('secOtpNewPasswordInput')?.value || '');
  const btn = getEl('secVerifyOtpBtn');

  if (!email || !/^\d{6}$/.test(otpCode) || newPassword.length < 6) {
    showCyberToast('Input Tidak Valid', 'Isi email, kode OTP 6 digit, dan kata sandi baru (min. 6 karakter).', 'danger');
    return;
  }

  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/auth/password/verify-otp', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otpCode, newPassword })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.isSuccess) throw new Error(data.errorMessage || 'Verifikasi OTP gagal.');

    if (getEl('secOtpCodeInput')) getEl('secOtpCodeInput').value = '';
    if (getEl('secOtpNewPasswordInput')) getEl('secOtpNewPasswordInput').value = '';
    closeAccountSecurityModal();
    showCyberToast('Reset Berhasil', data.message || 'Kata sandi akun berhasil direset.', 'success');
  } catch (err) {
    showCyberToast('Reset Gagal', err.message, 'danger');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// memperbarui status koneksi ui, avatar & nama bot di instans bot, serta blok statistik & grafik sesi saat online
export function updateConnectionUIState(statusState, profileObject, isAutoReconnect = false, disconnectReason = '') {
  const badge = getEl('connectionStatusBadge');
  if (!badge) return;

  const wasConnectedBefore = appState.currentConnectionStatus === 'CONNECTED';
  const normalizedStatus = String(statusState || 'disconnected').toLowerCase();
  appState.currentConnectionStatus = normalizedStatus === 'connected' || normalizedStatus === 'online'
    ? 'CONNECTED'
    : (normalizedStatus === 'connecting' ? 'CONNECTING' : 'DISCONNECTED');

  const icon = getEl('connectionStatusIcon');
  const text = getEl('connectionStatusText');
  const onlineOnlyBlocks = document.querySelectorAll('[data-bot-online-only="true"]');

  if (appState.currentConnectionStatus === 'CONNECTED') {
    stopAuthCountdownTimer();
    badge.className = 'flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[11px] font-semibold font-mono-code shrink-0';
    if (icon) icon.className = 'w-2 h-2 rounded-full bg-emerald-500';
    if (text) text.textContent = 'ONLINE';

    showConnectionPanelState('connected');

    const wizardEl = getEl('createBotWizardModal');
    if (wizardEl && !wizardEl.classList.contains('hidden')) {
      closeCreateBotWizardModal();
      showCyberToast('Bot Terhubung', 'WhatsApp berhasil terhubung dan siap digunakan.', 'success');
    }

    if (profileObject?.connectedAt) {
      appState.botStartTimeMs = Number(profileObject.connectedAt);
    } else if (!wasConnectedBefore) {
      appState.botStartTimeMs = Date.now();
    }

    if (profileObject) {
      const cleanBotNum = String(profileObject.number || '').replace(/\D/g, '');
      window._xuActiveBotJid = profileObject.jid || (cleanBotNum ? `${cleanBotNum}@s.whatsapp.net` : '');

      const resolvedAvatar =
        profileObject.avatarUrl ||
        `https://ui-avatars.com/api/?name=${encodeURIComponent(profileObject.name || 'Bot')}&background=10b981&color=fff`;
      if (getEl('botProfileName')) {
        getEl('botProfileName').textContent = profileObject.name || 'WhatsApp Bot';
        getEl('botProfileName').classList.remove('hidden');
      }
      if (getEl('botProfileNumber')) getEl('botProfileNumber').textContent = `+${profileObject.number || '-'}`;
      if (getEl('botProfileAvatar')) {
        getEl('botProfileAvatar').src = resolvedAvatar;
        getEl('botProfileAvatar').classList.remove('hidden');
      }
      if (!appState.brandingAvatarBase64Payload && getEl('brandingAvatarPreviewImg')) {
        getEl('brandingAvatarPreviewImg').src = resolvedAvatar;
      }
    }

    onlineOnlyBlocks.forEach((blockEl) => blockEl.classList.remove('hidden'));
    requestAnimationFrame(() => resizeDashboardCharts());

    const nowMs = Date.now();
    if (!window._xuLastAutoManagedFetchMs || nowMs - window._xuLastAutoManagedFetchMs > 20000) {
      window._xuLastAutoManagedFetchMs = nowMs;
      requestManagedEntities('all');
    }
  } else if (appState.currentConnectionStatus === 'CONNECTING') {
    badge.className = 'flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-400 text-[11px] font-semibold font-mono-code shrink-0';
    if (icon) icon.className = 'w-2 h-2 rounded-full bg-amber-400 animate-ping';
    if (text) text.textContent = 'CONNECTING';

    if (isAutoReconnect) {
      showConnectionPanelState('loading');
    }
    onlineOnlyBlocks.forEach((blockEl) => blockEl.classList.add('hidden'));
  } else {
    window._xuActiveBotJid = '';
    stopAuthCountdownTimer();
    badge.className = 'flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/10 border border-rose-500/30 text-rose-400 text-[11px] font-semibold font-mono-code shrink-0';
    if (icon) icon.className = 'w-2 h-2 rounded-full bg-rose-500 animate-pulse';
    if (text) text.textContent = 'OFFLINE';

    const isTimeoutReason = ['MAX_RETRY_EXCEEDED', 'SESSION_EXPIRED_RELINK'].includes(String(disconnectReason || '').toUpperCase());
    showConnectionPanelState('idle', { showTimeoutAlert: isTimeoutReason });
    onlineOnlyBlocks.forEach((blockEl) => blockEl.classList.add('hidden'));
  }

  updateBotUptimeDisplayNow();
  syncHomeProfileAndInstanceUI();
  syncSessionEntitiesMetricsUI();
  syncConnectionControlsUI();
  syncGatewayAndWebhookAvailability();
}

// menyalin kode pairing 8 digit ke clipboard
export async function copyPairingCodeValue() {
  const codeText = String(getEl('pairingCodeValue')?.textContent || '').trim();
  if (!codeText || codeText === '----') {
    showCyberToast('Belum Ada Kode', 'Tekan Start terlebih dahulu untuk mendapatkan kode pairing.', 'danger');
    return;
  }
  const isCopied = await copyTextToClipboard(codeText, 'Pairing Code Disalin', 'Kode pairing belum tersedia.');
  if (isCopied) {
    flashCopyButtonCheckmark(
      'copyPairingCodeBtn',
      'copyPairingCodeIcon',
      'Salin Kode',
      (timer) => { appState.pairingCopyResetTimer = timer; },
      appState.pairingCopyResetTimer
    );
  }
}

// membuka modal konfirmasi sebelum menjalankan restart koneksi atau pembersihan cache sesi
export function openSessionActionConfirmModal(actionType = 'restart') {
  if (appState.currentConnectionStatus !== 'CONNECTED') return;

  const isClearCache = actionType === 'clear_cache';
  window._xuPendingSessionAction = isClearCache ? 'clear_cache' : 'restart';

  const titleEl = getEl('sessionActionConfirmTitle');
  const descEl = getEl('sessionActionConfirmDesc');
  const submitBtn = getEl('sessionActionConfirmSubmitBtn');
  const sizeBadge = getEl('clearPreKeysSizeBadge');
  const sizeText = sizeBadge && !sizeBadge.classList.contains('hidden')
    ? ` ${String(sizeBadge.textContent || '').trim()}`
    : '';

  if (isClearCache) {
    if (titleEl) titleEl.textContent = 'Clear Session Cache?';
    if (descEl) {
      descEl.textContent = `Cache sesi sementara${sizeText} akan dibersihkan agar bot lebih ringan tanpa memutus login WhatsApp Anda.`;
    }
    if (submitBtn) {
      submitBtn.textContent = 'Ya, Bersihkan';
      submitBtn.className = 'px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white transition-all active:scale-95';
    }
  } else {
    if (titleEl) titleEl.textContent = 'Restart Bot Connection?';
    if (descEl) {
      descEl.textContent = 'Koneksi WhatsApp bot akan dimuat ulang sebentar tanpa menghapus sesi atau pairing ulang.';
    }
    if (submitBtn) {
      submitBtn.textContent = 'Ya, Restart';
      submitBtn.className = 'px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-xs font-bold text-white transition-all active:scale-95';
    }
  }

  toggleModalVisibility('sessionActionConfirmModal', true);
}

// menutup modal konfirmasi pemeliharaan sesi
export function closeSessionActionConfirmModal() {
  window._xuPendingSessionAction = '';
  toggleModalVisibility('sessionActionConfirmModal', false);
}

// mengeksekusi aksi pemeliharaan sesi setelah pengguna menekan tombol konfirmasi
export function confirmSessionActionModal() {
  const pendingAction = window._xuPendingSessionAction;
  closeSessionActionConfirmModal();

  if (pendingAction === 'clear_cache') {
    triggerClearPreKeys(true);
  } else if (pendingAction === 'restart') {
    triggerSoftRestartSession(true);
  }
}

// memicu soft restart koneksi bot dengan konfirmasi modal bawaan
export function triggerSoftRestartSession(isConfirmed = false) {
  if (isConfirmed !== true) {
    openSessionActionConfirmModal('restart');
    return;
  }
  getSocketClient()?.emit('session:restart');
  showTopToast('Memulai soft restart koneksi bot...');
}

// memicu pembersihan cache sesi sementara dengan konfirmasi modal bawaan
export function triggerClearPreKeys(isConfirmed = false) {
  if (isConfirmed !== true) {
    openSessionActionConfirmModal('clear_cache');
    return;
  }
  const btn = getEl('clearPreKeysBtn');
  if (btn) btn.disabled = true;
  getSocketClient()?.emit('session:clear-prekeys');
  showCyberToast('Pemeliharaan Sesi', 'Membersihkan cache sesi sementara...', 'info');
}

// mengubah saklar cepat pengaturan bot
export function toggleBotSetting(settingKey) {
  getSocketClient()?.emit('settings:toggle', { key: settingKey });
}

// modal konfirmasi keluar / hapus sesi bot
export function openLogoutConfirmationModal() { toggleModalVisibility('logoutConfirmModal', true); }
export function closeLogoutConfirmationModal() { toggleModalVisibility('logoutConfirmModal', false); }

export function confirmSessionLogout() {
  closeLogoutConfirmationModal();
  stopAuthCountdownTimer();
  getSocketClient()?.emit('session:logout');
  showConnectionPanelState('idle');
  showTopToast('Menghapus sesi bot Anda...');
}

// membentuk elemen satu baris log konsol berwarna sesuai level log
function buildTerminalLineElement(logEntry) {
  if (!logEntry?.message) return null;
  const level = String(logEntry.level || 'info').toLowerCase();
  const timestamp = String(logEntry.timestamp || formatWibTimeOnly(Date.now()));
  const colorMap = {
    success: 'text-emerald-400',
    msg: 'text-cyan-400',
    warn: 'text-amber-300',
    error: 'text-rose-400',
    info: 'text-slate-300'
  };

  const lineEl = document.createElement('div');
  lineEl.className = 'whitespace-pre-wrap break-words';
  lineEl.innerHTML = `<span class="text-slate-500">[${escapeHtmlString(timestamp)}]</span> <span class="${colorMap[level] || colorMap.info}">${escapeHtmlString(logEntry.message)}</span>`;
  return lineEl;
}

// mengganti filter level log aktif pada konsol dan merender ulang daftar log
export function setTerminalFilter(levelKey) {
  const normalized = String(levelKey || 'all').toLowerCase();
  appState.activeLogFilter = normalized;

  const inactiveColorMap = {
    all: 'text-slate-400 hover:text-white',
    info: 'text-slate-400 hover:text-white',
    success: 'text-emerald-400/80 hover:text-emerald-300',
    msg: 'text-cyan-400/80 hover:text-cyan-300',
    warn: 'text-amber-300/80 hover:text-amber-200',
    error: 'text-rose-400/80 hover:text-rose-300'
  };

  document.querySelectorAll('.log-filter-btn').forEach((btn) => {
    const btnKey = String(btn.getAttribute('data-log-filter') || 'all').toLowerCase();
    const isSelected = btnKey === normalized;
    btn.className = isSelected
      ? 'log-filter-btn px-2.5 py-0.5 rounded-md accent-bg font-bold'
      : `log-filter-btn px-2.5 py-0.5 rounded-md bg-slate-950 border border-slate-800 ${inactiveColorMap[btnKey] || inactiveColorMap.info}`;
  });

  renderFilteredTerminalLogs();
}

// memantau posisi scroll dan sentuhan pada konsol agar scroll halaman luar tidak terganggu
function setupTerminalScrollWatcher() {
  const terminalBox = getEl('terminalLogOutput');
  const resumeBtn = getEl('resumeAutoScrollBtn');
  if (!terminalBox || !resumeBtn || terminalBox.dataset.scrollBound === '1') return;
  terminalBox.dataset.scrollBound = '1';

  const setTouchActive = (isActive) => {
    window._xuTerminalTouching = isActive;
  };

  terminalBox.addEventListener('touchstart', () => setTouchActive(true), { passive: true });
  terminalBox.addEventListener('touchend', () => setTouchActive(false), { passive: true });
  terminalBox.addEventListener('touchcancel', () => setTouchActive(false), { passive: true });

  terminalBox.addEventListener('scroll', () => {
    const hasOverflow = terminalBox.scrollHeight > terminalBox.clientHeight + 6;
    const distanceFromBottom = terminalBox.scrollHeight - terminalBox.scrollTop - terminalBox.clientHeight;
    const isAtBottom = !hasOverflow || distanceFromBottom <= 20;
    appState.isTerminalAutoScrollEnabled = isAtBottom;
    resumeBtn.classList.toggle('hidden', isAtBottom);
  }, { passive: true });
}

// mengaktifkan kembali auto-scroll terminal ke baris terbawah
export function resumeTerminalAutoScroll() {
  const terminalBox = getEl('terminalLogOutput');
  appState.isTerminalAutoScrollEnabled = true;
  getEl('resumeAutoScrollBtn')?.classList.add('hidden');
  if (terminalBox) {
    terminalBox.scrollTop = terminalBox.scrollHeight;
  }
}

// merender ulang seluruh log konsol dan menampilkan tombol hapus hanya jika ada log
function renderFilteredTerminalLogs() {
  const terminalBox = getEl('terminalLogOutput');
  const clearBtn = getEl('clearTerminalLogsBtn');
  const hasLogs = appState.terminalLogsBuffer.length > 0;
  if (clearBtn) clearBtn.classList.toggle('hidden', !hasLogs);
  if (!terminalBox) return;

  terminalBox.innerHTML = '';

  if (!hasLogs) {
    terminalBox.innerHTML = '<div class="text-slate-500">Welcome to the Xu Core Console!</div>';
    getEl('resumeAutoScrollBtn')?.classList.add('hidden');
    return;
  }

  for (const entry of appState.terminalLogsBuffer) {
    const entryLevel = String(entry?.level || 'info').toLowerCase();
    if (appState.activeLogFilter !== 'all' && entryLevel !== appState.activeLogFilter) continue;
    const lineEl = buildTerminalLineElement(entry);
    if (lineEl) terminalBox.appendChild(lineEl);
  }
  if (appState.isTerminalAutoScrollEnabled && !window._xuTerminalTouching) {
    requestAnimationFrame(() => {
      terminalBox.scrollTop = terminalBox.scrollHeight;
    });
  }
}

// menambahkan satu baris log baru ke konsol dan memunculkan tombol hapus secara dinamis
function appendTerminalLine(logEntry) {
  if (!logEntry?.message) return;
  appState.terminalLogsBuffer.push(logEntry);
  if (appState.terminalLogsBuffer.length > 200) appState.terminalLogsBuffer.shift();

  const clearBtn = getEl('clearTerminalLogsBtn');
  if (clearBtn) clearBtn.classList.toggle('hidden', appState.terminalLogsBuffer.length === 0);

  const entryLevel = String(logEntry?.level || 'info').toLowerCase();
  if (appState.activeLogFilter !== 'all' && entryLevel !== appState.activeLogFilter) return;

  const terminalBox = getEl('terminalLogOutput');
  if (!terminalBox) return;
  if (appState.terminalLogsBuffer.length === 1) terminalBox.innerHTML = '';

  const lineElement = buildTerminalLineElement(logEntry);
  if (!lineElement) return;

  terminalBox.appendChild(lineElement);
  if (appState.isTerminalAutoScrollEnabled && !window._xuTerminalTouching) {
    requestAnimationFrame(() => {
      terminalBox.scrollTop = terminalBox.scrollHeight;
    });
  }
}

// menyalin isi log konsol ke clipboard
export function copyTerminalLogs() {
  copyTextToClipboard(getEl('terminalLogOutput')?.innerText, 'Log Disalin', 'Konsol masih kosong.');
}

// membersihkan buffer dan tampilan konsol
export function clearTerminalLogs() {
  appState.terminalLogsBuffer = [];
  renderFilteredTerminalLogs();
  showTopToast('Tampilan konsol dibersihkan');
}

// mendaftarkan seluruh listener socket.io utama halaman dashboard
function bindDashboardSocketListeners() {
  const sock = getSocketClient();
  if (!sock || window._xuDashboardSocketBound) return;
  window._xuDashboardSocketBound = true;

  sock.on('cpu-update', (payload) => {
    if (getEl('cpuHeartbeatChart')) pushSystemMetricsPoint(payload);
  });

  sock.on('traffic:velocity', (snapshot) => {
    if (getEl('trafficVelocityChart')) {
      safeExecute(() => updateLiveTrafficVelocityUI(snapshot), 'traffic:velocity');
    }
  });

  sock.on('admin:sessions:data', (snapshot) => {
    safeExecute(() => syncFromGlobalMonitorSnapshot(snapshot), 'admin:sessions:data');
  });

  sock.on('inbox:update', (list) => {
    appState.waLiveInboxCache = Array.isArray(list) ? list : [];
    syncDashboardChatUnreadBadge();
    animateMetricCounter('statTotalChats', appState.waLiveInboxCache.length);
  });

  sock.on('dm:list:data', (roomsList) => {
    appState.dmRoomsListCache = Array.isArray(roomsList) ? roomsList : [];
    syncDashboardChatUnreadBadge();
  });

  sock.on('disconnect', () => {
    setRefreshSpinState(false, 'all');
    const sourceEl = getEl('cpuSourceBadge');
    if (sourceEl) {
      sourceEl.textContent = 'OFFLINE';
      sourceEl.className = 'px-1.5 py-0.5 rounded bg-rose-500/10 border border-rose-500/30 text-rose-400';
    }
  });

  sock.on('auth:expired', () => {
    window.location.replace('/login');
  });

  sock.on('session:ready', async (payload) => {
    appState.isCurrentUserAdmin = Boolean(payload.isAdmin) && checkExclusiveAdminUser(payload.user);
    if (payload.adminWaNumber) appState.adminWhatsAppNumber = payload.adminWaNumber;
    if (Array.isArray(payload?.privateCatalog)) {
      appState.privateBotCatalogCache = payload.privateCatalog;
    }

    if (payload.user) {
      appState.currentGoogleUserId = payload.user.googleId || '';
      appState.currentUserEmail = payload.user.email || '';
      appState.currentUserFullName = payload.user.fullName || payload.user.givenName || 'User';

      saveUiBootHint({
        uid: appState.currentGoogleUserId,
        isAdmin: appState.isCurrentUserAdmin
      });

      applyProfileIdentityToHeader({
        displayName: payload.user.givenName || payload.user.fullName || 'User',
        avatarUrl: payload.user.pictureUrl || '',
        email: payload.user.email || ''
      });

      if (getEl('sessionIdentifierDisplay')) {
        getEl('sessionIdentifierDisplay').textContent = `User ID: ${appState.currentGoogleUserId}`;
      }
    }

    syncHeaderDropdownRoleHexBadge(appState.isCurrentUserAdmin);

    if (!getEl('liveApplicationContainer')) return;

    const drawerAdminSec = getEl('drawerAdminSection');
    const devView = getEl('workspaceDeveloperView');
    const adminPanelLink = getEl('navAdminPanelLink');

    if (appState.isCurrentUserAdmin) {
      drawerAdminSec?.classList.remove('hidden');
    } else {
      drawerAdminSec?.remove();
      devView?.remove();
      adminPanelLink?.remove();
    }

    if (payload.volumePath || payload.database?.phoneNumber || payload.profile?.number) {
      updateWorkspaceSessionLabelUI(
        payload.volumePath,
        payload.profile?.number || payload.database?.phoneNumber || ''
      );
    }

    appState.featureCatalogCache = payload.catalog || [];
    appState.scheduledMessagesCache = Array.isArray(payload.schedules) ? payload.schedules : [];
    appState.waLiveInboxCache = Array.isArray(payload.liveInbox) ? payload.liveInbox : [];

    syncDashboardChatUnreadBadge();
    renderScheduledMessagesGrid();
    renderDatabaseStatistics(payload.database, payload.globalStats, payload.trafficSeries);
    updateBotUptimeDisplayNow();
    renderGatewayKeyUI(payload.apiKey ?? payload.database?.apiKey, payload.apiKeyStats ?? payload.database?.apiKeyStats);
    renderTopCommandsLeaderboard(payload.topCommands || []);
    renderHomeCapabilitiesShowcase();

    if (appState.activeWorkspaceTab === 'commands') {
      renderCommandDirectoryList();
    }
    if (Array.isArray(payload.database?.webhookLogs)) {
      renderWebhookDeliveryLogs(payload.database.webhookLogs);
    }
    if (payload.adminGlobalMonitor) syncFromGlobalMonitorSnapshot(payload.adminGlobalMonitor);

    if (Array.isArray(payload.announcements)) renderAnnouncementsCenterUI(payload.announcements);
    else renderGlobalAnnouncementBanner(payload.announcement);

    updateConnectionUIState(payload.status, payload.profile, Boolean(payload.isAutoReconnect));

    if (appState.isCurrentUserAdmin) {
      renderPluginsList(payload.plugins || []);
      if (payload.plugins && payload.plugins.length > 0 && getEl('pluginFileNameInput') && !getEl('pluginFileNameInput').value) {
        selectPluginForEditing(payload.plugins[0].fileName, false);
      }
      if (Array.isArray(payload.runtimeErrors) && payload.runtimeErrors.length > 0) {
        appState.runtimeInspectorLogs = payload.runtimeErrors
          .slice(0, 5)
          .map((errItem) => `[Runtime Error - ${errItem.fileName || 'System'}]\n${errItem.errorMessage || ''}`);
        updateCodeInspectorReport(appState.runtimeInspectorLogs.join('\n\n'), true);
      }
    }

    if (Array.isArray(payload.logs)) {
      appState.terminalLogsBuffer = [...payload.logs];
      renderFilteredTerminalLogs();
    }

    if (!appState.hasRevealedDashboardLive) {
      const preRevealTasks = [];
      if (appState.isCurrentUserAdmin) {
        preRevealTasks.push(
          Promise.race([
            refreshAdminVaultStatus(),
            new Promise((resolve) => setTimeout(resolve, 350))
          ])
        );
      }
      const elapsedSinceBoot = Date.now() - appState.dashboardBootStartedAtMs;
      const minSkeletonHoldMs = Math.max(0, 580 - elapsedSinceBoot);
      if (minSkeletonHoldMs > 0) {
        preRevealTasks.push(new Promise((resolve) => setTimeout(resolve, minSkeletonHoldMs)));
      }
      if (preRevealTasks.length > 0) {
        await Promise.all(preRevealTasks);
      }
    }

    const skeletonEl = getEl('skeletonLoaderSection');
    const liveContainer = getEl('liveApplicationContainer');
    if (skeletonEl) skeletonEl.classList.add('hidden');
    if (liveContainer) {
      liveContainer.classList.remove('hidden');
      if (!appState.hasRevealedDashboardLive) {
        appState.hasRevealedDashboardLive = true;
        liveContainer.classList.add('xu-content-reveal');
      }
    }

    const initialVelocitySnapshot = payload.trafficVelocity || window._xuLatestTrafficVelocity || null;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ensureAndResizeDashboardCharts(initialVelocitySnapshot, payload.trafficSeries);
      });
    });

    measureServerPingLatency();
    if (appState.isCurrentUserAdmin) {
      refreshAdminVaultStatus();
    }
  });

  sock.on('session:reset', (payload) => {
    if (!getEl('connectionStatusBadge')) return;
    updateConnectionUIState('DISCONNECTED', null, false, payload?.reason || '');
    renderDatabaseStatistics(payload.database, payload.globalStats);
  });

  sock.on('connection:status', (payload) => {
    if (!getEl('connectionStatusBadge')) return;
    updateConnectionUIState(payload.status, payload.profile, Boolean(payload.isAutoReconnect), payload?.reason || '');
    if (String(payload?.status).toUpperCase() !== 'DISCONNECTED' || !payload?.reason) return;

    const reason = String(payload.reason);
    notifyBotDisconnectIfAllowed(reason);

    if (reason === 'SUBSCRIPTION_EXPIRED') {
      showCyberToast('Masa Aktif Habis', 'Langganan bot Anda telah berakhir. Silakan perpanjang paket.', 'danger');
      openRenewModal();
    } else if (reason === 'RELINK_REQUIRED') {
      showCyberToast('Tautan Ulang Diperlukan', 'Sesi WhatsApp kadaluarsa, silakan tekan Start untuk menautkan ulang.', 'danger');
    } else if (reason === 'LOGGED_OUT') {
      showCyberToast('Sesi Terputus', 'Sesi bot telah logout atau dihapus dari perangkat.', 'danger');
    }
  });

  sock.on('session:clear-prekeys:result', (res) => {
    const btn = getEl('clearPreKeysBtn');
    if (btn) btn.disabled = false;
    if (res?.isSuccess) {
      showCyberToast('Cache Sesi Dibersihkan', `${res.deletedCount} file (${res.freedLabel}) dihapus. creds.json aman.`, 'success');
    } else {
      showCyberToast('Gagal Clear Cache', res?.errorMessage || 'Folder sesi tidak ditemukan.', 'danger');
    }
  });

  sock.on('voucher:redeem:result', (res) => {
    const btn = getEl('voucherRedeemSubmitBtn');
    if (btn) btn.disabled = false;
    if (res?.isSuccess) {
      closeVoucherRedeemModal();
      if (res.subscription) {
        appState.lastSubscriptionMeta = res.subscription;
        syncHomeProfileAndInstanceUI();
      }
      showCyberToast('Voucher Berhasil', `Masa aktif bertambah +${res.addedDays} hari.`, 'success');
    } else {
      showCyberToast('Klaim Gagal', res?.errorMessage || 'Kode voucher tidak valid.', 'danger');
    }
  });

  sock.on('qr:update', (payload) => {
    const qrDataUrl = typeof payload === 'string' ? payload : payload?.qrDataUrl;
    if (qrDataUrl) {
      renderQrCodeInAllPanels(qrDataUrl);
    }
  });

  sock.on('pairing:code', (payload) => {
    const pairingCode = typeof payload === 'string' ? payload : payload?.pairingCode;
    if (pairingCode) {
      renderPairingCodeInAllPanels(pairingCode);
      showCyberToast('Pairing Code', `Kode pairing diterima: ${pairingCode}`, 'success');
    }
  });

  sock.on('pairing:error', (errorMessage) => {
    stopAuthCountdownTimer();
    showConnectionPanelState('idle');
    showTopToast(errorMessage || 'Gagal menerbitkan kode pairing', true);
  });

  sock.on('stats:update', (payload) => {
    if (!getEl('liveApplicationContainer')) return;
    renderDatabaseStatistics(payload.userStats || payload.database, payload.globalStats, payload.trafficSeries);
    if (payload.topCommands) renderTopCommandsLeaderboard(payload.topCommands);
  });

  sock.on('announcements:update', (list) => {
    if (getEl('announcementModalList') || getEl('announcementUnreadBadge')) {
      safeExecute(() => renderAnnouncementsCenterUI(Array.isArray(list) ? list : []), 'announcements:update');
    }
  });

  sock.on('announcement:update', (payload) => {
    if (getEl('announcementModalList') || getEl('announcementUnreadBadge')) {
      safeExecute(() => renderGlobalAnnouncementBanner(payload), 'announcement:update');
    }
  });

  sock.on('terminal:log', (entry) => {
    if (getEl('terminalLogOutput')) appendTerminalLine(entry);
  });
}

// inisialisasi terpadu halaman dashboard
export function initDashboardPage() {
  if (appState.isAppCoreInitialized) return;
  appState.isAppCoreInitialized = true;
  appState.activePageName = 'dashboard';
  appState.dashboardBootStartedAtMs = Date.now();

  appState.onNavigateConnectHome = () => {
    switchWorkspaceTab('dashboard');
    requestAnimationFrame(() => {
      const target = getEl('botInstanceCard') || getEl('botConsoleCard');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  };

  appState.onProfileUpdatedHooks.add(() => {
    syncHomeProfileAndInstanceUI();
  });

  applyCachedUiBootHintImmediately();

  safeExecute(() => {
    window.addEventListener('click', () => {
      const popupMenu = getEl('userDropdownMenuPopup');
      if (popupMenu && !popupMenu.classList.contains('hidden')) popupMenu.classList.add('hidden');
    });

    initDashboardUiEnhancements();
    bindDashboardSocketListeners();
    bindManageSocketListeners();
    initDeveloperIdeObservers();
    initXuCsAiWidget();
    initGlobalGatewayStatsWidget({ socket: getSocketClient() });
    setupDashboardHotkeys();
    initGlobalViewportClickSpark();

    if (!appState.uptimeTickInterval) {
      updateBotUptimeDisplayNow();
      appState.uptimeTickInterval = setInterval(updateBotUptimeDisplayNow, 1000);
    }

    const brandCanvas = getEl('headerBrandTextCanvas');
    if (brandCanvas) {
      const responsiveScale = window.innerWidth < 380 ? 0.5 : (window.innerWidth < 460 ? 0.58 : 0.7);
      initHeaderBrandTextCanvas(brandCanvas, {
        width: 146,
        height: 44,
        centerY: 22,
        fontSize: 27,
        scale: responsiveScale
      });
    }

    if (getEl('terminalLogOutput')) setupTerminalScrollWatcher();
    if (getEl('pluginCodeEditorTextarea')) setupCodeEditorEnhancements();
    if (getEl('broadcastGroupMessageInput')) setupBroadcastTemplatePreviewListener();
    syncBrowserNotifLabel();
    if (getEl('gwMediaTypeSelect')) window.switchGatewayMediaFields?.();
    if (getEl('arVisualRulesList')) renderVisualAutoReplyRules();

    setTimeout(() => {
      fetchCurrentProfileSettings().then(() => {
        syncHomeProfileAndInstanceUI();
      });
    }, 550);

    setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      measureServerPingLatency();
      if (appState.isCurrentUserAdmin) refreshAdminVaultStatus();
    }, 30000);

    document.addEventListener('visibilitychange', () => {
      const sock = getSocketClient();
      if (document.visibilityState === 'visible' && sock) {
        if (!sock.connected) sock.connect();
        else sock.emit('session:sync');
      }
    });
  }, 'initDashboardPage');
}

exposeToWindow({
  openLiveChatFullscreen,
  openAnnouncementCenterModal,
  closeAnnouncementCenterModal,
  markAllAnnouncementsAsRead,
  requestBrowserNotificationPermission,
  toggleUserDropdownMenu,
  copyCurrentGoogleId,
  triggerManualSessionSync,
  switchWorkspaceTab,
  measureServerPingLatency,
  triggerAdminVaultSyncNow,
  openRenewModal,
  closeRenewModal,
  orderPackageViaWhatsApp,
  contactOwnerViaWhatsApp,
  openVoucherRedeemModal,
  closeVoucherRedeemModal,
  submitRedeemVoucher,
  openAccountSecurityModal,
  closeAccountSecurityModal,
  switchSecurityModalTab,
  submitChangeAccountPassword,
  requestPasswordResetOtp,
  submitVerifyPasswordOtp,
  copyPairingCodeValue,
  openSessionActionConfirmModal,
  closeSessionActionConfirmModal,
  confirmSessionActionModal,
  triggerSoftRestartSession,
  triggerClearPreKeys,
  toggleBotSetting,
  openLogoutConfirmationModal,
  closeLogoutConfirmationModal,
  confirmSessionLogout,
  resumeTerminalAutoScroll,
  setTerminalFilter,
  copyTerminalLogs,
  clearTerminalLogs,
  animateMetricCounter,
  triggerSessionMetricGlow,
  syncSessionEntitiesMetricsUI,
  XuCoreApp: { initPage: initDashboardPage }
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initDashboardPage);
} else {
  initDashboardPage();
}
