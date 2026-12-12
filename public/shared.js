// modul fondasi bersama xu core untuk dashboard, chat, dan panel developer
export const EXCLUSIVE_ADMIN_EMAIL = 'suryadev2105@gmail.com';
export const EXCLUSIVE_ADMIN_GOOGLE_ID = '113793372874509761088';
export const READ_ANNOUNCEMENTS_STORAGE_KEY = 'xu_core_read_announcements';
export const ONBOARDING_DISMISSED_STORAGE_KEY = 'xu_core_onboarding_dismissed';
export const STICKER_CACHE_PREFIX = 'xu_core_stickers_v1_';
export const UI_BOOT_HINT_KEY = 'xu_core_ui_boot_hint_v1';
export const LAST_CHAT_CACHE_USER_KEY = 'xu_core_last_chat_uid';
export const QUICK_REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
export const MAX_CPU_POINTS = 25;

// state terpusat yang dibagikan secara aman antar es module
export const appState = {
  isAppCoreInitialized: false,
  activePageName: 'dashboard',
  botStartTimeMs: Date.now(),
  loadedPluginsCache: [],
  featureCatalogCache: [],
  privateBotCatalogCache: [],
  currentDisabledCategories: [],
  currentGroupConfigsMap: {},
  isCurrentUserAdmin: false,
  currentGoogleUserId: '',
  currentUserEmail: '',
  currentUserFullName: 'User',
  currentUserAvatarUrl: '',
  currentUserHandle: '',
  currentUserProfileData: null,
  adminWhatsAppNumber: '6285700408187',
  currentConnectionStatus: 'DISCONNECTED',
  currentActiveBotType: 'xu_bot',
  lastKnownDatabaseSnapshot: null,

  announcementsCache: [],
  terminalLogsBuffer: [],
  activeLogFilter: 'all',
  isTerminalAutoScrollEnabled: true,

  managedUsersCache: [],
  managedGroupsCache: [],
  managedUserFilter: 'all',
  selectedManagedUserJids: new Set(),

  scheduledMessagesCache: [],
  directTargetMode: 'group',
  scheduleTargetMode: 'group',

  currentGatewayApiKey: '',
  isGatewayKeyVisible: false,
  gatewayLocalFilePayload: null,
  gwCopyIconResetTimer: null,
  gwCopySnippetResetTimer: null,
  pairingCopyResetTimer: null,

  visualAutoReplyRules: [],
  isAutoReplyRawMode: false,
  brandingAvatarBase64Payload: '',
  pendingProfileAvatarBase64: '',
  webhookDeliveryLogsCache: [],
  publicChatMessagesCache: [],
  waLiveInboxCache: [],
  activeWaInboxJid: '',
  activeWorkspaceTab: 'dashboard',
  isCommandPaletteOpen: false,
  cmdPaletteSelectedIndex: 0,
  cmdPaletteFilteredActions: [],
  isLiveChatFullscreenOpen: false,
  activeLiveChatMode: 'inbox',
  isMobileInboxConversationOpen: false,

  pendingDeleteUserJid: null,
  latestTrafficSeries: null,
  lastSubscriptionMeta: null,
  refreshStartedAt: 0,
  refreshFallbackTimer: null,
  uptimeTickInterval: null,

  communityStickersCache: [],
  communityMembersCache: [],
  dmRoomsListCache: [],
  hiddenWaChatsMapCache: {},
  activeChatPageSection: 'community',

  hasRevealedDashboardLive: false,
  dashboardBootStartedAtMs: Date.now(),
  runtimeInspectorLogs: [],

  // hook opsional lintas modul tanpa circular dependency
  onProfileUpdatedHooks: new Set(),
  onBeforeAccountDeletedHooks: new Set(),
  onNavigateConnectHome: null,
  onSyncChatUnread: null
};

let sharedSocketInstance = null;

// menginisialisasi koneksi socket.io sekali saja saat library tersedia di halaman
export function getSocketClient() {
  if (sharedSocketInstance) return sharedSocketInstance;
  if (typeof window.io !== 'function') return null;

  sharedSocketInstance = window.io({
    withCredentials: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionAttempts: Infinity
  });
  window.socketClient = sharedSocketInstance;
  return sharedSocketInstance;
}

// mengekspos fungsi modul ke window agar seluruh atribut onclick/oninput html tetap bekerja
export function exposeToWindow(bindingsMap = {}) {
  for (const [key, value] of Object.entries(bindingsMap)) {
    if (key && value !== undefined) {
      window[key] = value;
    }
  }
}

// mengambil elemen dom secara aman berdasarkan id
export function getEl(elementId) {
  if (!elementId) return null;
  return document.getElementById(elementId);
}

// menyinkronkan penguncian scroll body saat ada modal atau dialog cs ai yang terbuka
export function syncBodyScrollLockState() {
  const hasVisibleModal = Array.from(document.querySelectorAll('[id$="Modal"]')).some(
    (el) => !el.classList.contains('hidden')
  );
  const csAiDialog = getEl('xuCsAiDialog');
  const isCsAiOpen = Boolean(csAiDialog && !csAiDialog.hidden);
  const shouldLock = hasVisibleModal || isCsAiOpen;

  document.documentElement.classList.toggle('xu-modal-open', shouldLock);
  document.body.classList.toggle('xu-modal-open', shouldLock);
}

// membuka atau menutup modal berdasarkan id sambil menjaga kunci scroll latar belakang
export function toggleModalVisibility(modalId, isVisible) {
  const modal = getEl(modalId);
  if (!modal) return;
  modal.classList.toggle('hidden', !isVisible);
  modal.classList.toggle('flex', isVisible);
  syncBodyScrollLockState();
}

