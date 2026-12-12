// modul manajemen bot, auto-reply, gateway api, direktori command, saran fitur, backup user, dan plugin ide
import {
  appState,
  buildModernEmptyStateHtml,
  copyTextToClipboard,
  escapeHtmlString,
  exposeToWindow,
  flashCopyButtonCheckmark,
  formatWibDateTime,
  getEl,
  getSocketClient,
  readFileAsDataUrlPromise,
  safeExecute,
  showCyberToast,
  showTopToast,
  toggleModalVisibility,
  updateButtonGroupState
} from './shared.js';

import {
  closeRestoreBackupModal,
  previewUserBackupJsonObject,
  renderHomeCapabilitiesShowcase,
  showUserBackupSuccessModal,
  syncHomeProfileAndInstanceUI,
  syncManagePanelsForBotType
} from './dashboard-ui.js';

let activeSuggestionMode = 'description';
let myFeatureSuggestionsCache = [];
let activeCmdDirCategory = 'all';

// menyinkronkan status visual saklar toggle pill
export function setPillSwitchState(elementId, isChecked) {
  const switchEl = getEl(elementId);
  if (!switchEl) return;
  const val = Boolean(isChecked);
  switchEl.setAttribute('aria-checked', val ? 'true' : 'false');
  switchEl.setAttribute('data-checked', val ? 'true' : 'false');
}

// memperbarui indikator status ai persona pada saklar cepat dan form kelola
export function updateAiPersonaBadgesUI(isEnabled) {
  const stripBadge = getEl('aiStatusStripBadge');
  const cfgBadge = getEl('cfgAiStateBadge');
  const activeFlag = Boolean(isEnabled);

  setPillSwitchState('toggleAiPersonaBtn', activeFlag);

  if (stripBadge) {
    stripBadge.textContent = activeFlag ? 'AI: ON' : 'AI: OFF';
    stripBadge.setAttribute('data-enabled', activeFlag ? 'true' : 'false');
  }
  if (cfgBadge) {
    cfgBadge.textContent = activeFlag ? 'ON' : 'OFF';
    cfgBadge.className = activeFlag
      ? 'px-2 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/35 font-mono-code text-[10px] text-violet-300 font-bold'
      : 'px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 font-mono-code text-[10px] text-slate-400';
  }
}

// mengekstrak id atau nomor sesi bersih tanpa prefix direktori /sessions/
export function formatWorkspaceSessionLabel(volumePath, fallbackPhone = '') {
  const cleanPath = String(volumePath || '').trim().replace(/[\\/]+$/, '');
  const segments = cleanPath.split(/[\\/]/).filter(Boolean);
  const lastSegment = segments.length > 0 ? segments[segments.length - 1] : '';
  const resolvedId = (lastSegment && lastSegment.toLowerCase() !== 'sessions')
    ? lastSegment
    : String(fallbackPhone || '').replace(/\D/g, '');
  return resolvedId ? `Session: ${resolvedId}` : 'Session: -';
}

// memperbarui teks indikator sesi tersembunyi untuk kompatibilitas modul
export function updateWorkspaceSessionLabelUI(volumePath, fallbackPhone = '') {
  const pathEl = getEl('volumeStoragePathText');
  if (!pathEl) return;
  pathEl.textContent = formatWorkspaceSessionLabel(volumePath, fallbackPhone);
}

// menyusun referensi template kode dan daftar variabel context sesuai tipe bot pilihan
function getSuggestionCodeReference(botType, rawFeatureName = 'namafitur') {
  const cleanCmd = String(rawFeatureName || 'namafitur')
    .trim()
    .toLowerCase()
    .replace(/^[.!#\/]+/, '')
    .replace(/[^a-z0-9_-]/g, '') || 'namafitur';

  if (botType === 'private_bot') {
    return {
      isPrivate: true,
      subtitle: 'kirim ide fitur atau kode case (private bot) ke Developer',
      modeCodeLabel: 'Punya Kode Case',
      namePlaceholder: 'Contoh: #stikerhd atau Auto Forward Grup',
      templateTitle: 'Struktur Case Private Bot',
      codePlaceholder: 'Tempelkan kode case Private Bot Anda di sini...',
      contextHeading: 'Context Tersedia (Private Bot Handler):',
      contextVars: 'm, client, store, setting, config, func, utils, lid, socket, prefix, command, cmd, args, text, quoted, mime, isMedia, froms, isOwner, isDev, isVip, isDevOrVip, isAdmin, isBotAdmin, membersList, reply, packname, author, week, date, time',
      templateCode:
`case '${cleanCmd}': {
  if (!text) return reply(utils.example(cmd, 'teks'));
  await client.sendReact(m.chat, '🕒', m.key);
  try {
    const botTitle = setting.botname || config.botname || 'Private Bot';
    await reply(\`Halo \${m.pushname} dari \${botTitle}!\\nInput: \${text}\`);
  } catch (err) {
    await reply(\`✗ Terjadi kesalahan: \${err.message}\`);
  }
  break;
}`
    };
  }

  return {
    isPrivate: false,
    subtitle: 'kirim ide fitur atau kode plugin ESM langsung ke Developer',
    modeCodeLabel: 'Punya Kode Plugin',
    namePlaceholder: 'Contoh: .tiktokhd atau Auto Stiker HD',
    templateTitle: 'Struktur Plugin Xu Core (ESM)',
    codePlaceholder: 'Tempelkan kode plugin ESM Anda di sini...',
    contextHeading: 'Context Tersedia (Xu Bot Plugin):',
    contextVars: 'm, client, cfg, func, extra, utils, store, socket, multidb, packname, author, users, groups, setting, date, time, quoted, botDatabase, isFromMe, replyMessage',
    templateCode:
`const run = async (m, client, { cfg, func, extra, utils, quoted }) => {
  await m.reply(\`Halo dari \${cfg.botName}! Perintah: \${m.cmd}\`);
};

export default {
  run,
  cmd: ['${cleanCmd}'],
  use: '<teks>',
  type: 'tools',
  limit: 1,
  restrict: false
};`
  };
}

// menyinkronkan tampilan referensi kode plugin atau case saat tipe bot pada modal berubah
export function syncSuggestionBotTypeUI() {
  const selectedType = String(getEl('sugBotTypeSelect')?.value || 'xu_bot');
  const ref = getSuggestionCodeReference(selectedType, getEl('sugFeatureNameInput')?.value || 'namafitur');

  if (getEl('sugModalSubtitle')) getEl('sugModalSubtitle').textContent = ref.subtitle;
  if (getEl('sugModeCodeBtn')) getEl('sugModeCodeBtn').textContent = ref.modeCodeLabel;
  if (getEl('sugFeatureNameInput')) getEl('sugFeatureNameInput').placeholder = ref.namePlaceholder;
  if (getEl('sugCodeTemplateTitle')) getEl('sugCodeTemplateTitle').textContent = ref.templateTitle;
  if (getEl('sugCodeTemplatePre')) getEl('sugCodeTemplatePre').textContent = ref.templateCode;
  if (getEl('sugContextHeading')) getEl('sugContextHeading').textContent = ref.contextHeading;
  if (getEl('sugContextVariablesText')) getEl('sugContextVariablesText').textContent = ref.contextVars;
  if (getEl('sugPluginCodeInput')) getEl('sugPluginCodeInput').placeholder = ref.codePlaceholder;
}

// membuka modal saran fitur dan menyesuaikan tipe bot aktif saat ini
export function openFeatureSuggestionModal() {
  switchSuggestionInputMode('description');
  if (getEl('sugBotTypeSelect')) {
    getEl('sugBotTypeSelect').value = appState.currentActiveBotType === 'private_bot' ? 'private_bot' : 'xu_bot';
  }
  syncSuggestionBotTypeUI();
  toggleModalVisibility('featureSuggestionModal', true);
  loadMyFeatureSuggestions();
}

// menutup modal saran fitur
export function closeFeatureSuggestionModal() {
  toggleModalVisibility('featureSuggestionModal', false);
}

// mengganti mode input antara deskripsi dan kontribusi kode
export function switchSuggestionInputMode(mode) {
  activeSuggestionMode = mode === 'code' ? 'code' : 'description';
  const isCode = activeSuggestionMode === 'code';
  getEl('sugDescWrap')?.classList.toggle('hidden', isCode);
  getEl('sugCodeWrap')?.classList.toggle('hidden', !isCode);

  const activeCls = 'px-2.5 py-1 rounded-md accent-bg transition-all';
  const inactiveCls = 'px-2.5 py-1 rounded-md text-slate-400 hover:text-white transition-all';
  if (getEl('sugModeDescBtn')) getEl('sugModeDescBtn').className = isCode ? inactiveCls : activeCls;
  if (getEl('sugModeCodeBtn')) getEl('sugModeCodeBtn').className = isCode ? activeCls : inactiveCls;
}

// menyisipkan template kode plugin esm atau case private bot ke textarea kontribusi
export function insertPluginTemplateToSuggestion() {
  const codeArea = getEl('sugPluginCodeInput');
  if (!codeArea) return;
  const selectedType = String(getEl('sugBotTypeSelect')?.value || 'xu_bot');
  const ref = getSuggestionCodeReference(selectedType, getEl('sugFeatureNameInput')?.value || 'namafitur');
  codeArea.value = ref.templateCode;
  codeArea.focus();
}

// menyalin seluruh kode dari kotak input saran fitur ke clipboard
export async function copySuggestionPluginCode() {
  const codeArea = getEl('sugPluginCodeInput');
  const codeText = String(codeArea?.value || '').trim();
  if (!codeText) {
    showCyberToast('Kode Kosong', 'Belum ada kode yang dapat disalin.', 'danger');
    return;
  }

  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(codeText);
    } else {
      codeArea.focus();
      codeArea.select();
      document.execCommand('copy');
    }
    showCyberToast('Kode Disalin', 'Seluruh kode berhasil disalin ke clipboard.', 'info');
  } catch {
    showCyberToast('Gagal Menyalin', 'Izin clipboard ditolak browser.', 'danger');
  }
}

// menempelkan teks kode dari clipboard ke kotak input saran fitur
export async function pasteSuggestionPluginCode() {
  const codeArea = getEl('sugPluginCodeInput');
  if (!codeArea) return;

  try {
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      throw new Error('Browser tidak mendukung baca clipboard otomatis.');
    }
    const clipText = await navigator.clipboard.readText();
    if (!clipText) {
      showCyberToast('Clipboard Kosong', 'Tidak ada teks di clipboard untuk ditempel.', 'info');
      return;
    }
    codeArea.value = clipText;
    codeArea.focus();
    codeArea.scrollTop = codeArea.scrollHeight;
    showCyberToast('Kode Ditempel', 'Kode dari clipboard berhasil ditempel ke editor.', 'success');
  } catch {
    showCyberToast('Izin Clipboard', 'Izinkan akses clipboard pada browser agar tombol Paste bekerja.', 'danger');
  }
}

// menghapus seluruh isi teks pada kotak input kode saran fitur
export function clearSuggestionPluginCode() {
  const codeArea = getEl('sugPluginCodeInput');
  if (!codeArea) return;
  if (!codeArea.value) {
    showCyberToast('Sudah Kosong', 'Kotak input kode sudah kosong.', 'info');
    return;
  }
  codeArea.value = '';
  codeArea.focus();
  showCyberToast('Editor Dibersihkan', 'Seluruh kode pada kotak input telah dihapus.', 'info');
}

// memuat riwayat saran fitur milik user yang sedang login
export async function loadMyFeatureSuggestions() {
  const listEl = getEl('sugMyHistoryList');
  if (listEl && myFeatureSuggestionsCache.length === 0) {
    listEl.innerHTML = '<p class="text-[11px] font-mono-code text-slate-500 text-center py-4">Memuat riwayat saran...</p>';
  }
  try {
    const res = await fetch('/api/suggestions/mine', { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.isSuccess) {
      myFeatureSuggestionsCache = Array.isArray(data.suggestions) ? data.suggestions : [];
      renderMyFeatureSuggestions();
    }
  } catch {
    // abaikan gangguan sementara saat memuat saran
  }
}

// merender daftar riwayat saran fitur user
export function renderMyFeatureSuggestions() {
  const listEl = getEl('sugMyHistoryList');
  const countEl = getEl('sugMyCountBadge');
  if (countEl) countEl.textContent = `${myFeatureSuggestionsCache.length} saran`;
  if (!listEl) return;

  if (myFeatureSuggestionsCache.length === 0) {
    listEl.innerHTML = '<p class="text-[11px] font-mono-code text-slate-500 text-center py-4">Belum ada saran fitur yang Anda kirim.</p>';
    return;
  }

  listEl.innerHTML = myFeatureSuggestionsCache.map((item) => {
    const statusMap = {
      APPROVED: { label: 'DISETUJUI', cls: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300' },
      REJECTED: { label: 'DITOLAK', cls: 'bg-rose-500/15 border-rose-500/35 text-rose-300' },
      PENDING: { label: 'MENUNGGU', cls: 'bg-amber-500/15 border-amber-500/35 text-amber-300' }
    };
    const st = statusMap[item.status] || statusMap.PENDING;
    const isPrivate = item.botType === 'private_bot';
    const modeLabel = item.submissionMode === 'code'
      ? (isPrivate ? 'Kode Case' : 'Kode Plugin')
      : 'Deskripsi';
    const reasonHtml = item.reviewReason
      ? `<div class="rounded-lg bg-slate-900/90 border border-slate-800 px-2.5 py-1.5 text-[11px] text-slate-300"><strong class="text-white">Catatan Developer:</strong> ${escapeHtmlString(item.reviewReason)}</div>`
      : '';

    return `
      <div class="rounded-xl bg-slate-950/85 border border-slate-800 p-3 space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <p class="font-bold text-white truncate">${escapeHtmlString(item.featureName)}</p>
          <span class="px-2 py-0.5 rounded-md border font-mono-code text-[9px] font-bold shrink-0 ${st.cls}">${st.label}</span>
        </div>
        <p class="text-[10px] font-mono-code text-slate-500">${isPrivate ? 'Private Bot' : 'Xu Bot'} • ${modeLabel} • ${escapeHtmlString(formatWibDateTime(item.createdAt))}</p>
        ${reasonHtml}
      </div>
    `;
  }).join('');
}

// mengirim saran fitur atau kontribusi kode ke endpoint backend
export async function submitFeatureSuggestion() {
  const featureName = String(getEl('sugFeatureNameInput')?.value || '').trim();
  const botType = String(getEl('sugBotTypeSelect')?.value || 'xu_bot');
  const description = String(getEl('sugDescriptionInput')?.value || '').trim();
  const pluginCode = String(getEl('sugPluginCodeInput')?.value || '').trim();
  const btn = getEl('sugSubmitBtn');
  const codeKindLabel = botType === 'private_bot' ? 'case' : 'plugin';

  if (!featureName) {
    showCyberToast('Nama Fitur Kosong', 'Isi nama fitur atau command terlebih dahulu.', 'danger');
    return;
  }
  if (activeSuggestionMode === 'code' && !pluginCode) {
    showCyberToast('Kode Kosong', `Tempelkan kode ${codeKindLabel} atau pindah ke tab Deskripsi / Logika.`, 'danger');
    return;
  }
  if (activeSuggestionMode === 'description' && !description) {
    showCyberToast('Deskripsi Kosong', 'Tuliskan deskripsi atau logika cara kerja fitur terlebih dahulu.', 'danger');
    return;
  }

  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/suggestions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        featureName,
        botType,
        submissionMode: activeSuggestionMode,
        description,
        pluginCode
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.isSuccess) {
      throw new Error(data.errorMessage || 'Gagal mengirim saran fitur.');
    }

    myFeatureSuggestionsCache = Array.isArray(data.suggestions) ? data.suggestions : myFeatureSuggestionsCache;
    renderMyFeatureSuggestions();
    if (getEl('sugFeatureNameInput')) getEl('sugFeatureNameInput').value = '';
    if (getEl('sugDescriptionInput')) getEl('sugDescriptionInput').value = '';
    if (getEl('sugPluginCodeInput')) getEl('sugPluginCodeInput').value = '';
    showCyberToast('Saran Terkirim', 'Saran fitur Anda berhasil dikirim ke Developer untuk ditinjau.', 'success');
  } catch (err) {
    showCyberToast('Gagal Mengirim', err.message, 'danger');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// memformat pratinjau variabel template broadcast zona wib
export function formatBroadcastTemplatePreview(rawText) {
  const nowJakarta = new Date();
  const dateLabel = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'full'
  }).format(nowJakarta);
  const timeLabel = `${new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(nowJakarta).replace('.', ':')} WIB`;
  const activeBotName = (getEl('cfgBotNameInput')?.value || '').trim() || 'Xu Core';

  return String(rawText || '')
    .replaceAll('{botName}', activeBotName)
    .replaceAll('{date}', dateLabel)
    .replaceAll('{time}', timeLabel);
}

// memperbarui kotak pratinjau langsung pesan broadcast saat diketik
export function updateBroadcastLivePreview() {
  const inputEl = getEl('broadcastGroupMessageInput');
  const previewEl = getEl('broadcastLivePreviewText');
  if (!inputEl || !previewEl) return;

  const rawValue = inputEl.value;
  if (!rawValue.trim()) {
    previewEl.textContent = 'Pratinjau hasil pesan akan tampil di sini secara otomatis saat Anda mengetik...';
    previewEl.classList.add('text-slate-500');
    previewEl.classList.remove('text-slate-200');
    return;
  }

  previewEl.textContent = formatBroadcastTemplatePreview(rawValue);
  previewEl.classList.remove('text-slate-500');
  previewEl.classList.add('text-slate-200');
}

// memasang listener pembaruan pratinjau broadcast
export function setupBroadcastTemplatePreviewListener() {
  const broadcastInput = getEl('broadcastGroupMessageInput');
  const botNameInput = getEl('cfgBotNameInput');
  if (broadcastInput) broadcastInput.addEventListener('input', updateBroadcastLivePreview);
  if (botNameInput) botNameInput.addEventListener('input', updateBroadcastLivePreview);
  updateBroadcastLivePreview();
}

// meminta ekspor database konfigurasi khusus akun yang pernah terhubung bot
export function exportBotConfigJson() {
  const db = appState.lastKnownDatabaseSnapshot || {};
  const isSetupDone = Boolean(db.hasEverConnected || appState.currentConnectionStatus === 'CONNECTED');
  if (!isSetupDone) {
    showCyberToast('Fitur Terkunci', 'Hubungkan bot WhatsApp minimal sekali sebelum membuat backup.', 'danger');
    return;
  }
  getSocketClient()?.emit('config:export');
}

// membaca file json backup akun user lalu menampilkan ringkasan pratinjau sebelum dipulihkan
export function handleImportBotConfigFile(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));
      previewUserBackupJsonObject(parsed, file);
    } catch {
      showCyberToast('File Tidak Valid', 'Pastikan file yang dipilih berformat JSON backup yang benar.', 'danger');
    }
    if (event.target) event.target.value = '';
  };
  reader.readAsText(file);
}

// memicu reset limit massal untuk seluruh user bot aktif
export function triggerResetAllUsersLimitNow() {
  const defaultLimit = parseInt(getEl('cfgDefaultLimitInput')?.value || '25', 10) || 25;
  getSocketClient()?.emit('manage:users:resetLimit', { defaultLimit });
}

// menyimpan pesan sistem kustom, prefix, tampilan menu, dan pengaturan limit harian
export function saveAdvancedBotSettings() {
  getSocketClient()?.emit('settings:update', {
    customMessages: {
      wait: String(getEl('cfgMsgWaitInput')?.value || '').trim(),
      limit: String(getEl('cfgMsgLimitInput')?.value || '').trim(),
      premium: String(getEl('cfgMsgPremiumInput')?.value || '').trim(),
      owner: String(getEl('cfgMsgOwnerInput')?.value || '').trim(),
      group: String(getEl('cfgMsgGroupInput')?.value || '').trim(),
      private: String(getEl('cfgMsgPrivateInput')?.value || '').trim()
    },
    prefixConfig: {
      prefixes: String(getEl('cfgPrefixesInput')?.value || '.!/#').trim(),
      cooldownSeconds: Number(getEl('cfgCooldownSecInput')?.value || 3),
      spamLimit: Number(getEl('cfgSpamLimitInput')?.value || 5),
      spamCooldownSeconds: Number(getEl('cfgSpamCooldownInput')?.value || 15)
    },
    menuConfig: {
      header: String(getEl('cfgMenuHeaderInput')?.value || '').trim(),
      footer: String(getEl('cfgMenuFooterInput')?.value || '').trim(),
      thumbnailUrl: String(getEl('cfgMenuThumbInput')?.value || '').trim()
    },
    limitConfig: {
      defaultLimit: parseInt(getEl('cfgDefaultLimitInput')?.value || '25', 10) || 25,
      resetHourWib: parseInt(getEl('cfgResetHourInput')?.value || '0', 10) || 0,
      autoResetEnabled: Boolean(getEl('cfgAutoResetLimitCheck')?.checked)
    }
  });
}

