// modul pengendali ui dashboard xu core (drawer, wizard buat bot, instans bot, konsol, showcase, sub-tab kelola, dan backup user)
import {
  appState,
  escapeHtmlString,
  exposeToWindow,
  getEl,
  getSocketClient,
  showCyberToast,
  syncBodyScrollLockState,
  toggleModalVisibility
} from './shared.js';

const AUTH_COUNTDOWN_TOTAL_SEC = 60;

const uiState = {
  isDrawerOpen: false,
  activeManageSubTab: 'basic',
  isConsoleWrapEnabled: true,
  wizardStep: 1,
  wizardConnectMethod: 'pairing',
  wizardVerifyState: 'idle',
  wizardVerifyTimers: [],
  pendingWizardPayload: null,
  quickNumberMethod: 'pairing',
  quickOnlyMethod: 'pairing',
  activeAuthKind: '',
  authCountdownLeft: AUTH_COUNTDOWN_TOTAL_SEC,
  authCountdownTimer: null,
  authCountdownRafId: null,
  pendingBackupExport: null,
  pendingRestoreJson: null
};

// menormalisasi input nomor whatsapp menjadi digit internasional (08xx -> 628xx)
export function normalizeIndoPhoneInput(rawPhone) {
  let digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  return digits.slice(0, 18);
}

// memformat nomor digit internasional agar mudah dibaca di kartu instans
export function formatDisplayPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return 'Belum diatur';
  if (digits.length >= 10) {
    return `+${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 9)} ${digits.slice(9)}`.trim();
  }
  return `+${digits}`;
}

// memeriksa apakah paket pengguna termasuk kategori free aktif selamanya
export function isFreeSubscriptionPlan(planName) {
  const clean = String(planName || '').split('•')[0].trim().toLowerCase();
  if (!clean) return true;
  return /^(free|gratis|starter\s*trial|trial)(\b|$)/i.test(clean);
}

// memeriksa apakah akun sudah pernah berhasil terhubung whatsapp secara permanen
export function isBotSetupCompleted(databaseObj = appState.lastKnownDatabaseSnapshot) {
  const db = databaseObj || {};
  return Boolean(db.hasEverConnected || appState.currentConnectionStatus === 'CONNECTED');
}

// membuka atau menutup drawer hamburger menu samping kiri
export function toggleHamburgerDrawer(forceOpen) {
  const nextState = typeof forceOpen === 'boolean' ? forceOpen : !uiState.isDrawerOpen;
  uiState.isDrawerOpen = nextState;

  const backdrop = getEl('xuHamburgerBackdrop');
  const drawer = getEl('xuHamburgerDrawer');
  if (backdrop) backdrop.classList.toggle('hidden', !nextState);
  if (drawer) drawer.classList.toggle('xu-drawer-open', nextState);

  document.documentElement.classList.toggle('xu-modal-open', nextState);
  document.body.classList.toggle('xu-modal-open', nextState);
  if (!nextState) syncBodyScrollLockState();
}

// membuka atau menutup grup accordion pada drawer hamburger menu
export function toggleDrawerGroup(groupId, triggerBtn) {
  const panel = getEl(groupId);
  if (!panel) return;
  const isNowHidden = panel.classList.toggle('hidden');
  if (triggerBtn) {
    triggerBtn.setAttribute('aria-expanded', isNowHidden ? 'false' : 'true');
    const chevron = triggerBtn.querySelector('svg:last-child');
    if (chevron) chevron.classList.toggle('rotate-180', !isNowHidden);
  }
}

// mengganti mode bungkus baris teks pada konsol terminal
export function toggleConsoleLineWrap() {
  uiState.isConsoleWrapEnabled = !uiState.isConsoleWrapEnabled;
  const btn = getEl('consoleWrapToggle');
  const output = getEl('terminalLogOutput');
  if (btn) {
    btn.setAttribute('data-checked', uiState.isConsoleWrapEnabled ? 'true' : 'false');
    btn.setAttribute('aria-checked', uiState.isConsoleWrapEnabled ? 'true' : 'false');
  }
  if (output) {
    output.classList.toggle('xu-console-nowrap', !uiState.isConsoleWrapEnabled);
  }
}

// membuka atau menutup satu item accordion faq di beranda
export function toggleFaqAccordion(triggerBtn) {
  const itemEl = triggerBtn?.closest('.xu-faq-item');
  if (!itemEl) return;
  const wasOpen = itemEl.getAttribute('data-open') === 'true';

  document.querySelectorAll('#homeFaqSection .xu-faq-item[data-open="true"]').forEach((openEl) => {
    if (openEl !== itemEl) openEl.setAttribute('data-open', 'false');
  });

  itemEl.setAttribute('data-open', wasOpen ? 'false' : 'true');
}

// berpindah ke sub-tab kelola tertentu dan memastikan data terkait dimuat
export function openManageSubTab(subTabKey = 'basic') {
  const validKeys = ['basic', 'ai', 'entities', 'broadcast', 'catalog', 'backup'];
  const nextKey = validKeys.includes(subTabKey) ? subTabKey : 'basic';
  uiState.activeManageSubTab = nextKey;

  if (appState.activeWorkspaceTab !== 'manage' && typeof window.switchWorkspaceTab === 'function') {
    window.switchWorkspaceTab('manage');
  }

  document.querySelectorAll('.manage-subtab-btn').forEach((btn) => {
    const isMatched = btn.getAttribute('data-manage-subtab') === nextKey;
    btn.className = isMatched
      ? 'manage-subtab-btn px-3 py-1.5 rounded-xl accent-bg font-bold whitespace-nowrap shrink-0 transition-all'
      : 'manage-subtab-btn px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 hover:text-white font-semibold whitespace-nowrap shrink-0 transition-all';
  });

  document.querySelectorAll('[data-manage-panel]').forEach((panelEl) => {
    const isMatched = panelEl.getAttribute('data-manage-panel') === nextKey;
    panelEl.classList.toggle('hidden', !isMatched);
    panelEl.classList.toggle('grid', isMatched);
  });

  syncManagePanelsForBotType(appState.currentActiveBotType);

  if (nextKey === 'entities') window.requestManagedEntities?.('all');
  if (nextKey === 'broadcast') {
    window.requestManagedEntities?.('groups');
    getSocketClient()?.emit('schedule:list');
  }
  if (nextKey === 'catalog') window.renderFeatureCatalogUI?.();
  if (nextKey === 'ai') window.renderVisualAutoReplyRules?.();
}

// menyesuaikan elemen xu bot dan private bot di dalam sub-tab kelola
export function syncManagePanelsForBotType(botType = 'xu_bot') {
  const isPrivate = botType === 'private_bot';
  const engineBadge = getEl('manageActiveEngineBadge');
  if (engineBadge) engineBadge.textContent = isPrivate ? 'PRIVATE BOT' : 'XU BOT';

  const privPanel = getEl('privateBotManagePanel');
  if (privPanel) privPanel.classList.toggle('hidden', !isPrivate);

  const aiPrivateHint = getEl('manageAiPrivateHint');
  if (aiPrivateHint) aiPrivateHint.classList.toggle('hidden', !isPrivate);

  const manageSection = getEl('workspaceManageView');
  if (manageSection) {
    manageSection.querySelectorAll('[data-xu-only="true"]').forEach((el) => {
      el.classList.toggle('hidden', isPrivate);
    });
  }

  const groupsCard = getEl('manageGroupsCard');
  if (groupsCard) {
    groupsCard.classList.toggle('lg:col-span-12', isPrivate);
    groupsCard.classList.toggle('lg:col-span-5', !isPrivate);
  }
}

// memeriksa apakah user baru diblokir membuat bot karena kapasitas slot server sudah penuh
function isNewBotBlockedByServerSlots(databaseObj = appState.lastKnownDatabaseSnapshot) {
  if (appState.isCurrentUserAdmin) return false;
  if (isBotSetupCompleted(databaseObj)) return false;

  const db = databaseObj || {};
  if (db.sessionName || db.setupMeta?.completed) return false;

  const slotStatus = appState.botSlotStatus;
  if (!slotStatus || typeof slotStatus !== 'object') return false;
  if (slotStatus.isUnlimited || slotStatus.userHasSlot) return false;
  return Boolean(slotStatus.isFull);
}

// menampilkan notifikasi penolakan ketika kapasitas slot bot server penuh
function notifyServerBotSlotsFull(customMessage = '') {
  const slotStatus = appState.botSlotStatus || {};
  const fallbackMsg = Number(slotStatus.maxBotUsers || 0) > 0
    ? `Maaf, slot bot server sudah penuh (${Number(slotStatus.usedSlots || 0)}/${Number(slotStatus.maxBotUsers)}). Pembuatan bot baru ditutup sementara, silakan hubungi admin.`
    : 'Maaf, slot bot server sudah penuh. Pembuatan bot baru ditutup sementara, silakan hubungi admin.';
  showCyberToast('Slot Server Penuh', customMessage || fallbackMsg, 'danger');
}