// menjalankan fungsi dengan pelindung try-catch agar error lokal tidak menghentikan skrip lain
export function safeExecute(actionFn, contextLabel = 'UI') {
  try {
    return actionFn();
  } catch (err) {
    console.error(`[${contextLabel}]`, err);
    return null;
  }
}

// menyandikan karakter html untuk mencegah xss saat membangun template string
export function escapeHtmlString(rawString) {
  return String(rawString ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// memverifikasi apakah akun termasuk developer utama platform
export function checkExclusiveAdminUser(userObj) {
  if (!userObj) return false;
  const email = String(userObj.email || '').trim().toLowerCase();
  const googleId = String(userObj.googleId || userObj.userId || '').trim();
  return email === EXCLUSIVE_ADMIN_EMAIL || googleId === EXCLUSIVE_ADMIN_GOOGLE_ID;
}

// menyalin teks ke clipboard dengan notifikasi umpan balik
export async function copyTextToClipboard(textValue, successTitle = 'Disalin', emptyMessage = 'Tidak ada teks untuk disalin.') {
  const cleanText = String(textValue || '').trim();
  if (!cleanText) {
    showCyberToast('Kosong', emptyMessage, 'danger');
    return false;
  }
  try {
    await navigator.clipboard.writeText(cleanText);
    showCyberToast(successTitle, 'Teks berhasil disalin ke clipboard.', 'info');
    return true;
  } catch {
    showCyberToast('Gagal Menyalin', 'Izin clipboard ditolak browser.', 'danger');
    return false;
  }
}

// memformat timestamp menjadi tanggal dan jam zona Asia/Jakarta
export function formatWibDateTime(timestampMs) {
  const parsedMs = Number(timestampMs || 0);
  if (!parsedMs) return '-';
  const datePart = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  }).format(new Date(parsedMs));
  const timePart = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(parsedMs)).replace('.', ':');
  return `${datePart}, ${timePart} WIB`;
}

// memformat timestamp menjadi jam menit saja zona Asia/Jakarta
export function formatWibTimeOnly(timestampMs) {
  const parsedMs = Number(timestampMs || 0);
  if (!parsedMs) return '--:--';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(parsedMs)).replace('.', ':');
}

// memformat label pemisah hari pada linimasa chat zona Asia/Jakarta
export function formatWibDayDivider(timestampMs) {
  const parsedMs = Number(timestampMs || Date.now());
  const dateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const targetKey = dateFormatter.format(new Date(parsedMs));
  const todayKey = dateFormatter.format(new Date());
  const yesterdayKey = dateFormatter.format(new Date(Date.now() - 86400000));
  if (targetKey === todayKey) return 'Hari ini';
  if (targetKey === yesterdayKey) return 'Kemarin';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'long',
    year: 'numeric'
  }).format(new Date(parsedMs));
}

// mengubah kelas aktif dan nonaktif pada sekelompok tombol filter
export function updateButtonGroupState(selector, dataAttr, activeValue, activeClass, inactiveClass) {
  document.querySelectorAll(selector).forEach((buttonEl) => {
    const isMatched = buttonEl.getAttribute(dataAttr) === activeValue;
    buttonEl.className = isMatched ? activeClass : inactiveClass;
  });
}

// mengubah ikon tombol salin menjadi tanda centang selama 2 detik
export function flashCopyButtonCheckmark(btnId, iconId, defaultTitle, timerSetter, existingTimer) {
  const btn = getEl(btnId);
  const icon = getEl(iconId);
  if (!icon) return;

  icon.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" d="M5 13l4 4L19 7" />';
  if (btn) {
    btn.classList.remove('text-slate-400');
    btn.classList.add('text-emerald-400');
    btn.title = 'Copied!';
  }

  if (existingTimer) clearTimeout(existingTimer);
  timerSetter(setTimeout(() => {
    icon.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />';
    if (btn) {
      btn.classList.remove('text-emerald-400');
      btn.classList.add('text-slate-400');
      btn.title = defaultTitle;
    }
    timerSetter(null);
  }, 2000));
}

// membaca file lokal menjadi data url base64 secara promise
export function readFileAsDataUrlPromise(fileObj) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca file dari perangkat.'));
    reader.readAsDataURL(fileObj);
  });
}

// membangun kartu empty state modern dengan ikon svg dan tombol hubungkan opsional
export function buildModernEmptyStateHtml({
  message = 'Belum ada data tersedia.',
  iconType = 'default',
  showConnectBtn = false,
  compact = false
} = {}) {
  const iconPaths = {
    offline: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M18.364 5.636a9 9 0 010 12.728m-3.536-3.536a4 4 0 010-5.656m-5.656 5.656a4 4 0 010-5.656m-3.536 9.192a9 9 0 010-12.728M3 3l18 18"/>',
    group: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/>',
    user: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/>',
    schedule: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>',
    webhook: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/>',
    rule: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z"/>',
    catalog: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z"/>',
    default: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"/>'
  };

  const selectedIcon = iconPaths[iconType] || iconPaths.default;
  const paddingCls = compact ? 'px-5 py-5 gap-2.5' : 'px-6 py-7 gap-3';
  const iconBoxCls = compact ? 'w-9 h-9 rounded-xl' : 'w-11 h-11 rounded-2xl';
  const iconSvgCls = compact ? 'w-4 h-4' : 'w-5 h-5';

  const connectBtnHtml = showConnectBtn
    ? `
      <button type="button" onclick="navigateToConnectBotHome()" class="mt-0.5 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg accent-bg text-[11px] font-bold transition-all active:scale-95 accent-shadow">
        <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M13 10V3L4 14h7v7l9-11h-7z"/>
        </svg>
        <span>Hubungkan Sekarang</span>
      </button>
    `
    : '';

  return `
    <div class="col-span-full rounded-xl bg-slate-950/55 border border-dashed border-slate-800/90 ${paddingCls} flex flex-col items-center justify-center text-center">
      <div class="${iconBoxCls} bg-slate-900/90 border border-slate-800 text-slate-400 flex items-center justify-center shrink-0">
        <svg class="${iconSvgCls}" fill="none" stroke="currentColor" viewBox="0 0 24 24">${selectedIcon}</svg>
      </div>
      <p class="text-[11px] leading-relaxed text-slate-400 animate-pulse max-w-[230px] sm:max-w-[260px] mx-auto">
        ${escapeHtmlString(message)}
      </p>
      ${connectBtnHtml}
    </div>
  `;
}