// mem-parsing format teks baris auto-reply menjadi array objek terstruktur
export function parseAutoReplyLinesToArray(rawText) {
  return String(rawText || '')
    .split('\n')
    .map((line) => {
      const idx = line.indexOf('=');
      if (idx === -1) return null;
      const leftPart = line.slice(0, idx).trim();
      const rightPart = line.slice(idx + 1).trim();

      let matchType = 'exact';
      let trigger = leftPart;
      const pipeIdx = leftPart.indexOf('|');
      if (pipeIdx !== -1) {
        const modeCandidate = leftPart.slice(0, pipeIdx).trim().toLowerCase();
        trigger = leftPart.slice(pipeIdx + 1).trim();
        matchType = ['exact', 'contains', 'starts'].includes(modeCandidate) ? modeCandidate : 'exact';
      }

      let response = rightPart;
      let mediaType = 'text';
      let mediaUrl = '';
      const mediaParts = rightPart.split('|');
      if (mediaParts.length >= 3) {
        const possibleType = mediaParts[mediaParts.length - 2].trim().toLowerCase();
        const possibleUrl = mediaParts[mediaParts.length - 1].trim();
        if (['image', 'sticker', 'document'].includes(possibleType) && /^https?:\/\//i.test(possibleUrl)) {
          mediaType = possibleType;
          mediaUrl = possibleUrl;
          response = mediaParts.slice(0, -2).join('|').trim();
        }
      }

      return { matchType, trigger, response, mediaType, mediaUrl };
    })
    .filter((item) => item && item.trigger && (item.response || item.mediaUrl));
}

// mengubah array aturan auto-reply menjadi teks baris editor mentah
export function serializeAutoReplyArrayToLines(rulesArray) {
  if (!Array.isArray(rulesArray)) return '';
  return rulesArray
    .map((rule) => {
      const base = `${rule.matchType || 'exact'}|${rule.trigger}=${rule.response || ''}`;
      if (rule.mediaType && rule.mediaType !== 'text' && rule.mediaUrl) {
        return `${base}|${rule.mediaType}|${rule.mediaUrl}`;
      }
      return base;
    })
    .join('\n');
}

// beralih antara mode visual builder dan mode teks auto-reply
export function toggleAutoReplyEditorMode() {
  appState.isAutoReplyRawMode = !appState.isAutoReplyRawMode;
  const visualPanel = getEl('arVisualBuilderPanel');
  const rawPanel = getEl('arRawTextareaPanel');
  const toggleBtn = getEl('arModeToggleBtn');

  if (appState.isAutoReplyRawMode) syncRawTextareaFromVisualRules();
  else syncVisualRulesFromRawTextarea();

  visualPanel?.classList.toggle('hidden', appState.isAutoReplyRawMode);
  rawPanel?.classList.toggle('hidden', !appState.isAutoReplyRawMode);
  if (toggleBtn) toggleBtn.textContent = appState.isAutoReplyRawMode ? 'Mode Visual' : 'Mode Teks';
}

// menampilkan atau menyembunyikan input url media pada builder auto-reply
export function toggleAutoReplyMediaField() {
  const mediaType = getEl('arMediaTypeSelect')?.value || 'text';
  getEl('arMediaUrlWrap')?.classList.toggle('hidden', mediaType === 'text');
}

// menyinkronkan isi textarea mentah dari daftar aturan visual
export function syncRawTextareaFromVisualRules() {
  const rawInput = getEl('cfgAutoReplyInput');
  if (rawInput) rawInput.value = serializeAutoReplyArrayToLines(appState.visualAutoReplyRules);
}

// menyinkronkan daftar aturan visual dari isi textarea mentah
export function syncVisualRulesFromRawTextarea() {
  const rawInput = getEl('cfgAutoReplyInput');
  if (!rawInput) return;
  appState.visualAutoReplyRules = parseAutoReplyLinesToArray(rawInput.value);
  renderVisualAutoReplyRules();
}

// mengosongkan formulir builder auto-reply setelah tambah atau batal edit
export function resetAutoReplyBuilderForm() {
  if (getEl('arEditIndexInput')) getEl('arEditIndexInput').value = '-1';
  if (getEl('arTriggerInput')) getEl('arTriggerInput').value = '';
  if (getEl('arMatchTypeSelect')) getEl('arMatchTypeSelect').value = 'exact';
  if (getEl('arMediaTypeSelect')) getEl('arMediaTypeSelect').value = 'text';
  if (getEl('arMediaUrlInput')) getEl('arMediaUrlInput').value = '';
  if (getEl('arResponseInput')) getEl('arResponseInput').value = '';
  getEl('arCancelEditBtn')?.classList.add('hidden');
  if (getEl('arSubmitRuleBtn')) getEl('arSubmitRuleBtn').textContent = '+ Tambah Rule';
  toggleAutoReplyMediaField();
}

// merender daftar aturan visual auto-reply dengan empty state modern
export function renderVisualAutoReplyRules() {
  const listEl = getEl('arVisualRulesList');
  const countBadge = getEl('arRulesCountBadge');
  if (countBadge) countBadge.textContent = `${appState.visualAutoReplyRules.length} rule`;
  if (!listEl) return;

  if (appState.visualAutoReplyRules.length === 0) {
    listEl.innerHTML = buildModernEmptyStateHtml({
      message: 'Belum ada aturan Auto-Reply tersimpan.',
      iconType: 'rule',
      showConnectBtn: false,
      compact: true
    });
    return;
  }

  listEl.innerHTML = appState.visualAutoReplyRules.map((rule, idx) => {
    const matchLabelMap = { exact: 'EXACT', contains: 'CONTAINS', starts: 'STARTS' };
    const mediaBadge = rule.mediaType && rule.mediaType !== 'text'
      ? `<span class="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono-code text-[9px] uppercase">${escapeHtmlString(rule.mediaType)}</span>`
      : '';

    return `
      <div class="rounded-lg bg-slate-900/90 border border-slate-800 px-3 py-2 flex items-start justify-between gap-2 text-xs">
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 font-mono-code text-[9px] accent-text font-bold">${matchLabelMap[rule.matchType] || 'EXACT'}</span>
            <span class="font-mono-code font-bold text-white truncate">${escapeHtmlString(rule.trigger)}</span>
            ${mediaBadge}
          </div>
          <p class="text-[11px] text-slate-400 truncate">${escapeHtmlString(rule.response || rule.mediaUrl || '-')}</p>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button type="button" onclick="editVisualAutoReplyRule(${idx})" class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-semibold text-slate-200 transition-colors">Edit</button>
          <button type="button" onclick="deleteVisualAutoReplyRule(${idx})" class="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-[10px] font-semibold text-rose-300 transition-colors">Hapus</button>
        </div>
      </div>
    `;
  }).join('');
}

// menambahkan atau memperbarui satu aturan pada builder visual auto-reply
export function upsertVisualAutoReplyRule() {
  const trigger = String(getEl('arTriggerInput')?.value || '').trim();
  const matchType = String(getEl('arMatchTypeSelect')?.value || 'exact').trim().toLowerCase();
  const mediaType = String(getEl('arMediaTypeSelect')?.value || 'text').trim().toLowerCase();
  const mediaUrl = String(getEl('arMediaUrlInput')?.value || '').trim();
  const response = String(getEl('arResponseInput')?.value || '').trim();
  const editIndex = parseInt(getEl('arEditIndexInput')?.value || '-1', 10);

  if (!trigger) {
    showCyberToast('Trigger Kosong', 'Isi kata pemicu (trigger) terlebih dahulu.', 'danger');
    return;
  }
  if (mediaType === 'text' && !response) {
    showCyberToast('Balasan Kosong', 'Isi teks balasan terlebih dahulu.', 'danger');
    return;
  }
  if (mediaType !== 'text' && !/^https?:\/\//i.test(mediaUrl)) {
    showCyberToast('URL Media Invalid', 'Masukkan URL media valid (http:// atau https://).', 'danger');
    return;
  }

  const nextRule = {
    trigger: trigger.slice(0, 80),
    matchType: ['exact', 'contains', 'starts'].includes(matchType) ? matchType : 'exact',
    mediaType: ['text', 'image', 'sticker', 'document'].includes(mediaType) ? mediaType : 'text',
    mediaUrl: mediaType !== 'text' ? mediaUrl.slice(0, 400) : '',
    response: response.slice(0, 500)
  };

  if (editIndex >= 0 && editIndex < appState.visualAutoReplyRules.length) {
    appState.visualAutoReplyRules[editIndex] = nextRule;
    showCyberToast('Rule Diperbarui', `Aturan "${nextRule.trigger}" diperbarui. Klik Simpan untuk menerapkan.`, 'info');
  } else {
    if (appState.visualAutoReplyRules.length >= 30) {
      showCyberToast('Batas Tercapai', 'Maksimal 30 aturan Auto-Reply per bot.', 'danger');
      return;
    }
    appState.visualAutoReplyRules.push(nextRule);
    showCyberToast('Rule Ditambahkan', `Aturan "${nextRule.trigger}" ditambahkan. Klik Simpan untuk menerapkan.`, 'success');
  }

  syncRawTextareaFromVisualRules();
  renderVisualAutoReplyRules();
  resetAutoReplyBuilderForm();
}

// memuat aturan auto-reply terpilih ke form builder untuk disunting
export function editVisualAutoReplyRule(index) {
  const rule = appState.visualAutoReplyRules[index];
  if (!rule) return;

  if (getEl('arEditIndexInput')) getEl('arEditIndexInput').value = String(index);
  if (getEl('arTriggerInput')) getEl('arTriggerInput').value = rule.trigger || '';
  if (getEl('arMatchTypeSelect')) getEl('arMatchTypeSelect').value = rule.matchType || 'exact';
  if (getEl('arMediaTypeSelect')) getEl('arMediaTypeSelect').value = rule.mediaType || 'text';
  if (getEl('arMediaUrlInput')) getEl('arMediaUrlInput').value = rule.mediaUrl || '';
  if (getEl('arResponseInput')) getEl('arResponseInput').value = rule.response || '';

  toggleAutoReplyMediaField();
  getEl('arCancelEditBtn')?.classList.remove('hidden');
  if (getEl('arSubmitRuleBtn')) getEl('arSubmitRuleBtn').textContent = 'Simpan Perubahan Rule';
  getEl('arTriggerInput')?.focus();
}

// menghapus satu aturan dari daftar visual auto-reply
export function deleteVisualAutoReplyRule(index) {
  if (index < 0 || index >= appState.visualAutoReplyRules.length) return;
  const removed = appState.visualAutoReplyRules.splice(index, 1)[0];
  syncRawTextareaFromVisualRules();
  renderVisualAutoReplyRules();
  resetAutoReplyBuilderForm();
  showCyberToast('Rule Dihapus', `Aturan "${removed?.trigger || '-'}" dihapus dari daftar.`, 'info');
}

// menerapkan preset 1-klik untuk system prompt ai persona
export function applyAiPersonaPreset(presetKey) {
  const presets = {
    cs: 'Kamu adalah Customer Service ramah dari toko kami. Jawab pertanyaan pelanggan dengan singkat, sopan, informatif, dan selalu akhiri dengan menawarkan bantuan terkait produk, harga, atau cara pemesanan. Jam operasional: 08:00 - 22:00 WIB.',
    community: 'Kamu adalah asisten admin komunitas yang santai, suportif, dan ramah. Bantu anggota menjawab pertanyaan umum seputar aturan grup, jadwal kegiatan, serta ingatkan anggota agar tetap menjaga etika diskusi.',
    assistant: 'Kamu adalah asisten pribadi cerdas yang ringkas dan profesional. Bantu menjawab pertanyaan, merangkum informasi, dan memberikan saran praktis dalam bahasa Indonesia yang natural.'
  };
  const chosenPrompt = presets[presetKey];
  if (!chosenPrompt) return;

  if (getEl('cfgAiSystemPromptInput')) getEl('cfgAiSystemPromptInput').value = chosenPrompt;
  if (getEl('cfgAiEnabledCheck')) getEl('cfgAiEnabledCheck').checked = true;
  showCyberToast('Preset AI Diterapkan', 'Template System Prompt siap disimpan. Sesuaikan nama toko jika perlu.', 'info');
}

// menerapkan preset 1-klik untuk pesan welcome grup
export function applyGroupWelcomePreset(presetKey) {
  const presets = {
    community: 'Halo @user! Selamat datang di grup @group. Silakan perkenalkan diri dan patuhi aturan grup ya!',
    store: 'Selamat datang @user di @group! Ketik .menu atau .pricelist untuk melihat daftar layanan & promo terbaru kami.',
    formal: 'Selamat datang @user di grup resmi @group. Mohon membaca deskripsi grup dan menjaga etika berkomunikasi.'
  };
  const chosenText = presets[presetKey];
  if (!chosenText) return;

  if (getEl('groupCfgWelcomeText')) getEl('groupCfgWelcomeText').value = chosenText;
  if (getEl('groupCfgWelcomeCheck')) getEl('groupCfgWelcomeCheck').checked = true;
  showCyberToast('Preset Welcome', 'Template pesan selamat datang diterapkan.', 'info');
}

// merender riwayat pengiriman webhook dengan empty state modern
export function renderWebhookDeliveryLogs(logsInput) {
  if (Array.isArray(logsInput)) appState.webhookDeliveryLogsCache = logsInput;

  const listEl = getEl('webhookDeliveryLogsList');
  const countBadge = getEl('webhookLogsCountBadge');
  if (countBadge) countBadge.textContent = `${appState.webhookDeliveryLogsCache.length} log`;
  if (!listEl) return;

  if (appState.webhookDeliveryLogsCache.length === 0) {
    const isBotOffline = appState.currentConnectionStatus !== 'CONNECTED';
    listEl.innerHTML = buildModernEmptyStateHtml({
      message: isBotOffline
        ? 'Hubungkan bot WhatsApp Anda untuk mulai mencatat riwayat webhook.'
        : 'Belum ada riwayat pengiriman webhook.',
      iconType: 'webhook',
      showConnectBtn: isBotOffline,
      compact: true
    });
    return;
  }

  listEl.innerHTML = appState.webhookDeliveryLogsCache.map((entry) => {
    const isOk = Boolean(entry.isSuccess);
    const statusLabel = entry.statusCode ? `${entry.statusCode} ${isOk ? 'OK' : 'ERR'}` : 'FAIL';
    const statusCls = isOk
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
      : 'bg-rose-500/15 text-rose-300 border-rose-500/35';

    return `
      <div class="rounded-xl bg-slate-950/85 border border-slate-800/90 px-3 py-2.5 space-y-1 text-[11px] font-mono-code">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0 ${statusCls}">${escapeHtmlString(statusLabel)}</span>
            <span class="text-slate-200 font-semibold truncate">${escapeHtmlString(entry.event || 'message.received')}</span>
          </div>
          <span class="text-[10px] text-slate-400 shrink-0">${Number(entry.durationMs || 0)}ms</span>
        </div>
        <div class="flex items-center justify-between gap-2 text-[10px] text-slate-500">
          <span class="truncate">${escapeHtmlString(entry.url || '-')}</span>
          <span class="shrink-0">${escapeHtmlString(formatWibDateTime(entry.timestamp))}</span>
        </div>
        ${entry.errorMessage ? `<p class="text-[10px] text-rose-400 truncate">${escapeHtmlString(entry.errorMessage)}</p>` : ''}
      </div>
    `;
  }).join('');
}

// membersihkan riwayat kiriman webhook
export function clearWebhookDeliveryLogsUI() {
  if (appState.webhookDeliveryLogsCache.length === 0) {
    showCyberToast('Log Kosong', 'Tidak ada riwayat webhook yang perlu dibersihkan.', 'info');
    return;
  }
  getSocketClient()?.emit('webhook:logs:clear');
}

// menyandikan nilai sel csv secara aman
function escapeCsvCell(rawValue) {
  const str = String(rawValue ?? '');
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

// mengekspor daftar user terisolasi sesuai status relasional bot aktif ke csv
export function exportManagedUsersToCsv() {
  const rowsSource = getFilteredManagedUsers();
  const targetList = rowsSource.length > 0 ? rowsSource : appState.managedUsersCache;

  if (!Array.isArray(targetList) || targetList.length === 0) {
    showCyberToast('Data Kosong', 'Belum ada data user untuk diekspor ke CSV.', 'danger');
    return;
  }

  const header = ['JID', 'Nomor', 'Nama', 'Limit', 'Premium_Reseller', 'Status_Banned', 'Tipe_ID'];
  const csvLines = [header.join(',')];

  for (const user of targetList) {
    const botStatus = resolveUserStatusForActiveBot(user);
    const isLid = isManagedUserLid(user);
    csvLines.push([
      escapeCsvCell(user.jid || ''),
      escapeCsvCell(user.number || ''),
      escapeCsvCell(user.name || ''),
      escapeCsvCell(botStatus.limit),
      escapeCsvCell(botStatus.premium ? 'Premium' : 'Reguler'),
      escapeCsvCell(botStatus.banned ? 'Banned' : 'Aktif'),
      escapeCsvCell(isLid ? 'LID' : 'JID')
    ].join(','));
  }

  const csvContent = `\uFEFF${csvLines.join('\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().slice(0, 10);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `xu-core-users-${stamp}.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);

  showCyberToast('Export CSV Berhasil', `${targetList.length} data user berhasil diunduh.`, 'success');
}

// memvalidasi dan memuat pratinjau foto profil whatsapp bot hanya saat bot online
export function handleBrandingAvatarSelect(event) {
  if (appState.currentConnectionStatus !== 'CONNECTED') {
    showCyberToast('Bot Offline', 'Hubungkan bot WhatsApp terlebih dahulu untuk memilih foto profil.', 'danger');
    clearBrandingAvatarFile();
    return;
  }

  const file = event?.target?.files?.[0];
  const infoEl = getEl('brandingAvatarFileInfo');
  const previewImg = getEl('brandingAvatarPreviewImg');
  const clearBtn = getEl('brandingClearAvatarBtn');

  if (!file) {
    clearBrandingAvatarFile();
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    showCyberToast('Gambar Terlalu Besar', 'Maksimal ukuran foto profil WhatsApp adalah 5 MB.', 'danger');
    clearBrandingAvatarFile();
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    appState.brandingAvatarBase64Payload = String(reader.result || '');
    if (previewImg && appState.brandingAvatarBase64Payload) previewImg.src = appState.brandingAvatarBase64Payload;
    if (infoEl) infoEl.textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
    clearBtn?.classList.remove('hidden');
  };
  reader.readAsDataURL(file);
}

// membatalkan pilihan file foto profil whatsapp bot
export function clearBrandingAvatarFile() {
  appState.brandingAvatarBase64Payload = '';
  const fileInput = getEl('brandingAvatarFileInput');
  const infoEl = getEl('brandingAvatarFileInfo');
  const clearBtn = getEl('brandingClearAvatarBtn');
  const botAvatar = getEl('botProfileAvatar');
  const previewImg = getEl('brandingAvatarPreviewImg');

  if (fileInput) fileInput.value = '';
  if (infoEl) infoEl.textContent = 'JPG/PNG/WebP maks 5 MB';
  clearBtn?.classList.add('hidden');
  if (previewImg && botAvatar?.src) previewImg.src = botAvatar.src;
}

// mengirim foto profil baru ke akun whatsapp bot hanya saat status bot online
export function submitBotWhatsappBranding() {
  if (appState.currentConnectionStatus !== 'CONNECTED') {
    showCyberToast('Bot Offline', 'Hubungkan bot WhatsApp terlebih dahulu sebelum menerapkan foto profil.', 'danger');
    return;
  }

  if (!appState.brandingAvatarBase64Payload) {
    showCyberToast('Foto Belum Dipilih', 'Pilih gambar foto profil terlebih dahulu.', 'danger');
    return;
  }

  const btn = getEl('brandingSubmitBtn');
  if (btn) btn.disabled = true;
  getSocketClient()?.emit('bot:branding:update', { avatarBase64: appState.brandingAvatarBase64Payload });
  showCyberToast('Memperbarui Foto', 'Mengirim foto profil baru ke akun WhatsApp bot...', 'info');
}

// menormalisasi objek konfigurasi grup format sparse maupun lengkap menjadi state ui
function normalizeGroupConfigForUi(rawCfg = {}) {
  const src = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
  return {
    antiLink: Boolean(src.antiLink ?? src.al),
    antiToxic: Boolean(src.antiToxic ?? src.at),
    antidelete: Boolean(src.antidelete ?? src.ad),
    antihacked: Boolean(src.antihacked ?? src.ah),
    antibot: Boolean(src.antibot ?? src.ab),
    antiluar: Boolean(src.antiluar ?? src.ao),
    detect: Boolean(src.detect ?? src.dt),
    verification: Boolean(src.verification ?? src.vf),
    autosholat: Boolean(src.autosholat ?? src.as),
    autokicksider: Boolean(src.autokicksider ?? src.ak),
    mute: Boolean(src.mute ?? src.mt),
    city: String(src.city ?? src.ct ?? 'semarang').trim() || 'semarang',
    welcomeEnabled: Boolean(src.welcomeEnabled ?? src.w),
    welcomeMessage: String(src.welcomeMessage ?? src.wt ?? 'Selamat datang @user di grup @group!'),
    goodbyeEnabled: Boolean(src.goodbyeEnabled ?? src.g),
    goodbyeMessage: String(src.goodbyeMessage ?? src.gt ?? 'Sampai jumpa @user dari @group.')
  };
}

