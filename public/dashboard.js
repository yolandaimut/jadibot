// modul utama halaman dashboard xu core (koneksi baileys, terminal cli, notifikasi, dan navigasi workspace)
import {
  ONBOARDING_DISMISSED_STORAGE_KEY,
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
  downloadPlatformBackupZip,
  exportBotConfigJson,
  exportManagedUsersToCsv,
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
  formatWorkspaceSessionLabel,
  updateWorkspaceSessionLabelUI,
  updateCodeInspectorReport
} from './manage.js';
import {
  initXuCsAiWidget,
  openXuCsAiDialog
} from './csai.js';
import { initGlobalGatewayStatsWidget } from './gateway-stats.js';

let vaultStatusPollTimer = null;
let isVaultStatusFetching = false;
let vaultStatusPollAttempts = 0;
let lastVaultStatusFetchAtMs = 0;

// memperbarui durasi aktif bot dan memicu glow kartu uptime hanya saat sesi baru terhubung
export function updateBotUptimeDisplayNow() {
  const uptimeEl = getEl('statBotUptime');
  const liveDotEl = getEl('sessionStatLiveDot');
  const isOnline = appState.currentConnectionStatus === 'CONNECTED';

  if (liveDotEl) {
    liveDotEl.setAttribute('data-online', isOnline ? 'true' : 'false');
  }

  if (!uptimeEl) {
    wasBotSessionConnected = isOnline;
    return;
  }

  if (!isOnline) {
    wasBotSessionConnected = false;
    uptimeEl.textContent = '00:00:00';
    return;
  }

  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - appState.botStartTimeMs) / 1000));
  const hours = String(Math.floor(elapsedSeconds / 3600)).padStart(2, '0');
  const minutes = String(Math.floor((elapsedSeconds % 3600) / 60)).padStart(2, '0');
  const seconds = String(elapsedSeconds % 60).padStart(2, '0');
  uptimeEl.textContent = `${hours}:${minutes}:${seconds}`;

  // pancarkan animasi cahaya satu kali saat status sesi baru beralih menjadi terhubung
  if (!wasBotSessionConnected) {
    wasBotSessionConnected = true;
    triggerSessionMetricGlow('statBotUptime', uptimeEl);
  }
}