// menyinkronkan kartu profil user, paket aktif, instans bot 2x2, dot status, dan tombol buat/kelola bot
export function syncHomeProfileAndInstanceUI(databaseObj = appState.lastKnownDatabaseSnapshot) {
  const db = databaseObj || {};
  const setup = db.setupMeta || {};
  const isSetupDone = isBotSetupCompleted(db);
  const isOnline = appState.currentConnectionStatus === 'CONNECTED';
  const isConnecting = appState.currentConnectionStatus === 'CONNECTING';
  const isSlotBlocked = isNewBotBlockedByServerSlots(db);
  const slotStatus = appState.botSlotStatus || {};

  const resolvedName = appState.currentUserFullName || 'User';
  const resolvedEmail = appState.currentUserEmail || '-';
  const resolvedUid = appState.currentGoogleUserId || '-';
  const resolvedAvatar =
    appState.currentUserAvatarUrl ||
    getEl('navGoogleAvatar')?.src ||
    `https://ui-avatars.com/api/?name=${encodeURIComponent(resolvedName)}&background=18181b&color=fff`;

  if (getEl('homeProfileAvatar')) getEl('homeProfileAvatar').src = resolvedAvatar;
  if (getEl('dropdownProfileAvatar')) getEl('dropdownProfileAvatar').src = resolvedAvatar;
  if (getEl('homeProfileName')) getEl('homeProfileName').textContent = resolvedName;
  if (getEl('homeProfileEmailText')) getEl('homeProfileEmailText').textContent = resolvedEmail;
  if (getEl('homeProfileUserIdText')) getEl('homeProfileUserIdText').textContent = resolvedUid;
  if (getEl('dropdownProfileSub')) getEl('dropdownProfileSub').textContent = resolvedEmail;

  const homeRoleEl = getEl('homeProfileRoleBadge');
  if (homeRoleEl) {
    homeRoleEl.textContent = appState.isCurrentUserAdmin ? 'DEVELOPER' : 'MEMBER';
    homeRoleEl.className = appState.isCurrentUserAdmin ? 'role-hex-badge role-hex-developer' : 'role-hex-badge role-hex-member';
  }

  const dotStatusAttr = isOnline ? 'online' : (isConnecting ? 'connecting' : 'offline');
  const statusTextShort = isOnline ? 'Online' : (isConnecting ? 'Connecting' : 'Offline');
  if (getEl('navAvatarStatusDot')) getEl('navAvatarStatusDot').setAttribute('data-conn-status', dotStatusAttr);
  if (getEl('homeProfileStatusDot')) getEl('homeProfileStatusDot').setAttribute('data-conn-status', dotStatusAttr);
  if (getEl('dropdownConnDot')) getEl('dropdownConnDot').setAttribute('data-conn-status', dotStatusAttr);
  if (getEl('dropdownConnText')) getEl('dropdownConnText').textContent = statusTextShort;

  const primaryLabelEl = getEl('homePrimaryBotActionLabel');
  const primaryIconEl = getEl('homePrimaryBotActionIcon');
  const primaryBtnEl = getEl('homePrimaryBotActionBtn');
  const ctaLabelEl = getEl('homeCtaPrimaryLabel');

  if (isSlotBlocked) {
    const quotaText = Number(slotStatus.maxBotUsers || 0) > 0
      ? ` (${Number(slotStatus.usedSlots || 0)}/${Number(slotStatus.maxBotUsers)})`
      : '';
    if (primaryLabelEl) primaryLabelEl.textContent = `Slot Penuh${quotaText}`;
    if (primaryIconEl) {
      primaryIconEl.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>';
    }
    if (primaryBtnEl) primaryBtnEl.classList.add('opacity-75');
    if (ctaLabelEl) ctaLabelEl.textContent = `Slot Server Penuh${quotaText}`;
  } else {
    if (primaryBtnEl) primaryBtnEl.classList.remove('opacity-75');
    if (primaryLabelEl) primaryLabelEl.textContent = isSetupDone ? 'Kelola Bot' : 'Buat Bot';
    if (primaryIconEl) {
      primaryIconEl.innerHTML = isSetupDone
        ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/>'
        : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 4v16m8-8H4"/>';
    }
    if (ctaLabelEl) ctaLabelEl.textContent = isSetupDone ? 'Kelola Instans Bot' : 'Buat Bot Sekarang';
  }

  const botPhoneRaw = db.phoneNumber || setup.botNumber || '';
  if (getEl('instanceBotPhone')) getEl('instanceBotPhone').textContent = formatDisplayPhone(botPhoneRaw);
  if (getEl('instanceMessagesReceived')) {
    getEl('instanceMessagesReceived').textContent = Number(db.totalMessagesReceived || 0).toLocaleString('id-ID');
  }

  const methodVal = setup.connectMethod === 'qr' ? 'qr' : 'pairing';
  const methodLabel = methodVal === 'qr' ? 'Scan QR Code' : 'Pairing Code';
  if (getEl('instanceMethodHint')) getEl('instanceMethodHint').textContent = `(${methodLabel})`;
  if (getEl('connPanelMethodTag')) getEl('connPanelMethodTag').textContent = methodLabel;

  const activeType = db.botType === 'private_bot' ? 'private_bot' : (appState.currentActiveBotType || 'xu_bot');
  if (getEl('botEngineActivePill')) {
    getEl('botEngineActivePill').textContent = activeType === 'private_bot' ? 'PRIVATE BOT' : 'XU BOT';
  }

  const sub = db.subscription || appState.lastSubscriptionMeta || {};
  const rawPlan = String(sub.plan || 'Free').split('•')[0].trim() || 'Free';
  const isFree = isFreeSubscriptionPlan(rawPlan);
  const expiresAtMs = Number(sub.expiresAt || 0);
  const remainingDays = sub.remainingDays !== undefined
    ? Number(sub.remainingDays)
    : (expiresAtMs > 0 ? Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 86400000)) : 0);
  const isExpired = !isFree && !appState.isCurrentUserAdmin && expiresAtMs > 0 && remainingDays <= 0;

  const pillEl = getEl('subscriptionCountdownPill');
  const renewBtn = getEl('homeRenewPlanBtn');
  const expiryCell = getEl('instancePlanExpiry');
  const hubPlan = getEl('profileHubPlanLabel');

  if (isFree) {
    if (pillEl) {
      pillEl.textContent = 'Free • Aktif Selamanya';
      pillEl.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 font-mono-code text-[10px] font-bold text-emerald-300';
    }
    if (renewBtn) renewBtn.classList.add('hidden');
    if (expiryCell) {
      expiryCell.textContent = 'Selamanya';
      expiryCell.className = 'text-xs sm:text-sm font-mono-code font-bold text-emerald-400 truncate';
    }
    if (hubPlan) hubPlan.textContent = 'Free • Aktif Selamanya';
  } else {
    const showRenew = isExpired || remainingDays <= 3;
    if (pillEl) {
      pillEl.textContent = isExpired ? `${rawPlan} • Habis` : `${rawPlan} • Sisa ${remainingDays} Hari`;
      pillEl.className = isExpired
        ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 font-mono-code text-[10px] font-bold text-rose-300'
        : (remainingDays <= 3
          ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 font-mono-code text-[10px] font-bold text-amber-300'
          : 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/35 font-mono-code text-[10px] font-bold text-sky-300');
    }
    if (renewBtn) renewBtn.classList.toggle('hidden', !showRenew);
    if (expiryCell) {
      expiryCell.textContent = isExpired ? 'Habis' : `${remainingDays} Hari`;
      expiryCell.className = isExpired
        ? 'text-xs sm:text-sm font-mono-code font-bold text-rose-400 truncate'
        : (remainingDays <= 3
          ? 'text-xs sm:text-sm font-mono-code font-bold text-amber-300 truncate'
          : 'text-xs sm:text-sm font-mono-code font-bold text-emerald-400 truncate');
    }
    if (hubPlan) hubPlan.textContent = isExpired ? `${rawPlan} • Habis` : `${rawPlan} • ${remainingDays} Hari`;
  }

  const metaInfo = getEl('renewCurrentPlanMeta');
  if (metaInfo) {
    metaInfo.innerHTML = `<span>Paket: <strong class="text-white">${escapeHtmlString(isFree ? 'Free' : rawPlan)}</strong></span><span>Slot: <strong class="accent-text">${Number(sub.maxSlots || 1)}</strong></span>`;
  }

  syncConnectionControlsUI();
}

// memperbarui teks uptime di kartu instans bot secara sinkron
export function updateInstanceUptimeDisplay(formattedTime) {
  const el = getEl('instanceBotUptime');
  if (el) el.textContent = formattedTime || '00:00:00';
}

// menyinkronkan status aktif tombol konsol, tinggi tombol pemeliharaan, foto profil bot, serta akses backup/restore
export function syncConnectionControlsUI() {
  const db = appState.lastKnownDatabaseSnapshot || {};
  const status = appState.currentConnectionStatus;
  const isOnline = status === 'CONNECTED';
  const isConnecting = status === 'CONNECTING';
  const hasStoredSession = Boolean(db.hasEverConnected || db.sessionName);
  const isSetupDone = isBotSetupCompleted(db);

  const startBtn = getEl('consoleStartBtn');
  const stopBtn = getEl('consoleStopBtn');
  const logoutBtn = getEl('logoutSessionBtn');
  const controlsWrap = getEl('botConnectedControlsWrapper');

  if (startBtn) startBtn.disabled = isOnline || isConnecting;
  if (stopBtn) stopBtn.disabled = !isOnline && !isConnecting;
  if (logoutBtn) logoutBtn.disabled = !hasStoredSession && !isOnline && !isConnecting;

  if (controlsWrap) {
    controlsWrap.classList.toggle('hidden', !isOnline);
    controlsWrap.querySelectorAll('button, input').forEach((el) => {
      el.disabled = !isOnline;
    });
  }

  // kunci tinggi dan gaya kotak identik secara inline agar tidak tertimpa stylesheet lain
  const maintRow = getEl('botMaintenanceBtnRow');
  const restartBtn = getEl('softRestartSessionBtn');
  const clearCacheBtn = getEl('clearPreKeysBtn');

  if (maintRow) {
    maintRow.style.setProperty('display', 'flex', 'important');
    maintRow.style.setProperty('flex-direction', 'row', 'important');
    maintRow.style.setProperty('flex-wrap', 'nowrap', 'important');
    maintRow.style.setProperty('align-items', 'stretch', 'important');
    maintRow.style.setProperty('gap', '0.375rem', 'important');
    maintRow.style.setProperty('width', '100%', 'important');
    maintRow.style.setProperty('height', '36px', 'important');
    maintRow.style.setProperty('min-height', '36px', 'important');
    maintRow.style.setProperty('max-height', '36px', 'important');
    maintRow.style.setProperty('padding', '0', 'important');
    maintRow.style.setProperty('box-sizing', 'border-box', 'important');
  }

  [restartBtn, clearCacheBtn].forEach((btnEl) => {
    if (!btnEl) return;
    btnEl.style.setProperty('display', 'flex', 'important');
    btnEl.style.setProperty('align-items', 'center', 'important');
    btnEl.style.setProperty('justify-content', 'center', 'important');
    btnEl.style.setProperty('align-self', 'stretch', 'important');
    btnEl.style.setProperty('flex', '1 1 0%', 'important');
    btnEl.style.setProperty('width', 'auto', 'important');
    btnEl.style.setProperty('min-width', 'max-content', 'important');
    btnEl.style.setProperty('height', '36px', 'important');
    btnEl.style.setProperty('min-height', '36px', 'important');
    btnEl.style.setProperty('max-height', '36px', 'important');
    btnEl.style.setProperty('margin', '0', 'important');
    btnEl.style.setProperty('padding-top', '0', 'important');
    btnEl.style.setProperty('padding-bottom', '0', 'important');
    btnEl.style.setProperty('box-sizing', 'border-box', 'important');
    btnEl.style.setProperty('border-width', '1px', 'important');
    btnEl.style.setProperty('border-style', 'solid', 'important');
    btnEl.style.setProperty('border-radius', '0.5rem', 'important');
    btnEl.style.setProperty('outline', 'none', 'important');
    btnEl.style.setProperty('box-shadow', 'none', 'important');
    btnEl.style.setProperty('line-height', '1', 'important');
    btnEl.style.setProperty('zoom', '1', 'important');
    btnEl.style.setProperty('white-space', 'nowrap', 'important');
  });

  // kunci kontrol foto profil whatsapp bot selama bot tidak terhubung
  const pickAvatarBtn = getEl('brandingPickAvatarBtn');
  const avatarInput = getEl('brandingAvatarFileInput');
  const submitAvatarBtn = getEl('brandingSubmitBtn');
  const brandingBadge = getEl('brandingStatusBadge');

  if (pickAvatarBtn) pickAvatarBtn.disabled = !isOnline;
  if (avatarInput) avatarInput.disabled = !isOnline;
  if (submitAvatarBtn) submitAvatarBtn.disabled = !isOnline;
  if (brandingBadge) {
    if (isOnline) {
      brandingBadge.textContent = 'WA Avatar';
      brandingBadge.className = 'px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 font-mono-code text-[9px] font-bold text-emerald-300 shrink-0';
    } else {
      brandingBadge.textContent = 'BOT OFFLINE';
      brandingBadge.className = 'px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 font-mono-code text-[9px] font-bold text-rose-300 shrink-0';
    }
  }

  // kunci backup & restore jika akun belum pernah terhubung bot di database
  const backupCreateBtn = getEl('backupCreateBtn');
  const backupRestoreBtn = getEl('backupRestoreBtn');
  const backupLockNotice = getEl('backupLockNotice');

  if (backupCreateBtn) backupCreateBtn.disabled = !isSetupDone;
  if (backupRestoreBtn) backupRestoreBtn.disabled = !isSetupDone;
  if (backupLockNotice) backupLockNotice.classList.toggle('hidden', isSetupDone);
}