// menormalisasi seluruh peta groupConfigs ke kunci penuh agar badge kartu grup selalu konsisten
function normalizeGroupConfigsMapForUi(rawMap = {}) {
  const normalized = {};
  if (!rawMap || typeof rawMap !== 'object') return normalized;
  for (const [jidKey, cfgVal] of Object.entries(rawMap)) {
    if (!String(jidKey || '').endsWith('@g.us') || !cfgVal || typeof cfgVal !== 'object') continue;
    normalized[jidKey] = normalizeGroupConfigForUi(cfgVal);
  }
  return normalized;
}

// mengisi seluruh checkbox dan input teks pada modal xu bot group control secara otomatis
function bindGroupVisualConfigModalFields(rawCfg = {}) {
  const cfg = normalizeGroupConfigForUi(rawCfg);

  if (getEl('groupCfgAntiLinkCheck')) getEl('groupCfgAntiLinkCheck').checked = cfg.antiLink;
  if (getEl('groupCfgAntiToxicCheck')) getEl('groupCfgAntiToxicCheck').checked = cfg.antiToxic;
  if (getEl('groupCfgAntiDeleteCheck')) getEl('groupCfgAntiDeleteCheck').checked = cfg.antidelete;
  if (getEl('groupCfgAntiHackedCheck')) getEl('groupCfgAntiHackedCheck').checked = cfg.antihacked;
  if (getEl('groupCfgAntiBotCheck')) getEl('groupCfgAntiBotCheck').checked = cfg.antibot;
  if (getEl('groupCfgAntiLuarCheck')) getEl('groupCfgAntiLuarCheck').checked = cfg.antiluar;
  if (getEl('groupCfgDetectCheck')) getEl('groupCfgDetectCheck').checked = cfg.detect;
  if (getEl('groupCfgVerificationCheck')) getEl('groupCfgVerificationCheck').checked = cfg.verification;
  if (getEl('groupCfgAutoSholatCheck')) getEl('groupCfgAutoSholatCheck').checked = cfg.autosholat;
  if (getEl('groupCfgAutoKickSiderCheck')) getEl('groupCfgAutoKickSiderCheck').checked = cfg.autokicksider;
  if (getEl('groupCfgMuteCheck')) getEl('groupCfgMuteCheck').checked = cfg.mute;
  if (getEl('groupCfgCityInput')) getEl('groupCfgCityInput').value = cfg.city;

  if (getEl('groupCfgWelcomeCheck')) getEl('groupCfgWelcomeCheck').checked = cfg.welcomeEnabled;
  if (getEl('groupCfgWelcomeText')) getEl('groupCfgWelcomeText').value = cfg.welcomeMessage;
  if (getEl('groupCfgGoodbyeCheck')) getEl('groupCfgGoodbyeCheck').checked = cfg.goodbyeEnabled;
  if (getEl('groupCfgGoodbyeText')) getEl('groupCfgGoodbyeText').value = cfg.goodbyeMessage;
}

// membuka modal xu bot group control lalu menarik state terbaru langsung dari database bot
export async function openGroupVisualConfigModal(jid, subject) {
  const cleanJid = String(jid || '').trim();
  if (!cleanJid) return;

  if (getEl('groupCfgTargetJid')) getEl('groupCfgTargetJid').value = cleanJid;
  if (getEl('groupCfgModalSubtitle')) getEl('groupCfgModalSubtitle').textContent = `${subject} (${cleanJid})`;

  const saveBtn = getEl('groupCfgSaveSubmitBtn');
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Simpan Kontrol Grup';
  }

  const syncBadge = getEl('groupCfgSyncBadge');
  if (syncBadge) {
    syncBadge.textContent = 'Sync...';
    syncBadge.classList.remove('hidden');
  }

  bindGroupVisualConfigModalFields(appState.currentGroupConfigsMap[cleanJid] || {});
  toggleModalVisibility('groupVisualConfigModal', true);

  try {
    const response = await fetch(`/api/manage/group-config?jid=${encodeURIComponent(cleanJid)}`, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store'
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok && result.isSuccess && result.config) {
      const normalized = normalizeGroupConfigForUi(result.config);
      appState.currentGroupConfigsMap[cleanJid] = normalized;
      if (getEl('groupCfgTargetJid')?.value === cleanJid) {
        bindGroupVisualConfigModalFields(normalized);
      }
      renderManagedGroupsTable();
      if (syncBadge) syncBadge.textContent = 'Synced';
      return;
    }
  } catch {
    // fallback ke socket bila fetch sementara gagal
  }

  getSocketClient()?.emit('manage:group:config:get', { jid: cleanJid });
}

// mengirim seluruh perubahan pengaturan per-grup ke server secara langsung dengan umpan balik instan
export async function saveGroupVisualConfig() {
  const jid = String(getEl('groupCfgTargetJid')?.value || '').trim();
  if (!jid) {
    showCyberToast('Grup Tidak Valid', 'ID grup target tidak ditemukan.', 'danger');
    return;
  }

  const payload = {
    jid,
    antiLink: Boolean(getEl('groupCfgAntiLinkCheck')?.checked),
    antiToxic: Boolean(getEl('groupCfgAntiToxicCheck')?.checked),
    antidelete: Boolean(getEl('groupCfgAntiDeleteCheck')?.checked),
    antihacked: Boolean(getEl('groupCfgAntiHackedCheck')?.checked),
    antibot: Boolean(getEl('groupCfgAntiBotCheck')?.checked),
    antiluar: Boolean(getEl('groupCfgAntiLuarCheck')?.checked),
    detect: Boolean(getEl('groupCfgDetectCheck')?.checked),
    verification: Boolean(getEl('groupCfgVerificationCheck')?.checked),
    autosholat: Boolean(getEl('groupCfgAutoSholatCheck')?.checked),
    autokicksider: Boolean(getEl('groupCfgAutoKickSiderCheck')?.checked),
    mute: Boolean(getEl('groupCfgMuteCheck')?.checked),
    city: String(getEl('groupCfgCityInput')?.value || 'semarang').trim() || 'semarang',
    welcomeEnabled: Boolean(getEl('groupCfgWelcomeCheck')?.checked),
    welcomeMessage: String(getEl('groupCfgWelcomeText')?.value || '').trim(),
    goodbyeEnabled: Boolean(getEl('groupCfgGoodbyeCheck')?.checked),
    goodbyeMessage: String(getEl('groupCfgGoodbyeText')?.value || '').trim()
  };

  const saveBtn = getEl('groupCfgSaveSubmitBtn');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Menyimpan...';
  }

  try {
    const response = await fetch('/api/manage/group-config', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.isSuccess) {
      throw new Error(result.errorMessage || `Gagal menyimpan kontrol grup (HTTP ${response.status}).`);
    }

    const savedCfg = normalizeGroupConfigForUi(result.config || payload);
    appState.currentGroupConfigsMap[jid] = savedCfg;
    renderManagedGroupsTable();
    toggleModalVisibility('groupVisualConfigModal', false);
    showCyberToast('Kontrol Grup Disimpan', 'Seluruh proteksi, jadwal adzan, dan pesan grup langsung aktif.', 'success');
  } catch (err) {
    showCyberToast('Gagal Menyimpan', err?.message || 'Tidak dapat menyimpan kontrol grup.', 'danger');
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Simpan Kontrol Grup';
    }
  }
}

// menyelaraskan status ketersediaan kontrol api key dan webhook dengan status koneksi bot
export function syncGatewayAndWebhookAvailability() {
  const isConnected = appState.currentConnectionStatus === 'CONNECTED';
  const inputEl = getEl('gwApiKeyInput');
  const badgeEl = getEl('gwApiKeyStatusBadge');
  const genBtn = getEl('gwGenerateKeyBtn');
  const revokeBtn = getEl('gwRevokeKeyBtn');
  const copyBtn = getEl('gwCopyKeyBtn');
  const webhookUrlEl = getEl('gwWebhookUrlInput');
  const webhookSecretEl = getEl('gwWebhookSecretInput');
  const saveWebhookBtn = getEl('gwSaveWebhookBtn');
  const testWebhookBtn = getEl('gwTestWebhookBtn');
  const sendGatewayBtn = getEl('gwSendSubmitBtn');

  if (genBtn) genBtn.disabled = !isConnected;
  if (revokeBtn) revokeBtn.disabled = !isConnected || !appState.currentGatewayApiKey;
  if (copyBtn) {
    copyBtn.disabled = !isConnected || !appState.currentGatewayApiKey;
    copyBtn.classList.toggle('opacity-40', !isConnected || !appState.currentGatewayApiKey);
    copyBtn.classList.toggle('cursor-not-allowed', !isConnected || !appState.currentGatewayApiKey);
  }
  if (webhookUrlEl) {
    webhookUrlEl.disabled = !isConnected;
    webhookUrlEl.classList.toggle('opacity-60', !isConnected);
  }
  if (webhookSecretEl) {
    webhookSecretEl.disabled = !isConnected;
    webhookSecretEl.classList.toggle('opacity-60', !isConnected);
  }
  if (saveWebhookBtn) saveWebhookBtn.disabled = !isConnected;
  if (testWebhookBtn) testWebhookBtn.disabled = !isConnected;
  if (sendGatewayBtn) sendGatewayBtn.disabled = !isConnected;

  if (inputEl) {
    const nativePasswordMaskSeed = '0'.repeat(52);
    if (!isConnected || !appState.currentGatewayApiKey) {
      inputEl.type = appState.isGatewayKeyVisible ? 'text' : 'password';
      inputEl.value = appState.isGatewayKeyVisible ? 'No active session token' : nativePasswordMaskSeed;
      inputEl.placeholder = 'Connect bot to activate token';
    } else {
      inputEl.type = appState.isGatewayKeyVisible ? 'text' : 'password';
      inputEl.value = appState.currentGatewayApiKey;
      inputEl.placeholder = 'Click Generate Key to create a key';
    }
  }

  if (badgeEl) {
    if (!isConnected) {
      badgeEl.textContent = 'BOT OFFLINE';
      badgeEl.className = 'px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 font-mono-code text-[10px] text-rose-300 font-bold shrink-0';
    } else if (appState.currentGatewayApiKey) {
      badgeEl.textContent = 'AKTIF';
      badgeEl.className = 'px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 font-mono-code text-[10px] text-emerald-300 font-bold shrink-0';
    } else {
      badgeEl.textContent = 'BELUM ADA';
      badgeEl.className = 'px-2 py-0.5 rounded-full bg-slate-950 border border-slate-800 font-mono-code text-[10px] text-slate-400 shrink-0';
    }
  }
}

// merender data api key beserta statistik penggunaan
export function renderGatewayKeyUI(apiKey, apiKeyStats) {
  appState.currentGatewayApiKey = String(apiKey || '');
  const callsEl = getEl('gwApiKeyCallsCount');
  const lastUsedEl = getEl('gwApiKeyLastUsedLabel');

  if (callsEl) callsEl.textContent = Number(apiKeyStats?.totalCalls || 0).toLocaleString('id-ID');
  if (lastUsedEl) lastUsedEl.textContent = apiKeyStats?.lastUsedAt ? formatWibDateTime(apiKeyStats.lastUsedAt) : '-';

  syncGatewayAndWebhookAvailability();
  updateGatewayPayloadPreview();
}