// menampilkan notifikasi toast seragam untuk seluruh halaman
export function showCyberToast(title, message, variant = 'success') {
  const container = getEl('cyberToastContainer');
  if (!container) return;

  const styles = {
    success: {
      border: 'border-emerald-500/35',
      glow: 'shadow-[0_8px_28px_rgba(16,185,129,0.18)]',
      badge: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
      bar: 'bg-emerald-400',
      icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M5 13l4 4L19 7"/>'
    },
    danger: {
      border: 'border-rose-500/35',
      glow: 'shadow-[0_8px_28px_rgba(244,63,94,0.2)]',
      badge: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
      bar: 'bg-rose-500',
      icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01M5.07 19h13.86c1.54 0 2.5-1.67 1.73-3L13.73 4c-.77-1.33-2.69-1.33-3.46 0L3.34 16c-.77 1.33.19 3 1.73 3z"/>'
    },
    info: {
      border: 'border-sky-500/35',
      glow: 'shadow-[0_8px_28px_rgba(14,165,233,0.18)]',
      badge: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
      bar: 'bg-sky-400',
      icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>'
    }
  };

  const theme = styles[variant] || styles.info;
  const toastCard = document.createElement('div');
  toastCard.className = `pointer-events-auto relative overflow-hidden rounded-xl bg-slate-950/95 backdrop-blur-xl border ${theme.border} ${theme.glow} p-3 transition-all duration-300 -translate-y-3 opacity-0`;

  toastCard.innerHTML = `
    <div class="flex items-start gap-2.5">
      <div class="w-7 h-7 rounded-lg border ${theme.badge} flex items-center justify-center shrink-0">
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">${theme.icon}</svg>
      </div>
      <div class="flex-1 min-w-0">
        <p class="text-xs font-bold text-white truncate">${escapeHtmlString(title)}</p>
        <p class="text-[11px] text-slate-400 mt-0.5 leading-snug break-words">${escapeHtmlString(message)}</p>
      </div>
      <button type="button" onclick="this.closest('.pointer-events-auto').remove()" class="text-slate-500 hover:text-slate-200 transition-colors">
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="absolute bottom-0 left-0 right-0 h-0.5 bg-slate-800/80">
      <div class="h-full ${theme.bar} cyber-toast-progress"></div>
    </div>
  `;

  container.appendChild(toastCard);
  requestAnimationFrame(() => {
    toastCard.classList.remove('-translate-y-3', 'opacity-0');
    toastCard.classList.add('translate-y-0', 'opacity-100');
  });

  setTimeout(() => {
    toastCard.classList.remove('translate-y-0', 'opacity-100');
    toastCard.classList.add('-translate-y-2', 'opacity-0');
    setTimeout(() => toastCard.remove(), 300);
  }, 3600);
}

// alias toast singkat untuk kompatibilitas pemanggilan lama
export function showTopToast(messageText, isError = false) {
  showCyberToast(isError ? 'Peringatan' : 'Sistem', messageText, isError ? 'danger' : 'success');
}

// menyimpan petunjuk identitas boot agar header dan bottom nav stabil sejak awal
export function saveUiBootHint(partialHint = {}) {
  try {
    const existing = JSON.parse(localStorage.getItem(UI_BOOT_HINT_KEY) || '{}') || {};
    const merged = { ...existing, ...partialHint, updatedAt: Date.now() };
    localStorage.setItem(UI_BOOT_HINT_KEY, JSON.stringify(merged));
  } catch {}
}

// menerapkan petunjuk avatar dan peran tersimpan sebelum splash screen memudar
export function applyCachedUiBootHintImmediately() {
  try {
    const hint = JSON.parse(localStorage.getItem(UI_BOOT_HINT_KEY) || '{}');
    if (!hint || typeof hint !== 'object') return;

    if (hint.uid && !appState.currentGoogleUserId) {
      appState.currentGoogleUserId = String(hint.uid);
    }
    if (hint.avatarUrl) {
      appState.currentUserAvatarUrl = String(hint.avatarUrl);
      if (getEl('navGoogleAvatar')) getEl('navGoogleAvatar').src = appState.currentUserAvatarUrl;
      if (getEl('communityNavAvatar')) getEl('communityNavAvatar').src = appState.currentUserAvatarUrl;
    }
    if (hint.displayName) {
      appState.currentUserFullName = String(hint.displayName);
      if (getEl('navGoogleGivenName')) getEl('navGoogleGivenName').textContent = appState.currentUserFullName;
    }
    if (hint.isAdmin === true) {
      const ideBtn = getEl('navTabDeveloper');
      if (ideBtn) {
        ideBtn.classList.remove('hidden');
        ideBtn.classList.add('flex');
      }
    }
  } catch {}
}