// mengatur state panel status koneksi dan menampilkan avatar serta nama bot di header instans bot saat online
export function showConnectionPanelState(stateName, { showTimeoutAlert = false } = {}) {
  const isConnected = stateName === 'connected';
  const connCard = getEl('connectionStatusPanelCard');
  const consoleCard = getEl('botConsoleCard');
  const idleView = getEl('connIdleView');
  const loadingView = getEl('autoReconnectNotice');
  const authBox = getEl('authenticationBox');
  const pairingPanel = getEl('pairingCodeAuthPanel');
  const qrPanel = getEl('qrCodeAuthPanel');
  const timeoutAlert = getEl('connTimeoutAlert');
  const botAvatarEl = getEl('botProfileAvatar');
  const botNameEl = getEl('botProfileName');

  if (connCard) connCard.classList.toggle('hidden', isConnected);
  if (consoleCard) {
    consoleCard.classList.toggle('lg:col-span-12', isConnected);
    consoleCard.classList.toggle('lg:col-span-7', !isConnected);
  }
  if (botAvatarEl) botAvatarEl.classList.toggle('hidden', !isConnected);
  if (botNameEl) botNameEl.classList.toggle('hidden', !isConnected);

  idleView?.classList.toggle('hidden', stateName !== 'idle');
  loadingView?.classList.toggle('hidden', stateName !== 'loading');
  authBox?.classList.toggle('hidden', stateName !== 'pairing' && stateName !== 'qr');
  pairingPanel?.classList.toggle('hidden', stateName !== 'pairing');
  qrPanel?.classList.toggle('hidden', stateName !== 'qr');

  if (timeoutAlert) {
    timeoutAlert.classList.toggle('hidden', !(stateName === 'idle' && showTimeoutAlert));
  }
}

// menghentikan hitung mundur 60 detik kode pairing / qr beserta animasi frame
export function stopAuthCountdownTimer() {
  if (uiState.authCountdownTimer) {
    clearInterval(uiState.authCountdownTimer);
    uiState.authCountdownTimer = null;
  }
  if (uiState.authCountdownRafId) {
    cancelAnimationFrame(uiState.authCountdownRafId);
    uiState.authCountdownRafId = null;
  }
  uiState.activeAuthKind = '';
}

// memulai hitung mundur 60 detik dengan garis menyusut mulus 60fps berbasis requestAnimationFrame
function startAuthCountdownTimer(authKind) {
  stopAuthCountdownTimer();
  uiState.activeAuthKind = authKind;
  uiState.authCountdownLeft = AUTH_COUNTDOWN_TOTAL_SEC;

  const isPairing = authKind === 'pairing';
  const durationMs = AUTH_COUNTDOWN_TOTAL_SEC * 1000;
  const startedAtMs = performance.now();
  let lastDisplayedSec = AUTH_COUNTDOWN_TOTAL_SEC;

  const expiredOverlays = isPairing
    ? ['connPairingExpiredOverlay', 'wizPairingExpiredOverlay']
    : ['connQrExpiredOverlay', 'wizQrExpiredOverlay'];
  const dimTargets = isPairing
    ? ['connPairingBoxes', 'wizPairingBoxes']
    : ['qrCodeImageElement', 'wizQrImage'];
  const barIds = isPairing
    ? ['connPairingProgressBar', 'wizPairingProgressBar']
    : ['connQrProgressBar', 'wizQrProgressBar'];
  const secIds = isPairing
    ? ['connPairingCountdownSec', 'wizPairingCountdownSec']
    : ['connQrCountdownSec', 'wizQrCountdownSec'];

  expiredOverlays.forEach((id) => getEl(id)?.classList.add('hidden'));
  dimTargets.forEach((id) => getEl(id)?.classList.remove('opacity-25'));
  secIds.forEach((id) => {
    const el = getEl(id);
    if (el) el.textContent = `${AUTH_COUNTDOWN_TOTAL_SEC}s`;
  });
  barIds.forEach((id) => {
    const bar = getEl(id);
    if (bar) bar.style.transform = 'scaleX(1)';
  });

  const tickSmoothFrame = (nowMs) => {
    const elapsedMs = Math.max(0, nowMs - startedAtMs);
    const remainingMs = Math.max(0, durationMs - elapsedMs);
    const ratio = remainingMs / durationMs;
    const nextSec = Math.max(0, Math.ceil(remainingMs / 1000));

    barIds.forEach((id) => {
      const bar = getEl(id);
      if (bar) bar.style.transform = `scaleX(${ratio.toFixed(4)})`;
    });

    if (nextSec !== lastDisplayedSec) {
      lastDisplayedSec = nextSec;
      uiState.authCountdownLeft = nextSec;
      const secText = `${nextSec}s`;
      secIds.forEach((id) => {
        const el = getEl(id);
        if (el) el.textContent = secText;
      });
    }

    if (remainingMs <= 0) {
      uiState.authCountdownRafId = null;
      uiState.authCountdownLeft = 0;
      expiredOverlays.forEach((id) => getEl(id)?.classList.remove('hidden'));
      dimTargets.forEach((id) => getEl(id)?.classList.add('opacity-25'));
      return;
    }

    uiState.authCountdownRafId = requestAnimationFrame(tickSmoothFrame);
  };

  uiState.authCountdownRafId = requestAnimationFrame(tickSmoothFrame);
}