// mengubah visibilitas api key pada input gateway
export function toggleGatewayKeyVisibility() {
  appState.isGatewayKeyVisible = !appState.isGatewayKeyVisible;
  const btn = getEl('gwToggleKeyVisibilityBtn');
  const iconEl = getEl('gwToggleKeyIcon');

  syncGatewayAndWebhookAvailability();

  if (btn) {
    const label = appState.isGatewayKeyVisible ? 'Sembunyikan API Key' : 'Tampilkan API Key';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
  if (iconEl) {
    iconEl.innerHTML = appState.isGatewayKeyVisible
      ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />'
      : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />';
  }
}

// menyalin api key ke clipboard saat bot dalam status terhubung
export async function copyGatewayApiKey() {
  if (appState.currentConnectionStatus !== 'CONNECTED') {
    showCyberToast('Bot Offline', 'No active session token. Hubungkan bot terlebih dahulu.', 'danger');
    return;
  }
  const isCopied = await copyTextToClipboard(
    appState.currentGatewayApiKey,
    'API Key Disalin',
    'Belum ada API Key aktif. Klik Generate Key terlebih dahulu.'
  );
  if (isCopied) {
    flashCopyButtonCheckmark(
      'gwCopyKeyBtn',
      'gwCopyKeyIcon',
      'Salin API Key',
      (timer) => { appState.gwCopyIconResetTimer = timer; },
      appState.gwCopyIconResetTimer
    );
  }
}

// menerbitkan api key baru hanya saat bot online
export function generateGatewayApiKey() {
  if (appState.currentConnectionStatus !== 'CONNECTED') {
    showCyberToast('Bot Offline', 'Hubungkan bot WhatsApp terlebih dahulu sebelum membuat API Key.', 'danger');
    return;
  }
  getSocketClient()?.emit('gateway:key:generate');
}

// mencabut api key aktif hanya saat bot online
export function revokeGatewayApiKey() {
  if (appState.currentConnectionStatus !== 'CONNECTED') {
    showCyberToast('Bot Offline', 'Hubungkan bot WhatsApp terlebih dahulu sebelum mencabut API Key.', 'danger');
    return;
  }
  getSocketClient()?.emit('gateway:key:revoke');
}

// menyimpan pengaturan webhook forwarder hanya saat bot online
export function saveGatewayWebhookSettings() {
  if (appState.currentConnectionStatus !== 'CONNECTED') {
    showCyberToast('Bot Offline', 'Hubungkan bot WhatsApp terlebih dahulu untuk menyimpan Webhook.', 'danger');
    return;
  }
  const webhookUrl = String(getEl('gwWebhookUrlInput')?.value || '').trim();
  const webhookSecret = String(getEl('gwWebhookSecretInput')?.value || '').trim();
  getSocketClient()?.emit('settings:update', { webhookUrl, webhookSecret });
}

// menguji url webhook forwarder hanya saat bot online
export function testGatewayWebhookUrl() {
  if (appState.currentConnectionStatus !== 'CONNECTED') {
    showCyberToast('Bot Offline', 'Hubungkan bot WhatsApp terlebih dahulu untuk menguji Webhook.', 'danger');
    return;
  }
  const webhookUrl = String(getEl('gwWebhookUrlInput')?.value || '').trim();
  const webhookSecret = String(getEl('gwWebhookSecretInput')?.value || '').trim();
  if (!webhookUrl) {
    showCyberToast('URL Kosong', 'Masukkan URL Webhook terlebih dahulu.', 'danger');
    return;
  }
  getSocketClient()?.emit('gateway:webhook:test', { webhookUrl, webhookSecret });
  showCyberToast('Menguji Webhook', 'Mengirim payload uji ke server tujuan...', 'info');
}

// menyesuaikan kolom formulir gateway sesuai tipe payload media terpilih
export function switchGatewayMediaFields() {
  if (!getEl('gwMediaTypeSelect')) return;
  const type = getEl('gwMediaTypeSelect').value || 'text';
  const isMedia = ['image', 'video', 'audio', 'sticker', 'document'].includes(type);
  const isLoc = type === 'location';
  const isContact = type === 'contact';
  const showTextGroup = ['text', 'image', 'video', 'document'].includes(type);

  getEl('gwTextGroup')?.classList.toggle('hidden', !showTextGroup);
  getEl('gwMediaSourceGroup')?.classList.toggle('hidden', !isMedia);
  getEl('gwLocationGroup')?.classList.toggle('hidden', !isLoc);

  const contactWrap = getEl('gwContactGroup');
  if (contactWrap) {
    contactWrap.classList.toggle('hidden', !isContact);
    contactWrap.classList.toggle('grid', isContact);
  }

  const pttWrap = getEl('gwAudioPttWrap');
  if (pttWrap) {
    pttWrap.classList.toggle('hidden', type !== 'audio');
    pttWrap.classList.toggle('flex', type === 'audio');
  }

  const docWrap = getEl('gwDocumentMetaWrap');
  if (docWrap) {
    docWrap.classList.toggle('hidden', type !== 'document');
    docWrap.classList.toggle('grid', type === 'document');
  }

  if (getEl('gwMessageLabel')) {
    getEl('gwMessageLabel').textContent = type === 'text' ? 'Isi Pesan Teks' : 'Caption Media (Opsional)';
  }

  const urlInput = getEl('gwMediaUrlInput');
  if (urlInput) {
    const placeholderMap = {
      image: 'https://domain.com/foto.jpg',
      video: 'https://domain.com/video.mp4',
      audio: 'https://domain.com/audio.mp3',
      sticker: 'https://domain.com/stiker.webp',
      document: 'https://domain.com/dokumen.pdf'
    };
    urlInput.placeholder = placeholderMap[type] || 'https://domain.com/file';
  }

  const fileInput = getEl('gwMediaFileInput');
  if (fileInput) {
    const acceptMap = {
      image: 'image/*',
      video: 'video/*',
      audio: 'audio/*',
      sticker: 'image/webp,image/png,image/jpeg',
      document: '*/*'
    };
    fileInput.accept = acceptMap[type] || '*/*';
  }

  updateGatewayPayloadPreview();
}

// membersihkan file lokal terpilih pada gateway tester
export function clearGatewayLocalFile() {
  appState.gatewayLocalFilePayload = null;
  if (getEl('gwMediaFileInput')) getEl('gwMediaFileInput').value = '';
  if (getEl('gwMediaFileInfo')) {
    getEl('gwMediaFileInfo').textContent = 'belum ada file';
    getEl('gwMediaFileInfo').className = 'flex-1 min-w-0 text-[11px] font-mono-code text-slate-400 truncate px-1';
  }
  getEl('gwClearMediaFileBtn')?.classList.add('hidden');
  updateGatewayPayloadPreview();
}

// membaca file lokal gateway ke base64 maksimal 12 mb
export function handleGatewayLocalFileSelect(event) {
  const file = event?.target?.files?.[0];
  if (!file) {
    clearGatewayLocalFile();
    return;
  }
  if (file.size > 12 * 1024 * 1024) {
    showCyberToast('File Terlalu Besar', 'Maksimal ukuran unggah lokal 12 MB. Gunakan URL untuk file besar.', 'danger');
    clearGatewayLocalFile();
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    appState.gatewayLocalFilePayload = {
      fileName: file.name,
      mimetype: file.type || 'application/octet-stream',
      size: file.size,
      base64: String(reader.result || '')
    };
    if (getEl('gwMediaFileInfo')) {
      getEl('gwMediaFileInfo').textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
      getEl('gwMediaFileInfo').className = 'flex-1 min-w-0 text-[11px] font-mono-code text-slate-200 truncate px-1';
    }
    getEl('gwClearMediaFileBtn')?.classList.remove('hidden');
    if (getEl('gwDocFileNameInput') && !getEl('gwDocFileNameInput').value) getEl('gwDocFileNameInput').value = file.name;
    if (getEl('gwDocMimeInput') && !getEl('gwDocMimeInput').value) getEl('gwDocMimeInput').value = file.type || 'application/octet-stream';
    updateGatewayPayloadPreview();
  };
  reader.readAsDataURL(file);
}

// menyusun objek payload pengiriman gateway
function buildGatewayPayloadObject(forPreview = false) {
  const targetJid = String(getEl('gwTargetJidInput')?.value || '').trim();
  const mediaType = String(getEl('gwMediaTypeSelect')?.value || 'text').trim().toLowerCase();
  const rawMessage = String(getEl('gwMessageTextarea')?.value || '').trim();
  const mentionAll = Boolean(getEl('gwMentionAllCheck')?.checked);

  const payload = { targetJid: targetJid || '6281234567890', mediaType, mentionAll };

  if (mediaType === 'text') {
    payload.message = rawMessage || 'Halo dari Xu Core API Gateway';
  } else if (['image', 'video', 'audio', 'sticker', 'document'].includes(mediaType)) {
    const mediaUrl = String(getEl('gwMediaUrlInput')?.value || '').trim();
    if (mediaUrl) payload.mediaUrl = mediaUrl;
    if (appState.gatewayLocalFilePayload?.base64) {
      payload.mediaBase64 = forPreview
        ? `[BASE64:${appState.gatewayLocalFilePayload.fileName} (${(appState.gatewayLocalFilePayload.size / 1024).toFixed(1)} KB)]`
        : appState.gatewayLocalFilePayload.base64;
    }
    if (['image', 'video', 'document'].includes(mediaType) && rawMessage) payload.caption = rawMessage;
    if (mediaType === 'audio') payload.ptt = Boolean(getEl('gwAudioPttCheck')?.checked);
    if (mediaType === 'document') {
      payload.fileName = String(getEl('gwDocFileNameInput')?.value || appState.gatewayLocalFilePayload?.fileName || 'document.pdf').trim();
      payload.mimetype = String(getEl('gwDocMimeInput')?.value || appState.gatewayLocalFilePayload?.mimetype || 'application/pdf').trim();
    }
  } else if (mediaType === 'location') {
    payload.location = {
      degreesLatitude: Number(getEl('gwLocLatInput')?.value || -6.9932),
      degreesLongitude: Number(getEl('gwLocLngInput')?.value || 110.4203),
      name: String(getEl('gwLocNameInput')?.value || '').trim(),
      address: String(getEl('gwLocAddressInput')?.value || '').trim()
    };
  } else if (mediaType === 'contact') {
    payload.contact = {
      fullName: String(getEl('gwContactNameInput')?.value || 'Admin Xu Core').trim(),
      phoneNumber: String(getEl('gwContactPhoneInput')?.value || '').replace(/\D/g, '')
    };
  }

  return payload;
}

// membersihkan payload untuk contoh cuplikan kode json, javascript, dan curl
function getSanitizedGatewaySnippetPayload() {
  const rawPayload = buildGatewayPayloadObject(true);
  const cleanPayload = {};
  for (const [key, value] of Object.entries(rawPayload)) {
    if (value === undefined) continue;
    cleanPayload[key] = key === 'mediaBase64' ? 'data:application/octet-stream;base64,ISI_BASE64_FILE_ANDA' : value;
  }
  return cleanPayload;
}

// memformat pratinjau cuplikan kode gateway sesuai format pilihan
function buildGatewayFormattedSnippet(formatType = 'json') {
  const endpointUrl = `${window.location.origin}/api/v1/gateway/send`;
  const apiKeyValue = (appState.currentConnectionStatus === 'CONNECTED' && appState.currentGatewayApiKey)
    ? appState.currentGatewayApiKey
    : 'No active session token';
  const cleanPayload = getSanitizedGatewaySnippetPayload();

  if (formatType === 'javascript') {
    const indentedPayload = JSON.stringify(cleanPayload, null, 2)
      .split('\n')
      .map((line, idx) => (idx === 0 ? line : `  ${line}`))
      .join('\n');

    return [
      `const response = await fetch('${endpointUrl}', {`,
      "  method: 'POST',",
      '  headers: {',
      "    'Content-Type': 'application/json',",
      `    'x-api-key': '${apiKeyValue}'`,
      '  },',
      `  body: JSON.stringify(${indentedPayload})`,
      '});',
      '',
      'const result = await response.json();',
      'console.log(result);'
    ].join('\n');
  }

  if (formatType === 'curl') {
    return [
      `curl -X POST "${endpointUrl}" \\`,
      '  -H "Content-Type: application/json" \\',
      `  -H "x-api-key: ${apiKeyValue}" \\`,
      `  -d '${JSON.stringify(cleanPayload)}'`
    ].join('\n');
  }

  return JSON.stringify(cleanPayload, null, 2);
}

// memperbarui pratinjau payload api gateway
export function updateGatewayPayloadPreview() {
  const previewEl = getEl('gwPayloadPreviewCode');
  if (!previewEl) return;
  safeExecute(() => {
    const selectedFormat = getEl('gwSnippetFormatSelect')?.value || 'json';
    previewEl.textContent = buildGatewayFormattedSnippet(selectedFormat);
  }, 'updateGatewayPayloadPreview');
}

// memperbarui cuplikan saat format pilihan diubah
export function handleGatewayFormatChange() {
  updateGatewayPayloadPreview();
}

// menyalin cuplikan kode gateway ke clipboard
export async function copyGatewayPreviewSnippet() {
  const selectedFormat = getEl('gwSnippetFormatSelect')?.value || 'json';
  const snippetText = buildGatewayFormattedSnippet(selectedFormat);
  const labelMap = { json: 'Payload JSON Disalin', javascript: 'Kode JavaScript Disalin', curl: 'Perintah cURL Disalin' };
  const isCopied = await copyTextToClipboard(snippetText, labelMap[selectedFormat] || 'Kode Disalin', 'Tidak ada konten untuk disalin.');
  if (isCopied) {
    flashCopyButtonCheckmark(
      'gwCopySnippetBtn',
      'gwCopySnippetIcon',
      'Salin Kode',
      (timer) => { appState.gwCopySnippetResetTimer = timer; },
      appState.gwCopySnippetResetTimer
    );
  }
}

// mengirim pesan uji langsung melalui endpoint /api/v1/gateway/send
export async function submitGatewayTestMessage() {
  if (!appState.currentGatewayApiKey) {
    showCyberToast('API Key Belum Ada', 'Klik "Generate Key" terlebih dahulu.', 'danger');
    return;
  }
  const rawTarget = String(getEl('gwTargetJidInput')?.value || '').trim();
  if (!rawTarget) {
    showCyberToast('Tujuan Kosong', 'Masukkan nomor WhatsApp atau ID Grup tujuan.', 'danger');
    return;
  }

  const payload = buildGatewayPayloadObject(false);
  const btn = getEl('gwSendSubmitBtn');
  if (btn) btn.disabled = true;

  try {
    const res = await fetch('/api/v1/gateway/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': appState.currentGatewayApiKey },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.isSuccess) throw new Error(data.errorMessage || `Gateway menolak permintaan (HTTP ${res.status}).`);
    if (data.apiKeyStats) renderGatewayKeyUI(appState.currentGatewayApiKey, data.apiKeyStats);
    showCyberToast('Gateway Terkirim', `Pesan (${payload.mediaType}) terkirim ke ${String(data.targetJid || rawTarget).split('@')[0]}.`, 'success');
  } catch (err) {
    showCyberToast('Gateway Gagal', err.message, 'danger');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// menyinkronkan tampilan sub-tab kelola dan form private bot sesuai tipe bot aktif
export function syncBotTypeWorkspaceUI(botType = 'xu_bot', privateSettings = null) {
  const normalizedType = botType === 'private_bot' ? 'private_bot' : 'xu_bot';
  const isPrivate = normalizedType === 'private_bot';
  appState.currentActiveBotType = normalizedType;

  const pillEl = getEl('botEngineActivePill');
  if (pillEl) pillEl.textContent = isPrivate ? 'PRIVATE BOT' : 'XU BOT';

  const aiPersonaRow = getEl('toggleAiPersonaBtn')?.closest('div.flex.items-center.justify-between');
  const autoReadRow = getEl('toggleAutoReadBtn')?.closest('div.flex.items-center.justify-between');
  if (aiPersonaRow) aiPersonaRow.classList.toggle('hidden', isPrivate);
  if (autoReadRow) autoReadRow.classList.toggle('hidden', isPrivate);

  syncManagePanelsForBotType(normalizedType);

  const groupsSubtitle = getEl('manageGroupsSubtitle');
  if (groupsSubtitle) {
    groupsSubtitle.textContent = isPrivate
      ? 'kontrol akses (ban/unban) grup aktif khusus Private Bot'
      : 'kontrol akses bot, welcome/goodbye, anti-link, dan filter kata';
  }

  if (privateSettings && typeof privateSettings === 'object') {
    const setValIfIdle = (id, val) => {
      const el = getEl(id);
      if (el && document.activeElement !== el) el.value = val;
    };
    const formattedAiExcept = Array.isArray(privateSettings.aiExcept)
      ? privateSettings.aiExcept.map((jid) => String(jid || '').split('@')[0]).filter(Boolean).join(', ')
      : '';

    setValIfIdle('privPrefixInput', privateSettings.prefix || '#');
    setValIfIdle('privStoreNameInput', privateSettings.storename || 'XU STORE');
    setValIfIdle('privForwardTargetInput', privateSettings.target || '');
    setValIfIdle('privPaymentTextInput', privateSettings.paymentText || '');
    setValIfIdle('privAiNameInput', privateSettings.aiName || privateSettings.botName || 'Surya');
    setValIfIdle('privAiOwnerNameInput', privateSettings.aiOwnerName || 'Owner');
    setValIfIdle('privAiExceptInput', formattedAiExcept);
    setValIfIdle('privAiPromptInput', privateSettings.aiPrompt || '');

    if (getEl('privSelfCheck')) getEl('privSelfCheck').checked = Boolean(privateSettings.self);
    if (getEl('privOnlineCheck')) getEl('privOnlineCheck').checked = privateSettings.online !== false;
    if (getEl('privAntideleteCheck')) getEl('privAntideleteCheck').checked = Boolean(privateSettings.antidelete);
    if (getEl('privAnticallCheck')) getEl('privAnticallCheck').checked = Boolean(privateSettings.anticall);
    if (getEl('privAutoreadswCheck')) getEl('privAutoreadswCheck').checked = Boolean(privateSettings.autoreadsw);
    if (getEl('privAutoreactCheck')) getEl('privAutoreactCheck').checked = Boolean(privateSettings.autoreact);
    if (getEl('privAntivirtexCheck')) getEl('privAntivirtexCheck').checked = Boolean(privateSettings.antivirtex);
    if (getEl('privForwardCheck')) getEl('privForwardCheck').checked = Boolean(privateSettings.forward);

    const isPrivAiEnabled = privateSettings.aiEnabled !== false;
    if (getEl('privAiEnabledCheck')) getEl('privAiEnabledCheck').checked = isPrivAiEnabled;
    if (getEl('privAiOnlyOfflineCheck')) getEl('privAiOnlyOfflineCheck').checked = privateSettings.aiOnlyOffline !== false;

    const privAiBadge = getEl('privAiStateBadge');
    if (privAiBadge) {
      privAiBadge.textContent = isPrivAiEnabled ? 'ON' : 'OFF';
      privAiBadge.className = isPrivAiEnabled
        ? 'px-2 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/35 font-mono-code text-[10px] text-violet-300 font-bold'
        : 'px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 font-mono-code text-[10px] text-slate-400';
    }
  }

  renderManagedGroupsTable();
  renderCommandDirectoryList();
  renderHomeCapabilitiesShowcase();
}

// menerapkan template preset prompt ai private bot beserta variabel dinamis
export function applyPrivateAiPromptPreset(presetKey) {
  const presets = {
    default: `Kamu adalah {ainame}, teman ngobrol yang asik dan natural di WhatsApp.
KEPRIBADIAN: Santai, ramah, dan membumi layaknya manusia asli.
ATURAN UTAMA:
1. JAWABAN HARUS PENDEK! Maksimal 1-3 kalimat saja seperti orang membalas chat WA.
2. Gunakan bahasa Indonesia kasual ala chatting.
3. Jangan memakai format list atau bahasa formal yang kaku.
IDENTITAS: Namamu {ainame}, bot pribadi milik {username}.
{ownerContext}{imageContext}
RIWAYAT PERCAKAPAN:
{historyText}

User ({userName}): {userMessage}
{ainame}:`,
    store: `Kamu adalah {ainame}, asisten store milik {username} di WhatsApp.
Jawab pertanyaan pembeli dengan ramah, singkat (1-3 kalimat), dan arahkan untuk mengetik list atau payment jika ingin order.
{ownerContext}{imageContext}
RIWAYAT PERCAKAPAN:
{historyText}

Pembeli ({userName}): {userMessage}
{ainame}:`,
    assistant: `Kamu adalah {ainame}, asisten pribadi {username} yang sopan, cepat tanggap, dan to the point.
Sampaikan bahwa pesan dari {userName} akan diteruskan ke {username}, sambil bantu menjawab hal umum secara singkat.
{ownerContext}{imageContext}
RIWAYAT PERCAKAPAN:
{historyText}

User ({userName}): {userMessage}
{ainame}:`
  };

  const chosen = presets[presetKey];
  if (!chosen) return;
  if (getEl('privAiPromptInput')) getEl('privAiPromptInput').value = chosen;
  if (getEl('privAiEnabledCheck')) getEl('privAiEnabledCheck').checked = true;
  showCyberToast('Preset AI Private', 'Template prompt dinamis diterapkan. Klik Simpan untuk mengaktifkan.', 'info');
}

// menyisipkan variabel dinamis pada posisi kursor textarea prompt ai private bot
export function insertPrivateAiVar(varToken) {
  const area = getEl('privAiPromptInput');
  if (!area || !varToken) return;
  const start = typeof area.selectionStart === 'number' ? area.selectionStart : area.value.length;
  const end = typeof area.selectionEnd === 'number' ? area.selectionEnd : area.value.length;
  area.value = `${area.value.slice(0, start)}${varToken}${area.value.slice(end)}`;
  const nextPos = start + varToken.length;
  area.focus();
  try {
    area.setSelectionRange(nextPos, nextPos);
  } catch {}
}

// membuka tab direktori command
export function openCommandDirectoryModal() {
  window.switchWorkspaceTab?.('commands');
}

// menutup tampilan direktori command dengan kembali ke home
export function closeCommandDirectoryModal() {
  if (appState.activeWorkspaceTab === 'commands') window.switchWorkspaceTab?.('dashboard');
}

// mengganti filter kategori pada halaman direktori command
export function setCommandDirectoryCategory(categoryKey) {
  activeCmdDirCategory = String(categoryKey || 'all').toLowerCase();
  renderCommandDirectoryList();
}

// memilih ikon svg otomatis sesuai nama kategori fitur bot
function getCommandCategoryIconSvg(categoryKey) {
  const cat = String(categoryKey || '').toLowerCase();

  if (cat.includes('info') || cat.includes('about') || cat.includes('main')) {
    return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>';
  }
  if (cat.includes('download') || cat.includes('dl') || cat.includes('media')) {
    return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/>';
  }
  if (cat.includes('search') || cat.includes('stalk') || cat.includes('find')) {
    return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/>';
  }
  if (cat.includes('group') || cat.includes('grup')) {
    return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/>';
  }
  if (cat.includes('tool') || cat.includes('util') || cat.includes('convert')) {
    return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"/>';
  }
  if (cat.includes('owner') || cat.includes('admin') || cat.includes('mod')) {
    return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>';
  }
  if (cat.includes('ai') || cat.includes('gpt')) {
    return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"/>';
  }
  return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 9l3 3-3 3m5 0h3"/>';
}

// merender daftar command secara otomatis mengikuti tipe bot xu_bot atau private_bot
export function renderCommandDirectoryList() {
  const listEl = getEl('cmdDirCardsList');
  const pillsEl = getEl('cmdDirCategoryPills');
  const totalBadge = getEl('cmdDirTotalBadge');
  const typeBadge = getEl('cmdDirBotTypeBadge');
  const subEl = getEl('cmdDirSubtitle');
  if (!listEl) return;

  const isPrivate = appState.currentActiveBotType === 'private_bot';
  const sourceCatalog = isPrivate ? appState.privateBotCatalogCache : appState.featureCatalogCache;
  const activePrefix = isPrivate
    ? String(getEl('privPrefixInput')?.value || '#').trim() || '#'
    : String((getEl('cfgPrefixesInput')?.value || '.')[0] || '.');

  const flattened = [];
  const categoriesSet = new Set();

  for (const entry of Array.isArray(sourceCatalog) ? sourceCatalog : []) {
    const catKey = String(entry?.category || (isPrivate ? 'private' : 'general')).toLowerCase();
    const cmds = Array.isArray(entry?.commands) ? entry.commands : [];
    for (const rawCmd of cmds) {
      const cmd = String(rawCmd || '').trim();
      if (!cmd) continue;
      categoriesSet.add(catKey);
      flattened.push({
        cmd,
        category: catKey,
        usage: String(entry?.usage || '').trim(),
        description: String(entry?.description || `Plugin module for ${activePrefix}${cmd} in ${catKey.toUpperCase()}.`)
      });
    }
  }

  if (totalBadge) totalBadge.textContent = `${flattened.length} AVAILABLE FEATURES`;
  if (typeBadge) typeBadge.textContent = isPrivate ? 'PRIVATE BOT' : 'XU BOT';
  if (subEl) {
    subEl.textContent = isPrivate
      ? `Menampilkan ${flattened.length} perintah case otomatis dari private bot.`
      : `Menampilkan ${flattened.length} perintah plugin aktif dari engine Xu Bot.`;
  }

  const categories = ['all', ...Array.from(categoriesSet).sort()];
  if (!categories.includes(activeCmdDirCategory)) activeCmdDirCategory = 'all';

  if (pillsEl) {
    pillsEl.innerHTML = categories.map((cat) => {
      const isSelected = cat === activeCmdDirCategory;
      const cls = isSelected
        ? 'px-3 py-1 rounded-full accent-bg font-bold whitespace-nowrap transition-all shrink-0'
        : 'px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-slate-300 hover:text-white font-semibold whitespace-nowrap transition-all shrink-0';
      const label = cat === 'all' ? 'All' : cat.toUpperCase();
      return `<button type="button" data-cat="${escapeHtmlString(cat)}" onclick="setCommandDirectoryCategory(this.dataset.cat)" class="${cls}">${escapeHtmlString(label)}</button>`;
    }).join('');
  }

  const query = String(getEl('cmdDirSearchInput')?.value || '').trim().toLowerCase();
  const filtered = flattened.filter((item) => {
    if (activeCmdDirCategory !== 'all' && item.category !== activeCmdDirCategory) return false;
    if (!query) return true;
    return (
      item.cmd.toLowerCase().includes(query) ||
      item.category.includes(query) ||
      item.description.toLowerCase().includes(query)
    );
  });

  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="col-span-full rounded-xl bg-slate-950/70 border border-dashed border-slate-800 py-8 text-center text-xs font-mono-code text-slate-500">Tidak ada command yang cocok.</div>';
    return;
  }

  listEl.innerHTML = filtered.map((item) => {
    const iconSvgPath = getCommandCategoryIconSvg(item.category);
    return `
      <div class="saas-glass-card rounded-2xl border border-slate-800/90 hover:border-slate-700 p-4 space-y-2.5 transition-colors">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-8 h-8 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 flex items-center justify-center shrink-0">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">${iconSvgPath}</svg>
            </span>
            <span class="font-mono-code text-sm font-bold text-white truncate">${escapeHtmlString(activePrefix + item.cmd)}${item.usage ? ` <span class="text-[11px] font-normal text-slate-400">${escapeHtmlString(item.usage)}</span>` : ''}</span>
          </div>
          <span class="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 font-mono-code text-[9px] font-bold text-slate-300 uppercase shrink-0">${escapeHtmlString(item.category)}</span>
        </div>
        <p class="text-xs text-slate-400 leading-relaxed">${escapeHtmlString(item.description)}</p>
      </div>
    `;
  }).join('');
}

// mengganti tipe bot dan otomatis melakukan soft restart jika bot sedang online
export function selectBotEngineType(nextType) {
  const normalizedType = nextType === 'private_bot' ? 'private_bot' : 'xu_bot';
  if (normalizedType === appState.currentActiveBotType) return;

  syncBotTypeWorkspaceUI(normalizedType);
  getSocketClient()?.emit('bot:type:update', {
    botType: normalizedType,
    autoRestart: true
  });

  const label = normalizedType === 'private_bot' ? 'Private Bot' : 'Xu Bot';
  showCyberToast(
    `Beralih ke ${label}`,
    appState.currentConnectionStatus === 'CONNECTED'
      ? 'Menjalankan soft restart koneksi tanpa pairing ulang...'
      : 'Tipe bot tersimpan. Sesi berikutnya akan berjalan dalam mode ini.',
    'info'
  );
}

// menyimpan pengaturan dan konfigurasi ai private bot
export function savePrivateBotConfigForm() {
  const rawAiExcept = String(getEl('privAiExceptInput')?.value || '');
  const aiExceptList = rawAiExcept
    .split(',')
    .map((item) => item.replace(/\D/g, '').trim())
    .filter((digits) => digits.length >= 6);

  getSocketClient()?.emit('settings:update', {
    privateSettings: {
      prefix: String(getEl('privPrefixInput')?.value || '#').trim() || '#',
      storename: String(getEl('privStoreNameInput')?.value || 'XU STORE').trim(),
      target: String(getEl('privForwardTargetInput')?.value || '').trim(),
      paymentText: String(getEl('privPaymentTextInput')?.value || '').trim(),
      self: Boolean(getEl('privSelfCheck')?.checked),
      online: Boolean(getEl('privOnlineCheck')?.checked),
      antidelete: Boolean(getEl('privAntideleteCheck')?.checked),
      anticall: Boolean(getEl('privAnticallCheck')?.checked),
      autoreadsw: Boolean(getEl('privAutoreadswCheck')?.checked),
      autoreact: Boolean(getEl('privAutoreactCheck')?.checked),
      antivirtex: Boolean(getEl('privAntivirtexCheck')?.checked),
      forward: Boolean(getEl('privForwardCheck')?.checked),
      aiEnabled: Boolean(getEl('privAiEnabledCheck')?.checked),
      aiOnlyOffline: Boolean(getEl('privAiOnlyOfflineCheck')?.checked),
      aiName: String(getEl('privAiNameInput')?.value || 'Surya').trim(),
      aiOwnerName: String(getEl('privAiOwnerNameInput')?.value || 'Owner').trim(),
      aiPrompt: String(getEl('privAiPromptInput')?.value || '').trim(),
      aiExcept: aiExceptList
    }
  });
}

// mengisi seluruh form pengaturan dinamis xu bot dan private bot
export function populateSettingsForm(settingsObj, privateSettingsObj = null, botTypeArg = '') {
  if (!settingsObj) return;
  appState.currentDisabledCategories = Array.isArray(settingsObj.disabledCategories) ? settingsObj.disabledCategories : [];
  appState.currentGroupConfigsMap = {
    ...(appState.currentGroupConfigsMap || {}),
    ...normalizeGroupConfigsMapForUi(settingsObj.groupConfigs || {})
  };

  const resolvedType = botTypeArg || appState.lastKnownDatabaseSnapshot?.botType || settingsObj.botType || 'xu_bot';
  const resolvedPrivate = privateSettingsObj || appState.lastKnownDatabaseSnapshot?.privateSettings || settingsObj.privateConfig || null;
  syncBotTypeWorkspaceUI(resolvedType, resolvedPrivate);

  const serializedAutoReplies = serializeAutoReplyArrayToLines(settingsObj.autoReplies || []);
  const customMsgs = settingsObj.customMessages || {};
  const prefixCfg = settingsObj.prefixConfig || {};
  const menuCfg = settingsObj.menuConfig || {};
  const limitCfg = settingsObj.limitConfig || {};

  const fieldPairs = [
    ['cfgBotNameInput', settingsObj.botName || ''],
    ['cfgPacknameInput', settingsObj.packname || ''],
    ['cfgAuthorInput', settingsObj.author || ''],
    ['cfgOwnersInput', Array.isArray(settingsObj.owners) ? settingsObj.owners.join(', ') : ''],
    ['cfgToxicInput', Array.isArray(settingsObj.toxic) ? settingsObj.toxic.join(', ') : ''],
    ['cfgAiSystemPromptInput', settingsObj.aiSystemPrompt || ''],
    ['gwWebhookUrlInput', settingsObj.webhookUrl || ''],
    ['gwWebhookSecretInput', settingsObj.webhookSecret || ''],
    ['cfgAutoReplyInput', serializedAutoReplies],
    ['cfgMsgWaitInput', customMsgs.wait || ''],
    ['cfgMsgLimitInput', customMsgs.limit || ''],
    ['cfgMsgPremiumInput', customMsgs.premium || ''],
    ['cfgMsgOwnerInput', customMsgs.owner || ''],
    ['cfgMsgGroupInput', customMsgs.group || ''],
    ['cfgMsgPrivateInput', customMsgs.private || ''],
    ['cfgPrefixesInput', prefixCfg.prefixes || '.!/#'],
    ['cfgCooldownSecInput', String(prefixCfg.cooldownSeconds ?? 3)],
    ['cfgSpamLimitInput', String(prefixCfg.spamLimit ?? 5)],
    ['cfgSpamCooldownInput', String(prefixCfg.spamCooldownSeconds ?? 15)],
    ['cfgMenuHeaderInput', menuCfg.header || ''],
    ['cfgMenuFooterInput', menuCfg.footer || ''],
    ['cfgMenuThumbInput', menuCfg.thumbnailUrl || ''],
    ['cfgDefaultLimitInput', String(limitCfg.defaultLimit ?? 25)],
    ['cfgResetHourInput', String(limitCfg.resetHourWib ?? 0)]
  ];

  fieldPairs.forEach(([id, val]) => {
    const fieldEl = getEl(id);
    if (fieldEl && document.activeElement !== fieldEl) fieldEl.value = val;
  });

  const isEditingBuilder = ['arTriggerInput', 'arResponseInput', 'arMediaUrlInput', 'cfgAutoReplyInput'].includes(document.activeElement?.id);
  if (!isEditingBuilder) {
    appState.visualAutoReplyRules = Array.isArray(settingsObj.autoReplies)
      ? settingsObj.autoReplies.map((rule) => ({
          trigger: String(rule.trigger || ''),
          matchType: String(rule.matchType || 'exact'),
          response: String(rule.response || ''),
          mediaType: String(rule.mediaType || 'text'),
          mediaUrl: String(rule.mediaUrl || '')
        }))
      : [];
    renderVisualAutoReplyRules();
  }

  if (getEl('cfgNoPrefixCheck')) getEl('cfgNoPrefixCheck').checked = settingsObj.isNoPrefix ?? true;
  if (getEl('cfgAllowedPcCheck')) getEl('cfgAllowedPcCheck').checked = settingsObj.allowedPc ?? true;
  if (getEl('cfgMultiprefixCheck')) getEl('cfgMultiprefixCheck').checked = settingsObj.multiprefix ?? true;
  if (getEl('cfgButtonCheck')) getEl('cfgButtonCheck').checked = settingsObj.button ?? true;
  if (getEl('cfgAntispamCheck')) getEl('cfgAntispamCheck').checked = settingsObj.antispam ?? true;
  if (getEl('cfgAutoblockcmdCheck')) getEl('cfgAutoblockcmdCheck').checked = Boolean(settingsObj.autoblockcmd);
  if (getEl('cfgVerifyCheck')) getEl('cfgVerifyCheck').checked = Boolean(settingsObj.verify);
  if (getEl('cfgGroupmodeCheck')) getEl('cfgGroupmodeCheck').checked = Boolean(settingsObj.groupmode);
  if (getEl('cfgAutoreadswCheck')) getEl('cfgAutoreadswCheck').checked = Boolean(settingsObj.autoreadsw);
  if (getEl('cfgAutoreactCheck')) getEl('cfgAutoreactCheck').checked = Boolean(settingsObj.autoreact);
  if (getEl('cfgAutolevelupCheck')) getEl('cfgAutolevelupCheck').checked = settingsObj.autolevelup ?? true;
  if (getEl('cfgMaintenanceCheck')) getEl('cfgMaintenanceCheck').checked = Boolean(settingsObj.maintenance);
  if (getEl('cfgAiEnabledCheck')) getEl('cfgAiEnabledCheck').checked = Boolean(settingsObj.isAiEnabled);
  if (getEl('cfgAiGroupReplyCheck')) getEl('cfgAiGroupReplyCheck').checked = Boolean(settingsObj.aiGroupAutoReply);
  if (getEl('cfgAutoResetLimitCheck')) getEl('cfgAutoResetLimitCheck').checked = limitCfg.autoResetEnabled ?? true;

  updateAiPersonaBadgesUI(Boolean(settingsObj.isAiEnabled));
  renderFeatureCatalogUI();
}

// menyimpan seluruh konfigurasi dinamis xu bot termasuk saklar moderasi, auto-reply, dan ai persona
export function saveBotConfigurationForm() {
  const rawToxic = getEl('cfgToxicInput')?.value || '';
  const rawOwners = getEl('cfgOwnersInput')?.value || '';
  const autoReplies = appState.isAutoReplyRawMode
    ? parseAutoReplyLinesToArray(getEl('cfgAutoReplyInput')?.value || '')
    : [...appState.visualAutoReplyRules];

  if (appState.isAutoReplyRawMode) {
    appState.visualAutoReplyRules = autoReplies;
    renderVisualAutoReplyRules();
  } else {
    syncRawTextareaFromVisualRules();
  }

  getSocketClient()?.emit('settings:update', {
    botName: getEl('cfgBotNameInput')?.value.trim() || '',
    packname: getEl('cfgPacknameInput')?.value.trim() || '',
    author: getEl('cfgAuthorInput')?.value.trim() || '',
    owners: rawOwners.split(',').map((item) => item.trim()).filter(Boolean),
    toxic: rawToxic.split(',').map((word) => word.trim()).filter(Boolean),
    autoReplies,
    disabledCategories: appState.currentDisabledCategories,
    isNoPrefix: Boolean(getEl('cfgNoPrefixCheck')?.checked),
    allowedPc: Boolean(getEl('cfgAllowedPcCheck')?.checked),
    multiprefix: Boolean(getEl('cfgMultiprefixCheck')?.checked),
    button: Boolean(getEl('cfgButtonCheck')?.checked),
    antispam: Boolean(getEl('cfgAntispamCheck')?.checked),
    autoblockcmd: Boolean(getEl('cfgAutoblockcmdCheck')?.checked),
    verify: Boolean(getEl('cfgVerifyCheck')?.checked),
    groupmode: Boolean(getEl('cfgGroupmodeCheck')?.checked),
    autoreadsw: Boolean(getEl('cfgAutoreadswCheck')?.checked),
    autoreact: Boolean(getEl('cfgAutoreactCheck')?.checked),
    autolevelup: Boolean(getEl('cfgAutolevelupCheck')?.checked),
    maintenance: Boolean(getEl('cfgMaintenanceCheck')?.checked),
    isAiEnabled: Boolean(getEl('cfgAiEnabledCheck')?.checked),
    aiGroupAutoReply: Boolean(getEl('cfgAiGroupReplyCheck')?.checked),
    aiSystemPrompt: String(getEl('cfgAiSystemPromptInput')?.value || '').trim()
  });
}

// mengatur jeda preset kecepatan broadcast anti-spam
export function setBroadcastSpeedPreset(delaySec) {
  if (getEl('broadcastDelayInput')) getEl('broadcastDelayInput').value = String(delaySec);
  showCyberToast('Preset Broadcast', `Jeda pengiriman diatur ke ${delaySec} detik/grup.`, 'info');
}

// mengirim pesan broadcast ke semua grup aktif
export function sendGroupBroadcast() {
  const message = getEl('broadcastGroupMessageInput')?.value.trim() || '';
  const delaySeconds = Number(getEl('broadcastDelayInput')?.value || 6);
  if (!message) {
    showCyberToast('Pesan Kosong', 'Isi pesan broadcast terlebih dahulu.', 'danger');
    return;
  }

  getEl('broadcastProgressWrapper')?.classList.remove('hidden');
  if (getEl('broadcastProgressLabel')) getEl('broadcastProgressLabel').textContent = 'Mengambil daftar grup aktif...';
  if (getEl('broadcastProgressStats')) getEl('broadcastProgressStats').textContent = '0/0';
  if (getEl('broadcastProgressBarFill')) getEl('broadcastProgressBarFill').style.width = '0%';
  if (getEl('broadcastSendSubmitBtn')) getEl('broadcastSendSubmitBtn').disabled = true;

  getSocketClient()?.emit('broadcast:groups', { message, delaySeconds });
  showCyberToast('Broadcast Dimulai', `Mengirim ke semua grup aktif (jeda ${delaySeconds} detik)...`, 'info');
}

// beralih mode tujuan pesan langsung antara pilih grup dan input id manual
export function switchDirectTargetMode(mode) {
  appState.directTargetMode = mode === 'custom' ? 'custom' : 'group';
  getEl('directGroupSelectWrap')?.classList.toggle('hidden', appState.directTargetMode !== 'group');
  getEl('directCustomInputWrap')?.classList.toggle('hidden', appState.directTargetMode !== 'custom');

  const activeCls = 'px-2 py-1 rounded-md accent-bg transition-all';
  const inactiveCls = 'px-2 py-1 rounded-md text-slate-400 hover:text-white transition-all';
  if (getEl('directModeGroupBtn')) getEl('directModeGroupBtn').className = appState.directTargetMode === 'group' ? activeCls : inactiveCls;
  if (getEl('directModeCustomBtn')) getEl('directModeCustomBtn').className = appState.directTargetMode === 'custom' ? activeCls : inactiveCls;
}

// mengirim pesan langsung ke grup atau nomor tujuan
export function submitDirectMessage() {
  const targetJid = appState.directTargetMode === 'group'
    ? (getEl('directGroupSelect')?.value || '').trim()
    : (getEl('directCustomTargetInput')?.value || '').trim();
  const message = (getEl('directMessageTextarea')?.value || '').trim();
  const mentionAll = Boolean(getEl('directMentionAllCheck')?.checked);

  if (!targetJid) return showCyberToast('Tujuan Kosong', 'Pilih grup atau masukkan nomor/ID tujuan.', 'danger');
  if (!message) return showCyberToast('Pesan Kosong', 'Tulis pesan yang ingin dikirim.', 'danger');

  if (getEl('directSendSubmitBtn')) getEl('directSendSubmitBtn').disabled = true;
  getSocketClient()?.emit('direct:send', { targetJid, message, mentionAll });
}

// mengisi opsi pilihan grup aktif pada form pesan langsung dan pesan terjadwal
export function populateGroupSelectorOptions() {
  const selectors = [getEl('directGroupSelect'), getEl('schedGroupSelect')];
  const optionsHtml = appState.managedGroupsCache.length > 0
    ? '<option value="">-- Pilih Grup Aktif --</option>' +
      appState.managedGroupsCache.map((groupItem) => `<option value="${escapeHtmlString(groupItem.jid)}">${escapeHtmlString(groupItem.subject || groupItem.jid)} (${Number(groupItem.participantsCount || 0)} anggota)</option>`).join('')
    : '<option value="">-- Belum ada grup aktif --</option>';

  selectors.forEach((selectEl) => {
    if (!selectEl) return;
    const prevVal = selectEl.value;
    selectEl.innerHTML = optionsHtml;
    if (prevVal && appState.managedGroupsCache.some((groupItem) => groupItem.jid === prevVal)) selectEl.value = prevVal;
  });
}

// beralih mode tujuan pesan terjadwal antara grup dan input id manual
export function toggleScheduleTargetMode() {
  appState.scheduleTargetMode = appState.scheduleTargetMode === 'group' ? 'custom' : 'group';
  getEl('schedGroupSelect')?.classList.toggle('hidden', appState.scheduleTargetMode !== 'group');
  getEl('schedCustomTargetInput')?.classList.toggle('hidden', appState.scheduleTargetMode !== 'custom');
  if (getEl('schedTargetModeBtn')) {
    getEl('schedTargetModeBtn').textContent = appState.scheduleTargetMode === 'group' ? 'Input ID' : 'Pilih Grup';
  }
}

// menampilkan kolom waktu sesuai tipe jadwal terpilih
export function updateScheduleTimeFieldsUI() {
  const mode = getEl('schedRepeatTypeSelect')?.value || 'once';
  getEl('schedOnceTimeWrap')?.classList.toggle('hidden', mode !== 'once');
  getEl('schedDailyTimeWrap')?.classList.toggle('hidden', mode !== 'daily');
  getEl('schedIntervalWrap')?.classList.toggle('hidden', mode !== 'interval');
}

// menyimpan jadwal pengiriman pesan baru ke server
export function createScheduledMessage() {
  const title = (getEl('schedTitleInput')?.value || '').trim();
  const groupSelect = getEl('schedGroupSelect');
  const targetJid = appState.scheduleTargetMode === 'group'
    ? (groupSelect?.value || '').trim()
    : (getEl('schedCustomTargetInput')?.value || '').trim();
  const targetLabel = appState.scheduleTargetMode === 'group'
    ? (groupSelect?.options[groupSelect.selectedIndex]?.text || targetJid)
    : targetJid;
  const repeatType = getEl('schedRepeatTypeSelect')?.value || 'once';
  const message = (getEl('schedMessageTextarea')?.value || '').trim();
  const mentionAll = Boolean(getEl('schedMentionAllCheck')?.checked);

  if (!targetJid) return showCyberToast('Tujuan Kosong', 'Pilih grup atau isi nomor/ID tujuan jadwal.', 'danger');
  if (!message) return showCyberToast('Pesan Kosong', 'Isi pesan pengingat tidak boleh kosong.', 'danger');

  const payload = { title, targetJid, targetLabel, repeatType, message, mentionAll, botType: appState.currentActiveBotType };
  if (repeatType === 'once') {
    const rawDateTime = getEl('schedOnceDatetimeInput')?.value || '';
    const parsedMs = rawDateTime ? new Date(rawDateTime).getTime() : 0;
    if (!parsedMs || Number.isNaN(parsedMs)) {
      return showCyberToast('Waktu Tidak Valid', 'Pilih tanggal dan jam pengiriman terlebih dahulu.', 'danger');
    }
    payload.runAtMs = parsedMs;
  } else if (repeatType === 'daily') {
    payload.dailyTime = getEl('schedDailyTimeInput')?.value || '08:00';
  } else {
    payload.intervalMinutes = Number(getEl('schedIntervalMinutesInput')?.value || 60);
  }

  getSocketClient()?.emit('schedule:create', payload);
}

// merender daftar kartu pesan terjadwal
export function renderScheduledMessagesGrid() {
  const gridEl = getEl('scheduledMessagesCardGrid');
  const countBadge = getEl('scheduledCountBadge');
  if (countBadge) countBadge.textContent = `${appState.scheduledMessagesCache.length} Jadwal`;
  if (!gridEl) return;

  if (appState.scheduledMessagesCache.length === 0) {
    const isBotOffline = appState.currentConnectionStatus !== 'CONNECTED';
    gridEl.innerHTML = buildModernEmptyStateHtml({
      message: isBotOffline
        ? 'Hubungkan bot WhatsApp Anda untuk menjalankan pesan terjadwal.'
        : 'Belum ada pesan terjadwal atau pengingat aktif.',
      iconType: 'schedule',
      showConnectBtn: isBotOffline,
      compact: true
    });
    return;
  }

  gridEl.innerHTML = appState.scheduledMessagesCache.map((item) => {
    const nextDateText = item.nextRunAt ? formatWibDateTime(item.nextRunAt) : '-';
    const modeLabel = item.repeatType === 'daily'
      ? `Harian ${escapeHtmlString(item.dailyTime)}`
      : (item.repeatType === 'interval' ? `Tiap ${Number(item.intervalMinutes || 60)}m` : 'Sekali');

    return `
      <div class="bg-slate-900/45 border ${item.isActive ? 'border-slate-800' : 'border-slate-800/50 opacity-60'} rounded-xl p-3 flex flex-col justify-between gap-2">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs font-bold text-white truncate">${escapeHtmlString(item.title || item.targetLabel)}</p>
            <p class="text-[10px] font-mono-code text-slate-400 truncate mt-0.5">${escapeHtmlString(item.targetLabel)}</p>
          </div>
          <span class="px-2 py-0.5 rounded-full bg-slate-950 border border-slate-800 font-mono-code text-[9px] accent-text shrink-0">${modeLabel}</span>
        </div>
        <p class="text-[11px] text-slate-300 line-clamp-2 break-words">${escapeHtmlString(item.message)}</p>
        <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
          <span class="text-[10px] font-mono-code text-slate-400 truncate">${item.isActive ? `Next: ${nextDateText}` : escapeHtmlString(item.lastStatus || 'PAUSED')}</span>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-id="${escapeHtmlString(item.id)}" onclick="socketClient.emit('schedule:toggle', { id: this.dataset.id })" class="px-2 py-0.5 rounded-md text-[10px] font-semibold ${item.isActive ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-slate-800 text-slate-400'}">
              ${item.isActive ? 'Aktif' : 'Pause'}
            </button>
            <button type="button" data-id="${escapeHtmlString(item.id)}" onclick="socketClient.emit('schedule:delete', { id: this.dataset.id })" title="Hapus Jadwal" class="w-6 h-6 rounded-full flex items-center justify-center bg-slate-950 hover:bg-rose-500/20 border border-slate-800 text-slate-400 hover:text-rose-400">
              <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// menyalakan atau mematikan satu kategori fitur khusus untuk bot milik pengguna
export function toggleBotFeatureCategory(categoryName) {
  const normalized = String(categoryName || '').trim().toLowerCase();
  if (!normalized) return;

  if (appState.currentDisabledCategories.includes(normalized)) {
    appState.currentDisabledCategories = appState.currentDisabledCategories.filter((cat) => cat !== normalized);
  } else {
    appState.currentDisabledCategories = [...appState.currentDisabledCategories, normalized];
  }

  getSocketClient()?.emit('catalog:toggleCategory', { category: normalized });
  renderFeatureCatalogUI();
}

// merender katalog fitur bot beserta saklar per kategori
export function renderFeatureCatalogUI() {
  const container = getEl('featureCatalogContainer');
  const query = String(getEl('catalogSearchInput')?.value || '').trim().toLowerCase();
  if (!container) return;

  const grouped = {};
  for (const item of appState.featureCatalogCache) {
    const categoryKey = String(item.category || 'general').toLowerCase();
    const commands = Array.isArray(item.commands) ? item.commands : [];
    const aliases = Array.isArray(item.aliases) ? item.aliases : [];
    const usageText = String(item.usage || '').trim();

    const matchedCmds = commands.filter((cmd) => {
      if (!query) return true;
      const cmdLower = String(cmd).toLowerCase();
      const aliasMatch = aliases.some((aliasItem) => String(aliasItem).toLowerCase().includes(query));
      return cmdLower.includes(query) || categoryKey.includes(query) || usageText.toLowerCase().includes(query) || aliasMatch;
    });

    if (matchedCmds.length === 0) continue;
    if (!grouped[categoryKey]) grouped[categoryKey] = [];
    grouped[categoryKey].push({
      commands: matchedCmds,
      aliases,
      usage: usageText,
      limit: Number(item.limit || 0),
      premiumOnly: Boolean(item.premiumOnly),
      ownerOnly: Boolean(item.ownerOnly)
    });
  }

  const categories = Object.keys(grouped).sort();
  if (categories.length === 0) {
    container.innerHTML = buildModernEmptyStateHtml({
      message: 'Tidak ada fitur atau kategori perintah yang cocok.',
      iconType: 'catalog',
      showConnectBtn: false
    });
    return;
  }

  container.innerHTML = categories.map((cat) => {
    const isOff = appState.currentDisabledCategories.includes(cat);
    const chipsHtml = grouped[cat].flatMap((entry) => {
      const aliasHint = entry.aliases.length > 0 ? `Alias: ${entry.aliases.map((aliasItem) => `.${aliasItem}`).join(', ')}` : '';
      const limitBadge = entry.limit > 0 ? `<span class="text-[9px] text-slate-400">L:${entry.limit}</span>` : '';
      const premBadge = entry.premiumOnly ? '<span class="px-1 rounded bg-sky-500/20 text-sky-300 text-[9px] font-bold">PRO</span>' : '';
      const ownerBadge = entry.ownerOnly ? '<span class="px-1 rounded bg-amber-500/20 text-amber-300 text-[9px] font-bold">OWN</span>' : '';

      return entry.commands.map((cmd) => {
        const cmdUsage = entry.usage ? ` ${entry.usage}` : '';
        return `<span title="${escapeHtmlString(aliasHint)}" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900/90 border border-slate-800 text-[10px] font-mono-code text-slate-200"><span>.${escapeHtmlString(cmd)}${escapeHtmlString(cmdUsage)}</span>${limitBadge}${premBadge}${ownerBadge}</span>`;
      });
    }).join('');

    return `
      <div class="p-3.5 rounded-xl bg-slate-900/40 border ${isOff ? 'border-slate-800/50 opacity-60' : 'border-slate-800 hover:border-slate-700'} flex flex-col justify-between gap-2.5 transition-all">
        <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-800/70">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-1.5 h-1.5 rounded-full ${isOff ? 'bg-slate-600' : 'accent-bg'} shrink-0"></span>
            <span class="text-xs font-bold uppercase tracking-wider text-slate-100 font-mono-code truncate">${escapeHtmlString(cat)}</span>
          </div>
          <button type="button" data-category="${escapeHtmlString(cat)}" onclick="toggleBotFeatureCategory(this.dataset.category)" class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-all ${isOff ? 'bg-slate-900 border-slate-700' : 'accent-soft-bg accent-border'}" title="${isOff ? 'Aktifkan Kategori' : 'Nonaktifkan Kategori'}">
            <span class="inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${isOff ? 'translate-x-0.5 bg-slate-500' : 'translate-x-4 accent-bg'}"></span>
          </button>
        </div>
        <div class="flex flex-wrap gap-1.5">${chipsHtml}</div>
      </div>
    `;
  }).join('');
}