// memeriksa apakah kartu panduan onboarding sudah ditutup oleh pengguna
function isOnboardingDismissed() {
  try {
    return localStorage.getItem(ONBOARDING_DISMISSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

// menutup kartu panduan onboarding 3 langkah dan menyimpannya ke localStorage
export function dismissOnboardingCard() {
  try {
    localStorage.setItem(ONBOARDING_DISMISSED_STORAGE_KEY, '1');
  } catch {}
  getEl('onboardingProgressCard')?.classList.add('hidden');
  showCyberToast('Panduan Ditutup', 'Anda bisa mengakses semua fitur lewat menu atau Ctrl+K.', 'info');
}

// memperbarui ikon langkah selesai atau belum pada kartu onboarding
function updateOnboardingStepBadge(elementId, stepNumber, isCompleted) {
  const stepEl = getEl(elementId);
  if (!stepEl) return;
  if (isCompleted) {
    stepEl.innerHTML = '<svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"/></svg>';
    stepEl.className = 'w-5 h-5 rounded-full accent-bg text-slate-950 flex items-center justify-center shrink-0 mt-0.5';
  } else {
    stepEl.textContent = String(stepNumber);
    stepEl.className = 'w-5 h-5 rounded-full bg-slate-900 border border-slate-700 text-[10px] font-mono-code font-bold text-slate-300 flex items-center justify-center shrink-0 mt-0.5';
  }
}

// mengevaluasi progres 3 langkah onboarding user baru secara otomatis
export function evaluateOnboardingProgress(databaseObj = appState.lastKnownDatabaseSnapshot) {
  const card = getEl('onboardingProgressCard');
  if (!card) return;
  if (isOnboardingDismissed()) {
    card.classList.add('hidden');
    return;
  }

  const db = databaseObj || {};
  const settings = db.settings || {};
  const msgIn = Number(db.totalMessagesReceived || 0);
  const msgOut = Number(db.totalMessagesSent || 0);
  const apiCalls = Number(db.apiKeyStats?.totalCalls || 0);

  const normalizedBotName = String(settings.botName || '').trim().toLowerCase();
  const isCustomBotName = Boolean(normalizedBotName) && !['xu core', 'surya core'].includes(normalizedBotName);

  const step1Done = appState.currentConnectionStatus === 'CONNECTED' || appState.currentConnectionStatus === 'ONLINE' || msgIn > 0 || msgOut > 0;
  const step2Done = Boolean(settings.isAiEnabled) || (Array.isArray(settings.autoReplies) && settings.autoReplies.length > 0) || isCustomBotName;
  const step3Done = msgOut > 0 || apiCalls > 0;

  const completedCount = [step1Done, step2Done, step3Done].filter(Boolean).length;
  if (completedCount >= 3) {
    card.classList.add('hidden');
    return;
  }

  card.classList.remove('hidden');
  const percent = Math.round((completedCount / 3) * 100);
  if (getEl('onboardingProgressCountLabel')) {
    getEl('onboardingProgressCountLabel').textContent = `${completedCount}/3 selesai`;
  }
  if (getEl('onboardingProgressBarFill')) {
    getEl('onboardingProgressBarFill').style.width = `${percent}%`;
  }

  updateOnboardingStepBadge('onboardStep1Icon', 1, step1Done);
  updateOnboardingStepBadge('onboardStep2Icon', 2, step2Done);
  updateOnboardingStepBadge('onboardStep3Icon', 3, step3Done);
}

// menyinkronkan indikator pesan belum dibaca pada tombol navigasi chat di dashboard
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

// mengarahkan pembukaan live chat langsung menuju halaman /chat
export function openLiveChatFullscreen(defaultMode = 'community') {
  window.location.href = defaultMode === 'inbox' ? '/chat?tab=inbox' : '/chat';
}

// menyusun daftar aksi cepat untuk command palette (ctrl + k)
function getCommandPaletteActions() {
  const actions = [
    { id: 'tab-dash', group: 'Navigasi', title: 'Buka Tab Home', desc: 'Lihat metrik, koneksi WA, grafik & terminal CLI', run: () => switchWorkspaceTab('dashboard') },
    { id: 'tab-manage', group: 'Navigasi', title: 'Buka Tab Kelola Bot & Config', desc: 'Auto-Reply, Pesan Sistem, Prefix, Menu, Limit & User', run: () => switchWorkspaceTab('manage') },
    { id: 'tab-cmd', group: 'Navigasi', title: 'Buka Tab Direktori Commands', desc: 'Lihat seluruh perintah aktif Xu Bot atau Private Bot', run: () => switchWorkspaceTab('commands') },
    { id: 'go-community', group: 'Komunitas', title: 'Buka Xu Core Community (/chat)', desc: 'Ruang live chat komunitas, stiker Supabase & reaksi emoji', run: () => { window.location.href = '/chat'; } },
    { id: 'open-profile', group: 'Akun', title: 'Buka Settings Profile', desc: 'Ubah nama akun, foto profil, atau tutup akun', run: () => window.openProfileSettingsModal?.() },
    { id: 'open-wa-inbox', group: 'Live Chat', title: 'Buka WA Live Chat Inbox', desc: 'Pantau dan balas pesan WhatsApp langsung dari browser', run: () => openLiveChatFullscreen('inbox') },
    { id: 'tab-api', group: 'Navigasi', title: 'Buka Tab API Gateway & Webhook', desc: 'Kelola API Key, Webhook Forwarder & Delivery Logs', run: () => switchWorkspaceTab('gateway') }
  ];

  if (appState.isCurrentUserAdmin) {
    actions.push(
      { id: 'tab-ide', group: 'Developer', title: 'Buka Plugin IDE', desc: 'Edit, validasi, dan hot-reload plugin JavaScript', run: () => switchWorkspaceTab('developer') },
      { id: 'open-dev', group: 'Developer', title: 'Buka Panel Developer', desc: 'Monitor sesi global, user WA, snapshot DB, audit log & voucher', run: () => { window.location.href = '/developer'; } },
      { id: 'backup-zip', group: 'Developer', title: 'Unduh Backup ZIP Platform', desc: 'Ekspor arsip database.json & folder plugins', run: () => downloadPlatformBackupZip() }
    );
  }

  actions.push(
    { id: 'export-cfg', group: 'Aksi Cepat', title: 'Export Konfigurasi Bot (.json)', desc: 'Unduh backup seluruh pengaturan bot Anda', run: () => exportBotConfigJson() },
    { id: 'copy-uid', group: 'Aksi Cepat', title: 'Salin User ID Akun', desc: 'Salin ID akun Xu Core ke clipboard', run: () => copyCurrentGoogleId() },
    { id: 'sync-session', group: 'Aksi Cepat', title: 'Sinkronisasi Sesi & Statistik', desc: 'Muat ulang data real-time dari server', run: () => triggerManualSessionSync() },
    { id: 'redeem-voucher', group: 'Aksi Cepat', title: 'Redeem Kode Voucher', desc: 'Klaim kode trial atau bonus masa aktif', run: () => openVoucherRedeemModal() },
    { id: 'renew-plan', group: 'Aksi Cepat', title: 'Perpanjang Masa Aktif Paket', desc: 'Buka opsi perpanjangan langganan', run: () => openRenewModal() },
    { id: 'export-csv', group: 'Aksi Cepat', title: 'Export Daftar User ke CSV', desc: 'Unduh data nomor, limit & status premium (.csv)', run: () => exportManagedUsersToCsv() },
    { id: 'open-notif', group: 'Aksi Cepat', title: 'Buka Pusat Pemberitahuan', desc: 'Lihat pengumuman & pengaturan notifikasi Chrome', run: () => openAnnouncementCenterModal() },
    { id: 'open-security', group: 'Aksi Cepat', title: 'Keamanan & Ganti Kata Sandi', desc: 'Ubah sandi lokal atau reset via OTP WhatsApp', run: () => openAccountSecurityModal() },
    { id: 'restart-bot', group: 'Sesi WA', title: 'Soft Restart Koneksi Bot', desc: 'Hubungkan ulang sesi WhatsApp tanpa logout', run: () => triggerSoftRestartSession() },
    { id: 'clear-prekeys', group: 'Sesi WA', title: 'Bersihkan Cache Sesi (Clear Pre-Keys)', desc: 'Ringankan sesi tanpa menghapus creds.json', run: () => triggerClearPreKeys() },
    { id: 'theme-toggle', group: 'Tema', title: 'Ganti Tema Monokrom (Hitam / Putih)', desc: 'Beralih antara mode gelap dan terang dengan animasi', run: () => { if (typeof window.toggleMonochromeTheme === 'function') window.toggleMonochromeTheme(); } },
    { id: 'go-pricing', group: 'Halaman', title: 'Halaman Sewa Bot (QRIS)', desc: 'Pilih paket Free, Plus, Pro, Elite, Core & riwayat QRIS', run: () => { window.location.href = '/sewabot'; } },
    { id: 'go-docs', group: 'Halaman', title: 'Buka Dokumentasi Xu Core', desc: 'Panduan lengkap API & fitur', run: () => { window.location.href = '/dokumentasi'; } },
    { id: 'open-csai', group: 'Bantuan', title: 'Buka CS AI Xu Core', desc: 'Tanya panduan fitur, pairing bot, API & paket sewa', run: () => openXuCsAiDialog() }
  );

  return actions;
}

// membuka modal command palette
export function openCommandPalette() {
  if (!getEl('commandPaletteModal')) return;
  appState.isCommandPaletteOpen = true;
  appState.cmdPaletteSelectedIndex = 0;
  const input = getEl('cmdPaletteInput');
  if (input) input.value = '';
  toggleModalVisibility('commandPaletteModal', true);
  renderCommandPaletteResults();
  setTimeout(() => input?.focus(), 20);
}

// menutup modal command palette
export function closeCommandPalette() {
  appState.isCommandPaletteOpen = false;
  toggleModalVisibility('commandPaletteModal', false);
}

// memperbarui highlight item aktif pada command palette
export function updateCommandPaletteHighlight() {
  document.querySelectorAll('.cmd-palette-item').forEach((el) => {
    const idx = Number(el.getAttribute('data-cmd-idx'));
    const isActive = idx === appState.cmdPaletteSelectedIndex;
    el.className = `cmd-palette-item w-full text-left px-3 py-2.5 rounded-xl flex items-center justify-between gap-3 transition-colors ${isActive ? 'bg-slate-800/90 border accent-border' : 'border border-transparent hover:bg-slate-900'}`;
  });
}

// mengubah indeks terpilih saat kursor melayang di atas item command palette
export function setCommandPaletteHoverIndex(idx) {
  appState.cmdPaletteSelectedIndex = Number(idx || 0);
  updateCommandPaletteHighlight();
}

// merender daftar hasil pencarian command palette
export function renderCommandPaletteResults() {
  const container = getEl('cmdPaletteResultsList');
  if (!container) return;

  const query = String(getEl('cmdPaletteInput')?.value || '').trim().toLowerCase();
  const allActions = getCommandPaletteActions();

  appState.cmdPaletteFilteredActions = allActions.filter((item) => {
    if (!query) return true;
    return (
      item.title.toLowerCase().includes(query) ||
      item.desc.toLowerCase().includes(query) ||
      item.group.toLowerCase().includes(query)
    );
  });

  if (appState.cmdPaletteSelectedIndex >= appState.cmdPaletteFilteredActions.length) {
    appState.cmdPaletteSelectedIndex = Math.max(0, appState.cmdPaletteFilteredActions.length - 1);
  }

  if (appState.cmdPaletteFilteredActions.length === 0) {
    container.innerHTML = '<div class="py-6 text-center text-xs font-mono-code text-slate-500">Tidak ada aksi yang cocok.</div>';
    return;
  }

  container.innerHTML = appState.cmdPaletteFilteredActions.map((item, idx) => {
    const isActive = idx === appState.cmdPaletteSelectedIndex;
    return `
      <button type="button" onclick="executeCommandPaletteAction(${idx})" onmouseenter="setCommandPaletteHoverIndex(${idx})" data-cmd-idx="${idx}" class="cmd-palette-item w-full text-left px-3 py-2.5 rounded-xl flex items-center justify-between gap-3 transition-colors ${isActive ? 'bg-slate-800/90 border accent-border' : 'border border-transparent hover:bg-slate-900'}">
        <div class="min-w-0">
          <p class="text-xs font-bold text-white truncate">${escapeHtmlString(item.title)}</p>
          <p class="text-[10px] text-slate-400 truncate mt-0.5">${escapeHtmlString(item.desc)}</p>
        </div>
        <span class="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 font-mono-code text-[9px] text-slate-400 shrink-0">${escapeHtmlString(item.group)}</span>
      </button>
    `;
  }).join('');
}

// menjalankan aksi terpilih dari command palette
export function executeCommandPaletteAction(index) {
  const action = appState.cmdPaletteFilteredActions[index];
  closeCommandPalette();
  if (action && typeof action.run === 'function') action.run();
}

// memasang pintasan keyboard global khusus halaman dashboard
function setupDashboardHotkeys() {
  document.addEventListener('keydown', (event) => {
    const key = String(event.key || '').toLowerCase();
    if ((event.ctrlKey || event.metaKey) && key === 'k' && getEl('commandPaletteModal')) {
      event.preventDefault();
      if (appState.isCommandPaletteOpen) closeCommandPalette();
      else openCommandPalette();
      return;
    }

    if (key === 'escape') {
      if (appState.isCommandPaletteOpen) {
        event.preventDefault();
        closeCommandPalette();
        return;
      }
      window.closeProfileSettingsModal?.();
      closeAnnouncementCenterModal();
      closeRenewModal();
      closeVoucherRedeemModal();
      closeAccountSecurityModal();
      closeLogoutConfirmationModal();
      window.closeDeleteUserModal?.();
      window.closeFeatureSuggestionModal?.();
      toggleModalVisibility('groupVisualConfigModal', false);
      return;
    }

    if (!appState.isCommandPaletteOpen) return;

    if (key === 'arrowdown') {
      event.preventDefault();
      if (appState.cmdPaletteFilteredActions.length > 0) {
        appState.cmdPaletteSelectedIndex = (appState.cmdPaletteSelectedIndex + 1) % appState.cmdPaletteFilteredActions.length;
        updateCommandPaletteHighlight();
      }
    } else if (key === 'arrowup') {
      event.preventDefault();
      if (appState.cmdPaletteFilteredActions.length > 0) {
        appState.cmdPaletteSelectedIndex = (appState.cmdPaletteSelectedIndex - 1 + appState.cmdPaletteFilteredActions.length) % appState.cmdPaletteFilteredActions.length;
        updateCommandPaletteHighlight();
      }
    } else if (key === 'enter') {
      event.preventDefault();
      executeCommandPaletteAction(appState.cmdPaletteSelectedIndex);
    }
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

// membuka modal pusat pemberitahuan dan notifikasi
export function openAnnouncementCenterModal() {
  syncBrowserNotifLabel();
  renderAnnouncementsCenterUI(appState.announcementsCache);
  toggleModalVisibility('announcementCenterModal', true);
}

// menutup modal pusat pemberitahuan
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
  showCyberToast('Sinkronisasi', 'Memuat ulang status sesi dan statistik...', 'info');
}

// berpindah antar tab workspace pada halaman dashboard
export function switchWorkspaceTab(targetTab) {
  if (targetTab === 'developer' && !appState.isCurrentUserAdmin) {
    showTopToast('Tab IDE khusus admin platform', true);
    return;
  }

  appState.activeWorkspaceTab = targetTab;
  const isDashboardTab = targetTab === 'dashboard';

  const dashboardOverviewEl = getEl('dashboardExclusiveOverview');
  if (dashboardOverviewEl) {
    dashboardOverviewEl.classList.toggle('hidden', !isDashboardTab);
  }

  const liveContainerEl = getEl('liveApplicationContainer');
  if (liveContainerEl) {
    liveContainerEl.classList.toggle('space-y-3.5', isDashboardTab);
    liveContainerEl.classList.toggle('sm:space-y-4', isDashboardTab);
    liveContainerEl.classList.toggle('pt-2.5', !isDashboardTab);
    liveContainerEl.classList.toggle('sm:pt-3', !isDashboardTab);
  }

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
    gateway: getEl('navTabGateway'),
    developer: getEl('navTabDeveloper'),
    profile: getEl('navTabProfile')
  };

  for (const [key, sectionEl] of Object.entries(views)) {
    if (!sectionEl) continue;
    sectionEl.classList.toggle('hidden', key !== targetTab);
    sectionEl.classList.toggle('grid', key === targetTab);
  }

  for (const [key, btnEl] of Object.entries(buttons)) {
    if (!btnEl) continue;
    if (key === 'developer' && !appState.isCurrentUserAdmin) continue;
    const isActive = key === targetTab;
    btnEl.classList.toggle('accent-bg', isActive);
    btnEl.setAttribute('data-active', isActive ? 'true' : 'false');
  }

  window.scrollTo(0, 0);

  if (isDashboardTab) {
    requestAnimationFrame(() => resizeDashboardCharts());
  }
  if (targetTab === 'manage') {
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

// beralih antara mode autentikasi qr code dan phone pairing
export function switchAuthMode(mode) {
  const isPairing = mode === 'pairing';
  getEl('qrCodeAuthPanel')?.classList.toggle('hidden', isPairing);
  getEl('pairingCodeAuthPanel')?.classList.toggle('hidden', !isPairing);
  const activeCls = 'py-2 rounded-lg text-xs font-semibold transition-all accent-bg text-slate-950';
  const inactiveCls = 'py-2 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-white';
  if (getEl('authTabQrBtn')) getEl('authTabQrBtn').className = isPairing ? inactiveCls : activeCls;
  if (getEl('authTabPairingBtn')) getEl('authTabPairingBtn').className = isPairing ? activeCls : inactiveCls;
}

// memperbarui indikator ukuran cache pre-key beserta peringatan bila >= 5 mb
function updateClearPreKeysSizeIndicator(sizeBytes, sizeLabel) {
  const badgeEl = getEl('clearPreKeysSizeBadge');
  const btnEl = getEl('clearPreKeysBtn');
  if (!badgeEl || !sizeLabel) return;

  const isHeavyCache = Number(sizeBytes || 0) >= 5 * 1024 * 1024;
  badgeEl.textContent = isHeavyCache ? `${sizeLabel} · Disarankan` : sizeLabel;
  badgeEl.classList.remove('hidden');

  if (isHeavyCache) {
    badgeEl.className = 'px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/40 text-amber-300 font-mono-code text-[10px] font-bold';
    if (btnEl) {
      btnEl.classList.remove('border-slate-800', 'text-sky-300');
      btnEl.classList.add('border-amber-500/45', 'text-amber-300');
    }
  } else {
    badgeEl.className = 'px-1.5 py-0.5 rounded-md bg-slate-900 border border-slate-700 text-slate-300 font-mono-code text-[10px]';
    if (btnEl) {
      btnEl.classList.remove('border-amber-500/45', 'text-amber-300');
      btnEl.classList.add('border-slate-800', 'text-sky-300');
    }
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

// mengambil status sinkronisasi supabase vault khusus admin tanpa spam request
export async function refreshAdminVaultStatus(isManualPoll = false, forceNow = false) {
  const wrapEl = getEl('adminVaultStatusWrap');
  const labelEl = getEl('adminVaultStatusLabel');
  const dotEl = getEl('adminVaultStatusDot');
  if (!appState.isCurrentUserAdmin || !wrapEl) return;

  const nowMs = Date.now();
  if (isVaultStatusFetching) return;
  if (!isManualPoll && !forceNow && nowMs - lastVaultStatusFetchAtMs < 2500) return;

  if (!isManualPoll) {
    vaultStatusPollAttempts = 0;
  }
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

// memaksa sinkronisasi penuh ke supabase vault oleh admin dan langsung memuat status baru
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
// menyinkronkan angka metrik dan ukuran sesi dari snapshot monitor global
function syncFromGlobalMonitorSnapshot(monitorSnapshot) {
  if (!monitorSnapshot || typeof monitorSnapshot !== 'object') return;

  const summary = monitorSnapshot.summary;
  if (summary) {
    if (getEl('globalActiveBotsCount')) getEl('globalActiveBotsCount').textContent = Number(summary.onlineCount || 0);
    const connWrap = getEl('globalMonitorConnectingWrap');
    const connEl = getEl('globalConnectingBotsCount');
    if (connWrap && connEl) {
      const connectingVal = Number(summary.connectingCount || 0);
      connEl.textContent = connectingVal;
      connWrap.classList.toggle('hidden', connectingVal <= 0);
    }
  }

  if (!Array.isArray(monitorSnapshot.sessions) || !appState.currentGoogleUserId) return;
  const mySessionRow = monitorSnapshot.sessions.find((row) => row.googleUserId === appState.currentGoogleUserId);
  if (!mySessionRow) return;

  animateMetricCounter('statMessagesReceived', mySessionRow.totalMessagesReceived || 0);
  animateMetricCounter('statMessagesSent', mySessionRow.totalMessagesSent || 0);
  animateMetricCounter('statUniqueUsers', mySessionRow.uniqueUsersCount || 0);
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

  if (mySessionRow.subscription) renderSubscriptionCountdown(mySessionRow.subscription);

  if (mySessionRow.status === 'ONLINE' || mySessionRow.status === 'OFFLINE') {
    const mappedStatus = mySessionRow.status === 'ONLINE' ? 'CONNECTED' : 'DISCONNECTED';
    const badgeText = getEl('connectionStatusText');
    if (badgeText && badgeText.textContent !== mySessionRow.status) {
      updateConnectionUIState(mappedStatus, null, false);
    }
  }
}

const sessionCounterValues = new Map();
const sessionCounterFrames = new Map();
const sessionCounterGlowTimers = new Map();
const sessionCardGlowTimers = new Map();
const sessionCardShimmerTimers = new Map();
let wasBotSessionConnected = false;

// memicu efek border glow, surface bloom, shimmer sweep, dan text-shadow glow pada satu kartu metrik
function triggerSessionMetricGlow(elementId, targetElement) {
  if (!targetElement) return;

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReducedMotion) return;

  const prevGlowTimer = sessionCounterGlowTimers.get(elementId);
  if (prevGlowTimer) clearTimeout(prevGlowTimer);

  targetElement.classList.remove('xu-session-num-glow');
  void targetElement.offsetWidth;
  targetElement.classList.add('xu-session-num-glow');

  const nextGlowTimer = setTimeout(() => {
    targetElement.classList.remove('xu-session-num-glow');
    sessionCounterGlowTimers.delete(elementId);
  }, 1160);
  sessionCounterGlowTimers.set(elementId, nextGlowTimer);

  const metricCard = targetElement.closest('.xu-session-metric-card');
  if (!metricCard) return;

  const prevCardTimer = sessionCardGlowTimers.get(elementId);
  if (prevCardTimer) clearTimeout(prevCardTimer);

  const prevShimmerTimer = sessionCardShimmerTimers.get(elementId);
  if (prevShimmerTimer) clearTimeout(prevShimmerTimer);

  metricCard.classList.remove('xu-session-card-glow', 'xu-session-card-shimmer');
  void metricCard.offsetWidth;
  metricCard.classList.add('xu-session-card-glow', 'xu-session-card-shimmer');

  // lepaskan border glow lebih awal agar css transition meredupkannya dengan mulus
  const nextCardTimer = setTimeout(() => {
    metricCard.classList.remove('xu-session-card-glow');
    sessionCardGlowTimers.delete(elementId);
  }, 560);
  sessionCardGlowTimers.set(elementId, nextCardTimer);

  // bersihkan kelas shimmer tepat setelah animasi sapuan selesai penuh
  const nextShimmerTimer = setTimeout(() => {
    metricCard.classList.remove('xu-session-card-shimmer');
    sessionCardShimmerTimers.delete(elementId);
  }, 1160);
  sessionCardShimmerTimers.set(elementId, nextShimmerTimer);
}

// menganimasikan lonjakan angka metrik sesi bot dengan count-up mulus, text glow, dan shimmer kartu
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

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  sessionCounterValues.set(elementId, nextValue);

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
  const durationMs = 680;
  const delta = nextValue - startValue;

  const stepFrame = (nowMs) => {
    const progress = Math.min(1, (nowMs - startedAt) / durationMs);
    const eased = 1 - Math.pow(1 - progress, 4);
    const currentNum = progress >= 1 ? nextValue : Math.round(startValue + delta * eased);
    const formatted = currentNum.toLocaleString('id-ID');

    if (targetElement.textContent !== formatted) {
      targetElement.textContent = formatted;
    }

    if (progress < 1) {
      sessionCounterFrames.set(elementId, requestAnimationFrame(stepFrame));
    } else {
      sessionCounterFrames.delete(elementId);
    }
  };

  sessionCounterFrames.set(elementId, requestAnimationFrame(stepFrame));
}

// menampilkan sisa masa aktif dan status paket dalam 1 pill horizontal utuh
export function renderSubscriptionCountdown(subscriptionOrExpiresAt) {
  const pill = getEl('subscriptionCountdownPill');
  const hubPlan = getEl('profileHubPlanLabel');

  const isObj = subscriptionOrExpiresAt && typeof subscriptionOrExpiresAt === 'object';
  const expiresAtMs = isObj ? Number(subscriptionOrExpiresAt.expiresAt || 0) : Number(subscriptionOrExpiresAt || 0);
  const rawPlanName = isObj && subscriptionOrExpiresAt.plan ? String(subscriptionOrExpiresAt.plan) : 'Free';
  let cleanPlanName = rawPlanName.split('•')[0].trim() || 'Free';
  const isReseller = Boolean(isObj && subscriptionOrExpiresAt.isReseller);
  const maxSlots = isObj && subscriptionOrExpiresAt.maxSlots ? Number(subscriptionOrExpiresAt.maxSlots) : 1;

  const remainingDays = isObj && subscriptionOrExpiresAt.remainingDays !== undefined
    ? Number(subscriptionOrExpiresAt.remainingDays)
    : Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 86400000));

  if (/trial/i.test(cleanPlanName) && remainingDays > 14) {
    cleanPlanName = 'Active Plan';
  }

  if (isObj) appState.lastSubscriptionMeta = subscriptionOrExpiresAt;

  if (hubPlan) {
    hubPlan.textContent = cleanPlanName;
  }

  if (pill) {
    const isExpired = isObj && subscriptionOrExpiresAt.isExpired !== undefined
      ? Boolean(subscriptionOrExpiresAt.isExpired)
      : (expiresAtMs > 0 && remainingDays <= 0);
    const resellerTag = isReseller ? ` • Reseller (${maxSlots} Slot)` : ` • ${maxSlots} Slot`;

    let tierState = 'active';
    if (isExpired) {
      pill.textContent = `${cleanPlanName}${resellerTag} • Habis`;
      tierState = 'expired';
    } else if (expiresAtMs > 0) {
      pill.textContent = `${cleanPlanName}${resellerTag} • Sisa ${remainingDays} Hari`;
      tierState = remainingDays <= 3 ? 'warn' : (isReseller ? 'reseller' : 'active');
    } else {
      pill.textContent = `${cleanPlanName}${resellerTag} • Aktif`;
      tierState = 'active';
    }

    pill.setAttribute('data-tier-state', tierState);
    pill.className = 'xu-status-pill-plan';
  }

  const metaInfo = getEl('renewCurrentPlanMeta');
  if (metaInfo) {
    metaInfo.innerHTML = `<span>Paket: <strong class="text-white">${escapeHtmlString(cleanPlanName)}</strong></span><span>Slot: <strong class="accent-text">${maxSlots}</strong></span>`;
  }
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

// memperbarui seluruh statistik, saklar, gateway, dan form pengaturan dashboard
function renderDatabaseStatistics(databaseObject, globalStatsObject, trafficSeriesArg) {
  if (databaseObject) {
    appState.lastKnownDatabaseSnapshot = databaseObject;
    animateMetricCounter('statMessagesReceived', databaseObject.totalMessagesReceived || 0);
    animateMetricCounter('statMessagesSent', databaseObject.totalMessagesSent || 0);
    animateMetricCounter('statUniqueUsers', Array.isArray(databaseObject.uniqueUsers) ? databaseObject.uniqueUsers.length : 0);

    const resolvedSub = databaseObject.subscription
      ? { ...databaseObject.subscription }
      : (databaseObject.expiresAt ? { expiresAt: databaseObject.expiresAt } : appState.lastSubscriptionMeta);
    if (resolvedSub) {
      renderSubscriptionCountdown(resolvedSub);
    }

    if (Array.isArray(trafficSeriesArg)) updateTrafficHistoryChart(trafficSeriesArg);
    else if (Array.isArray(appState.latestTrafficSeries)) updateTrafficHistoryChart(appState.latestTrafficSeries);
    else if (databaseObject.trafficHistory) updateTrafficHistoryChart(databaseObject.trafficHistory);

    const isAutoRead = databaseObject.settings?.autoRead ?? true;
    const isPublicMode = databaseObject.settings?.publicMode ?? true;
    setPillSwitchState('toggleAutoReadBtn', isAutoRead);
    setPillSwitchState('togglePublicModeBtn', isPublicMode);
    if (getEl('botProfileModeLabel')) {
      getEl('botProfileModeLabel').textContent = isPublicMode ? 'Public Mode' : 'Self Mode';
    }

    if (databaseObject.apiKey !== undefined || databaseObject.apiKeyStats) {
      renderGatewayKeyUI(databaseObject.apiKey, databaseObject.apiKeyStats);
    }
    if (Array.isArray(databaseObject.webhookLogs)) renderWebhookDeliveryLogs(databaseObject.webhookLogs);

    populateSettingsForm(databaseObject.settings, databaseObject.privateSettings, databaseObject.botType);
    evaluateOnboardingProgress(databaseObject);
  }

  if (globalStatsObject) {
    if (getEl('globalActiveBotsCount')) getEl('globalActiveBotsCount').textContent = globalStatsObject.totalActiveBots || 0;
    if (getEl('globalTotalTrafficCount')) {
      const combinedTraffic = (globalStatsObject.globalMessagesReceived || 0) + (globalStatsObject.globalMessagesSent || 0);
      getEl('globalTotalTrafficCount').textContent = combinedTraffic.toLocaleString('id-ID');
    }
  }
}

// membuka dan menutup modal perpanjangan paket serta kontak owner whatsapp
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

// membuka, menutup, dan mengirim klaim kode voucher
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

// membuka, menutup, dan mengelola modal keamanan akun serta reset sandi otp whatsapp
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
  const activeCls = 'py-1.5 rounded-lg font-bold accent-bg text-slate-950 transition-all';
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

// mengatur ulang panel autentikasi qr code dan pairing code
function resetAuthenticationPanelsUI() {
  const qrImg = getEl('qrCodeImageElement');
  if (qrImg) {
    qrImg.src = '';
    qrImg.classList.add('hidden');
  }
  if (getEl('qrCodeStatusText')) {
    getEl('qrCodeStatusText').textContent = 'Klik tombol di bawah untuk menginisialisasi sesi dan menampilkan QR Code terbaru.';
  }
  getEl('pairingCodeDisplayWrapper')?.classList.add('hidden');
  getEl('copyPairingCodeBtn')?.classList.add('hidden');
  if (getEl('pairingCodeValue')) getEl('pairingCodeValue').textContent = '----';
}

// memperbarui status koneksi ui, waktu mulai uptime, dan kesiapan kontrol api
export function updateConnectionUIState(statusState, profileObject, isAutoReconnect = false) {
  const badge = getEl('connectionStatusBadge');
  if (!badge) return;

  const wasConnectedBefore = appState.currentConnectionStatus === 'CONNECTED';
  const normalizedStatus = String(statusState || 'disconnected').toLowerCase();
  appState.currentConnectionStatus = normalizedStatus === 'connected' || normalizedStatus === 'online'
    ? 'CONNECTED'
    : (normalizedStatus === 'connecting' ? 'CONNECTING' : 'DISCONNECTED');

  const icon = getEl('connectionStatusIcon');
  const text = getEl('connectionStatusText');
  const profileCard = getEl('connectedProfileCard');
  const autoReconnectNotice = getEl('autoReconnectNotice');
  const authBox = getEl('authenticationBox');

  if (normalizedStatus === 'connected' || normalizedStatus === 'online') {
    badge.className = 'flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[11px] font-semibold font-mono-code shrink-0 shadow-[0_0_12px_rgba(16,185,129,0.2)]';
    if (icon) icon.className = 'w-2 h-2 rounded-full bg-emerald-500';
    if (text) text.textContent = 'ONLINE';
    profileCard?.classList.remove('hidden');
    autoReconnectNotice?.classList.add('hidden');
    authBox?.classList.add('hidden');
    resetAuthenticationPanelsUI();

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
      if (getEl('botProfileName')) getEl('botProfileName').textContent = profileObject.name || 'WhatsApp Bot';
      if (getEl('botProfileNumber')) getEl('botProfileNumber').textContent = `+${profileObject.number || '-'}`;
      if (getEl('botProfileAvatar')) getEl('botProfileAvatar').src = resolvedAvatar;
      if (!appState.brandingAvatarBase64Payload && getEl('brandingAvatarPreviewImg')) {
        getEl('brandingAvatarPreviewImg').src = resolvedAvatar;
      }
    }
  } else if (normalizedStatus === 'connecting') {
    badge.className = 'flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-400 text-[11px] font-semibold font-mono-code shrink-0';
    if (icon) icon.className = 'w-2 h-2 rounded-full bg-amber-400 animate-ping';
    if (text) text.textContent = 'CONNECTING';
    profileCard?.classList.add('hidden');
    autoReconnectNotice?.classList.toggle('hidden', !isAutoReconnect);
    authBox?.classList.toggle('hidden', isAutoReconnect);
  } else {
    window._xuActiveBotJid = '';
    badge.className = 'flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/10 border border-rose-500/30 text-rose-400 text-[11px] font-semibold font-mono-code shrink-0';
    if (icon) icon.className = 'w-2 h-2 rounded-full bg-rose-500 animate-pulse';
    if (text) text.textContent = 'OFFLINE';
    profileCard?.classList.add('hidden');
    autoReconnectNotice?.classList.add('hidden');
    authBox?.classList.remove('hidden');
  }

  updateBotUptimeDisplayNow();
  evaluateOnboardingProgress();
  syncGatewayAndWebhookAvailability();
}

// memulai tautan bot whatsapp melalui qr code atau 8-digit pairing code
export function initiateConnection(method) {
  const sock = getSocketClient();
  if (method === 'pairing') {
    const phoneInput = getEl('pairingPhoneInput')?.value.trim() || '';
    if (!phoneInput) return showTopToast('Masukkan nomor WhatsApp terlebih dahulu', true);
    sock?.emit('session:connect', { method: 'pairing', phoneNumber: phoneInput });
    showTopToast('Meminta 8-digit pairing code...');
  } else {
    sock?.emit('session:connect', { method: 'qr' });
    if (getEl('qrCodeStatusText')) {
      getEl('qrCodeStatusText').textContent = 'Menghubungkan ke server WhatsApp, mohon tunggu QR Code...';
    }
    showTopToast('Menginisialisasi sesi QR Code...');
  }
}

// menyalin kode pairing 8 digit ke clipboard
export async function copyPairingCodeValue() {
  const codeText = String(getEl('pairingCodeValue')?.textContent || '').trim();
  if (!codeText || codeText === '----') {
    showCyberToast('Belum Ada Kode', 'Request 8-Digit Pairing Code terlebih dahulu.', 'danger');
    return;
  }
  const isCopied = await copyTextToClipboard(codeText, 'Pairing Code Disalin', 'Kode pairing belum tersedia.');
  if (isCopied) {
    flashCopyButtonCheckmark(
      'copyPairingCodeBtn',
      'copyPairingCodeIcon',
      'Copy Pairing Code',
      (timer) => { appState.pairingCopyResetTimer = timer; },
      appState.pairingCopyResetTimer
    );
  }
}

// memicu soft restart koneksi bot tanpa menghapus kredensial
export function triggerSoftRestartSession() {
  getSocketClient()?.emit('session:restart');
  showTopToast('Memulai soft restart koneksi bot...');
}

// memicu pembersihan file pre-key sesi tanpa menghapus creds.json
export function triggerClearPreKeys() {
  const btn = getEl('clearPreKeysBtn');
  if (btn) btn.disabled = true;
  getSocketClient()?.emit('session:clear-prekeys');
  showCyberToast('Pemeliharaan Sesi', 'Membersihkan pre-key/sender-key tanpa menghapus creds.json...', 'info');
}

// mengubah saklar cepat pengaturan bot di kartu profil
export function toggleBotSetting(settingKey) {
  getSocketClient()?.emit('settings:toggle', { key: settingKey });
}

// membuka, menutup, dan mengeksekusi modal konfirmasi hapus sesi bot
export function openLogoutConfirmationModal() { toggleModalVisibility('logoutConfirmModal', true); }
export function closeLogoutConfirmationModal() { toggleModalVisibility('logoutConfirmModal', false); }

export function confirmSessionLogout() {
  closeLogoutConfirmationModal();
  getSocketClient()?.emit('session:logout');
  resetAuthenticationPanelsUI();
  showTopToast('Menghapus sesi bot Anda...');
}

// memantau posisi scroll terminal cli untuk auto-scroll cerdas
function setupTerminalScrollWatcher() {
  const terminalBox = getEl('terminalLogOutput');
  const resumeBtn = getEl('resumeAutoScrollBtn');
  if (!terminalBox || !resumeBtn) return;

  terminalBox.addEventListener('scroll', () => {
    const distanceFromBottom = terminalBox.scrollHeight - terminalBox.scrollTop - terminalBox.clientHeight;
    appState.isTerminalAutoScrollEnabled = distanceFromBottom <= 24;
    resumeBtn.classList.toggle('hidden', appState.isTerminalAutoScrollEnabled);
  });
}

// mengaktifkan kembali auto-scroll terminal cli ke baris terbawah
export function resumeTerminalAutoScroll() {
  const terminalBox = getEl('terminalLogOutput');
  appState.isTerminalAutoScrollEnabled = true;
  getEl('resumeAutoScrollBtn')?.classList.add('hidden');
  if (terminalBox) terminalBox.scrollTop = terminalBox.scrollHeight;
}

// mengubah filter level log yang tampil di terminal cli
export function setTerminalFilter(levelFilter) {
  appState.activeLogFilter = levelFilter;
  updateButtonGroupState(
    '.log-filter-btn',
    'data-log-filter',
    levelFilter,
    'log-filter-btn px-2.5 py-0.5 rounded-md accent-bg text-slate-950 font-bold',
    'log-filter-btn px-2.5 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-slate-400 hover:text-white'
  );
  renderFilteredTerminalLogs();
}

// membangun elemen satu baris log terminal cli
function buildTerminalLineElement(logEntry) {
  const cleanMessage = String(logEntry?.message ?? '').trim();
  if (!cleanMessage) return null;

  const lineElement = document.createElement('div');
  const normalizedLevel = String(logEntry?.level || 'info').toLowerCase();
  const colorMap = { success: 'text-emerald-400', warn: 'text-amber-300', error: 'text-rose-400', msg: 'text-cyan-400' };
  const levelColorClass = colorMap[normalizedLevel] || 'text-slate-300';

  lineElement.className = `block m-0 p-0 whitespace-pre-wrap break-all ${levelColorClass}`;
  lineElement.innerHTML = `<span class="text-slate-500 select-none">[${escapeHtmlString(logEntry?.timestamp || '--:--:--')}]</span> ${escapeHtmlString(cleanMessage)}`;
  return lineElement;
}

// merender ulang seluruh log terminal sesuai filter level aktif
function renderFilteredTerminalLogs() {
  const terminalBox = getEl('terminalLogOutput');
  if (!terminalBox) return;
  terminalBox.innerHTML = '';

  for (const entry of appState.terminalLogsBuffer) {
    const entryLevel = String(entry?.level || 'info').toLowerCase();
    if (appState.activeLogFilter !== 'all' && entryLevel !== appState.activeLogFilter) continue;
    const lineEl = buildTerminalLineElement(entry);
    if (lineEl) terminalBox.appendChild(lineEl);
  }
  if (appState.isTerminalAutoScrollEnabled) terminalBox.scrollTop = terminalBox.scrollHeight;
}

// menambahkan satu baris log baru ke buffer dan tampilan terminal cli
function appendTerminalLine(logEntry) {
  if (!logEntry?.message) return;
  appState.terminalLogsBuffer.push(logEntry);
  if (appState.terminalLogsBuffer.length > 200) appState.terminalLogsBuffer.shift();

  const entryLevel = String(logEntry?.level || 'info').toLowerCase();
  if (appState.activeLogFilter !== 'all' && entryLevel !== appState.activeLogFilter) return;

  const terminalBox = getEl('terminalLogOutput');
  const lineElement = buildTerminalLineElement(logEntry);
  if (!terminalBox || !lineElement) return;

  terminalBox.appendChild(lineElement);
  if (appState.isTerminalAutoScrollEnabled) terminalBox.scrollTop = terminalBox.scrollHeight;
}

// menyalin isi log terminal cli ke clipboard
export function copyTerminalLogs() {
  copyTextToClipboard(getEl('terminalLogOutput')?.innerText, 'Log Disalin', 'Terminal masih kosong.');
}

// membersihkan buffer dan tampilan terminal cli
export function clearTerminalLogs() {
  appState.terminalLogsBuffer = [];
  if (getEl('terminalLogOutput')) getEl('terminalLogOutput').innerHTML = '';
  showTopToast('Tampilan terminal dibersihkan');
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
        avatarUrl: payload.user.pictureUrl || ''
      });

      if (getEl('sessionIdentifierDisplay')) {
        getEl('sessionIdentifierDisplay').textContent = `User ID: ${appState.currentGoogleUserId}`;
      }
    }

    syncHeaderDropdownRoleHexBadge(appState.isCurrentUserAdmin);

    if (!getEl('liveApplicationContainer')) return;

    const ideBtn = getEl('navTabDeveloper');
    const backupMenuBtn = getEl('navBackupZipMenuBtn');
    const topEndpointsSection = getEl('topActiveEndpointsSection');
    const devView = getEl('workspaceDeveloperView');
    const adminPanelLink = getEl('navAdminPanelLink');

    if (appState.isCurrentUserAdmin) {
      if (ideBtn) { ideBtn.classList.remove('hidden'); ideBtn.classList.add('flex'); }
      if (backupMenuBtn) { backupMenuBtn.classList.remove('hidden'); backupMenuBtn.classList.add('flex'); }
      if (topEndpointsSection) topEndpointsSection.classList.remove('hidden');
    } else {
      if (ideBtn) ideBtn.remove();
      if (backupMenuBtn) backupMenuBtn.remove();
      if (topEndpointsSection) topEndpointsSection.remove();
      if (devView) devView.remove();
      if (adminPanelLink) adminPanelLink.remove();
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
      const minSkeletonHoldMs = Math.max(0, 620 - elapsedSinceBoot);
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
    updateConnectionUIState('DISCONNECTED', null);
    renderDatabaseStatistics(payload.database, payload.globalStats);
    resetAuthenticationPanelsUI();
  });

  sock.on('connection:status', (payload) => {
    if (!getEl('connectionStatusBadge')) return;
    updateConnectionUIState(payload.status, payload.profile, Boolean(payload.isAutoReconnect));
    if (String(payload?.status).toUpperCase() !== 'DISCONNECTED' || !payload?.reason) return;

    const reason = String(payload.reason);
    notifyBotDisconnectIfAllowed(reason);

    if (reason === 'SUBSCRIPTION_EXPIRED') {
      showCyberToast('Masa Aktif Habis', 'Langganan bot Anda telah berakhir. Silakan perpanjang paket.', 'danger');
      openRenewModal();
    } else if (reason === 'RELINK_REQUIRED') {
      showCyberToast('Tautan Ulang Diperlukan', 'Sesi WhatsApp kadaluarsa, silakan scan QR atau Pairing ulang.', 'danger');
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
      if (res.subscription) renderSubscriptionCountdown(res.subscription);
      showCyberToast('Voucher Berhasil', `Masa aktif bertambah +${res.addedDays} hari.`, 'success');
    } else {
      showCyberToast('Klaim Gagal', res?.errorMessage || 'Kode voucher tidak valid.', 'danger');
    }
  });

  sock.on('qr:update', (payload) => {
    const qrImg = getEl('qrCodeImageElement');
    const qrText = getEl('qrCodeStatusText');
    if (!qrImg || !qrText) return;
    const qrDataUrl = typeof payload === 'string' ? payload : payload?.qrDataUrl;
    if (qrDataUrl) {
      getEl('autoReconnectNotice')?.classList.add('hidden');
      getEl('authenticationBox')?.classList.remove('hidden');
      switchAuthMode('qr');
      qrImg.src = qrDataUrl;
      qrImg.classList.remove('hidden');
      qrText.textContent = 'Scan QR Code ini menggunakan aplikasi WhatsApp Anda (Perangkat Tertaut).';
    }
  });

  sock.on('pairing:code', (payload) => {
    const pairingCode = typeof payload === 'string' ? payload : payload?.pairingCode;
    if (pairingCode && getEl('pairingCodeValue')) {
      getEl('autoReconnectNotice')?.classList.add('hidden');
      getEl('authenticationBox')?.classList.remove('hidden');
      switchAuthMode('pairing');
      getEl('pairingCodeDisplayWrapper')?.classList.remove('hidden');
      getEl('copyPairingCodeBtn')?.classList.remove('hidden');
      getEl('pairingCodeValue').textContent = pairingCode;
      showCyberToast('Pairing Code', `Kode pairing diterima: ${pairingCode}`, 'success');
    }
  });

  sock.on('pairing:error', (errorMessage) => {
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

// inisialisasi terpadu halaman dashboard dengan pemisahan bersih dari modul chat
export function initDashboardPage() {
  if (appState.isAppCoreInitialized) return;
  appState.isAppCoreInitialized = true;
  appState.activePageName = 'dashboard';
  appState.dashboardBootStartedAtMs = Date.now();

  appState.onNavigateConnectHome = () => {
    switchWorkspaceTab('dashboard');
    requestAnimationFrame(() => {
      const authBox = getEl('authenticationBox');
      if (authBox && !authBox.classList.contains('hidden')) {
        authBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  };

  applyCachedUiBootHintImmediately();

  safeExecute(() => {
    window.addEventListener('click', () => {
      const popupMenu = getEl('userDropdownMenuPopup');
      if (popupMenu && !popupMenu.classList.contains('hidden')) popupMenu.classList.add('hidden');
    });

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
      const responsiveScale = window.innerWidth < 380 ? 0.48 : (window.innerWidth < 460 ? 0.56 : 0.7);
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
      fetchCurrentProfileSettings();
    }, 600);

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

// mengekspos seluruh fungsi dashboard ke window agar atribut html tetap berjalan 100% normal
exposeToWindow({
  dismissOnboardingCard,
  openLiveChatFullscreen,
  openCommandPalette,
  closeCommandPalette,
  renderCommandPaletteResults,
  updateCommandPaletteHighlight,
  setCommandPaletteHoverIndex,
  executeCommandPaletteAction,
  openAnnouncementCenterModal,
  closeAnnouncementCenterModal,
  markAllAnnouncementsAsRead,
  requestBrowserNotificationPermission,
  toggleUserDropdownMenu,
  copyCurrentGoogleId,
  triggerManualSessionSync,
  switchWorkspaceTab,
  switchAuthMode,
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
  initiateConnection,
  copyPairingCodeValue,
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
  XuCoreApp: { initPage: initDashboardPage }
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initDashboardPage);
} else {
  initDashboardPage();
}