// membangun deretan 8 kotak karakter kode pairing sejajar dalam 1 baris grid
function buildPairingBoxesHtml(rawCode) {
  const clean = String(rawCode || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const padded = (clean || '--------').slice(0, 8).padEnd(8, '-');
  const firstHalf = padded.slice(0, 4).split('').map((ch) => `<span class="xu-pairing-char-box">${escapeHtmlString(ch)}</span>`).join('');
  const secondHalf = padded.slice(4, 8).split('').map((ch) => `<span class="xu-pairing-char-box">${escapeHtmlString(ch)}</span>`).join('');
  return `${firstHalf}<span class="font-mono-code text-slate-500 font-bold text-center select-none">-</span>${secondHalf}`;
}

// menampilkan kode pairing besar berjarak lebar di wizard tanpa 8 kotak terpisah
export function renderPairingCodeInAllPanels(pairingCode) {
  const cleanRaw = String(pairingCode || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
  const formattedCode = cleanRaw.length === 8
    ? `${cleanRaw.slice(0, 4)}-${cleanRaw.slice(4, 8)}`
    : String(pairingCode || '').trim().toUpperCase();
  if (!formattedCode) return;

  if (getEl('pairingCodeValue')) getEl('pairingCodeValue').textContent = formattedCode;
  if (getEl('connPairingBoxes')) getEl('connPairingBoxes').innerHTML = buildPairingBoxesHtml(formattedCode);
  if (getEl('wizPairingBoxes')) {
    getEl('wizPairingBoxes').innerHTML = `<span class="xu-wiz-pairing-code-text text-2xl sm:text-3xl font-extrabold tracking-[0.22em] text-white text-center select-all">${escapeHtmlString(formattedCode)}</span>`;
  }
  getEl('copyPairingCodeBtn')?.classList.remove('hidden');

  showConnectionPanelState('pairing');

  const wizardModal = getEl('createBotWizardModal');
  if (wizardModal && !wizardModal.classList.contains('hidden')) {
    clearWizardVerifyTimers();
    const verifySlot = getEl('wizVerifySlot');
    if (verifySlot) {
      verifySlot.classList.add('hidden');
      verifySlot.classList.remove('is-collapsing');
    }
    getEl('wizLoadingBox')?.classList.add('hidden');
    getEl('wizResultQrBox')?.classList.add('hidden');
    const resultBox = getEl('wizResultPairingBox');
    if (resultBox) {
      resultBox.classList.remove('hidden', 'xu-wizard-loader-enter');
      void resultBox.offsetWidth;
      resultBox.classList.add('xu-wizard-loader-enter');
    }
  }

  startAuthCountdownTimer('pairing');
}

// menampilkan qr code di panel status koneksi maupun wizard layar penuh
export function renderQrCodeInAllPanels(qrDataUrl) {
  if (!qrDataUrl) return;

  if (getEl('qrCodeImageElement')) {
    getEl('qrCodeImageElement').src = qrDataUrl;
    getEl('qrCodeImageElement').classList.remove('hidden');
  }
  if (getEl('wizQrImage')) {
    getEl('wizQrImage').src = qrDataUrl;
  }

  showConnectionPanelState('qr');

  const wizardModal = getEl('createBotWizardModal');
  if (wizardModal && !wizardModal.classList.contains('hidden')) {
    clearWizardVerifyTimers();
    const verifySlot = getEl('wizVerifySlot');
    if (verifySlot) {
      verifySlot.classList.add('hidden');
      verifySlot.classList.remove('is-collapsing');
    }
    getEl('wizLoadingBox')?.classList.add('hidden');
    getEl('wizResultPairingBox')?.classList.add('hidden');
    const resultBox = getEl('wizResultQrBox');
    if (resultBox) {
      resultBox.classList.remove('hidden', 'xu-wizard-loader-enter');
      void resultBox.offsetWidth;
      resultBox.classList.add('xu-wizard-loader-enter');
    }
  }

  startAuthCountdownTimer('qr');
}

// meminta ulang kode pairing atau qr code baru saat hitung mundur 60 detik habis
export function retryActiveConnectionAuth() {
  stopAuthCountdownTimer();
  const db = appState.lastKnownDatabaseSnapshot || {};
  const method = uiState.activeAuthKind || db.setupMeta?.connectMethod || uiState.wizardConnectMethod || 'pairing';
  const phoneNumber = normalizeIndoPhoneInput(
    getEl('wizBotNumberInput')?.value || db.setupMeta?.botNumber || db.phoneNumber || ''
  );

  if (method === 'pairing' && phoneNumber.length < 8) {
    showCyberToast('Nomor Bot Belum Diisi', 'Atur nomor WhatsApp bot terlebih dahulu di menu Nomor.', 'danger');
    openBotNumberQuickModal();
    return;
  }

  const wizardModal = getEl('createBotWizardModal');
  if (wizardModal && !wizardModal.classList.contains('hidden')) {
    getEl('wizVerifySlot')?.classList.add('hidden');
    getEl('wizResultPairingBox')?.classList.add('hidden');
    getEl('wizResultQrBox')?.classList.add('hidden');
    const loadingBox = getEl('wizLoadingBox');
    if (loadingBox) {
      loadingBox.classList.remove('hidden', 'xu-wizard-loader-enter');
      void loadingBox.offsetWidth;
      loadingBox.classList.add('xu-wizard-loader-enter');
    }
  }

  showConnectionPanelState('loading');
  getSocketClient()?.emit('session:connect', { method, phoneNumber });
  showCyberToast('Meminta Ulang', `Mengambil ${method === 'qr' ? 'QR Code' : 'Kode Pairing'} baru...`, 'info');
}

// aksi tombol utama profil (buat bot untuk user baru, kelola bot untuk user lama, atau tolak saat slot penuh)
export function handleHomePrimaryBotAction() {
  if (!isBotSetupCompleted()) {
    if (isNewBotBlockedByServerSlots()) {
      notifyServerBotSlotsFull();
      return;
    }
    openCreateBotWizardModal();
    return;
  }
  window.switchWorkspaceTab?.('manage');
}

// aksi tombol utama kartu cta di seksi kenapa harus xu core
export function handleHomeCtaPrimaryAction() {
  if (!isBotSetupCompleted()) {
    if (isNewBotBlockedByServerSlots()) {
      notifyServerBotSlotsFull();
      return;
    }
    openCreateBotWizardModal();
    return;
  }
  const instCard = getEl('botInstanceCard');
  if (instCard) {
    instCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else {
    window.switchWorkspaceTab?.('manage');
  }
}

// aksi tombol start pada konsol: sambungkan sesi tersimpan, buka wizard, atau tolak saat slot penuh
export function handleConsoleStartBot() {
  const db = appState.lastKnownDatabaseSnapshot || {};
  const hasSavedAuthConfig = Boolean(db.hasEverConnected || db.sessionName || db.setupMeta?.completed || db.phoneNumber);

  if (!hasSavedAuthConfig) {
    if (isNewBotBlockedByServerSlots(db)) {
      notifyServerBotSlotsFull();
      return;
    }
    openCreateBotWizardModal();
    return;
  }

  const method = db.setupMeta?.connectMethod === 'qr' ? 'qr' : 'pairing';
  const phoneNumber = normalizeIndoPhoneInput(db.setupMeta?.botNumber || db.phoneNumber || '');

  if (method === 'pairing' && phoneNumber.length < 8 && !db.sessionName) {
    openBotNumberQuickModal();
    showCyberToast('Nomor Bot Diperlukan', 'Masukkan nomor WhatsApp bot terlebih dahulu.', 'info');
    return;
  }

  showConnectionPanelState('loading');
  getSocketClient()?.emit('session:start', { method, phoneNumber });
  showCyberToast('Memulai Koneksi', 'Menghubungkan bot WhatsApp Anda...', 'info');
}

// aksi tombol stop pada konsol: hentikan koneksi sementara tanpa menghapus sesi
export function handleConsoleStopBot() {
  stopAuthCountdownTimer();
  getSocketClient()?.emit('session:stop');
  showConnectionPanelState('idle');
  showCyberToast('Bot Dihentikan', 'Koneksi bot dihentikan sementara.', 'info');
}

// membuka overlay wizard layar penuh dari langkah 1 setelah memastikan slot bot masih tersedia
export function openCreateBotWizardModal() {
  const db = appState.lastKnownDatabaseSnapshot || {};
  if (isNewBotBlockedByServerSlots(db)) {
    notifyServerBotSlotsFull();
    return;
  }

  const setup = db.setupMeta || {};

  if (getEl('wizOwnerNameInput')) {
    getEl('wizOwnerNameInput').value = setup.ownerName || appState.currentUserFullName || '';
  }
  if (getEl('wizOwnerNumberInput')) {
    getEl('wizOwnerNumberInput').value = setup.ownerNumber || db.settings?.owners?.[0] || '';
  }
  if (getEl('wizBotNumberInput')) {
    getEl('wizBotNumberInput').value = setup.botNumber || db.phoneNumber || '';
  }
  if (getEl('wizBotTypeSelect')) {
    getEl('wizBotTypeSelect').value = db.botType === 'private_bot' ? 'private_bot' : 'xu_bot';
  }

  uiState.wizardStep = 1;
  selectWizardConnectMethod(setup.connectMethod === 'qr' ? 'qr' : 'pairing');
  goCreateBotWizardStep(1);
  toggleModalVisibility('createBotWizardModal', true);

  const overlay = getEl('createBotWizardModal');
  if (overlay) overlay.scrollTop = 0;
}

// membersihkan seluruh timer transisi verifikasi wizard agar tidak bentrok
function clearWizardVerifyTimers() {
  while (uiState.wizardVerifyTimers.length > 0) {
    clearTimeout(uiState.wizardVerifyTimers.pop());
  }
}

// menutup overlay wizard layar penuh serta membatalkan koneksi aktif bila proses tautan belum selesai
export function closeCreateBotWizardModal() {
  const modalEl = getEl('createBotWizardModal');
  const isWizardVisible = Boolean(modalEl && !modalEl.classList.contains('hidden'));
  const isBotNotConnected = appState.currentConnectionStatus !== 'CONNECTED';
  const hasActiveSetupFlow =
    uiState.wizardStep === 5 ||
    appState.currentConnectionStatus === 'CONNECTING' ||
    Boolean(uiState.activeAuthKind);

  clearWizardVerifyTimers();

  if (isWizardVisible && isBotNotConnected && hasActiveSetupFlow) {
    stopAuthCountdownTimer();
    getSocketClient()?.emit('session:stop');
    showConnectionPanelState('idle');
    showCyberToast('Koneksi Dibatalkan', 'Proses menghubungkan bot WhatsApp dihentikan.', 'info');
  }

  uiState.wizardVerifyState = 'idle';
  uiState.pendingWizardPayload = null;
  uiState.wizardStep = 1;
  toggleModalVisibility('createBotWizardModal', false);
}

// berpindah antar langkah 1..5 dengan animasi geser horizontal sesuai arah navigasi (video 2)
export function goCreateBotWizardStep(targetStep) {
  const currentStep = uiState.wizardStep;
  const isMovingBack = targetStep < currentStep;
  clearWizardVerifyTimers();

  if (targetStep > currentStep) {
    if (currentStep === 2) {
      const ownerName = String(getEl('wizOwnerNameInput')?.value || '').trim();
      const ownerNum = normalizeIndoPhoneInput(getEl('wizOwnerNumberInput')?.value || '');
      if (!ownerName) {
        showCyberToast('Nama Owner Kosong', 'Masukkan nama pemilik bot terlebih dahulu.', 'danger');
        getEl('wizOwnerNameInput')?.focus();
        return;
      }
      if (ownerNum.length < 8) {
        showCyberToast('Nomor Owner Tidak Valid', 'Masukkan nomor WhatsApp pengelola yang valid (min. 8 digit).', 'danger');
        getEl('wizOwnerNumberInput')?.focus();
        return;
      }
      if (getEl('wizOwnerNumberInput')) getEl('wizOwnerNumberInput').value = ownerNum;
    }

    if (currentStep === 3) {
      const botNum = normalizeIndoPhoneInput(getEl('wizBotNumberInput')?.value || '');
      if (uiState.wizardConnectMethod === 'pairing' && botNum.length < 8) {
        showCyberToast('Nomor Bot Wajib Diisi', 'Untuk Kode Pairing 8 Digit, isi nomor WhatsApp bot terlebih dahulu.', 'danger');
        getEl('wizBotNumberInput')?.focus();
        return;
      }
      if (botNum && getEl('wizBotNumberInput')) getEl('wizBotNumberInput').value = botNum;
    }
  }

  uiState.wizardStep = targetStep;

  const panels = [
    [1, 'wizStep1'],
    [2, 'wizStep2'],
    [3, 'wizStep3'],
    [4, 'wizStep4'],
    [5, 'wizStep5Connect']
  ];
  const animClass = isMovingBack ? 'xu-wizard-step-prev' : 'xu-wizard-step-next';

  panels.forEach(([stepNum, id]) => {
    const panelEl = getEl(id);
    if (!panelEl) return;
    const isTarget = targetStep === stepNum;
    panelEl.classList.toggle('hidden', !isTarget);
    panelEl.classList.remove('xu-wizard-step-next', 'xu-wizard-step-prev', 'xu-wiz-step-anim');
    if (isTarget) {
      void panelEl.offsetWidth;
      panelEl.classList.add(animClass);
    }
  });

  const activeDotNum = Math.min(4, targetStep);
  for (let i = 1; i <= 4; i += 1) {
    const dot = getEl(`wizDot${i}`);
    if (dot) {
      if (i < activeDotNum) {
        dot.setAttribute('data-state', 'done');
        dot.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.8" d="M5 13l4 4L19 7"/></svg>';
      } else if (i === activeDotNum) {
        dot.setAttribute('data-state', 'active');
        dot.innerHTML = '<span class="xu-wiz-dot-core"></span>';
      } else {
        dot.setAttribute('data-state', 'idle');
        dot.textContent = String(i);
      }
    }
    if (i < 4) {
      const line = getEl(`wizLine${i}`);
      if (line) line.setAttribute('data-filled', i < activeDotNum ? 'true' : 'false');
    }
  }
}

// memilih metode hubungkan pada langkah 3 wizard
export function selectWizardConnectMethod(method) {
  uiState.wizardConnectMethod = method === 'qr' ? 'qr' : 'pairing';
  const isQr = uiState.wizardConnectMethod === 'qr';
  getEl('wizMethodPairingBtn')?.setAttribute('data-selected', isQr ? 'false' : 'true');
  getEl('wizMethodQrBtn')?.setAttribute('data-selected', isQr ? 'true' : 'false');
}

// membuka langkah 5 dengan menampilkan hanya kartu verifikasi dalam kondisi awal
export function startCreateBotWizardConnection() {
  const ownerName = String(getEl('wizOwnerNameInput')?.value || '').trim();
  const ownerNumber = normalizeIndoPhoneInput(getEl('wizOwnerNumberInput')?.value || '');
  const botNumber = normalizeIndoPhoneInput(getEl('wizBotNumberInput')?.value || '');
  const connectMethod = uiState.wizardConnectMethod;
  const botType = String(getEl('wizBotTypeSelect')?.value || 'xu_bot');

  if (!ownerName || ownerNumber.length < 8) {
    goCreateBotWizardStep(2);
    return;
  }
  if (connectMethod === 'pairing' && botNumber.length < 8) {
    goCreateBotWizardStep(3);
    return;
  }

  uiState.wizardVerifyState = 'idle';
  uiState.pendingWizardPayload = {
    ownerName,
    ownerNumber,
    botNumber,
    connectMethod,
    botType,
    startConnection: true
  };

  goCreateBotWizardStep(5);

  const verifySlot = getEl('wizVerifySlot');
  if (verifySlot) {
    verifySlot.classList.remove('hidden', 'is-collapsing');
  }
  const verifyBtn = getEl('wizVerifyTriggerBtn');
  if (verifyBtn) {
    verifyBtn.disabled = false;
    verifyBtn.classList.remove('hidden', 'xu-wiz-card-exit');
    verifyBtn.setAttribute('data-verify-state', 'idle');
  }
  if (getEl('wizVerifyTitle')) getEl('wizVerifyTitle').textContent = 'Klik untuk verifikasi';
  if (getEl('wizVerifySub')) getEl('wizVerifySub').textContent = 'Pemeriksaan keamanan sederhana oleh Xu Core';
  if (getEl('wizVerifyIcon')) getEl('wizVerifyIcon').innerHTML = '';

  getEl('wizLoadingBox')?.classList.add('hidden');
  getEl('wizResultPairingBox')?.classList.add('hidden');
  getEl('wizResultQrBox')?.classList.add('hidden');
}

// membuka dan mengaktifkan AudioContext pada interaksi klik agar suara tetap aktif di mobile
function unlockWizardAudioContext() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!window._xuWizardAudioCtx) {
      window._xuWizardAudioCtx = new AudioCtx();
    }
    const ctx = window._xuWizardAudioCtx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const silentBuffer = ctx.createBuffer(1, 1, 22050);
    const silentSource = ctx.createBufferSource();
    silentSource.buffer = silentBuffer;
    silentSource.connect(ctx.destination);
    silentSource.start(0);
    return ctx;
  } catch {
    return null;
  }
}