// mengatur animasi putar tombol refresh user dan grup
export function setRefreshSpinState(isSpinning, targetScope = 'all') {
  const pairs = [
    { key: 'users', btn: getEl('refreshUsersBtn'), icon: getEl('refreshUsersIcon') },
    { key: 'groups', btn: getEl('refreshGroupsBtn'), icon: getEl('refreshGroupsIcon') }
  ];
  pairs.forEach(({ key, btn, icon }) => {
    if (isSpinning && targetScope !== 'all' && targetScope !== key) return;
    if (btn) btn.disabled = isSpinning;
    if (icon) icon.classList.toggle('animate-spin', isSpinning);
  });
}

// menghentikan animasi putar tombol refresh secara halus
export function stopRefreshSpinSmoothly() {
  if (appState.refreshFallbackTimer) {
    clearTimeout(appState.refreshFallbackTimer);
    appState.refreshFallbackTimer = null;
  }
  const remainingDelay = Math.max(0, 350 - (Date.now() - appState.refreshStartedAt));
  setTimeout(() => setRefreshSpinState(false, 'all'), remainingDelay);
}

// mengambil key pemilik bot aktif untuk pemetaan metadata relasional
export function getActiveBotOwnerKey() {
  return String(appState.currentGoogleUserId || appState.lastKnownDatabaseSnapshot?.googleUserId || '').trim();
}