// menyusun kalimat konfirmasi penghapusan akun permanen
export function getExpectedDeleteAccountPhrase() {
  const resolvedName = String(appState.currentUserFullName || 'User').trim() || 'User';
  return `confirm ${resolvedName}`;
}

// menyinkronkan identitas profil ke header, tab profil, boot hint, dan modul musik
export function applyProfileIdentityToHeader(profileObj) {
  if (!profileObj) return;
  const resolvedName = String(profileObj.displayName || profileObj.fullName || profileObj.givenName || 'User').trim();
  const resolvedAvatar =
    profileObj.avatarUrl ||
    profileObj.pictureUrl ||
    `https://ui-avatars.com/api/?name=${encodeURIComponent(resolvedName)}&background=18181b&color=fff`;

  appState.currentUserFullName = resolvedName;
  appState.currentUserAvatarUrl = resolvedAvatar;
  if (typeof profileObj.handle === 'string') appState.currentUserHandle = profileObj.handle;
  if (typeof profileObj.email === 'string' && profileObj.email) appState.currentUserEmail = profileObj.email;

  const resolvedUid = String(appState.currentGoogleUserId || profileObj.userId || profileObj.googleId || '').trim();
  saveUiBootHint({
    uid: resolvedUid,
    displayName: resolvedName,
    avatarUrl: resolvedAvatar
  });

  if (resolvedUid && window.XuCoreMusic && typeof window.XuCoreMusic.syncAccount === 'function') {
    window.XuCoreMusic.syncAccount(resolvedUid);
  }

  if (getEl('navGoogleAvatar')) getEl('navGoogleAvatar').src = resolvedAvatar;
  if (getEl('communityNavAvatar')) getEl('communityNavAvatar').src = resolvedAvatar;
  if (getEl('navGoogleGivenName')) getEl('navGoogleGivenName').textContent = resolvedName;
  if (getEl('profileAvatarPreviewImg') && !appState.pendingProfileAvatarBase64) {
    getEl('profileAvatarPreviewImg').src = resolvedAvatar;
  }
  if (getEl('deleteAccountExpectedPhrase')) {
    getEl('deleteAccountExpectedPhrase').textContent = getExpectedDeleteAccountPhrase();
  }

  if (getEl('profileHubAvatar')) getEl('profileHubAvatar').src = resolvedAvatar;
  if (getEl('profileHubName')) getEl('profileHubName').textContent = resolvedName;
  if (getEl('profileHubEmail')) getEl('profileHubEmail').textContent = appState.currentUserEmail || appState.currentGoogleUserId || '-';
  const hubRoleEl = getEl('profileHubRoleBadge');
  if (hubRoleEl) {
    const isDev = appState.isCurrentUserAdmin || String(profileObj.role || '').toUpperCase() === 'DEVELOPER';
    hubRoleEl.textContent = isDev ? 'DEVELOPER' : 'MEMBER';
    hubRoleEl.className = isDev ? 'role-hex-badge role-hex-developer shrink-0' : 'role-hex-badge role-hex-member shrink-0';
  }
}

// menyinkronkan badge peran segi-enam developer atau member pada dropdown header
export function syncHeaderDropdownRoleHexBadge(isDevRole) {
  const navRoleEl = getEl('navRoleBadge');
  if (!navRoleEl) return;
  navRoleEl.textContent = isDevRole ? 'DEVELOPER' : 'MEMBER';
  navRoleEl.className = isDevRole
    ? 'role-hex-badge role-hex-developer shrink-0'
    : 'role-hex-badge role-hex-member shrink-0';
}

// menyinkronkan ulang elemen profil lintas halaman
export function syncProfileElementsAcrossPages() {
  applyProfileIdentityToHeader({
    displayName: appState.currentUserFullName,
    avatarUrl: appState.currentUserAvatarUrl,
    handle: appState.currentUserHandle,
    email: appState.currentUserEmail
  });
}

// mengisi kolom modal settings profile dari data profil terbaru
export function populateProfileSettingsModalFields(profileData) {
  const safeProfile = profileData || {};
  const displayName = String(safeProfile.displayName || appState.currentUserFullName || 'User').slice(0, 20);
  const avatarUrl =
    safeProfile.avatarUrl ||
    appState.currentUserAvatarUrl ||
    getEl('navGoogleAvatar')?.src ||
    `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=10b981&color=fff`;
  const isDeveloperRole = appState.isCurrentUserAdmin || String(safeProfile.role || '').toUpperCase() === 'DEVELOPER';

  if (getEl('profileAvatarPreviewImg') && !appState.pendingProfileAvatarBase64) {
    getEl('profileAvatarPreviewImg').src = avatarUrl;
  }
  if (getEl('profileDisplayNameInput')) {
    getEl('profileDisplayNameInput').value = displayName;
  }
  if (getEl('profileHandleInput')) {
    getEl('profileHandleInput').value = String(safeProfile.handle ?? appState.currentUserHandle ?? '');
  }
  if (getEl('profileEmailReadonly')) {
    getEl('profileEmailReadonly').value = String(safeProfile.email || appState.currentUserEmail || '-');
  }

  const roleBadgeEl = getEl('profileRoleHexBadge');
  if (roleBadgeEl) {
    roleBadgeEl.textContent = isDeveloperRole ? 'DEVELOPER' : 'MEMBER';
    roleBadgeEl.className = isDeveloperRole
      ? 'role-hex-badge role-hex-developer'
      : 'role-hex-badge role-hex-member';
  }

  if (getEl('deleteAccountExpectedPhrase')) {
    getEl('deleteAccountExpectedPhrase').textContent = getExpectedDeleteAccountPhrase();
  }

  updateProfileNameCounter();
  validateDeleteAccountConfirmation();
}