// memutar efek suara chime halus via Web Audio API saat verifikasi human berhasil
function playWizardVerifySuccessSound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = window._xuWizardAudioCtx || new AudioCtx();
    window._xuWizardAudioCtx = ctx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const notes = [
      { freq: 880, start: 0, duration: 0.14, peak: 0.11 },
      { freq: 1318.51, start: 0.085, duration: 0.24, peak: 0.13 }
    ];

    notes.forEach(({ freq, start, duration, peak }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + start);

      gain.gain.setValueAtTime(0.0001, now + start);
      gain.gain.linearRampToValueAtTime(peak, now + start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + duration + 0.02);
    });
  } catch {
    // abaikan jika perangkat membisukan atau menolak web audio
  }
}

// menjalankan transisi verifikasi dengan efek suara sukses lalu menyusutkan kartu verifikasi di atas loader
export function triggerWizardHumanVerification() {
  if (uiState.wizardVerifyState !== 'idle' || !uiState.pendingWizardPayload) return;

  unlockWizardAudioContext();

  const verifySlot = getEl('wizVerifySlot');
  const verifyBtn = getEl('wizVerifyTriggerBtn');
  const titleEl = getEl('wizVerifyTitle');
  const subEl = getEl('wizVerifySub');
  const iconEl = getEl('wizVerifyIcon');
  const payload = uiState.pendingWizardPayload;

  uiState.wizardVerifyState = 'verifying';
  clearWizardVerifyTimers();

  if (verifyBtn) {
    verifyBtn.disabled = true;
    verifyBtn.setAttribute('data-verify-state', 'verifying');
  }
  if (titleEl) titleEl.textContent = 'Memverifikasi...';
  if (subEl) subEl.textContent = 'Pemeriksaan keamanan sederhana oleh Xu Core';
  if (iconEl) iconEl.innerHTML = '<span class="xu-wiz-verify-spinner"></span>';

  const t1 = setTimeout(() => {
    uiState.wizardVerifyState = 'verified';
    if (verifyBtn) verifyBtn.setAttribute('data-verify-state', 'verified');
    if (titleEl) titleEl.textContent = 'Terverifikasi';
    if (subEl) subEl.textContent = 'Pemeriksaan keamanan sederhana oleh Xu Core';
    if (iconEl) {
      iconEl.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#070709" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;color:#070709;"><path d="M5 13l4 4L19 7"/></svg>';
    }

    playWizardVerifySuccessSound();

    const loadingBox = getEl('wizLoadingBox');
    if (loadingBox) {
      loadingBox.classList.remove('hidden', 'xu-wizard-loader-enter');
      void loadingBox.offsetWidth;
      loadingBox.classList.add('xu-wizard-loader-enter');
    }
    if (getEl('wizLoadingSub')) {
      getEl('wizLoadingSub').textContent = payload.connectMethod === 'qr'
        ? 'Mohon tunggu sebentar, sedang mengambil QR Code dari server...'
        : 'Mohon tunggu sebentar, sedang mengambil Kode Pairing 8-Digit dari server...';
    }

    showConnectionPanelState('loading');
    getSocketClient()?.emit('bot:setup:save', payload);

    const t2 = setTimeout(() => {
      if (verifySlot) verifySlot.classList.add('is-collapsing');

      const t3 = setTimeout(() => {
        if (verifySlot) verifySlot.classList.add('hidden');
      }, 480);
      uiState.wizardVerifyTimers.push(t3);
    }, 450);

    uiState.wizardVerifyTimers.push(t2);
  }, 650);

  uiState.wizardVerifyTimers.push(t1);
}

// modal pengaturan cepat 1: pemilik bot
export function openOwnerQuickModal() {
  const db = appState.lastKnownDatabaseSnapshot || {};
  const setup = db.setupMeta || {};
  if (getEl('quickOwnerNameInput')) getEl('quickOwnerNameInput').value = setup.ownerName || appState.currentUserFullName || '';
  if (getEl('quickOwnerNumberInput')) getEl('quickOwnerNumberInput').value = setup.ownerNumber || db.settings?.owners?.[0] || '';
  toggleModalVisibility('quickOwnerModal', true);
}

export function submitQuickOwnerUpdate() {
  const ownerName = String(getEl('quickOwnerNameInput')?.value || '').trim();
  const ownerNumber = normalizeIndoPhoneInput(getEl('quickOwnerNumberInput')?.value || '');
  if (!ownerName || ownerNumber.length < 8) {
    showCyberToast('Input Tidak Valid', 'Isi nama pemilik dan nomor WhatsApp minimal 8 digit.', 'danger');
    return;
  }
  getSocketClient()?.emit('bot:owner:update', { ownerName, ownerNumber });
  toggleModalVisibility('quickOwnerModal', false);
}

// modal pengaturan cepat 2: tipe bot
export function openBotTypeQuickModal() {
  const selectEl = getEl('quickBotTypeSelect');
  if (selectEl) {
    selectEl.value = appState.currentActiveBotType === 'private_bot' ? 'private_bot' : 'xu_bot';
  }
  toggleModalVisibility('quickBotTypeModal', true);
}

export function submitQuickBotTypeUpdate() {
  const nextType = String(getEl('quickBotTypeSelect')?.value || 'xu_bot');
  toggleModalVisibility('quickBotTypeModal', false);
  window.selectBotEngineType?.(nextType);
}

// modal pengaturan cepat 3: nomor bot & metode koneksi
export function openBotNumberQuickModal() {
  const db = appState.lastKnownDatabaseSnapshot || {};
  const setup = db.setupMeta || {};
  if (getEl('quickBotNumberInput')) getEl('quickBotNumberInput').value = setup.botNumber || db.phoneNumber || '';
  selectQuickNumberMethod(setup.connectMethod === 'qr' ? 'qr' : 'pairing');
  toggleModalVisibility('quickBotNumberModal', true);
}

export function selectQuickNumberMethod(method) {
  uiState.quickNumberMethod = method === 'qr' ? 'qr' : 'pairing';
  const isQr = uiState.quickNumberMethod === 'qr';
  const activeCls = 'py-2 rounded-lg text-xs font-bold accent-bg transition-all';
  const inactiveCls = 'py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition-all';
  if (getEl('quickNumMethodQrBtn')) getEl('quickNumMethodQrBtn').className = isQr ? activeCls : inactiveCls;
  if (getEl('quickNumMethodPairingBtn')) getEl('quickNumMethodPairingBtn').className = isQr ? inactiveCls : activeCls;
}