// mengambil jid bot whatsapp aktif milik user yang sedang login
export function getActiveBotJid() {
  const directJid = String(window._xuActiveBotJid || '').trim();
  if (directJid) return directJid;
  const fallbackNum = String(
    appState.lastKnownDatabaseSnapshot?.phoneNumber || getEl('botProfileNumber')?.textContent || ''
  ).replace(/\D/g, '');
  return fallbackNum ? `${fallbackNum}@s.whatsapp.net` : '';
}

// membaca status limit, premium reseller, dan banned secara independen dari status_per_bot
export function resolveUserStatusForActiveBot(userObj) {
  const defaultLimit = Number(appState.lastKnownDatabaseSnapshot?.settings?.limitConfig?.defaultLimit ?? 25);
  if (!userObj || typeof userObj !== 'object') {
    return { limit: defaultLimit, premium: false, banned: false };
  }

  const ownerKey = getActiveBotOwnerKey();
  const statusMap = userObj.status_per_bot && typeof userObj.status_per_bot === 'object'
    ? userObj.status_per_bot
    : null;
  const scopedStatus = ownerKey && statusMap ? statusMap[ownerKey] : null;

  if (scopedStatus && typeof scopedStatus === 'object') {
    return {
      limit: Number(scopedStatus.limit ?? defaultLimit),
      premium: Boolean(scopedStatus.premium),
      banned: Boolean(scopedStatus.banned)
    };
  }

  return {
    limit: Number(userObj.limit ?? defaultLimit),
    premium: Boolean(userObj.premium),
    banned: Boolean(userObj.banned)
  };
}

// meminta daftar user dan grup terisolasi sesuai tipe mesin bot aktif
export function requestManagedEntities(targetScope = 'all') {
  appState.refreshStartedAt = Date.now();
  setRefreshSpinState(true, targetScope);
  if (appState.refreshFallbackTimer) clearTimeout(appState.refreshFallbackTimer);
  appState.refreshFallbackTimer = setTimeout(() => {
    setRefreshSpinState(false, 'all');
    appState.refreshFallbackTimer = null;
  }, 8000);
  getSocketClient()?.emit('manage:list', {
    scope: targetScope,
    botType: appState.currentActiveBotType,
    forceRefresh: targetScope === 'groups' || targetScope === 'all'
  });
}

// mengubah filter aktif pada daftar manajemen user
export function setManagedUserFilter(filterKey) {
  appState.managedUserFilter = filterKey;
  updateButtonGroupState(
    '.user-filter-pill',
    'data-user-filter',
    filterKey,
    'user-filter-pill px-2.5 py-1 rounded-full accent-bg font-bold',
    'user-filter-pill px-2.5 py-1 rounded-full bg-slate-950 border border-slate-800 text-slate-400 hover:text-white'
  );
  renderManagedUsersTable();
}

// mendeteksi entri lid berdasarkan flag backend, akhiran @lid, atau panjang digit
export function isManagedUserLid(userObj) {
  if (!userObj) return false;
  if (userObj.isLid === true) return true;
  if (String(userObj.jid || '').endsWith('@lid')) return true;
  const digits = String(userObj.number || '').replace(/\D/g, '');
  return digits.length >= 14 && !digits.startsWith('62');
}

// menyaring daftar user menggunakan status relasional per bot aktif
export function getFilteredManagedUsers() {
  const query = String(getEl('manageUserSearchInput')?.value || '').toLowerCase();
  return appState.managedUsersCache.filter((user) => {
    const matchQuery =
      String(user.number || '').toLowerCase().includes(query) ||
      String(user.name || '').toLowerCase().includes(query) ||
      String(user.jid || '').toLowerCase().includes(query);
    if (!matchQuery) return false;

    const botStatus = resolveUserStatusForActiveBot(user);
    if (appState.managedUserFilter === 'premium') return botStatus.premium;
    if (appState.managedUserFilter === 'banned') return botStatus.banned;
    if (appState.managedUserFilter === 'lid') return isManagedUserLid(user);
    return true;
  });
}

// menyinkronkan bilah aksi massal untuk user terpilih
function syncBulkUserActionBar() {
  const bar = getEl('bulkUserActionBar');
  const count = appState.selectedManagedUserJids.size;
  if (getEl('selectedUsersCountLabel')) getEl('selectedUsersCountLabel').textContent = count;
  if (bar) {
    bar.classList.toggle('hidden', count === 0);
    bar.classList.toggle('flex', count > 0);
  }
}

// memilih atau batal pilih satu user
export function toggleSingleManagedUserSelection(jid, isChecked) {
  if (isChecked) appState.selectedManagedUserJids.add(jid);
  else appState.selectedManagedUserJids.delete(jid);
  syncBulkUserActionBar();
}

// memilih atau batal pilih semua user yang tampil
export function toggleSelectAllVisibleUsers() {
  const visibleUsers = getFilteredManagedUsers();
  if (visibleUsers.length === 0) return;
  const allSelected = visibleUsers.every((user) => appState.selectedManagedUserJids.has(user.jid));
  visibleUsers.forEach((user) => (allSelected ? appState.selectedManagedUserJids.delete(user.jid) : appState.selectedManagedUserJids.add(user.jid)));
  renderManagedUsersTable();
}

// menjalankan aksi massal pada sub-dokumen status_per_bot pemilik bot aktif
export function executeBulkUserAction(changes) {
  const jids = Array.from(appState.selectedManagedUserJids);
  if (jids.length === 0) return;
  getSocketClient()?.emit('manage:users:bulkUpdate', {
    jids,
    botOwnerId: getActiveBotOwnerKey(),
    ...changes
  });
  appState.selectedManagedUserJids.clear();
  syncBulkUserActionBar();
}