// mengambil data profil akun aktif dari endpoint /api/profile/me
export async function fetchCurrentProfileSettings() {
  try {
    const response = await fetch('/api/profile/me', {
      method: 'GET',
      credentials: 'same-origin'
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.isSuccess) return null;

    appState.currentUserProfileData = payload.profile || null;
    if (typeof payload.isAdmin === 'boolean') {
      appState.isCurrentUserAdmin = payload.isAdmin;
    }

    if (appState.currentUserProfileData) {
      applyProfileIdentityToHeader(appState.currentUserProfileData);
      populateProfileSettingsModalFields(appState.currentUserProfileData);
    }

    if (Array.isArray(payload.stickers)) {
      appState.communityStickersCache = payload.stickers;
    }

    return payload;
  } catch (profileErr) {
    console.error('[PROFILE FETCH]', profileErr);
    return null;
  }
}

// membuka modal settings profile dengan dukungan format gambar termasuk gif
export async function openProfileSettingsModal() {
  appState.pendingProfileAvatarBase64 = '';
  if (getEl('profileAvatarFileInput')) getEl('profileAvatarFileInput').value = '';
  if (getEl('profileAvatarFileInfo')) getEl('profileAvatarFileInfo').textContent = 'JPG / PNG / WebP / GIF maksimal 5 MB';
  getEl('profileClearAvatarBtn')?.classList.add('hidden');
  if (getEl('deleteAccountConfirmInput')) getEl('deleteAccountConfirmInput').value = '';

  populateProfileSettingsModalFields(appState.currentUserProfileData);
  toggleModalVisibility('profileSettingsModal', true);
  await fetchCurrentProfileSettings();
}

// menutup modal settings profile
export function closeProfileSettingsModal() {
  clearProfileAvatarSelection();
  toggleModalVisibility('profileSettingsModal', false);
}

// memperbarui penghitung karakter nama akun
export function updateProfileNameCounter() {
  const inputEl = getEl('profileDisplayNameInput');
  const counterEl = getEl('profileDisplayNameCounter');
  if (!inputEl || !counterEl) return;

  const currentLength = String(inputEl.value || '').length;
  counterEl.textContent = `${currentLength}/20`;
  counterEl.className = currentLength >= 20
    ? 'text-[10px] font-mono-code text-amber-300 font-bold'
    : 'text-[10px] font-mono-code text-slate-400';
}

// memvalidasi dan memuat pratinjau foto profil termasuk format gif maksimal 5 mb
export function handleProfileAvatarSelect(event) {
  const selectedFile = event?.target?.files?.[0];
  const infoEl = getEl('profileAvatarFileInfo');
  const previewEl = getEl('profileAvatarPreviewImg');
  const clearBtn = getEl('profileClearAvatarBtn');

  if (!selectedFile) {
    clearProfileAvatarSelection();
    return;
  }

  if (!/^image\/(jpeg|jpg|png|webp|gif)$/i.test(selectedFile.type || '')) {
    showCyberToast('Format Tidak Didukung', 'Gunakan gambar berformat JPG, PNG, WebP, atau GIF.', 'danger');
    clearProfileAvatarSelection();
    return;
  }

  if (selectedFile.size > 5 * 1024 * 1024) {
    showCyberToast('File Terlalu Besar', 'Maksimal ukuran foto profil adalah 5 MB.', 'danger');
    clearProfileAvatarSelection();
    return;
  }

  const fileReader = new FileReader();
  fileReader.onload = () => {
    appState.pendingProfileAvatarBase64 = String(fileReader.result || '');
    if (previewEl && appState.pendingProfileAvatarBase64) {
      previewEl.src = appState.pendingProfileAvatarBase64;
    }
    if (infoEl) {
      infoEl.textContent = `${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)`;
    }
    clearBtn?.classList.remove('hidden');
  };
  fileReader.readAsDataURL(selectedFile);
}

// membatalkan pilihan file foto profil sementara
export function clearProfileAvatarSelection() {
  appState.pendingProfileAvatarBase64 = '';
  if (getEl('profileAvatarFileInput')) getEl('profileAvatarFileInput').value = '';
  if (getEl('profileAvatarFileInfo')) getEl('profileAvatarFileInfo').textContent = 'JPG / PNG / WebP / GIF maksimal 5 MB';
  getEl('profileClearAvatarBtn')?.classList.add('hidden');

  const fallbackAvatar =
    appState.currentUserProfileData?.avatarUrl ||
    appState.currentUserAvatarUrl ||
    getEl('navGoogleAvatar')?.src ||
    `https://ui-avatars.com/api/?name=${encodeURIComponent(appState.currentUserFullName)}&background=10b981&color=fff`;
  if (getEl('profileAvatarPreviewImg')) {
    getEl('profileAvatarPreviewImg').src = fallbackAvatar;
  }
}

// mengirim pembaruan profil dan memicu hook sinkronisasi modul aktif
export async function submitProfileSettingsUpdate() {
  const displayName = String(getEl('profileDisplayNameInput')?.value || '').trim();
  const handle = String(getEl('profileHandleInput')?.value || '').trim();
  const saveBtn = getEl('profileSaveSubmitBtn');

  if (!displayName) {
    showCyberToast('Nama Kosong', 'Nama akun tidak boleh kosong.', 'danger');
    return;
  }
  if (displayName.length > 20) {
    showCyberToast('Nama Terlalu Panjang', 'Nama akun maksimal terdiri dari 20 karakter.', 'danger');
    return;
  }

  if (saveBtn) saveBtn.disabled = true;
  try {
    const response = await fetch('/api/profile/update', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName,
        handle,
        avatarBase64: appState.pendingProfileAvatarBase64 || ''
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.isSuccess) {
      throw new Error(result.errorMessage || 'Gagal memperbarui profil akun.');
    }

    appState.currentUserProfileData = result.profile || appState.currentUserProfileData;
    appState.pendingProfileAvatarBase64 = '';
    getEl('profileClearAvatarBtn')?.classList.add('hidden');
    if (getEl('profileAvatarFileInput')) getEl('profileAvatarFileInput').value = '';
    if (getEl('profileAvatarFileInfo')) getEl('profileAvatarFileInfo').textContent = 'Profil tersinkronisasi.';

    applyProfileIdentityToHeader(appState.currentUserProfileData);
    populateProfileSettingsModalFields(appState.currentUserProfileData);

    for (const hookFn of appState.onProfileUpdatedHooks) {
      safeExecute(() => hookFn(appState.currentUserProfileData), 'onProfileUpdatedHook');
    }

    showCyberToast('Profil Diperbarui', 'Nama dan foto profil Anda telah disimpan.', 'success');
  } catch (updateErr) {
    showCyberToast('Gagal Menyimpan Profil', updateErr.message, 'danger');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

// memvalidasi kecocokan kalimat konfirmasi penghapusan akun
export function validateDeleteAccountConfirmation() {
  const inputEl = getEl('deleteAccountConfirmInput');
  const submitBtn = getEl('deleteAccountSubmitBtn');
  if (!inputEl || !submitBtn) return false;

  const expectedPhrase = getExpectedDeleteAccountPhrase();
  if (getEl('deleteAccountExpectedPhrase')) {
    getEl('deleteAccountExpectedPhrase').textContent = expectedPhrase;
  }

  const isExactMatch = Boolean(appState.currentUserFullName) && String(inputEl.value || '') === expectedPhrase;
  submitBtn.disabled = !isExactMatch;
  return isExactMatch;
}

// menghapus akun permanen dan mengalihkan jendela utama ke halaman login
export async function submitPermanentAccountDeletion() {
  const expectedPhrase = getExpectedDeleteAccountPhrase();
  if (!validateDeleteAccountConfirmation()) {
    showCyberToast('Konfirmasi Belum Sesuai', `Ketik persis: ${expectedPhrase}`, 'danger');
    return;
  }

  const submitBtn = getEl('deleteAccountSubmitBtn');
  if (submitBtn) submitBtn.disabled = true;

  try {
    const response = await fetch('/api/account/delete', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmationText: expectedPhrase,
        verifiedDynamicPhrase: expectedPhrase
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.isSuccess) {
      throw new Error(result.errorMessage || 'Gagal menghapus akun.');
    }

    for (const cleanupFn of appState.onBeforeAccountDeletedHooks) {
      await Promise.resolve(safeExecute(() => cleanupFn(), 'onBeforeAccountDeletedHook'));
    }

    const sock = getSocketClient();
    if (sock?.connected) sock.disconnect();
    (window.top || window).location.replace('/login');
  } catch (err) {
    showCyberToast('Penghapusan Gagal', err.message, 'danger');
    validateDeleteAccountConfirmation();
  }
}

// keluar dari sesi akun, reset ui pemutar musik, dan arahkan jendela utama ke halaman login
export async function logoutGoogleAccount() {
  try {
    localStorage.removeItem(LAST_CHAT_CACHE_USER_KEY);
    localStorage.removeItem(UI_BOOT_HINT_KEY);
  } catch {}
  try {
    if (window.XuCoreMusic && typeof window.XuCoreMusic.clearPlaybackUiOnLogout === 'function') {
      window.XuCoreMusic.clearPlaybackUiOnLogout();
    }
  } catch {}
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {}
  const sock = getSocketClient();
  if (sock?.connected) sock.disconnect();
  (window.top || window).location.replace('/login');
}

// mengganti tema monokrom hitam atau putih secara sinkron dengan view transition
export function applyAccentTheme(themeName) {
  const normalizedTheme = themeName === 'light' ? 'light' : 'dark';

  if (window.XU_CORE_PAGE_CONTEXT?.page === 'dashboard') {
    if ((themeName === 'light' || themeName === 'dark') && typeof window.toggleMonochromeTheme === 'function') {
      const currentTheme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      if (currentTheme !== normalizedTheme) window.toggleMonochromeTheme();
    }
    return;
  }

  const executeApply = () => {
    document.documentElement.setAttribute('data-theme', normalizedTheme);
    document.documentElement.classList.toggle('dark', normalizedTheme === 'dark');
    try { localStorage.setItem('xucore_theme_pref', normalizedTheme); } catch {}
    if (window.XuCoreSplash && typeof window.XuCoreSplash.syncTheme === 'function') {
      window.XuCoreSplash.syncTheme();
    }
  };

  if (document.startViewTransition) {
    const centerX = window.innerWidth / 2;
    const centerY = window.innerHeight / 2;
    const endRadius = Math.hypot(centerX, centerY);
    const transition = document.startViewTransition(executeApply);
    transition.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${centerX}px ${centerY}px)`, `circle(${endRadius}px at ${centerX}px ${centerY}px)`] },
        { duration: 480, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' }
      );
    }).catch(() => {});
  } else {
    executeApply();
  }
}

// menganimasikan teks brand header pada elemen canvas dengan jeda hemat cpu
export function initHeaderBrandTextCanvas(canvasEl, options = {}) {
  if (!canvasEl || !canvasEl.getContext) return;

  const ctx = canvasEl.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scaleFactor = options.scale || 1;
  const canvasWidth = options.width || 146;
  const canvasHeight = options.height || 44;
  const centerY = options.centerY != null ? options.centerY : canvasHeight / 2;

  canvasEl.width = Math.round(canvasWidth * scaleFactor * dpr);
  canvasEl.height = Math.round(canvasHeight * scaleFactor * dpr);
  canvasEl.style.width = `${Math.round(canvasWidth * scaleFactor)}px`;
  canvasEl.style.height = `${Math.round(canvasHeight * scaleFactor)}px`;
  ctx.scale(dpr * scaleFactor, dpr * scaleFactor);

  let brandInkColor = document.documentElement.getAttribute('data-theme') === 'light' ? '#09090b' : '#fafafa';
  let lastThemeAttr = document.documentElement.getAttribute('data-theme') || 'dark';
  let hasDrawnStaticHold = false;
  let lastOpacityStr = '1';
  let rafId = null;

  const letterSpacing = options.letterSpacing ?? 3;
  const brandText = options.text || 'XU CORE';
  const fontSize = options.fontSize || 27;
  const fontSpec = `700 ${fontSize}px Outfit, "Segoe UI", system-ui, sans-serif`;

  if (document.fonts && typeof document.fonts.load === 'function') {
    document.fonts.load(fontSpec).then(() => {
      hasDrawnStaticHold = false;
    }).catch(() => {});
  }

  const timing = {
    textStart: 200,
    textStagger: options.textStagger ?? 50,
    textDuration: 640,
    animEnd: 1500
  };

  const clampUnit = (val) => (val < 0 ? 0 : val > 1 ? 1 : val);
  const easeOutQuart = (progress) => 1 - Math.pow(1 - progress, 4);

  function measureBrandTextWidth(textValue) {
    let totalWidth = 0;
    for (let idx = 0; idx < textValue.length; idx += 1) {
      totalWidth += ctx.measureText(textValue[idx]).width + letterSpacing;
    }
    return totalWidth - letterSpacing;
  }

  function renderFrame(elapsedMs) {
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);
    ctx.font = fontSpec;
    const textWidth = measureBrandTextWidth(brandText);
    const textStartX = 2;
    const textBaselineY = centerY + fontSize * 0.35;

    ctx.save();
    ctx.beginPath();
    ctx.rect(textStartX - 4, textBaselineY - fontSize * 0.98, textWidth + 12, fontSize * 1.4);
    ctx.clip();

    ctx.fillStyle = brandInkColor;
    ctx.textBaseline = 'alphabetic';

    let cursorX = textStartX;
    for (let charIdx = 0; charIdx < brandText.length; charIdx += 1) {
      const charProgress = easeOutQuart(clampUnit((elapsedMs - timing.textStart - charIdx * timing.textStagger) / timing.textDuration));
      const charAdvance = ctx.measureText(brandText[charIdx]).width + letterSpacing;
      if (charProgress > 0) {
        ctx.globalAlpha = Math.min(1, charProgress * 1.6);
        ctx.fillText(brandText[charIdx], cursorX, textBaselineY + (1 - charProgress) * fontSize * 0.75);
      }
      cursorX += charAdvance;
    }

    ctx.restore();
    ctx.globalAlpha = 1;
  }

  const startTimeMs = performance.now();
  const holdDurationMs = 2800;
  const fadeDurationMs = 450;
  const totalCycleMs = timing.animEnd + holdDurationMs + fadeDurationMs;

  function animateLoop() {
    if (document.hidden) {
      rafId = null;
      return;
    }

    const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    if (currentTheme !== lastThemeAttr) {
      lastThemeAttr = currentTheme;
      brandInkColor = currentTheme === 'light' ? '#09090b' : '#fafafa';
      hasDrawnStaticHold = false;
    }

    const cycleElapsed = (performance.now() - startTimeMs) % totalCycleMs;
    const fadeElapsed = cycleElapsed - (timing.animEnd + holdDurationMs);

    if (cycleElapsed <= timing.animEnd) {
      hasDrawnStaticHold = false;
      renderFrame(cycleElapsed);
    } else if (!hasDrawnStaticHold) {
      hasDrawnStaticHold = true;
      renderFrame(timing.animEnd);
    }

    const nextOpacityStr = fadeElapsed > 0 ? String(Math.max(0, 1 - fadeElapsed / fadeDurationMs).toFixed(2)) : '1';
    if (nextOpacityStr !== lastOpacityStr) {
      lastOpacityStr = nextOpacityStr;
      canvasEl.style.opacity = nextOpacityStr;
    }

    rafId = requestAnimationFrame(animateLoop);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && rafId === null) {
      hasDrawnStaticHold = false;
      rafId = requestAnimationFrame(animateLoop);
    }
  });

  renderFrame(timing.animEnd);
  setTimeout(() => {
    if (!document.hidden && rafId === null) {
      rafId = requestAnimationFrame(animateLoop);
    }
  }, 460);
}

// memasang efek percikan klik berbasis gpu compositor tanpa reflow saat sentuh
export function initGlobalViewportClickSpark() {
  if (window._xuGlobalClickSparkBound) return;
  window._xuGlobalClickSparkBound = true;

  const POOL_SIZE = 6;
  const SPARK_COUNT = 8;
  const SPARK_DURATION_MS = 360;
  const SPARK_ANGLES = Array.from({ length: SPARK_COUNT }, (_, idx) => (360 / SPARK_COUNT) * idx);

  const anchor = document.createElement('div');
  anchor.id = 'xuClickSparkLayer';
  anchor.setAttribute('aria-hidden', 'true');
  anchor.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:2147483647;';
  document.documentElement.appendChild(anchor);

  let anchorOffsetX = 0;
  let anchorOffsetY = 0;
  let isOffsetSyncQueued = false;

  const syncAnchorOffsetNow = () => {
    isOffsetSyncQueued = false;
    const rect = anchor.getBoundingClientRect();
    anchorOffsetX = rect.left || 0;
    anchorOffsetY = rect.top || 0;
  };

  const scheduleAnchorOffsetSync = () => {
    if (isOffsetSyncQueued) return;
    isOffsetSyncQueued = true;
    requestAnimationFrame(syncAnchorOffsetNow);
  };

  syncAnchorOffsetNow();
  window.addEventListener('resize', scheduleAnchorOffsetSync, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(scheduleAnchorOffsetSync, 120), { passive: true });
  if ('onscrollend' in window) {
    window.addEventListener('scrollend', scheduleAnchorOffsetSync, { passive: true });
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', scheduleAnchorOffsetSync, { passive: true });
    window.visualViewport.addEventListener('scroll', scheduleAnchorOffsetSync, { passive: true });
  }

  const sparkPool = [];
  for (let p = 0; p < POOL_SIZE; p += 1) {
    const burstWrap = document.createElement('div');
    burstWrap.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;visibility:hidden;will-change:transform;';

    const rays = [];
    for (let i = 0; i < SPARK_ANGLES.length; i += 1) {
      const rayEl = document.createElement('span');
      rayEl.style.cssText = 'position:absolute;left:0;top:-1px;width:11px;height:2px;border-radius:999px;background-color:currentColor;transform-origin:0 50%;opacity:0;will-change:transform,opacity;';
      burstWrap.appendChild(rayEl);
      rays.push({ el: rayEl, angle: SPARK_ANGLES[i], anim: null });
    }

    anchor.appendChild(burstWrap);
    sparkPool.push({ wrap: burstWrap, rays, hideTimer: null });
  }

  let nextPoolIdx = 0;
  const supportsWaapi = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';

  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!supportsWaapi) return;

    const rawTarget = e.target instanceof Element ? e.target : null;
    const isInsideDarkMusic = Boolean(rawTarget && rawTarget.closest('#xuCoreMusicRoot'));
    const isLightTheme = !isInsideDarkMusic && document.documentElement.getAttribute('data-theme') === 'light';

    const tapX = Math.round(e.clientX - anchorOffsetX);
    const tapY = Math.round(e.clientY - anchorOffsetY);

    const slot = sparkPool[nextPoolIdx];
    nextPoolIdx = (nextPoolIdx + 1) % POOL_SIZE;

    if (slot.hideTimer) {
      clearTimeout(slot.hideTimer);
      slot.hideTimer = null;
    }

    slot.wrap.style.color = isLightTheme ? '#09090b' : '#ffffff';
    slot.wrap.style.transform = `translate3d(${tapX}px, ${tapY}px, 0)`;
    slot.wrap.style.visibility = 'visible';

    for (let i = 0; i < slot.rays.length; i += 1) {
      const ray = slot.rays[i];
      if (ray.anim) ray.anim.cancel();
      ray.anim = ray.el.animate(
        [
          { transform: `rotate(${ray.angle}deg) translate3d(2px, 0, 0) scaleX(1)`, opacity: 1, offset: 0 },
          { opacity: 1, offset: 0.62 },
          { transform: `rotate(${ray.angle}deg) translate3d(23px, 0, 0) scaleX(0.18)`, opacity: 0, offset: 1 }
        ],
        { duration: SPARK_DURATION_MS, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'forwards' }
      );
    }

    slot.hideTimer = setTimeout(() => {
      slot.wrap.style.visibility = 'hidden';
      slot.hideTimer = null;
    }, SPARK_DURATION_MS + 40);
  }, { capture: true, passive: true });
}

// mengarahkan pengguna ke kotak koneksi bot pada tab home dashboard tanpa memutus fullscreen
export function navigateToConnectBotHome() {
  if (typeof appState.onNavigateConnectHome === 'function') {
    appState.onNavigateConnectHome();
  } else if (window.self !== window.top && typeof window.parent?.closeSeamlessChatOverlay === 'function') {
    window.parent.closeSeamlessChatOverlay(true);
  } else {
    window.location.href = '/dashboard';
  }
}

// mendaftarkan seluruh utilitas dasar dan handler profil ke global window
exposeToWindow({
  getEl,
  toggleModalVisibility,
  showCyberToast,
  showTopToast,
  applyAccentTheme,
  openProfileSettingsModal,
  closeProfileSettingsModal,
  updateProfileNameCounter,
  handleProfileAvatarSelect,
  clearProfileAvatarSelection,
  submitProfileSettingsUpdate,
  validateDeleteAccountConfirmation,
  submitPermanentAccountDeletion,
  logoutGoogleAccount,
  navigateToConnectBotHome
});