export function submitQuickBotNumberUpdate() {
  const botNumber = normalizeIndoPhoneInput(getEl('quickBotNumberInput')?.value || '');
  if (botNumber.length < 8) {
    showCyberToast('Nomor Tidak Valid', 'Masukkan nomor WhatsApp bot yang valid (contoh: 62812xxxx).', 'danger');
    return;
  }
  getSocketClient()?.emit('bot:number:update', {
    botNumber,
    connectMethod: uiState.quickNumberMethod,
    startConnection: false
  });
  toggleModalVisibility('quickBotNumberModal', false);
}

// modal pengaturan cepat 4: metode koneksi
export function openConnectMethodQuickModal() {
  const db = appState.lastKnownDatabaseSnapshot || {};
  selectQuickOnlyMethod(db.setupMeta?.connectMethod === 'qr' ? 'qr' : 'pairing');
  toggleModalVisibility('quickConnectMethodModal', true);
}

export function selectQuickOnlyMethod(method) {
  uiState.quickOnlyMethod = method === 'qr' ? 'qr' : 'pairing';
  const isQr = uiState.quickOnlyMethod === 'qr';
  const activeCls = 'py-2.5 rounded-lg text-xs font-bold accent-bg transition-all';
  const inactiveCls = 'py-2.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition-all';
  if (getEl('quickMethodQrBtn')) getEl('quickMethodQrBtn').className = isQr ? activeCls : inactiveCls;
  if (getEl('quickMethodPairingBtn')) getEl('quickMethodPairingBtn').className = isQr ? inactiveCls : activeCls;
}

export function submitQuickConnectMethodUpdate() {
  getSocketClient()?.emit('bot:method:update', { connectMethod: uiState.quickOnlyMethod });
  toggleModalVisibility('quickConnectMethodModal', false);
}