// merender tabel kartu user dengan empty state modern
export function renderManagedUsersTable() {
  const cardGrid = getEl('managedUsersCardGrid');
  if (!cardGrid) return;

  const validSet = new Set(appState.managedUsersCache.map((user) => user.jid));
  for (const jid of Array.from(appState.selectedManagedUserJids)) {
    if (!validSet.has(jid)) appState.selectedManagedUserJids.delete(jid);
  }
  syncBulkUserActionBar();

  const filtered = getFilteredManagedUsers();
  if (filtered.length === 0) {
    const isBotOffline = appState.currentConnectionStatus !== 'CONNECTED';
    const hasSearchQuery = Boolean(String(getEl('manageUserSearchInput')?.value || '').trim());
    const hasActiveFilter = hasSearchQuery || appState.managedUserFilter !== 'all';

    if (appState.managedUsersCache.length === 0 && isBotOffline) {
      cardGrid.innerHTML = buildModernEmptyStateHtml({
        message: 'Hubungkan bot WhatsApp Anda untuk mulai memuat daftar user aktif.',
        iconType: 'user',
        showConnectBtn: true
      });
    } else if (hasActiveFilter) {
      cardGrid.innerHTML = buildModernEmptyStateHtml({
        message: 'Tidak ada user yang cocok dengan pencarian atau filter ini.',
        iconType: 'user',
        showConnectBtn: false
      });
    } else {
      cardGrid.innerHTML = buildModernEmptyStateHtml({
        message: 'Belum ada user yang berinteraksi dengan bot Anda.',
        iconType: 'user',
        showConnectBtn: isBotOffline
      });
    }
    return;
  }

  cardGrid.innerHTML = filtered.map((user) => {
    const botStatus = resolveUserStatusForActiveBot(user);
    const isLid = isManagedUserLid(user);
    const isSelected = appState.selectedManagedUserJids.has(user.jid);
    const lidBadge = isLid ? '<span class="px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono-code text-[9px] font-bold">LID</span>' : '';
    const premiumBadgeClass = botStatus.premium
      ? 'bg-sky-500/15 border-sky-400/40 text-sky-300'
      : 'bg-slate-950/80 border-slate-800 text-slate-400';
    const statusBadgeClass = botStatus.banned
      ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
      : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300';

    return `
      <div class="bg-slate-900/40 border ${isSelected ? 'accent-border' : 'border-slate-800 hover:border-slate-700'} rounded-xl p-3 flex flex-col justify-between gap-2.5 transition-all">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-start gap-2 min-w-0">
            <input type="checkbox" ${isSelected ? 'checked' : ''} data-jid="${escapeHtmlString(user.jid)}" onchange="toggleSingleManagedUserSelection(this.dataset.jid, this.checked)" class="mt-0.5 w-3.5 h-3.5 accent-emerald-500 rounded cursor-pointer shrink-0" />
            <div class="min-w-0">
              <p class="text-xs font-bold text-white truncate">${escapeHtmlString(user.name)}</p>
              <div class="flex items-center gap-1.5 mt-0.5">
                <p class="text-[10px] font-mono-code text-slate-400 truncate">+${escapeHtmlString(user.number)}</p>
                ${lidBadge}
              </div>
            </div>
          </div>
          <label class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-950/90 border border-slate-800 shrink-0" title="Ubah Limit User">
            <span class="text-[9px] uppercase font-mono-code text-slate-500">LIM</span>
            <input type="number" min="0" value="${Number(botStatus.limit || 0)}" data-jid="${escapeHtmlString(user.jid)}" onchange="updateManagedUser(this.dataset.jid, { limit: Number(this.value) })" class="w-10 bg-transparent text-[11px] font-mono-code font-bold accent-text text-right focus:outline-none" />
          </label>
        </div>
        <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold ${premiumBadgeClass}">
              <span class="w-1.5 h-1.5 rounded-full ${botStatus.premium ? 'bg-sky-400' : 'bg-slate-500'}"></span>
              ${botStatus.premium ? 'Premium' : 'Reguler'}
            </span>
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold ${statusBadgeClass}">
              <span class="w-1.5 h-1.5 rounded-full ${botStatus.banned ? 'bg-rose-400' : 'bg-emerald-400'}"></span>
              ${botStatus.banned ? 'Banned' : 'Aktif'}
            </span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-jid="${escapeHtmlString(user.jid)}" onclick="updateManagedUser(this.dataset.jid, { premium: ${!botStatus.premium} })" title="${botStatus.premium ? 'Cabut Premium' : 'Aktifkan Premium'}" class="w-7 h-7 rounded-full flex items-center justify-center border transition-all active:scale-90 ${botStatus.premium ? 'bg-sky-500/20 border-sky-400/40 text-sky-300' : 'bg-slate-950/90 border-slate-800 text-slate-400 hover:text-sky-300'}">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"/></svg>
            </button>
            <button type="button" data-jid="${escapeHtmlString(user.jid)}" onclick="updateManagedUser(this.dataset.jid, { banned: ${!botStatus.banned} })" title="${botStatus.banned ? 'Buka Banned User' : 'Ban User'}" class="w-7 h-7 rounded-full flex items-center justify-center border transition-all active:scale-90 ${botStatus.banned ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400' : 'bg-slate-950/90 border-slate-800 text-slate-400 hover:text-amber-300'}">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"/></svg>
            </button>
            <button type="button" data-jid="${escapeHtmlString(user.jid)}" data-name="${escapeHtmlString(user.name)}" data-number="${escapeHtmlString(user.number)}" onclick="openDeleteUserModal(this.dataset.jid, this.dataset.name, this.dataset.number)" title="Hapus User" class="w-7 h-7 rounded-full flex items-center justify-center bg-slate-950/90 hover:bg-rose-500/20 border border-slate-800 text-slate-400 hover:text-rose-400 transition-all active:scale-90">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// membuka modal konfirmasi hapus user
export function openDeleteUserModal(jid, name, number) {
  appState.pendingDeleteUserJid = jid;
  if (getEl('deleteUserTargetLabel')) getEl('deleteUserTargetLabel').textContent = `${name} (+${number})`;
  toggleModalVisibility('deleteUserConfirmModal', true);
}

// menutup modal konfirmasi hapus user
export function closeDeleteUserModal() {
  appState.pendingDeleteUserJid = null;
  toggleModalVisibility('deleteUserConfirmModal', false);
}

// mengirim perintah hapus user terbatas pada relasi bot milik user ini
export function confirmDeleteManagedUser() {
  if (!appState.pendingDeleteUserJid) return;
  getSocketClient()?.emit('manage:user:delete', {
    jid: appState.pendingDeleteUserJid,
    botOwnerId: getActiveBotOwnerKey()
  });
  closeDeleteUserModal();
}

// merender daftar grup aktif beserta lencana fitur kontrol grup yang ter-normalisasi
export function renderManagedGroupsTable() {
  const cardGrid = getEl('managedGroupsCardGrid');
  const query = String(getEl('manageGroupSearchInput')?.value || '').trim().toLowerCase();
  if (!cardGrid) return;

  const ownerKey = getActiveBotOwnerKey();
  const activeBotJid = getActiveBotJid();
  const activeBotDigits = activeBotJid.split('@')[0].split(':')[0].replace(/\D/g, '');
  const isPrivateMode = appState.currentActiveBotType === 'private_bot';

  const isolatedGroups = appState.managedGroupsCache.filter((groupItem) => {
    if (!groupItem || !String(groupItem.jid || '').endsWith('@g.us')) return false;
    if (groupItem.ownerUserId && ownerKey && groupItem.ownerUserId !== ownerKey) return false;

    if (activeBotDigits) {
      const itemOwnerBotDigits = String(groupItem.ownerBotJid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
      const hasOwnerMatch = itemOwnerBotDigits && itemOwnerBotDigits === activeBotDigits;
      const hasParticipantMatch = Array.isArray(groupItem.participantNumbers)
        ? groupItem.participantNumbers.includes(activeBotDigits)
        : false;
      if (itemOwnerBotDigits && !hasOwnerMatch && !hasParticipantMatch) return false;
    }

    return (
      String(groupItem.subject || '').toLowerCase().includes(query) ||
      String(groupItem.jid || '').toLowerCase().includes(query)
    );
  });

  if (isolatedGroups.length === 0) {
    const isBotOffline = appState.currentConnectionStatus !== 'CONNECTED';

    if (query) {
      cardGrid.innerHTML = buildModernEmptyStateHtml({
        message: 'Tidak ada grup yang cocok dengan pencarian Anda.',
        iconType: 'group',
        showConnectBtn: isBotOffline
      });
    } else if (isBotOffline) {
      cardGrid.innerHTML = buildModernEmptyStateHtml({
        message: 'Hubungkan bot WhatsApp Anda untuk memuat grup aktif milik akun ini.',
        iconType: 'offline',
        showConnectBtn: true
      });
    } else {
      cardGrid.innerHTML = buildModernEmptyStateHtml({
        message: 'Belum ada grup aktif yang diikuti oleh bot Anda.',
        iconType: 'group',
        showConnectBtn: false
      });
    }
    return;
  }

  const featureBadgeSpecs = [
    ['antiLink', 'Link', 'bg-sky-500/15 text-sky-300 border-sky-500/30'],
    ['antiToxic', 'Filter', 'bg-sky-500/15 text-sky-300 border-sky-500/30'],
    ['antidelete', 'AntiDel', 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'],
    ['antihacked', 'Guard', 'bg-amber-500/15 text-amber-300 border-amber-500/30'],
    ['antibot', 'AntiBot', 'bg-amber-500/15 text-amber-300 border-amber-500/30'],
    ['antiluar', 'ID-Only', 'bg-violet-500/15 text-violet-300 border-violet-500/30'],
    ['detect', 'Detect', 'bg-slate-800 text-slate-300 border-slate-700'],
    ['verification', 'Verify', 'bg-violet-500/15 text-violet-300 border-violet-500/30'],
    ['autosholat', 'Adzan', 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'],
    ['autokicksider', 'Sider', 'bg-amber-500/15 text-amber-300 border-amber-500/30'],
    ['mute', 'MUTED', 'bg-rose-500/15 text-rose-300 border-rose-500/30']
  ];

  cardGrid.innerHTML = isolatedGroups.map((groupItem) => {
    const isBanned = Boolean(groupItem.banned);
    const isActive = !isBanned;
    const cfg = normalizeGroupConfigForUi(appState.currentGroupConfigsMap[groupItem.jid] || {});

    const activeFeatureChips = !isPrivateMode
      ? featureBadgeSpecs
          .filter(([key]) => Boolean(cfg[key]))
          .map(([, label, cls]) => `<span class="px-1.5 py-0.5 rounded border font-mono-code text-[9px] font-semibold ${cls}">${label}</span>`)
          .join('')
      : '';

    const activeChipsRowHtml = activeFeatureChips
      ? `<div class="flex flex-wrap items-center gap-1">${activeFeatureChips}</div>`
      : '';

    const visualConfigBtnHtml = isPrivateMode
      ? ''
      : `<button type="button" data-jid="${escapeHtmlString(groupItem.jid)}" data-subject="${escapeHtmlString(groupItem.subject || groupItem.jid)}" onclick="openGroupVisualConfigModal(this.dataset.jid, this.dataset.subject)" class="px-2.5 py-0.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-[10px] font-semibold text-slate-200 transition-colors">Kontrol</button>`;

    return `
      <div class="bg-slate-900/40 border border-slate-800 hover:border-slate-700 rounded-xl p-3 flex flex-col justify-between gap-2.5 transition-all">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs font-bold text-white truncate">${escapeHtmlString(groupItem.subject || groupItem.jid)}</p>
            <p class="text-[10px] font-mono-code text-slate-500 truncate mt-0.5">${escapeHtmlString(groupItem.jid)}</p>
          </div>
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-950/90 border border-slate-800 text-[10px] font-mono-code text-slate-300 shrink-0">
            <strong>${Number(groupItem.participantsCount || 0)}</strong>
          </span>
        </div>
        ${activeChipsRowHtml}
        <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
          <span class="inline-flex items-center gap-1.5 text-[10px] font-semibold ${isActive ? 'text-emerald-300' : 'text-rose-300'}">
            <span class="w-1.5 h-1.5 rounded-full ${isActive ? 'bg-emerald-400' : 'bg-rose-400'}"></span>
            ${isActive ? 'Akses Bot Aktif' : 'Grup Dibanned'}
          </span>
          <div class="flex items-center gap-2 shrink-0">
            ${visualConfigBtnHtml}
            <button type="button" data-jid="${escapeHtmlString(groupItem.jid)}" onclick="updateManagedGroup(this.dataset.jid, { banned: ${!isBanned} })" title="${isActive ? 'Matikan Akses Grup' : 'Aktifkan Kembali'}" class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-all active:scale-95 ${isActive ? 'bg-emerald-500/20 border-emerald-500/40' : 'bg-rose-500/15 border-rose-500/40'}">
              <span class="inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${isActive ? 'translate-x-4 bg-emerald-400' : 'translate-x-0.5 bg-rose-400'}"></span>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// memperbarui status user pada peta relasional pemilik bot aktif
export function updateManagedUser(jid, changes) {
  getSocketClient()?.emit('manage:user:update', {
    jid,
    botOwnerId: getActiveBotOwnerKey(),
    ...changes
  });
}

// memperbarui status akses grup secara terpisah berdasarkan tipe bot aktif
export function updateManagedGroup(jid, changes) {
  getSocketClient()?.emit('manage:group:update', {
    jid,
    botType: appState.currentActiveBotType,
    botOwnerId: getActiveBotOwnerKey(),
    ...changes
  });
}

// menyinkronkan opsi kategori filter pada daftar plugin ide
function syncCategoryFilterOptions(pluginsArray) {
  const selectEl = getEl('pluginCategoryFilter');
  if (!selectEl) return;
  const currentVal = selectEl.value || 'all';
  const categories = Array.from(new Set(pluginsArray.map((pluginItem) => pluginItem.category || 'root'))).sort();
  selectEl.innerHTML = '<option value="all">Semua</option>' +
    categories.map((cat) => `<option value="${escapeHtmlString(cat)}">${escapeHtmlString(cat)}</option>`).join('');
  if (categories.includes(currentVal)) selectEl.value = currentVal;
}

// merender daftar file plugin pada tab ide khusus developer
export function renderPluginsList(pluginsArray) {
  appState.loadedPluginsCache = Array.isArray(pluginsArray) ? pluginsArray : appState.loadedPluginsCache;
  syncCategoryFilterOptions(appState.loadedPluginsCache);

  const container = getEl('pluginsFileListContainer');
  if (!container) return;
  container.innerHTML = '';

  const searchQuery = String(getEl('pluginSearchInput')?.value || '').toLowerCase();
  const selectedCategory = getEl('pluginCategoryFilter')?.value || 'all';
  const filteredPlugins = appState.loadedPluginsCache.filter((item) => {
    const matchSearch = item.fileName.toLowerCase().includes(searchQuery);
    const matchCategory = selectedCategory === 'all' || (item.category || 'root') === selectedCategory;
    return matchSearch && matchCategory;
  });

  if (filteredPlugins.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-500">Tidak ada plugin yang cocok.</p>';
    return;
  }

  filteredPlugins.forEach((pluginItem) => {
    const isEnabled = pluginItem.isEnabled !== false;
    const card = document.createElement('div');
    card.className = `flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/80 border ${isEnabled ? 'border-slate-800 hover:border-slate-700' : 'border-slate-800/50 opacity-60'} transition-all`;
    card.innerHTML = `
      <button type="button" data-file="${escapeHtmlString(pluginItem.fileName)}" onclick="selectPluginForEditing(this.dataset.file)" class="text-left flex-1 min-w-0">
        <p class="text-xs font-bold text-slate-200 font-mono-code truncate">${escapeHtmlString(pluginItem.fileName)}</p>
        <p class="text-[10px] text-slate-500 mt-0.5">${escapeHtmlString(pluginItem.category || 'root')} • ${isEnabled ? 'Aktif' : 'Nonaktif'}</p>
      </button>
      <div class="flex items-center gap-1 shrink-0">
        <button type="button" data-file="${escapeHtmlString(pluginItem.fileName)}" onclick="togglePluginActiveState(this.dataset.file)" class="px-2 py-1 rounded-lg text-[10px] font-semibold ${isEnabled ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/25' : 'bg-slate-800 text-slate-400'}">
          ${isEnabled ? 'ON' : 'OFF'}
        </button>
        <button type="button" data-file="${escapeHtmlString(pluginItem.fileName)}" onclick="deletePluginFile(this.dataset.file)" class="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-all">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
        </button>
      </div>
    `;
    container.appendChild(card);
  });
}

// menyalakan atau mematikan satu file plugin via socket
export function togglePluginActiveState(fileName) {
  getSocketClient()?.emit('plugin:toggle', { fileName });
}

// memperbarui nomor baris pada gutter kiri editor kode plugin
export function updateEditorLineNumbers() {
  const textarea = getEl('pluginCodeEditorTextarea');
  const gutter = getEl('editorLineNumbersGutter');
  if (!textarea || !gutter) return;
  const lineCount = (textarea.value || '').split('\n').length;
  gutter.textContent = Array.from({ length: lineCount }, (_, idx) => idx + 1).join('\n');
}

let lastAutoDetectedPluginLocation = '';
let isBulkPluginUploadRunning = false;

// mengekstrak path tujuan dari properti location pada kode plugin di editor
export function extractPluginLocationFromCodeClient(codeText = '') {
  const source = String(codeText || '');
  if (!source) return '';
  const match = source.match(/(?:['"`]?location['"`]?)\s*:\s*['"`]([^'"`\r\n]+)['"`]/);
  if (!match || !match[1]) return '';

  const cleaned = match[1]
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.?\//, '')
    .replace(/^plugins\//i, '')
    .replace(/\.js$/i, '')
    .replace(/^\/+|\/+$/g, '');

  return cleaned ? `${cleaned}.js` : '';
}

// menyinkronkan path input dan lencana auto-location secara langsung saat kode diedit atau ditempel
export function syncPluginLocationFromEditorCode(forceFillInput = false) {
  const textarea = getEl('pluginCodeEditorTextarea');
  const fileNameInput = getEl('pluginFileNameInput');
  const badgeEl = getEl('pluginAutoLocationBadge');
  if (!textarea) return '';

  const detectedPath = extractPluginLocationFromCodeClient(textarea.value || '');

  if (badgeEl) {
    if (detectedPath) {
      badgeEl.textContent = `Auto: ${detectedPath}`;
      badgeEl.title = `Terdeteksi dari location: plugins/${detectedPath}`;
      badgeEl.classList.remove('hidden');
    } else {
      badgeEl.classList.add('hidden');
      badgeEl.textContent = 'Auto: -';
    }
  }

  if (fileNameInput && detectedPath) {
    const currentInputVal = String(fileNameInput.value || '').trim();
    const shouldAutoFill =
      forceFillInput ||
      !currentInputVal ||
      currentInputVal === 'info/custom-command.js' ||
      currentInputVal === lastAutoDetectedPluginLocation;

    if (shouldAutoFill) {
      fileNameInput.value = detectedPath;
    }
    lastAutoDetectedPluginLocation = detectedPath;
  } else if (!detectedPath) {
    lastAutoDetectedPluginLocation = '';
  }

  return detectedPath;
}

// memasang dukungan indentasi tab, sinkronisasi scroll, dan deteksi location otomatis pada editor plugin
export function setupCodeEditorEnhancements() {
  const textarea = getEl('pluginCodeEditorTextarea');
  const gutter = getEl('editorLineNumbersGutter');
  if (!textarea || !gutter) return;

  textarea.addEventListener('input', () => {
    updateEditorLineNumbers();
    syncPluginLocationFromEditorCode(false);
  });
  textarea.addEventListener('paste', () => {
    setTimeout(() => {
      updateEditorLineNumbers();
      syncPluginLocationFromEditorCode(true);
    }, 0);
  });
  textarea.addEventListener('scroll', () => { gutter.scrollTop = textarea.scrollTop; });
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.value = `${textarea.value.substring(0, start)}  ${textarea.value.substring(end)}`;
      textarea.selectionStart = textarea.selectionEnd = start + 2;
      updateEditorLineNumbers();
    }
  });
  updateEditorLineNumbers();
  syncPluginLocationFromEditorCode(false);
}

// memilih satu file plugin untuk dibuka pada editor kode
export function selectPluginForEditing(fileName, showToast = true) {
  const found = appState.loadedPluginsCache.find((item) => item.fileName === fileName);
  if (!found) return;
  if (getEl('pluginFileNameInput')) getEl('pluginFileNameInput').value = found.fileName;
  if (getEl('pluginCodeEditorTextarea')) getEl('pluginCodeEditorTextarea').value = found.codeContent ?? '';
  lastAutoDetectedPluginLocation = extractPluginLocationFromCodeClient(found.codeContent ?? '');
  updateEditorLineNumbers();
  syncPluginLocationFromEditorCode(false);
  if (showToast) showTopToast(`Membuka ${found.fileName}`);
}

// menyiapkan template plugin esm baru lengkap dengan contoh properti location
export function prepareNewPluginTemplate() {
  if (getEl('pluginFileNameInput')) getEl('pluginFileNameInput').value = '';
  if (getEl('pluginCodeEditorTextarea')) {
    getEl('pluginCodeEditorTextarea').value =
`const run = async (m, client, { cfg }) => {
  await m.reply(\`Halo dari \${cfg.botName}! Perintah: \${m.cmd}\`);
};

export default {
  run,
  cmd: ['halo'],
  use: '',
  type: 'info',
  limit: 1,
  restrict: false,
  location: 'plugins/info/custom-command.js'
};`;
  }
  lastAutoDetectedPluginLocation = '';
  updateEditorLineNumbers();
  syncPluginLocationFromEditorCode(true);
  showTopToast('Template plugin baru siap disunting');
}

// menyimpan dan melakukan hot-reload plugin dengan deteksi otomatis properti location
export function saveAndApplyPlugin() {
  const codeContent = getEl('pluginCodeEditorTextarea')?.value || '';
  const detectedLocation = syncPluginLocationFromEditorCode(false);
  const manualFileName = getEl('pluginFileNameInput')?.value.trim() || '';
  const targetPath = manualFileName || detectedLocation;

  if (!codeContent.trim()) {
    return showTopToast('Kode plugin tidak boleh kosong', true);
  }
  if (!targetPath) {
    return showTopToast('Isi path plugin atau sertakan properti location di dalam kode', true);
  }

  const preferCodeLocation = Boolean(detectedLocation && (!manualFileName || manualFileName === detectedLocation));
  getSocketClient()?.emit('plugin:save', {
    fileName: targetPath,
    codeContent,
    preferCodeLocation
  });
}

// menghapus satu file plugin dari server
export function deletePluginFile(fileName) {
  getSocketClient()?.emit('plugin:delete', { fileName });
}

// menyalin seluruh kode dari editor plugin ke clipboard
export function copyEditorCode() {
  copyTextToClipboard(getEl('pluginCodeEditorTextarea')?.value, 'Kode Disalin', 'Editor masih kosong.');
}

// menempelkan kode dari clipboard ke editor plugin dan mengisi otomatis path dari location
export async function pasteEditorCode() {
  const textarea = getEl('pluginCodeEditorTextarea');
  if (!textarea) return;
  try {
    textarea.value = await navigator.clipboard.readText();
    updateEditorLineNumbers();
    const detected = syncPluginLocationFromEditorCode(true);
    showTopToast(detected ? `Kode ditempel • Auto path: ${detected}` : 'Code pasted from clipboard');
  } catch {
    showTopToast('Izin clipboard ditolak browser', true);
  }
}

// mengosongkan isi editor kode plugin dan reset indikator auto-location
export function clearEditorCode() {
  const textarea = getEl('pluginCodeEditorTextarea');
  if (textarea) {
    textarea.value = '';
    lastAutoDetectedPluginLocation = '';
    updateEditorLineNumbers();
    syncPluginLocationFromEditorCode(false);
    showTopToast('Editor dibersihkan');
  }
}

// menyusun laporan detail daftar plugin gagal saat bulk import untuk panel inspector
function formatBulkImportErrorReport(result) {
  const lines = [
    `=== RINGKASAN BULK IMPORT PLUGIN ===`,
    `Total Diproses : ${Number(result.totalProcessed || 0)} file`,
    `Berhasil Aktif : ${Number(result.savedCount || 0)} plugin`,
    `Gagal Dimuat   : ${Number(result.failedCount || 0)} plugin`,
    `Dilewati       : ${Number(result.skippedCount || 0)} file`
  ];

  if (Array.isArray(result.failed) && result.failed.length > 0) {
    lines.push('', '=== DAFTAR PLUGIN BERMASALAH ===');
    result.failed.forEach((item, index) => {
      const lineTag = item.lineNumber ? ` | Baris ${item.lineNumber}` : '';
      lines.push(
        `\n[${index + 1}/${result.failed.length}] ${item.targetPath || item.sourceName}`,
        `Sumber : ${item.sourceName || '-'}`,
        `Tipe   : ${item.errorType || 'PluginLoadError'}${lineTag}`,
        `Detail : ${item.errorMessage || 'Gagal memuat plugin.'}`
      );
    });
  }

  if (Array.isArray(result.succeeded) && result.succeeded.length > 0) {
    const previewSaved = result.succeeded.slice(0, 12).map((s) => `  ✓ ${s.fileName}`).join('\n');
    const moreCount = result.succeeded.length - 12;
    lines.push('', '=== PLUGIN BERHASIL DIMUAT ===', previewSaved);
    if (moreCount > 0) lines.push(`  ... dan ${moreCount} plugin lainnya.`);
  }

  return lines.join('\n');
}

// menangani pilihan multi-file .js atau arsip .zip dari input file
export function handleBulkPluginFilesSelect(event) {
  const selectedFiles = Array.from(event?.target?.files || []);
  if (event?.target) event.target.value = '';
  if (selectedFiles.length === 0) return;
  uploadBulkPluginFiles(selectedFiles);
}

// mengunggah multi-file .js dan .zip ke backend untuk ekstraksi otomatis, hot-reload, dan pelaporan error
export async function uploadBulkPluginFiles(fileList = []) {
  if (!appState.isCurrentUserAdmin) {
    showCyberToast('Akses Ditolak', 'Fitur import plugin khusus Developer.', 'danger');
    return;
  }
  if (isBulkPluginUploadRunning) {
    showCyberToast('Sedang Memproses', 'Tunggu proses import sebelumnya selesai.', 'info');
    return;
  }

  const validFiles = Array.from(fileList || []).filter((fileObj) => {
    const lower = String(fileObj?.name || '').toLowerCase();
    return lower.endsWith('.js') || lower.endsWith('.zip');
  });

  if (validFiles.length === 0) {
    showCyberToast('Format Tidak Didukung', 'Pilih file plugin (.js) atau arsip (.zip).', 'danger');
    return;
  }

  const totalBytes = validFiles.reduce((sum, f) => sum + Number(f?.size || 0), 0);
  if (totalBytes > 35 * 1024 * 1024) {
    showCyberToast('Ukuran Terlalu Besar', 'Total ukuran unggahan maksimal 35 MB per batch.', 'danger');
    return;
  }

  isBulkPluginUploadRunning = true;
  const triggerBtn = getEl('pluginBulkTriggerBtn');
  const progressWrap = getEl('pluginBulkProgressWrap');
  const progressText = getEl('pluginBulkProgressText');
  const dropzoneLabel = getEl('pluginBulkDropzoneLabel');

  if (triggerBtn) triggerBtn.disabled = true;
  if (progressWrap) progressWrap.classList.remove('hidden');
  if (progressText) progressText.textContent = `Membaca ${validFiles.length} file...`;
  if (dropzoneLabel) dropzoneLabel.textContent = 'Mengunggah & Memvalidasi...';

  try {
    const serializedFiles = [];
    for (const fileObj of validFiles) {
      const lower = String(fileObj.name || '').toLowerCase();
      if (lower.endsWith('.zip')) {
        const dataUrl = await readFileAsDataUrlPromise(fileObj);
        serializedFiles.push({
          fileName: fileObj.name,
          dataUrl
        });
      } else {
        const codeContent = await fileObj.text();
        serializedFiles.push({
          fileName: fileObj.name,
          codeContent
        });
      }
    }

    if (progressText) progressText.textContent = 'Mengekstrak, membaca location & hot-reload...';

    const response = await fetch('/api/admin/plugins/bulk-upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: serializedFiles })
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.errorMessage || `Upload gagal (HTTP ${response.status}).`);
    }

    if (Array.isArray(result.plugins)) {
      renderPluginsList(result.plugins);
    }

    const reportText = formatBulkImportErrorReport(result);
    const hasFailed = Number(result.failedCount || 0) > 0;
    updateCodeInspectorReport(reportText, hasFailed);

    if (hasFailed) {
      showCyberToast(
        'Bulk Import Selesai dengan Error',
        `${result.savedCount || 0} berhasil aktif, ${result.failedCount} gagal. Cek Inspector untuk detail.`,
        'danger'
      );
      getEl('developerErrorReportBox')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (Number(result.savedCount || 0) > 0) {
      showCyberToast(
        'Bulk Import Berhasil',
        `${result.savedCount} plugin berhasil disimpan otomatis & aktif (Hot-Reload).`,
        'success'
      );
    } else {
      showCyberToast(
        'Tidak Ada Plugin Dimuat',
        'Tidak ditemukan file plugin .js yang valid untuk diimpor.',
        'info'
      );
    }
  } catch (uploadErr) {
    updateCodeInspectorReport(`[Bulk Upload Error]\n${uploadErr.message}`, true);
    showCyberToast('Bulk Import Gagal', uploadErr.message, 'danger');
  } finally {
    isBulkPluginUploadRunning = false;
    if (triggerBtn) triggerBtn.disabled = false;
    if (progressWrap) progressWrap.classList.add('hidden');
    if (dropzoneLabel) dropzoneLabel.textContent = 'Seret / Pilih Multi .JS atau .ZIP';
  }
}

// memasang event drag-and-drop untuk area bulk upload plugin .js dan .zip
function setupPluginBulkDropzoneHandlers() {
  const zone = getEl('pluginBulkDropzone');
  if (!zone || zone.dataset.bulkDropBound === '1') return;
  zone.dataset.bulkDropBound = '1';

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
    const droppedFiles = Array.from(ev.dataTransfer?.files || []);
    if (droppedFiles.length > 0) {
      uploadBulkPluginFiles(droppedFiles);
    }
  });
}

// memperbarui kotak laporan sintaks dan runtime inspector pada tab ide
export function updateCodeInspectorReport(errorMessageText, hasError) {
  const box = getEl('developerErrorReportBox');
  const dot = getEl('inspectorIndicatorDot');
  const badge = getEl('inspectorStatusBadge');
  const viewport = getEl('inspectorTerminalViewport');
  const output = getEl('inspectorErrorDetailOutput');
  if (!box || !output) return;

  if (hasError) {
    box.className = 'rounded-xl bg-rose-950/20 border border-rose-500/40 p-3.5 sm:p-4 transition-all duration-200 space-y-2.5';
    dot.className = 'w-2 h-2 rounded-full bg-rose-500 animate-ping shrink-0';
    badge.className = 'inline-flex items-center px-2.5 py-0.5 rounded-md bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[11px] font-semibold font-mono-code shrink-0';
    badge.textContent = 'Status: Error Detected';
    viewport.className = 'rounded-lg bg-black/80 border border-rose-500/30 p-3 max-h-72 overflow-auto';
    output.className = 'text-[11px] sm:text-xs font-mono-code text-rose-300 leading-relaxed whitespace-pre-wrap break-words';
    output.textContent = errorMessageText;
  } else {
    box.className = 'rounded-xl bg-emerald-950/15 border border-emerald-500/30 p-3.5 sm:p-4 transition-all duration-200 space-y-2.5';
    dot.className = 'w-2 h-2 rounded-full bg-emerald-400 shrink-0';
    badge.className = 'inline-flex items-center px-2.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[11px] font-semibold font-mono-code shrink-0';
    badge.textContent = 'Status: Aman / Ready';
    viewport.className = 'rounded-lg bg-black/80 border border-emerald-500/20 p-3 max-h-72 overflow-auto';
    output.className = 'text-[11px] sm:text-xs font-mono-code text-emerald-300/90 leading-relaxed whitespace-pre-wrap break-words';
    output.textContent = errorMessageText || 'Belum ada error sintaks maupun runtime yang terdeteksi.';
  }
}

// membersihkan daftar log error pada panel inspector
export function clearInspectorErrorLogs() {
  appState.runtimeInspectorLogs = [];
  updateCodeInspectorReport('Belum ada error sintaks maupun runtime yang terdeteksi.', false);
  setDeveloperErrorBadge(false);
  showTopToast('Log error inspector dibersihkan');
}

// menambahkan hingga 8 error runtime terbaru pada kotak inspector plugin ide
export function pushRuntimeErrorToInspector(payload) {
  const sourceName = String(payload?.fileName || 'Plugin').trim();
  const detailText = String(payload?.errorMessage || '').trim();
  if (!detailText) return;

  appState.runtimeInspectorLogs.unshift(`[Runtime Error - ${sourceName}]\n${detailText}`);
  if (appState.runtimeInspectorLogs.length > 8) {
    appState.runtimeInspectorLogs = appState.runtimeInspectorLogs.slice(0, 8);
  }
  updateCodeInspectorReport(appState.runtimeInspectorLogs.join('\n\n'), true);
}

// mengatur visibilitas lencana tanda seru error pada menu ide di drawer
export function setDeveloperErrorBadge(isVisible) {
  const drawerBadge = getEl('drawerIdeErrorBadge');
  if (drawerBadge) drawerBadge.classList.toggle('hidden', !isVisible);
}

// menyalin seluruh isi log error dari inspector ke clipboard perangkat
export async function copyInspectorErrorLogs() {
  const viewportEl = getEl('inspectorTerminalViewport');
  const rawText = (viewportEl?.innerText || viewportEl?.textContent || '').trim();
  if (!rawText) {
    showCyberToast('Log Kosong', 'Tidak ada log error untuk disalin.', 'info');
    return;
  }

  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(rawText);
    } else {
      const tempArea = document.createElement('textarea');
      tempArea.value = rawText;
      tempArea.setAttribute('readonly', '');
      tempArea.style.position = 'fixed';
      tempArea.style.opacity = '0';
      document.body.appendChild(tempArea);
      tempArea.select();
      document.execCommand('copy');
      document.body.removeChild(tempArea);
    }
    showCyberToast('Berhasil Disalin', 'Seluruh log error inspector telah disalin.', 'success');
  } catch {
    showCyberToast('Gagal Menyalin', 'Akses clipboard ditolak oleh browser.', 'danger');
  }
}

// menyinkronkan visibilitas tombol salin & bersihkan log error sesuai status inspector saat ini
function syncInspectorCopyButtonVisibility() {
  const copyBtn = getEl('copyInspectorErrorBtn');
  const clearBtn = getEl('clearInspectorErrorBtn');
  const statusBadge = getEl('inspectorStatusBadge');
  const viewportEl = getEl('inspectorTerminalViewport');
  if (!copyBtn) return;

  const badgeText = (statusBadge?.textContent || '').toLowerCase();
  const logText = (viewportEl?.innerText || viewportEl?.textContent || '').trim().toLowerCase();
  const hasActiveError =
    badgeText.includes('error') ||
    (logText.length > 0 &&
      !logText.includes('tidak ada error') &&
      !logText.includes('belum ada error') &&
      !logText.includes('no error') &&
      !logText.includes('bersih'));

  copyBtn.classList.toggle('hidden', !hasActiveError);
  copyBtn.classList.toggle('inline-flex', hasActiveError);
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !hasActiveError);
    clearBtn.classList.toggle('inline-flex', hasActiveError);
  }
}

// menginisialisasi observer tombol salin error inspector, bulk dropzone, dan lencana error tab ide
export function initDeveloperIdeObservers() {
  setupPluginBulkDropzoneHandlers();

  if (!window._xuInspectorCopyObserverBound) {
    window._xuInspectorCopyObserverBound = true;
    const targetNodes = [getEl('inspectorStatusBadge'), getEl('inspectorTerminalViewport')].filter(Boolean);
    if (targetNodes.length > 0 && typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => syncInspectorCopyButtonVisibility());
      targetNodes.forEach((node) => {
        obs.observe(node, { childList: true, subtree: true, characterData: true });
      });
    }
    syncInspectorCopyButtonVisibility();
  }

  if (!window._xuIdeErrorBadgeBound) {
    window._xuIdeErrorBadgeBound = true;
    const devSection = getEl('workspaceDeveloperView');
    const isDeveloperViewActive = () => Boolean(devSection && !devSection.classList.contains('hidden'));
    const sock = getSocketClient();

    if (sock) {
      sock.on('plugin:error', () => {
        if (!isDeveloperViewActive()) setDeveloperErrorBadge(true);
      });
      sock.on('session:ready', (payload) => {
        const hasErrors = Array.isArray(payload?.runtimeErrors) && payload.runtimeErrors.length > 0;
        if (hasErrors && !isDeveloperViewActive()) setDeveloperErrorBadge(true);
      });
    }

    if (devSection && typeof MutationObserver !== 'undefined') {
      const viewObserver = new MutationObserver(() => {
        if (isDeveloperViewActive()) setDeveloperErrorBadge(false);
      });
      viewObserver.observe(devSection, { attributes: true, attributeFilter: ['class'] });
    }
  }
}

// mendaftarkan listener socket khusus fitur manajemen, gateway, saran fitur, backup user, dan plugin ide
export function bindManageSocketListeners() {
  const sock = getSocketClient();
  if (!sock || window._xuManageSocketBound) return;
  window._xuManageSocketBound = true;

  sock.on('suggestion:reviewed', (updatedItem) => {
    if (!updatedItem?.id) return;
    const isApproved = updatedItem.status === 'APPROVED';
    showCyberToast(
      isApproved ? `Saran Di-ACC: ${updatedItem.featureName}` : `Saran Ditolak: ${updatedItem.featureName}`,
      updatedItem.reviewReason || (isApproved ? 'Saran fitur Anda disetujui Developer.' : 'Saran fitur ditolak.'),
      isApproved ? 'success' : 'danger'
    );
    const idx = myFeatureSuggestionsCache.findIndex((s) => s.id === updatedItem.id);
    if (idx !== -1) myFeatureSuggestionsCache[idx] = updatedItem;
    else myFeatureSuggestionsCache.unshift(updatedItem);
    renderMyFeatureSuggestions();
  });

  sock.on('webhook:logs:update', (logs) => {
    if (getEl('webhookDeliveryLogsList')) {
      safeExecute(() => renderWebhookDeliveryLogs(logs), 'webhook:logs:update');
    }
  });

  sock.on('config:export:result', (res) => {
    if (!res?.isSuccess || !res.data) {
      showCyberToast('Backup Gagal', 'Gagal membuat file backup database akun Anda.', 'danger');
      return;
    }
    showUserBackupSuccessModal(res);
  });

  sock.on('config:import:result', (res) => {
    const confirmBtn = getEl('restoreBackupConfirmBtn');
    if (confirmBtn) confirmBtn.disabled = false;

    if (res?.isSuccess) {
      closeRestoreBackupModal();
      if (res.settings) {
        populateSettingsForm(res.settings, res.privateSettings || null, res.botType || '');
      }
      if (appState.lastKnownDatabaseSnapshot && res.setupMeta) {
        appState.lastKnownDatabaseSnapshot.setupMeta = res.setupMeta;
      }
      syncHomeProfileAndInstanceUI();
      showCyberToast('Restore Berhasil', 'Seluruh konfigurasi bot, grup, dan user akun Anda berhasil dipulihkan.', 'success');
    } else {
      showCyberToast('Restore Gagal', res?.errorMessage || 'File JSON tidak valid.', 'danger');
    }
  });

  sock.on('manage:users:resetLimit:result', (res) => {
    if (res?.isSuccess) {
      showCyberToast('Limit Direset', `Limit ${res.affectedCount} user berhasil direset ke ${res.defaultLimit}.`, 'success');
    }
  });

  sock.on('bot:branding:result', (res) => {
    const btn = getEl('brandingSubmitBtn');
    if (btn) btn.disabled = false;
    if (res?.isSuccess) {
      if (res.avatarUrl && getEl('brandingAvatarPreviewImg')) {
        getEl('brandingAvatarPreviewImg').src = res.avatarUrl;
      }
      clearBrandingAvatarFile();
      showCyberToast('Foto Profil Diperbarui', 'Foto profil WhatsApp bot berhasil diperbarui.', 'success');
    } else {
      showCyberToast('Gagal Update Foto', res?.errorMessage || 'Pastikan bot dalam status ONLINE.', 'danger');
    }
  });

  sock.on('ai:updated', (res) => {
    if (res?.isSuccess) {
      updateAiPersonaBadgesUI(Boolean(res.isAiEnabled));
      showCyberToast('AI Persona', `AI Persona ${res.isAiEnabled ? 'diaktifkan' : 'dinonaktifkan'}.`, 'success');
    }
  });

  sock.on('gateway:key:updated', (res) => {
    if (res?.isSuccess) {
      renderGatewayKeyUI(res.apiKey, res.apiKeyStats);
      showCyberToast('API Gateway', res.apiKey ? 'API Key baru siap digunakan.' : 'API Key telah dicabut.', res.apiKey ? 'success' : 'info');
    } else if (res && res.isSuccess === false && res.errorMessage) {
      showCyberToast('Akses Ditolak', res.errorMessage, 'danger');
      syncGatewayAndWebhookAvailability();
    }
  });

  sock.on('gateway:webhook:test:result', (res) => {
    if (res?.isSuccess) {
      showCyberToast('Webhook Aktif', `Server tujuan merespons HTTP ${res.statusCode || 200}.`, 'success');
    } else {
      showCyberToast('Webhook Gagal', res?.errorMessage || 'Tidak dapat menghubungi URL Webhook.', 'danger');
    }
  });

  sock.on('manage:group:config:data', (res) => {
    if (!res?.isSuccess || !res.jid || !res.config) return;
    const normalized = normalizeGroupConfigForUi(res.config);
    appState.currentGroupConfigsMap[res.jid] = normalized;
    if (getEl('groupCfgTargetJid')?.value === res.jid) {
      bindGroupVisualConfigModalFields(normalized);
      const syncBadge = getEl('groupCfgSyncBadge');
      if (syncBadge) syncBadge.textContent = 'Synced';
    }
    renderManagedGroupsTable();
  });

  sock.on('manage:group:config:saved', (res) => {
    if (res?.isSuccess && res.jid && res.config) {
      appState.currentGroupConfigsMap[res.jid] = normalizeGroupConfigForUi(res.config);
      renderManagedGroupsTable();
    }
  });

  sock.on('direct:result', (res) => {
    const btn = getEl('directSendSubmitBtn');
    if (btn) btn.disabled = false;
    if (res?.isSuccess) {
      if (getEl('directMessageTextarea')) getEl('directMessageTextarea').value = '';
      if (getEl('directCharCountLabel')) getEl('directCharCountLabel').textContent = '0 karakter';
      showCyberToast('Pesan Terkirim', `Pesan berhasil dikirim ke ${String(res.targetJid || '').split('@')[0]}.`, 'success');
    } else {
      showCyberToast('Gagal Mengirim', res?.errorMessage || 'Gagal mengirim pesan langsung.', 'danger');
    }
  });

  sock.on('schedule:list', (list) => {
    appState.scheduledMessagesCache = Array.isArray(list) ? list : [];
    if (getEl('scheduledMessagesCardGrid')) renderScheduledMessagesGrid();
  });

  sock.on('schedule:result', (res) => {
    if (res?.isSuccess) {
      if (getEl('schedTitleInput')) getEl('schedTitleInput').value = '';
      if (getEl('schedMessageTextarea')) getEl('schedMessageTextarea').value = '';
      showCyberToast('Jadwal Disimpan', 'Pesan terjadwal aktif dan siap dijalankan otomatis.', 'success');
    } else {
      showCyberToast('Jadwal Gagal', res?.errorMessage || 'Gagal menambahkan jadwal pesan.', 'danger');
    }
  });

  const handleCatalogRefresh = (catalogList) => {
    appState.featureCatalogCache = Array.isArray(catalogList) ? catalogList : [];
    if (getEl('featureCatalogContainer')) renderFeatureCatalogUI();
    if (appState.activeWorkspaceTab === 'commands') renderCommandDirectoryList();
    renderHomeCapabilitiesShowcase();
  };
  sock.on('catalog:update', handleCatalogRefresh);
  sock.on('catalog:data', handleCatalogRefresh);

  sock.on('broadcast:progress', (prog) => {
    const current = Number(prog?.current || 0);
    const total = Math.max(1, Number(prog?.total || 1));
    const successCount = Number(prog?.successCount || 0);
    const failedCount = Number(prog?.failedCount || 0);
    const percent = Math.min(100, Math.round((current / total) * 100));

    getEl('broadcastProgressWrapper')?.classList.remove('hidden');
    if (getEl('broadcastProgressLabel')) getEl('broadcastProgressLabel').textContent = `Mengirim ${current}/${total} grup (${percent}%)`;
    if (getEl('broadcastProgressStats')) getEl('broadcastProgressStats').textContent = `✓ ${successCount} | ✗ ${failedCount}`;
    if (getEl('broadcastProgressBarFill')) getEl('broadcastProgressBarFill').style.width = `${percent}%`;
  });

  sock.on('broadcast:result', (res) => {
    if (getEl('broadcastSendSubmitBtn')) getEl('broadcastSendSubmitBtn').disabled = false;
    if (res?.isSuccess) {
      const sent = Number(res.sentCount ?? res.successCount ?? 0);
      const total = Number(res.totalGroups ?? res.total ?? 0);
      const failed = Number(res.failedCount ?? 0);
      if (getEl('broadcastProgressLabel')) getEl('broadcastProgressLabel').textContent = `Selesai: ${sent}/${total} grup`;
      if (getEl('broadcastProgressBarFill')) getEl('broadcastProgressBarFill').style.width = '100%';
      showCyberToast('Broadcast Selesai', `Terkirim ke ${sent}/${total} grup${failed > 0 ? ` (${failed} gagal)` : ''}.`, 'success');
    } else {
      if (getEl('broadcastProgressLabel')) getEl('broadcastProgressLabel').textContent = 'Broadcast dihentikan.';
      showCyberToast('Broadcast Gagal', res?.errorMessage || 'Gagal mengirim broadcast.', 'danger');
    }
  });

  sock.on('settings:saved', () => {
    showCyberToast('Pengaturan Disimpan', 'Konfigurasi bot berhasil diperbarui.', 'success');
  });

  sock.on('bot:type:updated', (payload) => {
    if (!payload?.isSuccess) return;
    syncBotTypeWorkspaceUI(payload.botType || 'xu_bot', payload.privateSettings || null);
    syncHomeProfileAndInstanceUI();
  });

  sock.on('manage:data', (payload) => {
    if (typeof payload?.activeBotJid === 'string') {
      window._xuActiveBotJid = payload.activeBotJid;
    }
    if (payload?.groupConfigs && typeof payload.groupConfigs === 'object') {
      appState.currentGroupConfigsMap = {
        ...(appState.currentGroupConfigsMap || {}),
        ...normalizeGroupConfigsMapForUi(payload.groupConfigs)
      };
    }
    appState.managedUsersCache = Array.isArray(payload?.users) ? payload.users : [];
    appState.managedGroupsCache = Array.isArray(payload?.groups) ? payload.groups : [];
    populateGroupSelectorOptions();
    renderManagedUsersTable();
    renderManagedGroupsTable();
    window.syncSessionEntitiesMetricsUI?.();
    stopRefreshSpinSmoothly();
  });

  sock.on('manage:users:bulkResult', (res) => {
    if (res?.isSuccess) showCyberToast('Aksi Massal Selesai', `${res.count} user berhasil diperbarui sekaligus.`, 'success');
  });

  sock.on('manage:user:deleted', (payload) => {
    showCyberToast('User Dihapus', `Nomor +${payload?.number || '-'} berhasil dihapus permanen dari database.`, 'danger');
  });

  sock.on('plugin:list', (pluginsArray) => {
    if (appState.isCurrentUserAdmin && getEl('pluginsFileListContainer')) renderPluginsList(pluginsArray);
  });

  sock.on('plugin:save:result', (result) => {
    if (result.isSuccess) {
      if (result.fileName && getEl('pluginFileNameInput')) {
        getEl('pluginFileNameInput').value = result.fileName;
      }
      appState.runtimeInspectorLogs = [];
      const sourceLabel = result.detectedFrom === 'location' ? ' (Auto-Path dari location)' : '';
      updateCodeInspectorReport(`Plugin "${result.fileName}" berhasil disimpan & dimuat ulang tanpa error.${sourceLabel}`, false);
      showCyberToast('Plugin Diterapkan', `File ${result.fileName} aktif (Hot-Reload).`, 'success');
    } else {
      const lineTag = result.lineNumber ? ` (Baris ${result.lineNumber})` : '';
      const errHeader = `[${result.errorType || 'PluginError'}${lineTag}] ${result.fileName || ''}`.trim();
      updateCodeInspectorReport(`${errHeader}\n${result.errorMessage || 'Terjadi kesalahan sintaks pada plugin.'}`, true);
      showCyberToast('Validasi Gagal', 'Cek detail error pada inspector.', 'danger');
    }
  });

  sock.on('plugin:error', (payload) => {
    if (!appState.isCurrentUserAdmin) return;
    pushRuntimeErrorToInspector(payload);
  });
}

// menjaga kompatibilitas atribut html yang membaca loadedPluginsCache langsung
Object.defineProperty(window, 'loadedPluginsCache', {
  get: () => appState.loadedPluginsCache,
  set: (nextVal) => { appState.loadedPluginsCache = Array.isArray(nextVal) ? nextVal : []; },
  configurable: true
});

// mendaftarkan seluruh handler manajemen, gateway, direktori command, saran fitur, dan ide ke global window
exposeToWindow({
  syncSuggestionBotTypeUI,
  openFeatureSuggestionModal,
  closeFeatureSuggestionModal,
  switchSuggestionInputMode,
  insertPluginTemplateToSuggestion,
  copySuggestionPluginCode,
  pasteSuggestionPluginCode,
  clearSuggestionPluginCode,
  submitFeatureSuggestion,
  exportBotConfigJson,
  handleImportBotConfigFile,
  triggerResetAllUsersLimitNow,
  saveAdvancedBotSettings,
  toggleAutoReplyEditorMode,
  toggleAutoReplyMediaField,
  syncVisualRulesFromRawTextarea,
  resetAutoReplyBuilderForm,
  upsertVisualAutoReplyRule,
  editVisualAutoReplyRule,
  deleteVisualAutoReplyRule,
  applyAiPersonaPreset,
  applyGroupWelcomePreset,
  clearWebhookDeliveryLogsUI,
  exportManagedUsersToCsv,
  handleBrandingAvatarSelect,
  clearBrandingAvatarFile,
  submitBotWhatsappBranding,
  openGroupVisualConfigModal,
  saveGroupVisualConfig,
  toggleGatewayKeyVisibility,
  copyGatewayApiKey,
  generateGatewayApiKey,
  revokeGatewayApiKey,
  saveGatewayWebhookSettings,
  testGatewayWebhookUrl,
  switchGatewayMediaFields,
  clearGatewayLocalFile,
  handleGatewayLocalFileSelect,
  updateGatewayPayloadPreview,
  handleGatewayFormatChange,
  copyGatewayPreviewSnippet,
  submitGatewayTestMessage,
  applyPrivateAiPromptPreset,
  insertPrivateAiVar,
  openCommandDirectoryModal,
  closeCommandDirectoryModal,
  setCommandDirectoryCategory,
  renderCommandDirectoryList,
  selectBotEngineType,
  savePrivateBotConfigForm,
  saveBotConfigurationForm,
  setBroadcastSpeedPreset,
  sendGroupBroadcast,
  switchDirectTargetMode,
  submitDirectMessage,
  toggleScheduleTargetMode,
  updateScheduleTimeFieldsUI,
  createScheduledMessage,
  toggleBotFeatureCategory,
  renderFeatureCatalogUI,
  requestManagedEntities,
  setManagedUserFilter,
  toggleSingleManagedUserSelection,
  toggleSelectAllVisibleUsers,
  executeBulkUserAction,
  renderManagedUsersTable,
  openDeleteUserModal,
  closeDeleteUserModal,
  confirmDeleteManagedUser,
  renderManagedGroupsTable,
  updateManagedUser,
  updateManagedGroup,
  renderPluginsList,
  togglePluginActiveState,
  selectPluginForEditing,
  prepareNewPluginTemplate,
  saveAndApplyPlugin,
  deletePluginFile,
  copyEditorCode,
  pasteEditorCode,
  clearEditorCode,
  copyInspectorErrorLogs,
  clearInspectorErrorLogs,
  handleBulkPluginFilesSelect,
  uploadBulkPluginFiles,
  syncPluginLocationFromEditorCode
});