// menyusun metadata deskripsi & ikon untuk kategori showcase kemampuan bot
function getCapabilityCategoryMeta(categoryKey) {
  const key = String(categoryKey || 'general').toLowerCase();
  const map = {
    info: { label: 'Info & Utilitas', desc: 'Informasi status bot, statistik, dan bantuan cepat.', path: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
    downloader: { label: 'Downloader', desc: 'Unduh video, audio, dan media sosial beresolusi tinggi.', path: 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4' },
    tools: { label: 'Tools', desc: 'Alat bantu produktivitas, pencarian, dan pengolahan teks.', path: 'M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z' },
    group: { label: 'Admin Grup', desc: 'Kontrol moderasi, welcome, dan keamanan grup otomatis.', path: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z' },
    maker: { label: 'Maker & Converter', desc: 'Buat stiker instan, ubah format gambar, video, dan audio.', path: 'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15' },
    converter: { label: 'Converter', desc: 'Ubah format media: stiker, video, audio, dan gambar.', path: 'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15' },
    ai: { label: 'AI & Asisten', desc: 'Tanya jawab cerdas dan analisis gambar berbasis AI.', path: 'M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z' },
    fun: { label: 'Fun & Hiburan', desc: 'Hiburan ringan dan interaksi seru untuk grup WhatsApp.', path: 'M14.828 14.828a4 4 0 01-5.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
    games: { label: 'Games', desc: 'Kuis, tebak-tebakan, dan game interaktif di grup.', path: 'M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z' },
    search: { label: 'Search & Stalk', desc: 'Pencarian cepat informasi, lirik, dan referensi online.', path: 'M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z' },
    owner: { label: 'Owner Controls', desc: 'Perintah eksklusif pengelola untuk mengatur mesin bot.', path: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z' },
    private: { label: 'Private Bot', desc: 'Fitur personal, store, auto-forward, dan kontrol pesan.', path: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z' }
  };

  if (map[key]) return map[key];
  const titleLabel = key.charAt(0).toUpperCase() + key.slice(1);
  return {
    label: titleLabel === 'General' ? 'Lain-lain' : titleLabel,
    desc: 'Command siap pakai yang tersedia di kategori ini.',
    path: 'M5 12h.01M12 12h.01M19 12h.01'
  };
}

// merender seksi kemampuan bot secara dinamis dari katalog command aktif xu core
export function renderHomeCapabilitiesShowcase() {
  const gridEl = getEl('capCategoryCardsGrid');
  const subtitleEl = getEl('capTotalSubtitle');
  const btnTextEl = getEl('capAllCommandsBtnText');
  if (!gridEl) return;

  const isPrivate = appState.currentActiveBotType === 'private_bot';
  const sourceCatalog = isPrivate ? appState.privateBotCatalogCache : appState.featureCatalogCache;

  const countByCategory = new Map();
  let totalCommands = 0;

  for (const entry of Array.isArray(sourceCatalog) ? sourceCatalog : []) {
    const catKey = String(entry?.category || (isPrivate ? 'private' : 'general')).toLowerCase();
    const cmdsLen = Array.isArray(entry?.commands) ? entry.commands.length : 0;
    if (cmdsLen <= 0) continue;
    totalCommands += cmdsLen;
    countByCategory.set(catKey, (countByCategory.get(catKey) || 0) + cmdsLen);
  }

  if (subtitleEl) {
    subtitleEl.textContent = `${totalCommands.toLocaleString('id-ID')} command, dibaca langsung dari engine yang sedang berjalan.`;
  }
  if (btnTextEl) {
    btnTextEl.textContent = `Daftar lengkap ${totalCommands.toLocaleString('id-ID')} command →`;
  }

  const sortedCategories = Array.from(countByCategory.entries()).sort((a, b) => b[1] - a[1]);
  if (sortedCategories.length === 0) {
    gridEl.innerHTML = '<div class="col-span-full rounded-2xl bg-slate-950/70 border border-dashed border-slate-800 py-6 text-center text-xs font-mono-code text-slate-500">Belum ada command terdeteksi.</div>';
    return;
  }

  gridEl.innerHTML = sortedCategories.slice(0, 9).map(([catKey, count]) => {
    const meta = getCapabilityCategoryMeta(catKey);
    return `
      <button type="button" data-cap-cat="${escapeHtmlString(catKey)}" onclick="openCommandsForCategory(this.dataset.capCat)" class="xu-showcase-card text-left rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4 active:scale-[0.98] transition-all">
        <svg class="xu-showcase-watermark" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.4" d="${meta.path}"/></svg>
        <div class="relative z-10 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <svg class="w-4 h-4 text-white shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="${meta.path}"/></svg>
              <span class="text-sm font-extrabold text-white truncate">${escapeHtmlString(meta.label)}</span>
            </div>
            <span class="text-base font-extrabold font-mono-code text-white shrink-0">${count}</span>
          </div>
          <p class="text-xs text-slate-400 leading-relaxed">${escapeHtmlString(meta.desc)}</p>
        </div>
        <span class="relative z-10 text-[11px] font-mono-code text-slate-500">command</span>
      </button>
    `;
  }).join('');
}

// membuka tab direktori commands dan memfilter otomatis ke kategori terpilih
export function openCommandsForCategory(categoryKey) {
  window.switchWorkspaceTab?.('commands');
  setTimeout(() => {
    window.setCommandDirectoryCategory?.(categoryKey);
  }, 30);
}

// menampilkan modal backup berhasil dan menyiapkan unduhan file json milik user
export function showUserBackupSuccessModal(res) {
  uiState.pendingBackupExport = {
    data: res.data,
    fileName: res.fileName || `xu-core-backup-${new Date().toISOString().slice(0, 10)}.json`,
    sizeLabel: res.sizeLabel || `${(new Blob([JSON.stringify(res.data || {}, null, 2)]).size / 1024).toFixed(1)} KB`
  };

  if (getEl('backupSuccessFileName')) getEl('backupSuccessFileName').textContent = uiState.pendingBackupExport.fileName;
  if (getEl('backupSuccessFileSize')) getEl('backupSuccessFileSize').textContent = uiState.pendingBackupExport.sizeLabel;
  toggleModalVisibility('backupSuccessModal', true);
}

// mengeksekusi pengunduhan file backup json akun user ke perangkat
export function triggerPendingUserBackupDownload() {
  if (!uiState.pendingBackupExport?.data) return;
  const blob = new Blob([JSON.stringify(uiState.pendingBackupExport.data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = uiState.pendingBackupExport.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  toggleModalVisibility('backupSuccessModal', false);
  showCyberToast('Backup Diunduh', `${uiState.pendingBackupExport.fileName} berhasil disimpan.`, 'success');
}

// membuka modal restore backup database akun user jika akun pernah memiliki bot
export function openRestoreBackupModal() {
  if (!isBotSetupCompleted()) {
    showCyberToast('Fitur Terkunci', 'Hubungkan bot WhatsApp minimal sekali sebelum memulihkan backup.', 'danger');
    return;
  }
  uiState.pendingRestoreJson = null;
  if (getEl('configImportJsonInput')) getEl('configImportJsonInput').value = '';
  getEl('restoreBackupPreviewBox')?.classList.add('hidden');
  if (getEl('restoreBackupPreviewBox')) getEl('restoreBackupPreviewBox').innerHTML = '';
  if (getEl('restoreBackupConfirmBtn')) getEl('restoreBackupConfirmBtn').disabled = true;
  toggleModalVisibility('restoreBackupModal', true);
}

export function closeRestoreBackupModal() {
  uiState.pendingRestoreJson = null;
  toggleModalVisibility('restoreBackupModal', false);
}

// menampilkan ringkasan pratinjau isi file json backup mencakup bot, user, dan grup sebelum konfirmasi pulihkan
export function previewUserBackupJsonObject(parsedObj, fileObj = null) {
  if (!parsedObj || typeof parsedObj !== 'object') {
    showCyberToast('File Tidak Valid', 'Struktur JSON backup tidak dikenali.', 'danger');
    return;
  }

  const settings = parsedObj.settings && typeof parsedObj.settings === 'object' ? parsedObj.settings : parsedObj;
  const botName = String(settings.botName || 'Xu Core');
  const botTypeLabel = parsedObj.botType === 'private_bot' ? 'Private Bot' : 'Xu Bot';
  const autoRepliesCount = Array.isArray(settings.autoReplies) ? settings.autoReplies.length : 0;
  const schedulesCount = Array.isArray(parsedObj.scheduledMessages) ? parsedObj.scheduledMessages.length : 0;
  const scopedUsersCount = parsedObj.scopedUsers && typeof parsedObj.scopedUsers === 'object'
    ? Object.keys(parsedObj.scopedUsers).length
    : 0;
  const scopedGroupsCount = parsedObj.scopedGroups && typeof parsedObj.scopedGroups === 'object'
    ? Object.keys(parsedObj.scopedGroups).length
    : (settings.groupConfigs && typeof settings.groupConfigs === 'object'
      ? Object.keys(settings.groupConfigs).length
      : 0);
  const fileLabel = fileObj?.name ? `${fileObj.name} (${(fileObj.size / 1024).toFixed(1)} KB)` : 'Backup JSON siap dipulihkan';

  uiState.pendingRestoreJson = parsedObj;

  const previewBox = getEl('restoreBackupPreviewBox');
  if (previewBox) {
    previewBox.innerHTML = `
      <p class="text-emerald-400 font-bold truncate">${escapeHtmlString(fileLabel)}</p>
      <p>Nama Bot: <strong class="text-white">${escapeHtmlString(botName)}</strong> • Mesin: <strong class="text-white">${escapeHtmlString(botTypeLabel)}</strong></p>
      <p>User: <strong class="text-white">${scopedUsersCount}</strong> • Grup: <strong class="text-white">${scopedGroupsCount}</strong> • Auto-Reply: <strong class="text-white">${autoRepliesCount}</strong> • Jadwal: <strong class="text-white">${schedulesCount}</strong></p>
    `;
    previewBox.classList.remove('hidden');
  }

  if (getEl('restoreBackupConfirmBtn')) getEl('restoreBackupConfirmBtn').disabled = false;
  if (getEl('restoreBackupModal')?.classList.contains('hidden')) {
    toggleModalVisibility('restoreBackupModal', true);
  }
}

// mengirim konfirmasi pulihkan backup json ke server khusus akun user
export function confirmRestoreUserBackupJson() {
  if (!uiState.pendingRestoreJson) return;
  const btn = getEl('restoreBackupConfirmBtn');
  if (btn) btn.disabled = true;
  getSocketClient()?.emit('config:import', { config: uiState.pendingRestoreJson });
}

// memasang interaksi seret & lepas file json pada dropzone restore
function setupRestoreDropzoneHandlers() {
  const zone = getEl('restoreBackupDropzone');
  if (!zone || zone.dataset.dropBound === '1') return;
  zone.dataset.dropBound = '1';

  ['dragenter', 'dragover'].forEach((evName) => {
    zone.addEventListener(evName, (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      zone.classList.add('border-white');
    });
  });

  ['dragleave', 'drop'].forEach((evName) => {
    zone.addEventListener(evName, (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      zone.classList.remove('border-white');
    });
  });

  zone.addEventListener('drop', (ev) => {
    const file = ev.dataTransfer?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        previewUserBackupJsonObject(parsed, file);
      } catch {
        showCyberToast('JSON Tidak Valid', 'Pastikan file yang dijatuhkan berformat .json backup yang valid.', 'danger');
      }
    };
    reader.readAsText(file);
  });
}

// memasang listener socket khusus wizard, kapasitas slot bot server, dan pengaturan cepat instans bot
export function bindDashboardUiSocketListeners() {
  const sock = getSocketClient();
  if (!sock || window._xuDashboardUiSocketBound) return;
  window._xuDashboardUiSocketBound = true;

  sock.on('session:ready', (payload) => {
    if (payload?.botSlots && typeof payload.botSlots === 'object') {
      appState.botSlotStatus = payload.botSlots;
    }
  });

  sock.on('bot:slots:update', (slotPayload) => {
    if (!slotPayload || typeof slotPayload !== 'object') return;
    const db = appState.lastKnownDatabaseSnapshot || {};
    const alreadyOwnsSlot = Boolean(
      appState.botSlotStatus?.userHasSlot ||
      db.hasEverConnected ||
      db.sessionName ||
      db.setupMeta?.completed ||
      appState.currentConnectionStatus === 'CONNECTED'
    );
    appState.botSlotStatus = {
      ...slotPayload,
      userHasSlot: alreadyOwnsSlot
    };
    syncHomeProfileAndInstanceUI();
  });

  sock.on('bot:slots:full', (slotPayload) => {
    if (slotPayload && typeof slotPayload === 'object') {
      appState.botSlotStatus = {
        ...(appState.botSlotStatus || {}),
        ...slotPayload
      };
    }
    stopAuthCountdownTimer();
    showConnectionPanelState('idle');
    closeCreateBotWizardModal();
    syncHomeProfileAndInstanceUI();
    notifyServerBotSlotsFull(slotPayload?.errorMessage || '');
  });

  sock.on('connect', () => {
    const badge = getEl('consoleSocketBadge');
    if (badge) {
      badge.textContent = 'Terhubung';
      badge.className = 'px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-mono-code text-[10px] font-semibold';
    }
  });

  sock.on('disconnect', () => {
    const badge = getEl('consoleSocketBadge');
    if (badge) {
      badge.textContent = 'Terputus';
      badge.className = 'px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-400 font-mono-code text-[10px] font-semibold';
    }
  });

  sock.on('bot:setup:saved', (res) => {
    if (!res?.isSuccess) {
      if (res?.reason === 'SERVER_SLOTS_FULL') {
        if (res.botSlots) appState.botSlotStatus = res.botSlots;
        stopAuthCountdownTimer();
        showConnectionPanelState('idle');
        closeCreateBotWizardModal();
        syncHomeProfileAndInstanceUI();
        notifyServerBotSlotsFull(res.errorMessage || '');
        return;
      }
      showCyberToast('Setup Gagal', res?.errorMessage || 'Gagal menyimpan setup awal bot.', 'danger');
      goCreateBotWizardStep(4);
      return;
    }
    if (res.database) {
      appState.lastKnownDatabaseSnapshot = res.database;
      if (appState.botSlotStatus) {
        appState.botSlotStatus = { ...appState.botSlotStatus, userHasSlot: true };
      }
      syncHomeProfileAndInstanceUI(res.database);
    }
  });

  sock.on('bot:owner:updated', (res) => {
    if (res?.isSuccess) {
      showCyberToast('Pemilik Diperbarui', 'Nama dan nomor pemilik bot berhasil disimpan.', 'success');
    } else if (res?.errorMessage) {
      showCyberToast('Gagal', res.errorMessage, 'danger');
    }
  });

  sock.on('bot:number:updated', (res) => {
    if (res?.isSuccess) {
      showCyberToast('Nomor Bot Diperbarui', 'Nomor WhatsApp bot dan metode koneksi berhasil diperbarui.', 'success');
    } else if (res?.errorMessage) {
      showCyberToast('Gagal', res.errorMessage, 'danger');
    }
  });

  sock.on('bot:method:updated', (res) => {
    if (res?.isSuccess) {
      const label = res.connectMethod === 'qr' ? 'Scan QR Code' : 'Pairing Code';
      showCyberToast('Metode Diperbarui', `Metode koneksi diubah ke ${label}.`, 'success');
    }
  });
}

// inisialisasi pengaya ui dashboard: overlay chat seamless, carousel paket, izin tekan-lama mobile, dan tombol ikon textarea
export function initDashboardUiEnhancements() {
  setupRestoreDropzoneHandlers();
  bindDashboardUiSocketListeners();

  // siapkan pengelola overlay chat seamless agar perpindahan dashboard dan chat tetap fullscreen tanpa reload
  if (!window._xuSeamlessChatControllerBound) {
    window._xuSeamlessChatControllerBound = true;

    const syncParentStateToChatFrame = () => {
      const frameEl = getEl('xuSeamlessChatFrame');
      if (!frameEl || frameEl.dataset.loaded !== '1' || !frameEl.contentWindow) return;
      const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      const activeTheme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      try {
        frameEl.contentWindow.postMessage(
          { type: 'xu:parent:sync', theme: activeTheme, isFullscreen: isFs },
          window.location.origin
        );
      } catch {}
    };

    window.openSeamlessChatOverlay = (defaultMode = 'community') => {
      const overlayEl = getEl('xuSeamlessChatOverlay');
      if (!overlayEl) {
        window.location.href = defaultMode === 'inbox' ? '/chat?tab=inbox' : '/chat';
        return;
      }

      if (uiState.isDrawerOpen) toggleHamburgerDrawer(false);

      const normalizedMode = defaultMode === 'inbox' ? 'inbox' : 'community';
      const targetEmbedUrl = normalizedMode === 'inbox' ? '/chat?embed=1&tab=inbox' : '/chat?embed=1';
      const visibleUrl = normalizedMode === 'inbox' ? '/chat?tab=inbox' : '/chat';

      let frameEl = getEl('xuSeamlessChatFrame');
      if (!frameEl || frameEl.dataset.loaded !== '1') {
        const freshFrame = document.createElement('iframe');
        freshFrame.id = 'xuSeamlessChatFrame';
        freshFrame.title = 'Xu Core Community Chat';
        freshFrame.allow = 'fullscreen; microphone; clipboard-read; clipboard-write; autoplay';
        freshFrame.dataset.loaded = '1';
        freshFrame.dataset.ready = 'false';
        freshFrame.src = targetEmbedUrl;
        freshFrame.addEventListener('load', () => {
          freshFrame.dataset.ready = 'true';
          syncParentStateToChatFrame();
        });
        overlayEl.innerHTML = '';
        overlayEl.appendChild(freshFrame);
        frameEl = freshFrame;
      } else if (frameEl.contentWindow) {
        frameEl.dataset.ready = 'true';
        try {
          frameEl.contentWindow.postMessage(
            {
              type: 'xu:chat:activate',
              mode: normalizedMode,
              theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
              isFullscreen: Boolean(document.fullscreenElement || document.webkitFullscreenElement)
            },
            window.location.origin
          );
        } catch {}
      }

      overlayEl.classList.remove('hidden');
      document.documentElement.classList.add('xu-seamless-chat-open');
      document.body.classList.add('xu-seamless-chat-open');

      try {
        if (!window.history.state?.xuSeamlessChat) {
          window.history.pushState({ xuSeamlessChat: true, mode: normalizedMode }, '', visibleUrl);
        } else {
          window.history.replaceState({ xuSeamlessChat: true, mode: normalizedMode }, '', visibleUrl);
        }
      } catch {}

      syncParentStateToChatFrame();
    };

    window.closeSeamlessChatOverlay = (useHistoryBack = false) => {
      const overlayEl = getEl('xuSeamlessChatOverlay');
      if (!overlayEl || overlayEl.classList.contains('hidden')) return;

      overlayEl.classList.add('hidden');
      document.documentElement.classList.remove('xu-seamless-chat-open');
      document.body.classList.remove('xu-seamless-chat-open');
      syncBodyScrollLockState();

      if (useHistoryBack && window.history.state?.xuSeamlessChat) {
        try {
          window.history.back();
        } catch {}
      } else if (window.location.pathname === '/chat') {
        try {
          window.history.replaceState(null, '', '/dashboard');
        } catch {}
      }

      requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    };

    // cegat semua tautan /chat pada fase capture window agar mendahului listener splash screen
    window.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const anchorEl = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!anchorEl || anchorEl.target === '_blank') return;

      const rawHref = String(anchorEl.getAttribute('href') || '').trim();
      if (rawHref !== '/chat' && !rawHref.startsWith('/chat?')) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const mode = rawHref.includes('tab=inbox') ? 'inbox' : 'community';
      window.openSeamlessChatOverlay(mode);
    }, { capture: true });

    window.addEventListener('popstate', () => {
      const overlayEl = getEl('xuSeamlessChatOverlay');
      if (overlayEl && !overlayEl.classList.contains('hidden') && !window.history.state?.xuSeamlessChat) {
        window.closeSeamlessChatOverlay(false);
      }
    });

    document.addEventListener('fullscreenchange', syncParentStateToChatFrame);
    document.addEventListener('webkitfullscreenchange', syncParentStateToChatFrame);

    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncParentStateToChatFrame).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme']
      });
    }

    window.addEventListener('message', (event) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data || {};
      if (msg.type === 'xu:chat:ready') {
        const frameEl = getEl('xuSeamlessChatFrame');
        if (frameEl) frameEl.dataset.ready = 'true';
        syncParentStateToChatFrame();
      } else if (msg.type === 'xu:chat:close') {
        window.closeSeamlessChatOverlay(true);
      } else if (msg.type === 'xu:chat:theme' && (msg.theme === 'dark' || msg.theme === 'light')) {
        const currentTheme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
        if (currentTheme !== msg.theme) {
          document.documentElement.setAttribute('data-theme', msg.theme);
          document.documentElement.classList.toggle('dark', msg.theme === 'dark');
          try { localStorage.setItem('xucore_theme_pref', msg.theme); } catch {}
          if (typeof window.applyAccentTheme === 'function') window.applyAccentTheme(msg.theme);
        }
      }
    });
  }

  // izinkan menu edit teks bawaan saat tekan-lama di input/textarea perangkat sentuh tanpa membuka klik kanan desktop
  if (document.body && document.body.dataset.xuEditableContextBound !== '1') {
    document.body.dataset.xuEditableContextBound = '1';
    document.body.addEventListener('contextmenu', (event) => {
      const targetEl = event.target instanceof Element ? event.target : null;
      const isEditableField = Boolean(
        targetEl && targetEl.closest('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="file"])')
      );
      const isTouchGesture =
        event.pointerType === 'touch' ||
        (!event.pointerType &&
          Boolean(window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches));

      if (isEditableField && isTouchGesture) {
        event.stopPropagation();
      }
    });
  }

  // pasang tombol ikon salin, tempel, dan hapus di kanan atas setiap textarea form yang belum memilikinya
  const skippedTextareaIds = new Set(['pluginCodeEditorTextarea', 'sugPluginCodeInput', 'xuCsAiInput']);
  document.querySelectorAll('main textarea, [id$="Modal"] textarea').forEach((textareaEl) => {
    if (!textareaEl || skippedTextareaIds.has(textareaEl.id) || textareaEl.dataset.xuTaToolsBound === '1') {
      return;
    }
    textareaEl.dataset.xuTaToolsBound = '1';

    const barEl = document.createElement('div');
    barEl.className = 'xu-ta-action-bar';
    barEl.innerHTML = [
      '<button type="button" data-ta-action="copy" title="Salin Teks" aria-label="Salin Teks" class="xu-ta-action-btn">',
      '  <svg class="w-3.5 h-3.5 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>',
      '</button>',
      '<button type="button" data-ta-action="paste" title="Tempel Teks" aria-label="Tempel Teks" class="xu-ta-action-btn">',
      '  <svg class="w-3.5 h-3.5 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/></svg>',
      '</button>',
      '<button type="button" data-ta-action="clear" title="Hapus Teks" aria-label="Hapus Teks" class="xu-ta-action-btn">',
      '  <svg class="w-3.5 h-3.5 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>',
      '</button>'
    ].join('');

    barEl.addEventListener('click', async (ev) => {
      const btn = ev.target instanceof Element ? ev.target.closest('[data-ta-action]') : null;
      if (!btn) return;
      const action = btn.getAttribute('data-ta-action');

      if (action === 'copy') {
        const textVal = String(textareaEl.value || '');
        if (!textVal.trim()) {
          showCyberToast('Teks Kosong', 'Belum ada teks yang bisa disalin.', 'danger');
          return;
        }
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(textVal);
          } else {
            textareaEl.focus();
            textareaEl.select();
            document.execCommand('copy');
          }
          showCyberToast('Disalin', 'Isi teks berhasil disalin ke clipboard.', 'info');
        } catch {
          showCyberToast('Gagal Menyalin', 'Izin clipboard ditolak browser.', 'danger');
        }
        return;
      }

      if (textareaEl.disabled || textareaEl.readOnly) return;

      if (action === 'paste') {
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
            throw new Error('Clipboard tidak didukung');
          }
          const clipText = await navigator.clipboard.readText();
          if (!clipText) {
            showCyberToast('Clipboard Kosong', 'Tidak ada teks di clipboard untuk ditempel.', 'info');
            return;
          }
          const currentVal = String(textareaEl.value || '');
          const startPos = typeof textareaEl.selectionStart === 'number' ? textareaEl.selectionStart : currentVal.length;
          const endPos = typeof textareaEl.selectionEnd === 'number' ? textareaEl.selectionEnd : currentVal.length;
          let nextVal = currentVal.slice(0, startPos) + clipText + currentVal.slice(endPos);
          if (textareaEl.maxLength > 0 && nextVal.length > textareaEl.maxLength) {
            nextVal = nextVal.slice(0, textareaEl.maxLength);
          }
          textareaEl.value = nextVal;
          const nextCursor = Math.min(nextVal.length, startPos + clipText.length);
          textareaEl.focus();
          try { textareaEl.setSelectionRange(nextCursor, nextCursor); } catch {}
          textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
          showCyberToast('Ditempel', 'Teks dari clipboard berhasil ditempel.', 'success');
        } catch {
          showCyberToast('Izin Clipboard', 'Izinkan akses clipboard pada browser agar tombol tempel bekerja.', 'danger');
        }
        return;
      }

      if (action === 'clear') {
        if (!textareaEl.value) {
          showCyberToast('Sudah Kosong', 'Kolom teks sudah kosong.', 'info');
          return;
        }
        textareaEl.value = '';
        textareaEl.focus();
        textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
        showCyberToast('Dibersihkan', 'Isi kolom teks telah dihapus.', 'info');
      }
    });

    textareaEl.parentNode?.insertBefore(barEl, textareaEl);
  });

  // sinkronisasi titik indikator carousel paket
  const track = getEl('homePricingTrack');
  const dotsWrap = getEl('homePricingDots');
  if (!track || !dotsWrap || track.dataset.carouselBound === '1') return;
  track.dataset.carouselBound = '1';

  const slides = Array.from(track.querySelectorAll('.xu-pricing-slide'));
  const dots = Array.from(dotsWrap.querySelectorAll('[data-pricing-dot]'));
  let rafId = null;

  const setActivePricingDot = (activeIndex) => {
    dots.forEach((dotEl, idx) => {
      const isSelected = idx === activeIndex;
      dotEl.setAttribute('data-active', isSelected ? 'true' : 'false');
      dotEl.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    });
  };

  const syncPricingDotFromScroll = () => {
    rafId = null;
    if (!slides.length) return;
    const trackCenter = track.scrollLeft + track.clientWidth / 2;
    let nearestIdx = 0;
    let minDistance = Infinity;

    slides.forEach((slideEl, idx) => {
      const slideCenter = slideEl.offsetLeft + slideEl.offsetWidth / 2;
      const dist = Math.abs(slideCenter - trackCenter);
      if (dist < minDistance) {
        minDistance = dist;
        nearestIdx = idx;
      }
    });

    setActivePricingDot(nearestIdx);
  };

  track.addEventListener('scroll', () => {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(syncPricingDotFromScroll);
  }, { passive: true });

  window.scrollPricingCarouselTo = (targetIndex) => {
    const safeIdx = Math.max(0, Math.min(slides.length - 1, Number(targetIndex) || 0));
    const targetSlide = slides[safeIdx];
    if (!targetSlide) return;
    const targetLeft = targetSlide.offsetLeft - (track.clientWidth - targetSlide.offsetWidth) / 2;
    track.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
    setActivePricingDot(safeIdx);
  };

  setActivePricingDot(0);
}

exposeToWindow({
  toggleHamburgerDrawer,
  toggleDrawerGroup,
  toggleConsoleLineWrap,
  toggleFaqAccordion,
  openManageSubTab,
  openCreateBotWizardModal,
  closeCreateBotWizardModal,
  goCreateBotWizardStep,
  selectWizardConnectMethod,
  startCreateBotWizardConnection,
  triggerWizardHumanVerification,
  retryActiveConnectionAuth,
  handleHomePrimaryBotAction,
  handleHomeCtaPrimaryAction,
  handleConsoleStartBot,
  handleConsoleStopBot,
  openOwnerQuickModal,
  submitQuickOwnerUpdate,
  openBotTypeQuickModal,
  submitQuickBotTypeUpdate,
  openBotNumberQuickModal,
  selectQuickNumberMethod,
  submitQuickBotNumberUpdate,
  openConnectMethodQuickModal,
  selectQuickOnlyMethod,
  submitQuickConnectMethodUpdate,
  openCommandsForCategory,
  triggerPendingUserBackupDownload,
  openRestoreBackupModal,
  closeRestoreBackupModal,
  confirmRestoreUserBackupJson
});
