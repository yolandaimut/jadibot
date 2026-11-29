// --- modul global floating music player & full drawer xu core untuk dashboard.html dan chat.html ---
(function initXuCoreMusicModule() {
  'use strict';

  const MUSIC_STATE_KEY_BASE = 'xu_core_music_player_state_v2';
  const OFFLINE_CACHE_NAME = 'xu-core-music-offline-v1';
  const OFFLINE_IDB_NAME = 'xu_core_music_offline_idb_v1';
  const OFFLINE_IDB_STORE = 'audio_blobs';
  const MAX_RECENT_TRACKS = 25;

  let audioElement = null;
  let isDrawerOpen = false;
  let activeDrawerTab = 'search';
  let activeSearchFilter = 'all';
  let activeDetailView = null;
  let lastSearchPayload = null;
  let suggestDebounceTimer = null;
  let lastPersistAtMs = 0;

  let trackLoadSeqId = 0;
  let pendingTrackTarget = null;
  let isLoadingAudio = false;
  let isLoadingLyrics = false;
  let pendingAutoplayResume = false;
  let isPlayingFromOfflineCache = false;
  let activeOfflineBlobUrl = '';

  let currentLyricsData = null;
  let activeLyricIndex = -1;
  let lyricScrollDebounceTimer = null;
  let lyricScrollRafId = null;
  let userLyricScrollPauseUntilMs = 0;

  let offlineIdbPromise = null;
  const trackRegistryById = new Map();
  const downloadingVideoIds = new Set();

  let musicState = {
    currentTrack: null,
    queue: [],
    queueIndex: -1,
    currentTime: 0,
    isPlaying: false,
    isShuffled: false,
    repeatMode: 'off',
    volume: 0.9,
    showTranslation: true,
    isMiniCollapsed: false,
    recentTracks: [],
    favoriteTracks: [],
    downloadedTracks: []
  };

  // --- helper escape html, js string, dan format durasi detik ---
  function escHtml(raw) {
    return String(raw ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escJsArg(raw) {
    return escHtml(String(raw ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
  }

  function formatDurationSec(secondsVal) {
    const sec = Math.max(0, Math.floor(Number(secondsVal) || 0));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function notifyUser(title, msg, variant = 'info') {
    if (typeof window.showCyberToast === 'function') {
      window.showCyberToast(title, msg, variant);
    }
  }

  function getScopedMusicStateKey() {
    const uid = String(typeof currentGoogleUserId !== 'undefined' ? currentGoogleUserId : '').trim();
    return uid ? `${MUSIC_STATE_KEY_BASE}_${uid}` : MUSIC_STATE_KEY_BASE;
  }

  // --- normalisasi & registrasi metadata lagu unik berdasarkan videoId ---
  function normalizeTrackObj(rawTrack) {
    if (!rawTrack || !rawTrack.videoId) return null;
    const videoId = String(rawTrack.videoId).trim();
    const existing = trackRegistryById.get(videoId) || {};
    const normalized = {
      videoId,
      title: String(rawTrack.title || existing.title || 'Unknown Track').trim(),
      artist: String(rawTrack.artist || existing.artist || 'Unknown Artist').trim(),
      artistId: String(rawTrack.artistId || existing.artistId || '').trim(),
      album: String(rawTrack.album || existing.album || '').trim(),
      albumId: String(rawTrack.albumId || existing.albumId || '').trim(),
      duration: String(rawTrack.duration || existing.duration || '').trim(),
      thumbnail: String(
        rawTrack.thumbnail ||
        rawTrack.thumbnails?.[rawTrack.thumbnails.length - 1]?.url ||
        existing.thumbnail ||
        `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
      ).trim()
    };
    trackRegistryById.set(videoId, normalized);
    return normalized;
  }

  function registerTracksList(tracksList) {
    if (!Array.isArray(tracksList)) return [];
    return tracksList.map((item) => normalizeTrackObj(item)).filter(Boolean);
  }

  function saveMusicStateToStorage(forceNow = false) {
    const nowMs = Date.now();
    if (!forceNow && nowMs - lastPersistAtMs < 1500) return;
    lastPersistAtMs = nowMs;
    try {
      const payload = {
        ...musicState,
        currentTime: audioElement && audioElement.src ? Number(audioElement.currentTime || 0) : Number(musicState.currentTime || 0),
        savedAt: nowMs
      };
      const serialized = JSON.stringify(payload);
      localStorage.setItem(getScopedMusicStateKey(), serialized);
      localStorage.setItem(MUSIC_STATE_KEY_BASE, serialized);
    } catch {
      // --- abaikan jika kuota localStorage penuh ---
    }
  }

  function loadMusicStateFromStorage() {
    try {
      const raw =
        localStorage.getItem(getScopedMusicStateKey()) ||
        localStorage.getItem(MUSIC_STATE_KEY_BASE) ||
        localStorage.getItem('xu_core_music_player_state_v1');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;

      musicState = {
        ...musicState,
        ...parsed,
        currentTrack: normalizeTrackObj(parsed.currentTrack),
        queue: registerTracksList(parsed.queue),
        recentTracks: registerTracksList(parsed.recentTracks).slice(0, MAX_RECENT_TRACKS),
        favoriteTracks: registerTracksList(parsed.favoriteTracks),
        downloadedTracks: registerTracksList(parsed.downloadedTracks)
      };

      if (musicState.currentTrack) {
        const matchedIdx = musicState.queue.findIndex((t) => t.videoId === musicState.currentTrack.videoId);
        if (matchedIdx !== -1) musicState.queueIndex = matchedIdx;
      }
    } catch {
      // --- abaikan json cache rusak ---
    }
  }

  // --- penyimpanan audio offline via cache storage api dengan fallback indexeddb ---
  function buildOfflineCacheKey(videoId) {
    return `${window.location.origin}/api/music/offline-audio/${encodeURIComponent(videoId)}`;
  }

  function openOfflineMusicIdb() {
    if (offlineIdbPromise) return offlineIdbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    offlineIdbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(OFFLINE_IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(OFFLINE_IDB_STORE)) {
            db.createObjectStore(OFFLINE_IDB_STORE, { keyPath: 'videoId' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return offlineIdbPromise;
  }

  async function saveAudioBlobToOfflineStorage(videoId, blobObj) {
    if (!videoId || !blobObj || !blobObj.size) return false;
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(OFFLINE_CACHE_NAME);
        const resp = new Response(blobObj, {
          headers: {
            'Content-Type': blobObj.type || 'audio/mpeg',
            'Content-Length': String(blobObj.size)
          }
        });
        await cache.put(buildOfflineCacheKey(videoId), resp);
        return true;
      } catch {
        // --- lanjut ke fallback indexeddb ---
      }
    }

    const db = await openOfflineMusicIdb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(OFFLINE_IDB_STORE, 'readwrite');
        tx.objectStore(OFFLINE_IDB_STORE).put({ videoId, blob: blobObj, savedAt: Date.now() });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function readAudioBlobFromOfflineStorage(videoId) {
    if (!videoId) return null;
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(OFFLINE_CACHE_NAME);
        const matched = await cache.match(buildOfflineCacheKey(videoId));
        if (matched) {
          const blob = await matched.blob();
          if (blob && blob.size > 0) return blob;
        }
      } catch {
        // --- lanjut cek indexeddb ---
      }
    }

    const db = await openOfflineMusicIdb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(OFFLINE_IDB_STORE, 'readonly');
        const req = tx.objectStore(OFFLINE_IDB_STORE).get(videoId);
        req.onsuccess = () => resolve(req.result?.blob || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function removeAudioBlobFromOfflineStorage(videoId) {
    if (!videoId) return;
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(OFFLINE_CACHE_NAME);
        await cache.delete(buildOfflineCacheKey(videoId));
      } catch {
        // --- abaikan error hapus cache storage ---
      }
    }

    const db = await openOfflineMusicIdb();
    if (db) {
      try {
        const tx = db.transaction(OFFLINE_IDB_STORE, 'readwrite');
        tx.objectStore(OFFLINE_IDB_STORE).delete(videoId);
      } catch {
        // --- abaikan error hapus indexeddb ---
      }
    }
  }

  function isTrackFavorited(videoId) {
    return Boolean(videoId && musicState.favoriteTracks.some((t) => t.videoId === videoId));
  }

  function isTrackDownloaded(videoId) {
    return Boolean(videoId && musicState.downloadedTracks.some((t) => t.videoId === videoId));
  }

  // --- suntikkan css animasi piringan, ritme equalizer, transisi lirik halus, dan anti-flicker ---
  function injectMusicStylesOnce() {
    if (document.getElementById('xuCoreMusicInlineStyle')) return;
    const styleEl = document.createElement('style');
    styleEl.id = 'xuCoreMusicInlineStyle';
    styleEl.textContent = `
      /* --- animasi piringan mini-player --- */
      @keyframes xuMusicDiscSpin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      .xu-music-disc-spin {
        animation: xuMusicDiscSpin 9s linear infinite;
      }
      .xu-music-disc-paused {
        animation-play-state: paused;
      }

      /* --- animasi ritme equalizer vertikal ala spotify di atas thumbnail --- */
      @keyframes xuEqBounceA {
        0%, 100% { transform: scaleY(0.28); }
        50% { transform: scaleY(1); }
      }
      @keyframes xuEqBounceB {
        0%, 100% { transform: scaleY(0.85); }
        45% { transform: scaleY(0.22); }
        80% { transform: scaleY(0.95); }
      }
      @keyframes xuEqBounceC {
        0%, 100% { transform: scaleY(0.4); }
        35% { transform: scaleY(1); }
        70% { transform: scaleY(0.3); }
      }
      .xu-eq-bar {
        width: 3px;
        height: 15px;
        border-radius: 9999px;
        background-color: var(--accent-main, #10b981);
        transform-origin: bottom center;
        will-change: transform;
        box-shadow: 0 0 8px var(--accent-glow, rgba(16, 185, 129, 0.55));
      }
      .xu-eq-b1 { animation: xuEqBounceA 0.72s ease-in-out infinite; }
      .xu-eq-b2 { animation: xuEqBounceB 0.58s ease-in-out infinite; }
      .xu-eq-b3 { animation: xuEqBounceC 0.84s ease-in-out infinite; }
      .xu-eq-b4 { animation: xuEqBounceA 0.64s ease-in-out infinite 0.18s; }
      .xu-eq-paused {
        animation-play-state: paused !important;
        transform: scaleY(0.32) !important;
        opacity: 0.72;
      }

      /* --- transisi halus anti-flicker metadata & lirik sinkron --- */
      .xu-music-stage-fade {
        transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1), transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
        will-change: opacity, transform;
      }
      .xu-music-stage-loading {
        opacity: 0.48;
        transform: scale(0.98);
      }
      .xu-lyric-row {
        transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease, color 320ms ease, background-color 320ms ease, border-color 320ms ease;
        will-change: transform, opacity;
        opacity: 0.52;
        transform: scale(0.985);
        border: 1px solid transparent;
      }
      .xu-lyric-row.xu-lyric-active {
        opacity: 1;
        transform: scale(1.03);
        color: #ffffff;
        background-color: rgba(15, 23, 42, 0.9);
        border-color: var(--accent-border, rgba(16, 185, 129, 0.35));
      }

      /* --- slider durasi & volume musik --- */
      .xu-music-range {
        -webkit-appearance: none;
        appearance: none;
        height: 4px;
        border-radius: 9999px;
        background: rgba(51, 65, 85, 0.9);
        outline: none;
      }
      .xu-music-range::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 12px;
        height: 12px;
        border-radius: 9999px;
        background: var(--accent-main, #10b981);
        cursor: pointer;
        box-shadow: 0 0 10px var(--accent-glow, rgba(16, 185, 129, 0.45));
      }
    `;
    document.head.appendChild(styleEl);
  }

  // --- bangun dom floating mini-player & full drawer layar penuh rapat ke atas ---
  function injectMusicDomContainers() {
    if (document.getElementById('xuMusicDrawerOverlay')) return;
    const isChatPage = window.XU_CORE_PAGE_CONTEXT?.page === 'chat' || Boolean(document.getElementById('communityMessagesContainer'));
    const miniPosClass = isChatPage
      ? 'bottom-[74px] left-3 right-3 sm:left-auto sm:right-5 sm:w-80'
      : 'bottom-5 left-3 right-24 sm:left-5 sm:right-auto sm:w-80';

    const wrapper = document.createElement('div');
    wrapper.id = 'xuCoreMusicRoot';
    wrapper.innerHTML = `
      <!-- --- floating mini-player pill melayang global lintas halaman --- -->
      <div id="xuMusicFloatingMiniBar" class="hidden fixed ${miniPosClass} z-[45] transition-all duration-200">
        <div id="xuMusicMiniExpanded" class="rounded-2xl bg-[#090e1a]/95 backdrop-blur-2xl border border-slate-700/90 shadow-[0_14px_38px_rgba(0,0,0,0.85)] overflow-hidden">
          <div class="h-0.5 w-full bg-slate-800/90">
            <div id="xuMusicMiniProgressFill" class="h-full accent-bg transition-all duration-200" style="width: 0%"></div>
          </div>
          <div class="px-2.5 py-2 flex items-center gap-2.5">
            <button type="button" onclick="window.XuCoreMusic.open('playing')" class="relative shrink-0">
              <img id="xuMusicMiniCover" src="" alt="Cover" class="w-10 h-10 rounded-full object-cover border accent-border xu-music-disc-spin xu-music-disc-paused bg-slate-900" />
              <span class="absolute inset-0 m-auto w-2.5 h-2.5 rounded-full bg-[#090e1a] border border-slate-700"></span>
              <span id="xuMusicMiniCoverSpinner" class="hidden absolute inset-0 rounded-full bg-black/65 items-center justify-center">
                <span class="w-4 h-4 rounded-full border-2 border-[var(--accent-main)] border-t-transparent animate-spin"></span>
              </span>
            </button>

            <button id="xuMusicMiniMetaBtn" type="button" onclick="window.XuCoreMusic.open('playing')" class="xu-music-stage-fade flex-1 min-w-0 text-left">
              <p id="xuMusicMiniTitle" class="text-xs font-bold text-white truncate">Belum ada lagu</p>
              <p id="xuMusicMiniArtist" class="text-[10px] font-mono-code text-slate-400 truncate mt-0.5">-</p>
            </button>

            <div class="flex items-center gap-1 shrink-0">
              <button id="xuMusicMiniPlayBtn" type="button" onclick="window.XuCoreMusic.togglePlay()" title="Putar / Jeda" aria-label="Putar / Jeda" class="w-8 h-8 rounded-full accent-bg text-slate-950 flex items-center justify-center transition-transform active:scale-90">
                <svg id="xuMusicMiniPlayIcon" class="w-4 h-4 translate-x-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                <span id="xuMusicMiniBtnSpinner" class="hidden w-4 h-4 rounded-full border-2 border-slate-950 border-t-transparent animate-spin"></span>
              </button>
              <button type="button" onclick="window.XuCoreMusic.next()" title="Lagu Berikutnya" aria-label="Lagu Berikutnya" class="w-7 h-7 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white flex items-center justify-center transition-colors">
                <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
              </button>
              <button type="button" onclick="window.XuCoreMusic.toggleMiniCollapse(true)" title="Kecilkan Mini Player" aria-label="Kecilkan Mini Player" class="w-7 h-7 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition-colors">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
              </button>
            </div>
          </div>
        </div>

        <button id="xuMusicMiniCollapsedBtn" type="button" onclick="window.XuCoreMusic.toggleMiniCollapse(false)" title="Tampilkan Mini Player" aria-label="Tampilkan Mini Player" class="hidden w-12 h-12 rounded-full bg-[#090e1a]/95 border-2 accent-border shadow-[0_10px_28px_rgba(0,0,0,0.85)] p-0.5 flex items-center justify-center active:scale-90 transition-transform">
          <img id="xuMusicMiniCollapsedCover" src="" alt="Musik" class="w-full h-full rounded-full object-cover xu-music-disc-spin xu-music-disc-paused" />
        </button>
      </div>

      <!-- --- full music player layar penuh menempel rapat di tepi paling atas --- -->
      <div id="xuMusicDrawerOverlay" onclick="if (event.target === this) window.XuCoreMusic.close()" class="fixed inset-0 z-[75] hidden items-start sm:items-center justify-center bg-[#070b14] sm:bg-black/80 sm:backdrop-blur-md sm:p-4">
        <div class="w-full max-w-2xl h-[100dvh] sm:h-[88vh] rounded-none sm:rounded-3xl bg-[#070b14] border-0 sm:border sm:border-slate-800/95 shadow-[0_24px_70px_rgba(0,0,0,0.95)] flex flex-col overflow-hidden">
          <!-- --- header pemutar musik rapat ke tepi atas --- -->
          <div class="shrink-0 px-4 sm:px-5 pt-[max(0.85rem,env(safe-area-inset-top))] pb-3 border-b border-slate-800/85 bg-slate-950/90 space-y-3">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                <div class="w-8 h-8 rounded-xl accent-soft-bg border accent-border accent-text flex items-center justify-center shrink-0">
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3"/></svg>
                </div>
                <div class="min-w-0">
                  <h2 class="font-heading-modern text-sm sm:text-base font-extrabold text-white tracking-wide truncate">Xu Core Music</h2>
                  <p class="text-[10px] font-mono-code text-slate-400 truncate">streaming audio from youtube</p>
                </div>
              </div>
              <button type="button" onclick="window.XuCoreMusic.close()" aria-label="Tutup Pemutar Musik" class="w-8 h-8 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white flex items-center justify-center transition-colors shrink-0">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
              </button>
            </div>

            <div class="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-900/90 border border-slate-800 text-xs">
              <button type="button" data-music-tab="search" onclick="window.XuCoreMusic.switchTab('search')" class="xu-music-tab-btn py-1.5 rounded-lg font-bold accent-bg text-slate-950 transition-all">Cari</button>
              <button type="button" data-music-tab="playing" onclick="window.XuCoreMusic.switchTab('playing')" class="xu-music-tab-btn py-1.5 rounded-lg font-semibold text-slate-400 hover:text-white transition-all">Diputar</button>
              <button type="button" data-music-tab="lyrics" onclick="window.XuCoreMusic.switchTab('lyrics')" class="xu-music-tab-btn py-1.5 rounded-lg font-semibold text-slate-400 hover:text-white transition-all">Lirik</button>
              <button type="button" data-music-tab="queue" onclick="window.XuCoreMusic.switchTab('queue')" class="xu-music-tab-btn py-1.5 rounded-lg font-semibold text-slate-400 hover:text-white transition-all">Antrean</button>
            </div>
          </div>

          <!-- --- panel 1: cari, favorit, offline, dan detail artis/album --- -->
          <div id="xuMusicTabSearch" class="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div class="shrink-0 p-3.5 sm:px-5 space-y-2.5 border-b border-slate-800/70">
              <form onsubmit="window.XuCoreMusic.submitSearch(event)" class="relative flex items-center gap-2">
                <div class="relative flex-1 min-w-0">
                  <input id="xuMusicSearchInput" oninput="window.XuCoreMusic.handleSearchInput()" type="text" autocomplete="off" placeholder="Cari lagu, artis, album, atau tempel link YouTube..." class="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900/95 border border-slate-800 focus:border-[var(--accent-main)] text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none" />
                  <svg class="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
                  <div id="xuMusicSuggestDropdown" class="hidden absolute left-0 right-0 top-full mt-1.5 rounded-xl bg-[#0b1120] border border-slate-700/90 shadow-2xl p-1 space-y-0.5 z-30 max-h-56 overflow-y-auto"></div>
                </div>
                <button type="submit" class="px-3.5 py-2.5 rounded-xl accent-bg text-slate-950 font-bold text-xs shrink-0 transition-transform active:scale-95">Cari</button>
              </form>

              <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5 text-[11px]">
                <button type="button" data-music-filter="all" onclick="window.XuCoreMusic.setSearchFilter('all')" class="xu-music-filter-btn px-3 py-1 rounded-full accent-bg text-slate-950 font-bold whitespace-nowrap shrink-0">Semua</button>
                <button type="button" data-music-filter="songs" onclick="window.XuCoreMusic.setSearchFilter('songs')" class="xu-music-filter-btn px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-slate-300 font-semibold whitespace-nowrap shrink-0">Lagu</button>
                <button type="button" data-music-filter="artists" onclick="window.XuCoreMusic.setSearchFilter('artists')" class="xu-music-filter-btn px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-slate-300 font-semibold whitespace-nowrap shrink-0">Artis</button>
                <button type="button" data-music-filter="playlists" onclick="window.XuCoreMusic.setSearchFilter('playlists')" class="xu-music-filter-btn px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-slate-300 font-semibold whitespace-nowrap shrink-0">Album &amp; Playlist</button>
                <button type="button" data-music-filter="favorites" onclick="window.XuCoreMusic.setSearchFilter('favorites')" class="xu-music-filter-btn px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-slate-300 font-semibold whitespace-nowrap shrink-0">Favorit</button>
                <button type="button" data-music-filter="offline" onclick="window.XuCoreMusic.setSearchFilter('offline')" class="xu-music-filter-btn px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-slate-300 font-semibold whitespace-nowrap shrink-0">Offline</button>
              </div>
            </div>

            <div id="xuMusicSearchBody" class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 sm:px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4"></div>
          </div>

          <!-- --- panel 2: now playing hd dengan transisi anti-flicker, favorit & download offline --- -->
          <div id="xuMusicTabPlaying" class="hidden flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-5 pt-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] flex-col items-center justify-center gap-5">
            <div id="xuMusicCoverStage" class="xu-music-stage-fade relative w-56 h-56 sm:w-64 sm:h-64 rounded-3xl overflow-hidden bg-slate-900 border border-slate-800 shadow-[0_20px_50px_rgba(0,0,0,0.75)] shrink-0">
              <img id="xuMusicFullCover" src="https://ui-avatars.com/api/?name=XC&background=0f172a&color=10b981&size=512" alt="Album Art" class="w-full h-full object-cover" />
              <span id="xuMusicOfflineModeBadge" class="hidden absolute top-3 left-3 px-2 py-0.5 rounded-full bg-emerald-500/20 backdrop-blur-md border border-emerald-400/40 text-emerald-300 font-mono-code text-[9px] font-bold uppercase">OFFLINE</span>
              <div id="xuMusicLoadingSpinner" class="hidden absolute inset-0 bg-black/65 backdrop-blur-sm flex-col items-center justify-center gap-2.5 px-4 text-center">
                <span class="w-10 h-10 rounded-full border-[3px] border-[var(--accent-main)] border-t-transparent animate-spin"></span>
                <span id="xuMusicLoadingTargetText" class="text-[11px] font-mono-code text-slate-200 truncate max-w-full">Menyiapkan audio...</span>
              </div>
            </div>

            <div id="xuMusicMainMetaWrap" class="xu-music-stage-fade w-full max-w-md flex items-center justify-between gap-3">
              <div class="min-w-0 flex-1 text-left">
                <h3 id="xuMusicFullTitle" class="font-heading-modern text-lg sm:text-xl font-extrabold text-white truncate">Pilih lagu untuk diputar</h3>
                <button id="xuMusicFullArtistBtn" type="button" onclick="window.XuCoreMusic.openCurrentTrackArtist()" class="text-xs sm:text-sm font-medium text-slate-400 hover:text-[var(--accent-main)] transition-colors truncate max-w-full block mt-0.5">-</button>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button id="xuMusicFullFavoriteBtn" type="button" onclick="window.XuCoreMusic.toggleCurrentFavorite()" title="Simpan ke Favorit" aria-label="Simpan ke Favorit" class="w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-rose-400 flex items-center justify-center transition-all active:scale-90">
                  <svg id="xuMusicFullFavoriteIcon" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"/></svg>
                </button>
                <button id="xuMusicFullDownloadBtn" type="button" onclick="window.XuCoreMusic.toggleCurrentOfflineDownload()" title="Unduh untuk Offline" aria-label="Unduh untuk Offline" class="w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-[var(--accent-main)] flex items-center justify-center transition-all active:scale-90">
                  <svg id="xuMusicFullDownloadIcon" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
                </button>
              </div>
            </div>

            <div class="w-full max-w-md space-y-1.5">
              <input id="xuMusicSeekSlider" type="range" min="0" max="100" value="0" step="0.5" oninput="window.XuCoreMusic.seekToRatio(this.value)" class="xu-music-range w-full cursor-pointer" />
              <div class="flex items-center justify-between text-[11px] font-mono-code text-slate-400">
                <span id="xuMusicCurrentTime">0:00</span>
                <span id="xuMusicTotalTime">0:00</span>
              </div>
            </div>

            <div class="flex items-center justify-center gap-4">
              <button id="xuMusicShuffleBtn" type="button" onclick="window.XuCoreMusic.toggleShuffle()" title="Acak Antrean" class="w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 flex items-center justify-center transition-colors">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
              </button>
              <button type="button" onclick="window.XuCoreMusic.prev()" title="Sebelumnya" class="w-11 h-11 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 hover:text-white flex items-center justify-center transition-all active:scale-90">
                <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
              </button>
              <button id="xuMusicFullPlayBtn" type="button" onclick="window.XuCoreMusic.togglePlay()" title="Putar / Jeda" class="w-14 h-14 rounded-full accent-bg text-slate-950 flex items-center justify-center shadow-xl accent-shadow transition-transform active:scale-90">
                <svg id="xuMusicFullPlayIcon" class="w-6 h-6 translate-x-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                <span id="xuMusicFullBtnSpinner" class="hidden w-6 h-6 rounded-full border-[2.5px] border-slate-950 border-t-transparent animate-spin"></span>
              </button>
              <button type="button" onclick="window.XuCoreMusic.next()" title="Berikutnya" class="w-11 h-11 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 hover:text-white flex items-center justify-center transition-all active:scale-90">
                <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
              </button>
              <button id="xuMusicRepeatBtn" type="button" onclick="window.XuCoreMusic.cycleRepeat()" title="Mode Ulang" class="w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 flex items-center justify-center transition-colors relative">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 1l4 4-4 4M3 11V9a4 4 0 014-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 01-4 4H3"/></svg>
                <span id="xuMusicRepeatOneBadge" class="hidden absolute -top-1 -right-1 w-4 h-4 rounded-full accent-bg text-slate-950 text-[9px] font-bold flex items-center justify-center">1</span>
              </button>
            </div>

            <div class="w-full max-w-xs flex items-center gap-2.5 text-slate-400">
              <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M11 5L6 9H2v6h4l5 4V5z"/></svg>
              <input id="xuMusicVolumeSlider" type="range" min="0" max="1" step="0.05" value="0.9" oninput="window.XuCoreMusic.setVolume(this.value)" class="xu-music-range flex-1 cursor-pointer" />
            </div>
          </div>

          <!-- --- panel 3: lirik sinkron otomatis dengan scroll terpusat halus --- -->
          <div id="xuMusicTabLyrics" class="hidden flex-1 min-h-0 flex-col overflow-hidden">
            <div class="shrink-0 px-4 sm:px-5 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2 bg-slate-950/60 text-xs">
              <span id="xuMusicLyricsSourceLabel" class="font-mono-code text-[10px] text-slate-400 truncate">Sumber: -</span>
              <div class="flex items-center gap-2 shrink-0">
                <button id="xuMusicToggleTransBtn" type="button" onclick="window.XuCoreMusic.toggleLyricsTranslation()" class="px-2.5 py-1 rounded-lg accent-soft-bg border accent-border accent-text font-bold text-[11px] transition-colors">Terjemahan: ON</button>
                <button id="xuMusicAiTranscribeBtn" type="button" onclick="window.XuCoreMusic.requestAiLyrics()" class="hidden px-2.5 py-1 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-300 font-bold text-[11px] transition-colors">Generate Lirik AI</button>
              </div>
            </div>
            <div id="xuMusicLyricsContainer" class="flex-1 min-h-0 overflow-y-auto px-5 py-8 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-3 text-center scroll-smooth"></div>
          </div>

          <!-- --- panel 4: antrean putar (queue) --- -->
          <div id="xuMusicTabQueue" class="hidden flex-1 min-h-0 flex-col overflow-hidden">
            <div class="shrink-0 px-4 sm:px-5 py-2.5 border-b border-slate-800/80 flex items-center justify-between bg-slate-950/60 text-xs">
              <span id="xuMusicQueueCountLabel" class="font-mono-code text-[11px] text-slate-300">0 lagu dalam antrean</span>
              <button type="button" onclick="window.XuCoreMusic.clearQueue()" class="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-[11px] font-bold">Kosongkan</button>
            </div>
            <div id="xuMusicQueueList" class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 sm:px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-2"></div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrapper);

    // --- tahan auto-scroll lirik sesaat bila pengguna sedang menggulir manual ---
    const lyricsBox = document.getElementById('xuMusicLyricsContainer');
    if (lyricsBox) {
      const pauseAutoScroll = () => {
        userLyricScrollPauseUntilMs = Date.now() + 2600;
      };
      lyricsBox.addEventListener('wheel', pauseAutoScroll, { passive: true });
      lyricsBox.addEventListener('touchstart', pauseAutoScroll, { passive: true });
    }
  }

  // --- inisialisasi elemen audio global & listener event ---
  function initAudioEngine() {
    if (audioElement) return;
    audioElement = new Audio();
    audioElement.preload = 'auto';
    audioElement.volume = Number(musicState.volume ?? 0.9);

    audioElement.addEventListener('play', () => {
      musicState.isPlaying = true;
      pendingAutoplayResume = false;
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      saveMusicStateToStorage(true);
    });

    audioElement.addEventListener('pause', () => {
      musicState.isPlaying = false;
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      saveMusicStateToStorage(true);
    });

    audioElement.addEventListener('timeupdate', () => {
      if (isLoadingAudio) return;
      const curr = Number(audioElement.currentTime || 0);
      const dur = Number(audioElement.duration || 0);
      musicState.currentTime = curr;

      const pct = dur > 0 ? Math.min(100, (curr / dur) * 100) : 0;
      const seekEl = document.getElementById('xuMusicSeekSlider');
      const miniFill = document.getElementById('xuMusicMiniProgressFill');
      const currEl = document.getElementById('xuMusicCurrentTime');
      const totalEl = document.getElementById('xuMusicTotalTime');

      if (seekEl && dur > 0) seekEl.value = String(pct);
      if (miniFill) miniFill.style.width = `${pct}%`;
      if (currEl) currEl.textContent = formatDurationSec(curr);
      if (totalEl && dur > 0) totalEl.textContent = formatDurationSec(dur);

      syncActiveLyricHighlight(curr);
      saveMusicStateToStorage(false);
    });

    audioElement.addEventListener('ended', () => {
      if (musicState.repeatMode === 'one') {
        audioElement.currentTime = 0;
        audioElement.play().catch(() => {});
        return;
      }
      playNextTrack(true);
    });

    audioElement.addEventListener('error', () => {
      if (isLoadingAudio) return;
      musicState.isPlaying = false;
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      notifyUser('Stream Terputus', 'Gagal memuat audio. Coba putar ulang atau pilih lagu lain.', 'danger');
    });

    const resumePendingOnce = () => {
      if (pendingAutoplayResume && audioElement && audioElement.src) {
        pendingAutoplayResume = false;
        audioElement.play().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', resumePendingOnce, { passive: true });
    window.addEventListener('keydown', resumePendingOnce, { passive: true });
    window.addEventListener('beforeunload', () => saveMusicStateToStorage(true));
  }

  // --- tunggu audio memasuki state siap (loadedmetadata/canplay) sebelum ganti ui ---
  function waitForAudioReady(targetAudio, expectedSeqId, startAtSec = 0) {
    return new Promise((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        clearTimeout(guardTimer);
        targetAudio.removeEventListener('loadedmetadata', onMeta);
        targetAudio.removeEventListener('canplay', onReady);
        targetAudio.removeEventListener('error', onError);
      };

      const finishOk = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(true);
      };

      const finishErr = (msg) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(msg));
      };

      const onMeta = () => {
        if (expectedSeqId !== trackLoadSeqId) {
          finishErr('Stale track request');
          return;
        }
        if (startAtSec > 0 && Number.isFinite(targetAudio.duration)) {
          try {
            targetAudio.currentTime = Math.min(startAtSec, Math.max(0, targetAudio.duration - 1));
          } catch {}
        }
        if (targetAudio.readyState >= 2) finishOk();
      };

      const onReady = () => {
        if (expectedSeqId !== trackLoadSeqId) {
          finishErr('Stale track request');
          return;
        }
        finishOk();
      };

      const onError = () => finishErr('Stream audio tidak dapat diputar oleh browser.');

      const guardTimer = setTimeout(() => {
        if (targetAudio.readyState >= 1) finishOk();
        else finishErr('Waktu tunggu pemuatan audio habis.');
      }, 14000);

      targetAudio.addEventListener('loadedmetadata', onMeta);
      targetAudio.addEventListener('canplay', onReady);
      targetAudio.addEventListener('error', onError);
    });
  }

  // --- perbarui metadata layar kunci browser via media session api ---
  function updateBrowserMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Xu Core Music',
        artist: track.artist || 'Unknown Artist',
        album: track.album || 'Xu Core',
        artwork: track.thumbnail ? [{ src: track.thumbnail, sizes: '512x512', type: 'image/jpeg' }] : []
      });
      navigator.mediaSession.setActionHandler('play', () => audioElement?.play().catch(() => {}));
      navigator.mediaSession.setActionHandler('pause', () => audioElement?.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => playPreviousTrack());
      navigator.mediaSession.setActionHandler('nexttrack', () => playNextTrack(false));
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (audioElement && typeof details.seekTime === 'number') {
          audioElement.currentTime = details.seekTime;
        }
      });
    } catch {
      // --- abaikan jika browser membatasi mediaSession ---
    }
  }

  // --- bangun svg ikon hati & ikon download sesuai status ---
  function getHeartIconSvg(isLiked, sizeClass = 'w-4 h-4') {
    if (isLiked) {
      return `<svg class="${sizeClass} text-rose-400" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
    }
    return `<svg class="${sizeClass}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"/></svg>`;
  }

  function getDownloadIconHtml(videoId, sizeClass = 'w-4 h-4') {
    if (downloadingVideoIds.has(videoId)) {
      return '<span class="w-3.5 h-3.5 rounded-full border-2 border-[var(--accent-main)] border-t-transparent animate-spin inline-block"></span>';
    }
    if (isTrackDownloaded(videoId)) {
      return `<svg class="${sizeClass} text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" d="M5 13l4 4L19 7"/></svg>`;
    }
    return `<svg class="${sizeClass}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>`;
  }

  // --- sinkronkan seluruh indikator equalizer, favorit, dan status download di semua daftar dom ---
  function syncAllSongRowsActiveState() {
    const activeVid = musicState.currentTrack?.videoId || '';
    const isActivelyPlaying = Boolean(musicState.isPlaying && !isLoadingAudio);

    document.querySelectorAll('[data-song-row-id]').forEach((rowEl) => {
      const vid = rowEl.getAttribute('data-song-row-id') || '';
      const isCurrent = Boolean(activeVid && vid === activeVid);
      rowEl.classList.toggle('accent-border', isCurrent);
      rowEl.classList.toggle('border-slate-800/85', !isCurrent);

      const titleEl = rowEl.querySelector('[data-song-title-id]');
      if (titleEl) {
        titleEl.classList.toggle('accent-text', isCurrent);
        titleEl.classList.toggle('text-white', !isCurrent);
      }

      const eqEl = rowEl.querySelector('[data-eq-overlay]');
      if (eqEl) {
        eqEl.classList.toggle('hidden', !isCurrent);
        eqEl.classList.toggle('flex', isCurrent);
        eqEl.querySelectorAll('.xu-eq-bar').forEach((bar) => {
          bar.classList.toggle('xu-eq-paused', !isActivelyPlaying);
        });
      }

      const favBtn = rowEl.querySelector('[data-fav-btn-id]');
      if (favBtn) {
        const liked = isTrackFavorited(vid);
        favBtn.innerHTML = getHeartIconSvg(liked, 'w-3.5 h-3.5');
        favBtn.title = liked ? 'Hapus dari Favorit' : 'Tambah ke Favorit';
      }

      const dlBtn = rowEl.querySelector('[data-dl-btn-id]');
      if (dlBtn) {
        const downloaded = isTrackDownloaded(vid);
        dlBtn.innerHTML = getDownloadIconHtml(vid, 'w-3.5 h-3.5');
        dlBtn.title = downloaded ? 'Tersimpan Offline (Ketuk untuk hapus)' : 'Simpan Offline';
      }
    });
  }

  // --- sinkronkan tampilan panel utama, mini-player, dan transisi anti-flicker ---
  function syncPlayerVisualState() {
    const track = musicState.currentTrack;
    const hasAnyVisualTrack = Boolean(track || pendingTrackTarget);
    const miniBar = document.getElementById('xuMusicFloatingMiniBar');
    const miniExp = document.getElementById('xuMusicMiniExpanded');
    const miniCol = document.getElementById('xuMusicMiniCollapsedBtn');

    if (miniBar) {
      miniBar.classList.toggle('hidden', !hasAnyVisualTrack || isDrawerOpen);
    }
    if (miniExp && miniCol) {
      miniExp.classList.toggle('hidden', Boolean(musicState.isMiniCollapsed));
      miniCol.classList.toggle('hidden', !musicState.isMiniCollapsed);
      miniCol.classList.toggle('flex', Boolean(musicState.isMiniCollapsed));
    }

    // --- tahan metadata lagu sebelumnya selama audio lagu baru belum siap agar bebas flicker ---
    const fallbackCover = 'https://ui-avatars.com/api/?name=XC&background=0f172a&color=10b981&size=512';
    const resolvedCover = track?.thumbnail || fallbackCover;

    ['xuMusicMiniCover', 'xuMusicMiniCollapsedCover', 'xuMusicFullCover'].forEach((id) => {
      const img = document.getElementById(id);
      if (img && img.src !== resolvedCover) img.src = resolvedCover;
    });

    const isSpinning = Boolean(musicState.isPlaying && !isLoadingAudio);
    ['xuMusicMiniCover', 'xuMusicMiniCollapsedCover'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('xu-music-disc-paused', !isSpinning);
    });

    const coverStage = document.getElementById('xuMusicCoverStage');
    const mainMetaWrap = document.getElementById('xuMusicMainMetaWrap');
    const miniMetaBtn = document.getElementById('xuMusicMiniMetaBtn');
    const isSwitchingTrack = Boolean(isLoadingAudio && pendingTrackTarget);

    coverStage?.classList.toggle('xu-music-stage-loading', isSwitchingTrack);
    mainMetaWrap?.classList.toggle('xu-music-stage-loading', isSwitchingTrack);
    miniMetaBtn?.classList.toggle('xu-music-stage-loading', isSwitchingTrack);

    const miniTitleEl = document.getElementById('xuMusicMiniTitle');
    const miniArtistEl = document.getElementById('xuMusicMiniArtist');
    if (miniTitleEl) {
      miniTitleEl.textContent = track?.title || (isSwitchingTrack ? 'Memuat lagu...' : 'Belum ada lagu');
    }
    if (miniArtistEl) {
      miniArtistEl.textContent = isSwitchingTrack
        ? `Menyiapkan: ${pendingTrackTarget?.title || 'audio'}...`
        : (pendingAutoplayResume ? 'Ketuk untuk melanjutkan...' : (track?.artist || '-'));
    }

    const fullTitleEl = document.getElementById('xuMusicFullTitle');
    const fullArtistBtn = document.getElementById('xuMusicFullArtistBtn');
    if (fullTitleEl) {
      fullTitleEl.textContent = track?.title || (isSwitchingTrack ? 'Menyiapkan lagu...' : 'Pilih lagu untuk diputar');
    }
    if (fullArtistBtn) {
      fullArtistBtn.textContent = track?.artist || '-';
    }

    const loadingTextEl = document.getElementById('xuMusicLoadingTargetText');
    if (loadingTextEl && pendingTrackTarget) {
      loadingTextEl.textContent = `Memuat: ${pendingTrackTarget.title}`;
    }

    const spinnerEl = document.getElementById('xuMusicLoadingSpinner');
    if (spinnerEl) {
      spinnerEl.classList.toggle('hidden', !isLoadingAudio);
      spinnerEl.classList.toggle('flex', isLoadingAudio);
    }

    const miniCoverSpinner = document.getElementById('xuMusicMiniCoverSpinner');
    if (miniCoverSpinner) {
      miniCoverSpinner.classList.toggle('hidden', !isLoadingAudio);
      miniCoverSpinner.classList.toggle('flex', isLoadingAudio);
    }

    const playSvgPath = musicState.isPlaying
      ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
      : '<path d="M8 5v14l11-7z"/>';

    const miniPlayIcon = document.getElementById('xuMusicMiniPlayIcon');
    const miniBtnSpinner = document.getElementById('xuMusicMiniBtnSpinner');
    const fullPlayIcon = document.getElementById('xuMusicFullPlayIcon');
    const fullBtnSpinner = document.getElementById('xuMusicFullBtnSpinner');

    if (miniPlayIcon && miniBtnSpinner) {
      miniPlayIcon.classList.toggle('hidden', isLoadingAudio);
      miniBtnSpinner.classList.toggle('hidden', !isLoadingAudio);
      miniPlayIcon.innerHTML = playSvgPath;
      miniPlayIcon.classList.toggle('translate-x-0.5', !musicState.isPlaying);
    }
    if (fullPlayIcon && fullBtnSpinner) {
      fullPlayIcon.classList.toggle('hidden', isLoadingAudio);
      fullBtnSpinner.classList.toggle('hidden', !isLoadingAudio);
      fullPlayIcon.innerHTML = playSvgPath;
      fullPlayIcon.classList.toggle('translate-x-0.5', !musicState.isPlaying);
    }

    const offlineBadge = document.getElementById('xuMusicOfflineModeBadge');
    if (offlineBadge) {
      offlineBadge.classList.toggle('hidden', !isPlayingFromOfflineCache || !track);
    }

    const fullFavBtn = document.getElementById('xuMusicFullFavoriteBtn');
    if (fullFavBtn) {
      const liked = Boolean(track && isTrackFavorited(track.videoId));
      fullFavBtn.innerHTML = getHeartIconSvg(liked, 'w-4 h-4');
      fullFavBtn.title = liked ? 'Hapus dari Favorit' : 'Simpan ke Favorit';
    }

    const fullDlBtn = document.getElementById('xuMusicFullDownloadBtn');
    if (fullDlBtn) {
      const vid = track?.videoId || '';
      fullDlBtn.innerHTML = getDownloadIconHtml(vid, 'w-4 h-4');
      fullDlBtn.title = isTrackDownloaded(vid) ? 'Tersimpan Offline (Ketuk untuk hapus)' : 'Unduh untuk Offline';
    }

    const shuffleBtn = document.getElementById('xuMusicShuffleBtn');
    if (shuffleBtn) {
      shuffleBtn.className = musicState.isShuffled
        ? 'w-9 h-9 rounded-full accent-soft-bg border accent-border accent-text flex items-center justify-center transition-colors'
        : 'w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 flex items-center justify-center transition-colors';
    }

    const repeatBtn = document.getElementById('xuMusicRepeatBtn');
    const repeatOneBadge = document.getElementById('xuMusicRepeatOneBadge');
    if (repeatBtn) {
      repeatBtn.className = musicState.repeatMode !== 'off'
        ? 'w-9 h-9 rounded-full accent-soft-bg border accent-border accent-text flex items-center justify-center transition-colors relative'
        : 'w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 flex items-center justify-center transition-colors relative';
    }
    if (repeatOneBadge) {
      repeatOneBadge.classList.toggle('hidden', musicState.repeatMode !== 'one');
      repeatOneBadge.classList.toggle('flex', musicState.repeatMode === 'one');
    }

    const volSlider = document.getElementById('xuMusicVolumeSlider');
    if (volSlider) volSlider.value = String(musicState.volume ?? 0.9);
  }

  // --- putar lagu dengan mekanisme anti-flicker, cek cache offline, dan lanjutkan jika lagu sama ---
  async function playTrackObject(
    rawTrackObj,
    { replaceQueue = null, startAtSec = 0, shouldAutoPlay = true, forceReload = false, switchToPlayingTab = false } = {}
  ) {
    const trackObj = normalizeTrackObj(rawTrackObj);
    if (!trackObj?.videoId) return;
    initAudioEngine();

    // --- jika lagu yang diklik adalah lagu aktif saat ini, lanjutkan dari detik terakhir tanpa reset ---
    const isSameActiveTrack =
      !forceReload &&
      musicState.currentTrack?.videoId === trackObj.videoId &&
      (!pendingTrackTarget || pendingTrackTarget.videoId === trackObj.videoId);

    if (isSameActiveTrack) {
      if (switchToPlayingTab) switchDrawerTab('playing');
      if (isLoadingAudio) return;

      if (!audioElement.src) {
        return playTrackObject(trackObj, {
          startAtSec: Number(musicState.currentTime || 0),
          shouldAutoPlay: true,
          forceReload: true,
          switchToPlayingTab
        });
      }

      if (audioElement.paused) {
        try {
          await audioElement.play();
        } catch {
          pendingAutoplayResume = true;
        }
      }
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      return;
    }

    // --- perbarui antrean secara presisi menggunakan videoId ---
    if (Array.isArray(replaceQueue) && replaceQueue.length > 0) {
      musicState.queue = registerTracksList(replaceQueue);
      const exactIdx = musicState.queue.findIndex((t) => t.videoId === trackObj.videoId);
      if (exactIdx !== -1) {
        musicState.queueIndex = exactIdx;
      } else {
        musicState.queue.unshift(trackObj);
        musicState.queueIndex = 0;
      }
    } else {
      const existingIdx = musicState.queue.findIndex((t) => t.videoId === trackObj.videoId);
      if (existingIdx !== -1) {
        musicState.queueIndex = existingIdx;
      } else {
        musicState.queue = [trackObj, ...musicState.queue].slice(0, 60);
        musicState.queueIndex = 0;
      }
    }

    // --- tampilkan loader halus & tahan metadata lama hingga stream audio siap ---
    const seqId = ++trackLoadSeqId;
    pendingTrackTarget = trackObj;
    isLoadingAudio = true;
    if (switchToPlayingTab) switchDrawerTab('playing');
    syncPlayerVisualState();

    let nextObjectUrl = '';
    try {
      let resolvedAudioSrc = '';
      let usedOffline = false;

      const cachedBlob = await readAudioBlobFromOfflineStorage(trackObj.videoId);
      if (seqId !== trackLoadSeqId) return;

      if (cachedBlob && cachedBlob.size > 0) {
        nextObjectUrl = URL.createObjectURL(cachedBlob);
        resolvedAudioSrc = nextObjectUrl;
        usedOffline = true;
      } else {
        const res = await fetch('/api/music/play', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: trackObj.videoId })
        });
        const json = await res.json().catch(() => ({}));
        if (seqId !== trackLoadSeqId) return;
        if (!res.ok || !json.status || !json.result?.streamUrl) {
          throw new Error(json.message || 'Gagal menyiapkan stream audio.');
        }
        resolvedAudioSrc = json.result.streamUrl;
      }

      if (activeOfflineBlobUrl && activeOfflineBlobUrl !== nextObjectUrl) {
        URL.revokeObjectURL(activeOfflineBlobUrl);
      }
      activeOfflineBlobUrl = nextObjectUrl;
      isPlayingFromOfflineCache = usedOffline;

      audioElement.pause();
      audioElement.src = resolvedAudioSrc;
      audioElement.load();

      await waitForAudioReady(audioElement, seqId, startAtSec);
      if (seqId !== trackLoadSeqId) return;

      // --- terapkan metadata baru serempak setelah audio ready agar bebas flicker ---
      musicState.currentTrack = trackObj;
      musicState.currentTime = startAtSec > 0 ? startAtSec : 0;
      musicState.recentTracks = [
        trackObj,
        ...musicState.recentTracks.filter((item) => item.videoId !== trackObj.videoId)
      ].slice(0, MAX_RECENT_TRACKS);

      pendingTrackTarget = null;
      isLoadingAudio = false;
      currentLyricsData = null;
      activeLyricIndex = -1;

      const dur = Number(audioElement.duration || 0);
      const curr = Number(audioElement.currentTime || 0);
      const pct = dur > 0 ? Math.min(100, (curr / dur) * 100) : 0;
      if (document.getElementById('xuMusicSeekSlider')) document.getElementById('xuMusicSeekSlider').value = String(pct);
      if (document.getElementById('xuMusicMiniProgressFill')) document.getElementById('xuMusicMiniProgressFill').style.width = `${pct}%`;
      if (document.getElementById('xuMusicCurrentTime')) document.getElementById('xuMusicCurrentTime').textContent = formatDurationSec(curr);
      if (document.getElementById('xuMusicTotalTime')) document.getElementById('xuMusicTotalTime').textContent = formatDurationSec(dur);

      updateBrowserMediaSession(trackObj);
      renderQueuePanel();
      fetchTrackLyrics(trackObj, false);
      saveMusicStateToStorage(true);

      if (shouldAutoPlay) {
        try {
          await audioElement.play();
        } catch {
          pendingAutoplayResume = true;
          musicState.isPlaying = false;
        }
      }

      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      if (activeDrawerTab === 'search' && !lastSearchPayload && !activeDetailView && activeSearchFilter === 'all') {
        renderDefaultSearchHome();
      }
    } catch (playErr) {
      if (nextObjectUrl && nextObjectUrl !== activeOfflineBlobUrl) {
        URL.revokeObjectURL(nextObjectUrl);
      }
      if (seqId !== trackLoadSeqId) return;
      pendingTrackTarget = null;
      isLoadingAudio = false;
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      notifyUser('Gagal Memutar', playErr.message, 'danger');
    }
  }

  function playNextTrack(isAutoEnd = false) {
    const queue = musicState.queue;
    if (!Array.isArray(queue) || queue.length === 0) return;

    const currentVid = pendingTrackTarget?.videoId || musicState.currentTrack?.videoId || '';
    const resolvedIdx = currentVid ? queue.findIndex((t) => t.videoId === currentVid) : musicState.queueIndex;
    const baseIdx = resolvedIdx !== -1 ? resolvedIdx : musicState.queueIndex;

    let nextIdx = baseIdx + 1;
    if (musicState.isShuffled && queue.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * queue.length);
      } while (nextIdx === baseIdx);
    } else if (nextIdx >= queue.length) {
      if (musicState.repeatMode === 'all' || !isAutoEnd) nextIdx = 0;
      else return;
    }

    playTrackObject(queue[nextIdx], { forceReload: true });
  }

  function playPreviousTrack() {
    if (!isLoadingAudio && audioElement && audioElement.currentTime > 4) {
      audioElement.currentTime = 0;
      return;
    }
    const queue = musicState.queue;
    if (!Array.isArray(queue) || queue.length === 0) return;

    const currentVid = pendingTrackTarget?.videoId || musicState.currentTrack?.videoId || '';
    const resolvedIdx = currentVid ? queue.findIndex((t) => t.videoId === currentVid) : musicState.queueIndex;
    const baseIdx = resolvedIdx !== -1 ? resolvedIdx : musicState.queueIndex;
    const prevIdx = baseIdx > 0 ? baseIdx - 1 : queue.length - 1;

    playTrackObject(queue[prevIdx], { forceReload: true });
  }

  // --- lirik sinkron dengan transisi css halus & scroll terpusat berbasis raf ---
  async function fetchTrackLyrics(trackObj, allowTranscribe = false) {
    if (!trackObj?.videoId) return;
    isLoadingLyrics = true;
    renderLyricsPanel();

    try {
      const qs = new URLSearchParams({
        id: trackObj.videoId,
        title: trackObj.title || '',
        artist: trackObj.artist || '',
        transcribe: allowTranscribe ? '1' : '0'
      });
      const res = await fetch(`/api/music/lyrics?${qs.toString()}`, { credentials: 'same-origin' });
      const json = await res.json().catch(() => ({}));
      if (musicState.currentTrack?.videoId !== trackObj.videoId) return;
      currentLyricsData = json?.result || { source: 'none', lyrics: { type: 'none', lines: [] } };
    } catch {
      currentLyricsData = { source: 'none', lyrics: { type: 'none', lines: [] } };
    } finally {
      isLoadingLyrics = false;
      activeLyricIndex = -1;
      renderLyricsPanel();
      if (audioElement) syncActiveLyricHighlight(Number(audioElement.currentTime || 0));
    }
  }

  function renderLyricsPanel() {
    const container = document.getElementById('xuMusicLyricsContainer');
    const sourceEl = document.getElementById('xuMusicLyricsSourceLabel');
    const transBtn = document.getElementById('xuMusicToggleTransBtn');
    const aiBtn = document.getElementById('xuMusicAiTranscribeBtn');
    if (!container) return;

    if (transBtn) {
      transBtn.textContent = musicState.showTranslation ? 'Terjemahan: ON' : 'Terjemahan: OFF';
      transBtn.className = musicState.showTranslation
        ? 'px-2.5 py-1 rounded-lg accent-soft-bg border accent-border accent-text font-bold text-[11px] transition-colors'
        : 'px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 font-semibold text-[11px] transition-colors';
    }

    if (!musicState.currentTrack) {
      if (sourceEl) sourceEl.textContent = 'Sumber: -';
      aiBtn?.classList.add('hidden');
      container.innerHTML = '<p class="text-xs font-mono-code text-slate-500 py-14">Putar lagu terlebih dahulu untuk melihat lirik.</p>';
      return;
    }

    if (isLoadingLyrics) {
      if (sourceEl) sourceEl.textContent = 'Memuat lirik & terjemahan...';
      aiBtn?.classList.add('hidden');
      container.innerHTML = '<div class="py-16 flex flex-col items-center gap-3"><span class="w-7 h-7 rounded-full border-2 border-[var(--accent-main)] border-t-transparent animate-spin"></span><p class="text-xs font-mono-code text-slate-400">Mencari lirik sinkron...</p></div>';
      return;
    }

    const lines = currentLyricsData?.lyrics?.lines || [];
    const sourceName = currentLyricsData?.source || 'none';
    if (sourceEl) sourceEl.textContent = `Sumber: ${sourceName.toUpperCase()}`;

    if (lines.length === 0) {
      aiBtn?.classList.remove('hidden');
      container.innerHTML = `
        <div class="py-12 space-y-3">
          <p class="text-xs font-mono-code text-slate-400">Lirik belum tersedia di database LRCLIB.</p>
          <button type="button" onclick="window.XuCoreMusic.requestAiLyrics()" class="px-4 py-2 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-300 font-bold text-xs transition-all active:scale-95">
            Generate Lirik AI (Transcribe)
          </button>
        </div>
      `;
      return;
    }

    aiBtn?.classList.add('hidden');
    container.innerHTML = lines.map((line, idx) => {
      const canSeek = typeof line.time === 'number' && line.time >= 0;
      const transHtml = musicState.showTranslation && line.translation
        ? `<p class="text-xs text-slate-400 mt-1 font-normal leading-snug">${escHtml(line.translation)}</p>`
        : '';
      return `
        <div data-lyric-idx="${idx}" ${canSeek ? `onclick="window.XuCoreMusic.seekToSeconds(${line.time})"` : ''} class="xu-lyric-row px-3.5 py-2.5 rounded-2xl ${canSeek ? 'cursor-pointer hover:bg-slate-900/60' : ''} text-slate-300 text-[15px] font-bold">
          <p class="leading-snug">${escHtml(line.text || '• • •')}</p>
          ${transHtml}
        </div>
      `;
    }).join('');
  }

  function syncActiveLyricHighlight(currentSec) {
    if (currentLyricsData?.lyrics?.type !== 'synced') return;
    const lines = currentLyricsData.lyrics.lines || [];
    if (lines.length === 0) return;

    let nextIdx = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (currentSec + 0.18 >= Number(lines[i].time || 0)) nextIdx = i;
      else break;
    }

    if (nextIdx === activeLyricIndex) return;
    activeLyricIndex = nextIdx;

    const container = document.getElementById('xuMusicLyricsContainer');
    if (!container) return;

    let activeRowEl = null;
    container.querySelectorAll('.xu-lyric-row').forEach((row) => {
      const idx = Number(row.getAttribute('data-lyric-idx'));
      const isCurrent = idx === activeLyricIndex;
      row.classList.toggle('xu-lyric-active', isCurrent);
      if (isCurrent) activeRowEl = row;
    });

    if (activeRowEl && activeDrawerTab === 'lyrics' && isDrawerOpen && Date.now() > userLyricScrollPauseUntilMs) {
      if (lyricScrollDebounceTimer) clearTimeout(lyricScrollDebounceTimer);
      if (lyricScrollRafId) cancelAnimationFrame(lyricScrollRafId);

      const targetRow = activeRowEl;
      lyricScrollDebounceTimer = setTimeout(() => {
        lyricScrollRafId = requestAnimationFrame(() => {
          targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      }, 65);
    }
  }

  // --- pembangun baris lagu presisi flexbox dengan equalizer, favorit, download, dan queue ---
  function buildSongRowHtml(rawTrack, sourceListKey) {
    const track = normalizeTrackObj(rawTrack);
    if (!track) return '';
    const vid = track.videoId;
    const isCurrent = musicState.currentTrack?.videoId === vid;
    const isEqRunning = Boolean(isCurrent && musicState.isPlaying && !isLoadingAudio);
    const liked = isTrackFavorited(vid);
    const downloaded = isTrackDownloaded(vid);

    return `
      <div data-song-row-id="${escHtml(vid)}" class="w-full min-w-0 rounded-xl bg-slate-900/75 hover:bg-slate-900 border ${isCurrent ? 'accent-border' : 'border-slate-800/85'} px-2.5 py-2 flex items-center gap-2.5 transition-colors overflow-hidden">
        <button type="button" onclick="window.XuCoreMusic.playByVideoId('${escJsArg(vid)}', '${escJsArg(sourceListKey)}')" class="flex items-center gap-2.5 flex-1 min-w-0 text-left overflow-hidden">
          <div class="relative w-11 h-11 rounded-lg overflow-hidden bg-slate-950 shrink-0">
            <img src="${escHtml(track.thumbnail)}" alt="Cover" loading="lazy" class="w-full h-full object-cover" />
            <span data-eq-overlay="${escHtml(vid)}" class="${isCurrent ? 'flex' : 'hidden'} absolute inset-0 bg-black/55 items-end justify-center gap-[2.5px] pb-2.5 pointer-events-none">
              <span class="xu-eq-bar xu-eq-b1 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
              <span class="xu-eq-bar xu-eq-b2 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
              <span class="xu-eq-bar xu-eq-b3 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
              <span class="xu-eq-bar xu-eq-b4 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
            </span>
          </div>
          <div class="min-w-0 flex-1">
            <p data-song-title-id="${escHtml(vid)}" class="text-xs font-bold ${isCurrent ? 'accent-text' : 'text-white'} truncate">${escHtml(track.title)}</p>
            <p class="text-[11px] text-slate-400 truncate mt-0.5">${escHtml(track.artist)}${track.duration ? ` • ${escHtml(track.duration)}` : ''}</p>
          </div>
        </button>

        <div class="flex items-center gap-1 shrink-0">
          <button type="button" data-fav-btn-id="${escHtml(vid)}" onclick="window.XuCoreMusic.toggleFavoriteById('${escJsArg(vid)}')" title="${liked ? 'Hapus dari Favorit' : 'Tambah ke Favorit'}" aria-label="Favorit" class="w-7 h-7 rounded-lg bg-slate-950/90 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-rose-400 flex items-center justify-center shrink-0 transition-colors">
            ${getHeartIconSvg(liked, 'w-3.5 h-3.5')}
          </button>
          <button type="button" data-dl-btn-id="${escHtml(vid)}" onclick="window.XuCoreMusic.toggleOfflineById('${escJsArg(vid)}')" title="${downloaded ? 'Tersimpan Offline (Ketuk untuk hapus)' : 'Simpan Offline'}" aria-label="Simpan Offline" class="w-7 h-7 rounded-lg bg-slate-950/90 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-[var(--accent-main)] flex items-center justify-center shrink-0 transition-colors">
            ${getDownloadIconHtml(vid, 'w-3.5 h-3.5')}
          </button>
          <button type="button" onclick="window.XuCoreMusic.enqueueByVideoId('${escJsArg(vid)}')" title="Tambah ke Antrean" aria-label="Tambah ke Antrean" class="w-7 h-7 rounded-lg bg-slate-950/90 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-[var(--accent-main)] flex items-center justify-center shrink-0 transition-colors">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 4v16m8-8H4"/></svg>
          </button>
        </div>
      </div>
    `;
  }

  // --- render koleksi favorit, offline, dan beranda pencarian ---
  function renderLocalCollectionView(collectionType) {
    const body = document.getElementById('xuMusicSearchBody');
    if (!body) return;

    const query = String(document.getElementById('xuMusicSearchInput')?.value || '').trim().toLowerCase();
    const isFavorites = collectionType === 'favorites';
    const rawItems = isFavorites ? musicState.favoriteTracks : musicState.downloadedTracks;
    const filtered = query
      ? rawItems.filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(query))
      : rawItems;

    if (filtered.length === 0) {
      body.innerHTML = isFavorites
        ? '<div class="py-12 text-center space-y-2"><p class="text-sm font-bold text-slate-200">Belum Ada Lagu Favorit</p><p class="text-xs font-mono-code text-slate-500">Ketuk ikon hati pada lagu mana pun untuk menyimpannya di sini.</p></div>'
        : '<div class="py-12 text-center space-y-2"><p class="text-sm font-bold text-slate-200">Belum Ada Lagu Offline</p><p class="text-xs font-mono-code text-slate-500">Ketuk ikon unduh pada lagu untuk menyimpannya ke cache browser.</p></div>';
      return;
    }

    const firstVid = filtered[0].videoId;
    body.innerHTML = `
      <section class="space-y-3">
        <div class="flex items-center justify-between gap-2 min-w-0">
          <div class="min-w-0">
            <h3 class="text-xs font-mono-code font-bold uppercase tracking-wider text-slate-300 truncate">${isFavorites ? `Lagu Favorit (${filtered.length})` : `Tersimpan Offline (${filtered.length})`}</h3>
          </div>
          <button type="button" onclick="window.XuCoreMusic.playByVideoId('${escJsArg(firstVid)}', '${collectionType}')" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl accent-bg text-slate-950 font-bold text-xs whitespace-nowrap shrink-0 active:scale-95 transition-transform">
            Putar Semua
          </button>
        </div>
        <div class="space-y-1.5">
          ${filtered.map((track) => buildSongRowHtml(track, collectionType)).join('')}
        </div>
      </section>
    `;
  }

  function renderDefaultSearchHome() {
    if (activeSearchFilter === 'favorites' || activeSearchFilter === 'offline') {
      renderLocalCollectionView(activeSearchFilter);
      return;
    }

    const body = document.getElementById('xuMusicSearchBody');
    if (!body) return;
    if (musicState.recentTracks.length === 0) {
      body.innerHTML = '<div class="py-12 text-center space-y-2"><p class="text-sm font-bold text-slate-200">Mulai Cari Musik Favorit Anda</p><p class="text-xs font-mono-code text-slate-500">Ketik judul lagu, nama artis, atau tempel tautan YouTube di atas.</p></div>';
      return;
    }
    body.innerHTML = `
      <section class="space-y-2">
        <h3 class="text-[11px] font-mono-code font-bold uppercase tracking-wider text-slate-400">Terakhir Diputar</h3>
        <div class="space-y-1.5">
          ${musicState.recentTracks.map((track) => buildSongRowHtml(track, 'recent')).join('')}
        </div>
      </section>
    `;
  }

  async function executeMusicSearch(explicitQuery = '') {
    const input = document.getElementById('xuMusicSearchInput');
    const query = String(explicitQuery || input?.value || '').trim();
    if (input && explicitQuery) input.value = explicitQuery;
    document.getElementById('xuMusicSuggestDropdown')?.classList.add('hidden');

    if (activeSearchFilter === 'favorites' || activeSearchFilter === 'offline') {
      renderLocalCollectionView(activeSearchFilter);
      return;
    }

    if (!query) {
      activeDetailView = null;
      lastSearchPayload = null;
      renderDefaultSearchHome();
      return;
    }

    activeDetailView = null;
    const body = document.getElementById('xuMusicSearchBody');
    if (body) {
      body.innerHTML = Array(5).fill('<div class="h-14 rounded-xl bg-slate-900/70 border border-slate-800/80 animate-pulse"></div>').join('');
    }

    try {
      const qs = new URLSearchParams({ query, type: activeSearchFilter });
      const res = await fetch(`/api/music/search?${qs.toString()}`, { credentials: 'same-origin' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.status) throw new Error(json.message || 'Pencarian musik gagal.');
      const payload = json.result || { songs: [], albums: [], playlists: [], artists: [] };
      payload.songs = registerTracksList(payload.songs);
      lastSearchPayload = payload;
      renderSearchResults();
    } catch (err) {
      if (body) body.innerHTML = `<p class="text-xs font-mono-code text-rose-400 text-center py-10">${escHtml(err.message)}</p>`;
    }
  }

  function renderSearchResults() {
    const body = document.getElementById('xuMusicSearchBody');
    if (!body || !lastSearchPayload) return;

    const { songs = [], artists = [], albums = [], playlists = [] } = lastSearchPayload;
    const sections = [];

    if (artists.length > 0) {
      sections.push(`
        <section class="space-y-2 min-w-0">
          <h3 class="text-[11px] font-mono-code font-bold uppercase tracking-wider text-slate-400">Artis</h3>
          <div class="flex items-center gap-2.5 overflow-x-auto pb-1">
            ${artists.map((ar) => `
              <button type="button" onclick="window.XuCoreMusic.openArtist('${escJsArg(ar.id)}')" class="w-28 shrink-0 rounded-2xl bg-slate-900/80 hover:bg-slate-800/90 border border-slate-800 p-2.5 text-center space-y-2 transition-colors">
                <img src="${escHtml(ar.cover || '')}" alt="${escHtml(ar.title)}" loading="lazy" class="w-16 h-16 rounded-full object-cover mx-auto border border-slate-700 bg-slate-950" />
                <p class="text-[11px] font-bold text-white truncate">${escHtml(ar.title)}</p>
              </button>
            `).join('')}
          </div>
        </section>
      `);
    }

    if (songs.length > 0) {
      sections.push(`
        <section class="space-y-2 min-w-0">
          <h3 class="text-[11px] font-mono-code font-bold uppercase tracking-wider text-slate-400">Lagu (${songs.length})</h3>
          <div class="space-y-1.5">
            ${songs.map((song) => buildSongRowHtml(song, 'search')).join('')}
          </div>
        </section>
      `);
    }

    const combinedCollections = [
      ...albums.map((al) => ({ ...al, kind: al.albumType || 'Album' })),
      ...playlists.map((pl) => ({ ...pl, kind: 'Playlist' }))
    ];

    if (combinedCollections.length > 0) {
      sections.push(`
        <section class="space-y-2 min-w-0">
          <h3 class="text-[11px] font-mono-code font-bold uppercase tracking-wider text-slate-400">Album &amp; Playlist</h3>
          <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            ${combinedCollections.map((col) => `
              <button type="button" onclick="window.XuCoreMusic.openAlbum('${escJsArg(col.id)}')" class="text-left rounded-2xl bg-slate-900/80 hover:bg-slate-800/90 border border-slate-800 p-2.5 space-y-2 transition-colors min-w-0 overflow-hidden">
                <img src="${escHtml(col.cover || '')}" alt="${escHtml(col.title)}" loading="lazy" class="w-full aspect-square rounded-xl object-cover bg-slate-950" />
                <div class="min-w-0">
                  <p class="text-xs font-bold text-white truncate">${escHtml(col.title)}</p>
                  <p class="text-[10px] text-slate-400 truncate mt-0.5">${escHtml(col.kind)} • ${escHtml(col.artist || '-')}</p>
                </div>
              </button>
            `).join('')}
          </div>
        </section>
      `);
    }

    body.innerHTML = sections.length > 0
      ? sections.join('')
      : '<p class="text-xs font-mono-code text-slate-500 text-center py-12">Tidak ada hasil musik ditemukan.</p>';
  }

  // --- detail album & profil artis dengan dimensi valid dan flexbox presisi anti-overflow ---
  async function openAlbumDetail(browseId) {
    if (!browseId) return;
    switchDrawerTab('search');
    const body = document.getElementById('xuMusicSearchBody');
    if (body) body.innerHTML = '<div class="py-14 text-center text-xs font-mono-code text-slate-400 animate-pulse">Memuat daftar lagu album/playlist...</div>';

    try {
      const res = await fetch(`/api/music/album?id=${encodeURIComponent(browseId)}`, { credentials: 'same-origin' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.status) throw new Error(json.message || 'Gagal memuat album.');
      const album = json.result;
      const normalizedSongs = registerTracksList(album.songs || []);
      activeDetailView = { type: 'album', songs: normalizedSongs };

      const firstVid = normalizedSongs[0]?.videoId || '';
      if (body) {
        body.innerHTML = `
          <div class="space-y-4 min-w-0">
            <button type="button" onclick="window.XuCoreMusic.closeDetailView()" class="inline-flex items-center gap-1.5 text-xs font-semibold accent-text hover:underline">← Kembali ke hasil</button>
            <div class="w-full min-w-0 flex items-center gap-3.5 p-3.5 rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
              <img src="${escHtml(album.cover || '')}" alt="Cover" class="w-16 h-16 sm:w-20 sm:h-20 rounded-xl object-cover shrink-0 bg-slate-950" />
              <div class="min-w-0 flex-1 space-y-1.5">
                <h3 class="font-heading-modern text-sm sm:text-base font-extrabold text-white truncate">${escHtml(album.title)}</h3>
                <p class="text-[11px] font-mono-code text-slate-400 truncate">${normalizedSongs.length} lagu</p>
                ${firstVid ? `<button type="button" onclick="window.XuCoreMusic.playByVideoId('${escJsArg(firstVid)}', 'detail')" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl accent-bg text-slate-950 font-bold text-xs whitespace-nowrap active:scale-95 transition-transform">Putar Semua</button>` : ''}
              </div>
            </div>
            <div class="space-y-1.5 min-w-0">
              ${normalizedSongs.map((song) => buildSongRowHtml(song, 'detail')).join('')}
            </div>
          </div>
        `;
      }
    } catch (err) {
      if (body) body.innerHTML = `<p class="text-xs font-mono-code text-rose-400 text-center py-10">${escHtml(err.message)}</p>`;
    }
  }

  async function openArtistDetail(artistId) {
    if (!artistId) return;
    switchDrawerTab('search');
    const body = document.getElementById('xuMusicSearchBody');
    if (body) body.innerHTML = '<div class="py-14 text-center text-xs font-mono-code text-slate-400 animate-pulse">Memuat profil artis...</div>';

    try {
      const res = await fetch(`/api/music/artist?id=${encodeURIComponent(artistId)}`, { credentials: 'same-origin' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.status) throw new Error(json.message || 'Gagal memuat artis.');
      const artist = json.result;
      const normalizedSongs = registerTracksList(artist.topSongs || []);
      activeDetailView = { type: 'artist', songs: normalizedSongs };

      const albumsList = [...(artist.topAlbums || []), ...(artist.topSingles || [])].slice(0, 8);
      const firstVid = normalizedSongs[0]?.videoId || '';

      if (body) {
        body.innerHTML = `
          <div class="space-y-4 min-w-0">
            <button type="button" onclick="window.XuCoreMusic.closeDetailView()" class="inline-flex items-center gap-1.5 text-xs font-semibold accent-text hover:underline">← Kembali ke hasil</button>
            <div class="w-full min-w-0 flex items-center gap-3.5 p-3.5 rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
              <img src="${escHtml(artist.cover || '')}" alt="Artis" class="w-16 h-16 sm:w-20 sm:h-20 rounded-full object-cover shrink-0 border accent-border bg-slate-950" />
              <div class="min-w-0 flex-1 space-y-1.5">
                <h3 class="font-heading-modern text-sm sm:text-base font-extrabold text-white truncate">${escHtml(artist.name)}</h3>
                <p class="text-[11px] font-mono-code text-slate-400 truncate">${normalizedSongs.length} lagu populer</p>
                ${firstVid ? `<button type="button" onclick="window.XuCoreMusic.playByVideoId('${escJsArg(firstVid)}', 'detail')" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl accent-bg text-slate-950 font-bold text-xs whitespace-nowrap active:scale-95 transition-transform">Putar Lagu Populer</button>` : ''}
              </div>
            </div>
            ${normalizedSongs.length > 0 ? `<div class="space-y-1.5 min-w-0">${normalizedSongs.map((song) => buildSongRowHtml(song, 'detail')).join('')}</div>` : ''}
            ${albumsList.length > 0 ? `
              <section class="space-y-2 pt-2 min-w-0">
                <h4 class="text-[11px] font-mono-code font-bold uppercase tracking-wider text-slate-400">Album &amp; Single</h4>
                <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  ${albumsList.map((al) => `
                    <button type="button" onclick="window.XuCoreMusic.openAlbum('${escJsArg(al.browseId)}')" class="text-left rounded-xl bg-slate-900/80 hover:bg-slate-800 border border-slate-800 p-2 space-y-1.5 min-w-0 overflow-hidden">
                      <img src="${escHtml(al.cover || '')}" alt="${escHtml(al.name)}" loading="lazy" class="w-full aspect-square rounded-lg object-cover bg-slate-950" />
                      <p class="text-[11px] font-bold text-white truncate">${escHtml(al.name)}</p>
                    </button>
                  `).join('')}
                </div>
              </section>
            ` : ''}
          </div>
        `;
      }
    } catch (err) {
      if (body) body.innerHTML = `<p class="text-xs font-mono-code text-rose-400 text-center py-10">${escHtml(err.message)}</p>`;
    }
  }

  function renderQueuePanel() {
    const listEl = document.getElementById('xuMusicQueueList');
    const countEl = document.getElementById('xuMusicQueueCountLabel');
    if (countEl) countEl.textContent = `${musicState.queue.length} lagu dalam antrean`;
    if (!listEl) return;

    if (musicState.queue.length === 0) {
      listEl.innerHTML = '<p class="text-xs font-mono-code text-slate-500 text-center py-12">Antrean masih kosong. Tambahkan lagu dari tab Cari.</p>';
      return;
    }

    const activeVid = musicState.currentTrack?.videoId || '';
    const isEqRunning = Boolean(musicState.isPlaying && !isLoadingAudio);

    listEl.innerHTML = musicState.queue.map((track, idx) => {
      const vid = track.videoId;
      const isCurrent = vid === activeVid;
      return `
        <div data-song-row-id="${escHtml(vid)}" class="w-full min-w-0 rounded-xl bg-slate-900/80 border ${isCurrent ? 'accent-border' : 'border-slate-800/85'} px-2.5 py-2 flex items-center gap-2.5 overflow-hidden">
          <button type="button" onclick="window.XuCoreMusic.playQueueByVideoId('${escJsArg(vid)}')" class="flex items-center gap-2.5 flex-1 min-w-0 text-left overflow-hidden">
            <span class="w-5 text-center font-mono-code text-[10px] ${isCurrent ? 'accent-text font-bold' : 'text-slate-500'} shrink-0">${idx + 1}</span>
            <div class="relative w-10 h-10 rounded-lg overflow-hidden bg-slate-950 shrink-0">
              <img src="${escHtml(track.thumbnail)}" alt="Cover" class="w-full h-full object-cover" />
              <span data-eq-overlay="${escHtml(vid)}" class="${isCurrent ? 'flex' : 'hidden'} absolute inset-0 bg-black/55 items-end justify-center gap-[2px] pb-2 pointer-events-none">
                <span class="xu-eq-bar xu-eq-b1 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
                <span class="xu-eq-bar xu-eq-b2 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
                <span class="xu-eq-bar xu-eq-b3 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
              </span>
            </div>
            <div class="min-w-0 flex-1">
              <p data-song-title-id="${escHtml(vid)}" class="text-xs font-bold ${isCurrent ? 'accent-text' : 'text-white'} truncate">${escHtml(track.title)}</p>
              <p class="text-[10px] text-slate-400 truncate">${escHtml(track.artist)}</p>
            </div>
          </button>
          <button type="button" onclick="window.XuCoreMusic.removeQueueByVideoId('${escJsArg(vid)}')" title="Hapus dari Antrean" class="w-7 h-7 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 flex items-center justify-center shrink-0">✕</button>
        </div>
      `;
    }).join('');
  }

  function switchDrawerTab(tabKey) {
    activeDrawerTab = ['search', 'playing', 'lyrics', 'queue'].includes(tabKey) ? tabKey : 'search';

    const panels = {
      search: document.getElementById('xuMusicTabSearch'),
      playing: document.getElementById('xuMusicTabPlaying'),
      lyrics: document.getElementById('xuMusicTabLyrics'),
      queue: document.getElementById('xuMusicTabQueue')
    };

    for (const [key, panelEl] of Object.entries(panels)) {
      if (!panelEl) continue;
      panelEl.classList.toggle('hidden', key !== activeDrawerTab);
      panelEl.classList.toggle('flex', key === activeDrawerTab);
    }

    document.querySelectorAll('.xu-music-tab-btn').forEach((btn) => {
      const isMatched = btn.getAttribute('data-music-tab') === activeDrawerTab;
      btn.className = isMatched
        ? 'xu-music-tab-btn py-1.5 rounded-lg font-bold accent-bg text-slate-950 transition-all'
        : 'xu-music-tab-btn py-1.5 rounded-lg font-semibold text-slate-400 hover:text-white transition-all';
    });

    if (activeDrawerTab === 'lyrics') {
      renderLyricsPanel();
      if (audioElement) syncActiveLyricHighlight(Number(audioElement.currentTime || 0));
    }
    if (activeDrawerTab === 'queue') renderQueuePanel();
  }

  function getListByKey(sourceKey) {
    if (sourceKey === 'recent') return musicState.recentTracks;
    if (sourceKey === 'favorites') return musicState.favoriteTracks;
    if (sourceKey === 'offline') return musicState.downloadedTracks;
    if (sourceKey === 'detail') return activeDetailView?.songs || [];
    if (sourceKey === 'queue') return musicState.queue;
    return lastSearchPayload?.songs || [];
  }

  // --- logika toggle favorit & unduhan cache offline ---
  function toggleFavoriteByVideoId(videoId) {
    const cleanId = String(videoId || '').trim();
    if (!cleanId) return;
    const track = trackRegistryById.get(cleanId) || (musicState.currentTrack?.videoId === cleanId ? musicState.currentTrack : null);
    if (!track) return;

    const alreadyLiked = isTrackFavorited(cleanId);
    if (alreadyLiked) {
      musicState.favoriteTracks = musicState.favoriteTracks.filter((item) => item.videoId !== cleanId);
      notifyUser('Favorit', `"${track.title}" dihapus dari Favorit.`, 'info');
    } else {
      musicState.favoriteTracks = [track, ...musicState.favoriteTracks.filter((item) => item.videoId !== cleanId)];
      notifyUser('Favorit', `"${track.title}" ditambahkan ke Favorit.`, 'success');
    }

    saveMusicStateToStorage(true);
    syncPlayerVisualState();
    syncAllSongRowsActiveState();
    if (activeSearchFilter === 'favorites' && activeDrawerTab === 'search') {
      renderLocalCollectionView('favorites');
    }
  }

  async function toggleOfflineDownloadByVideoId(videoId) {
    const cleanId = String(videoId || '').trim();
    if (!cleanId || downloadingVideoIds.has(cleanId)) return;
    const track = trackRegistryById.get(cleanId) || (musicState.currentTrack?.videoId === cleanId ? musicState.currentTrack : null);
    if (!track) return;

    if (isTrackDownloaded(cleanId)) {
      await removeAudioBlobFromOfflineStorage(cleanId);
      musicState.downloadedTracks = musicState.downloadedTracks.filter((item) => item.videoId !== cleanId);
      saveMusicStateToStorage(true);
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      if (activeSearchFilter === 'offline' && activeDrawerTab === 'search') {
        renderLocalCollectionView('offline');
      }
      notifyUser('Cache Offline', `"${track.title}" dihapus dari penyimpanan offline.`, 'info');
      return;
    }

    downloadingVideoIds.add(cleanId);
    syncPlayerVisualState();
    syncAllSongRowsActiveState();
    notifyUser('Mengunduh Offline', `Menyimpan "${track.title}" ke cache browser...`, 'info');

    try {
      const prepRes = await fetch('/api/music/play', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: cleanId })
      });
      const prepJson = await prepRes.json().catch(() => ({}));
      if (!prepRes.ok || !prepJson.status || !prepJson.result?.streamUrl) {
        throw new Error(prepJson.message || 'Gagal menyiapkan stream unduhan.');
      }

      const streamRes = await fetch(prepJson.result.streamUrl, { credentials: 'same-origin' });
      if (!streamRes.ok) throw new Error(`Gagal mengunduh audio (HTTP ${streamRes.status}).`);
      const audioBlob = await streamRes.blob();
      if (!audioBlob || !audioBlob.size) throw new Error('File audio kosong.');

      const isSaved = await saveAudioBlobToOfflineStorage(cleanId, audioBlob);
      if (!isSaved) throw new Error('Browser menolak penyimpanan cache offline.');

      musicState.downloadedTracks = [
        track,
        ...musicState.downloadedTracks.filter((item) => item.videoId !== cleanId)
      ];
      saveMusicStateToStorage(true);
      notifyUser('Tersimpan Offline', `"${track.title}" siap diputar instan tanpa streaming.`, 'success');
    } catch (dlErr) {
      notifyUser('Gagal Unduh Offline', dlErr.message, 'danger');
    } finally {
      downloadingVideoIds.delete(cleanId);
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      if (activeSearchFilter === 'offline' && activeDrawerTab === 'search') {
        renderLocalCollectionView('offline');
      }
    }
  }

  // --- api publik global window.XuCoreMusic ---
  window.XuCoreMusic = {
    open(defaultTab = '') {
      isDrawerOpen = true;
      const overlay = document.getElementById('xuMusicDrawerOverlay');
      if (overlay) {
        overlay.classList.remove('hidden');
        overlay.classList.add('flex');
      }
      const nextTab = defaultTab || (musicState.currentTrack ? 'playing' : 'search');
      switchDrawerTab(nextTab);
      if (nextTab === 'search' && !lastSearchPayload && !activeDetailView) {
        renderDefaultSearchHome();
      }
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
    },

    close() {
      isDrawerOpen = false;
      const overlay = document.getElementById('xuMusicDrawerOverlay');
      if (overlay) {
        overlay.classList.add('hidden');
        overlay.classList.remove('flex');
      }
      document.getElementById('xuMusicSuggestDropdown')?.classList.add('hidden');
      syncPlayerVisualState();
    },

    switchTab: switchDrawerTab,

    setSearchFilter(filterKey) {
      activeSearchFilter = filterKey || 'all';
      activeDetailView = null;
      document.querySelectorAll('.xu-music-filter-btn').forEach((btn) => {
        const isMatched = btn.getAttribute('data-music-filter') === activeSearchFilter;
        btn.className = isMatched
          ? 'xu-music-filter-btn px-3 py-1 rounded-full accent-bg text-slate-950 font-bold whitespace-nowrap shrink-0'
          : 'xu-music-filter-btn px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-slate-300 font-semibold whitespace-nowrap shrink-0';
      });

      if (activeSearchFilter === 'favorites' || activeSearchFilter === 'offline') {
        renderLocalCollectionView(activeSearchFilter);
        return;
      }

      const currentVal = String(document.getElementById('xuMusicSearchInput')?.value || '').trim();
      if (currentVal) executeMusicSearch(currentVal);
      else renderDefaultSearchHome();
    },

    handleSearchInput() {
      clearTimeout(suggestDebounceTimer);
      const val = String(document.getElementById('xuMusicSearchInput')?.value || '').trim();
      const drop = document.getElementById('xuMusicSuggestDropdown');

      if (activeSearchFilter === 'favorites' || activeSearchFilter === 'offline') {
        drop?.classList.add('hidden');
        renderLocalCollectionView(activeSearchFilter);
        return;
      }

      if (!val || val.startsWith('http')) {
        drop?.classList.add('hidden');
        return;
      }

      suggestDebounceTimer = setTimeout(async () => {
        try {
          const res = await fetch(`/api/music/suggest?q=${encodeURIComponent(val)}`, { credentials: 'same-origin' });
          const json = await res.json().catch(() => ({}));
          const list = Array.isArray(json.suggestions) ? json.suggestions : [];
          if (!drop || list.length === 0) {
            drop?.classList.add('hidden');
            return;
          }
          drop.innerHTML = list.map((text) => `
            <button type="button" onclick="window.XuCoreMusic.pickSuggestion('${escJsArg(text)}')" class="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-xs text-slate-200 truncate transition-colors">${escHtml(text)}</button>
          `).join('');
          drop.classList.remove('hidden');
        } catch {
          drop?.classList.add('hidden');
        }
      }, 260);
    },

    pickSuggestion(queryText) {
      executeMusicSearch(queryText);
    },

    submitSearch(event) {
      if (event) event.preventDefault();
      executeMusicSearch();
    },

    playByVideoId(videoId, sourceKey = 'search') {
      const cleanId = String(videoId || '').trim();
      if (!cleanId) return;
      const list = getListByKey(sourceKey);
      const matched = list.find((item) => item.videoId === cleanId) || trackRegistryById.get(cleanId);
      if (!matched) return;
      playTrackObject(matched, {
        replaceQueue: list.length > 0 ? list : null,
        switchToPlayingTab: true
      });
    },

    enqueueByVideoId(videoId) {
      const cleanId = String(videoId || '').trim();
      const track = trackRegistryById.get(cleanId);
      if (!track) return;
      if (!musicState.queue.some((item) => item.videoId === track.videoId)) {
        musicState.queue.push(track);
        renderQueuePanel();
        saveMusicStateToStorage(true);
        notifyUser('Antrean Musik', `"${track.title}" ditambahkan ke antrean.`, 'success');
      } else {
        notifyUser('Sudah Ada', `"${track.title}" sudah ada di antrean.`, 'info');
      }
    },

    playQueueByVideoId(videoId) {
      const cleanId = String(videoId || '').trim();
      const track = musicState.queue.find((item) => item.videoId === cleanId);
      if (track) playTrackObject(track, { switchToPlayingTab: true });
    },

    removeQueueByVideoId(videoId) {
      const cleanId = String(videoId || '').trim();
      const idx = musicState.queue.findIndex((item) => item.videoId === cleanId);
      if (idx === -1) return;
      musicState.queue.splice(idx, 1);
      if (musicState.currentTrack) {
        musicState.queueIndex = musicState.queue.findIndex((item) => item.videoId === musicState.currentTrack.videoId);
      } else {
        musicState.queueIndex = -1;
      }
      renderQueuePanel();
      saveMusicStateToStorage(true);
    },

    clearQueue() {
      musicState.queue = musicState.currentTrack ? [musicState.currentTrack] : [];
      musicState.queueIndex = musicState.currentTrack ? 0 : -1;
      renderQueuePanel();
      saveMusicStateToStorage(true);
    },

    toggleFavoriteById: toggleFavoriteByVideoId,
    toggleCurrentFavorite() {
      if (musicState.currentTrack?.videoId) {
        toggleFavoriteByVideoId(musicState.currentTrack.videoId);
      }
    },

    toggleOfflineById: toggleOfflineDownloadByVideoId,
    toggleCurrentOfflineDownload() {
      if (musicState.currentTrack?.videoId) {
        toggleOfflineDownloadByVideoId(musicState.currentTrack.videoId);
      }
    },

    openAlbum: openAlbumDetail,
    openArtist: openArtistDetail,

    openCurrentTrackArtist() {
      if (musicState.currentTrack?.artistId) {
        openArtistDetail(musicState.currentTrack.artistId);
      }
    },

    closeDetailView() {
      activeDetailView = null;
      if (activeSearchFilter === 'favorites' || activeSearchFilter === 'offline') {
        renderLocalCollectionView(activeSearchFilter);
      } else if (lastSearchPayload) {
        renderSearchResults();
      } else {
        renderDefaultSearchHome();
      }
    },

    togglePlay() {
      if (isLoadingAudio) return;
      if (!musicState.currentTrack) {
        this.open('search');
        return;
      }
      initAudioEngine();
      if (!audioElement.src) {
        playTrackObject(musicState.currentTrack, {
          startAtSec: Number(musicState.currentTime || 0),
          shouldAutoPlay: true,
          forceReload: true
        });
        return;
      }
      if (audioElement.paused) {
        audioElement.play().catch(() => {});
      } else {
        audioElement.pause();
      }
    },

    next: () => playNextTrack(false),
    prev: () => playPreviousTrack(),

    seekToRatio(percentVal) {
      if (!audioElement || !audioElement.duration) return;
      audioElement.currentTime = (Number(percentVal) / 100) * audioElement.duration;
    },

    seekToSeconds(sec) {
      if (!audioElement) return;
      audioElement.currentTime = Math.max(0, Number(sec) || 0);
      if (audioElement.paused) audioElement.play().catch(() => {});
    },

    setVolume(val) {
      const clamped = Math.max(0, Math.min(1, Number(val)));
      musicState.volume = clamped;
      if (audioElement) audioElement.volume = clamped;
      saveMusicStateToStorage(true);
    },

    toggleShuffle() {
      musicState.isShuffled = !musicState.isShuffled;
      syncPlayerVisualState();
      saveMusicStateToStorage(true);
    },

    cycleRepeat() {
      const order = ['off', 'all', 'one'];
      musicState.repeatMode = order[(order.indexOf(musicState.repeatMode) + 1) % order.length];
      syncPlayerVisualState();
      saveMusicStateToStorage(true);
    },

    toggleLyricsTranslation() {
      musicState.showTranslation = !musicState.showTranslation;
      renderLyricsPanel();
      if (audioElement) syncActiveLyricHighlight(Number(audioElement.currentTime || 0));
      saveMusicStateToStorage(true);
    },

    requestAiLyrics() {
      if (!musicState.currentTrack) return;
      notifyUser('Lirik AI', 'Sedang menyusun lirik otomatis, mohon tunggu sebentar...', 'info');
      fetchTrackLyrics(musicState.currentTrack, true);
    },

    toggleMiniCollapse(isCollapsed) {
      musicState.isMiniCollapsed = Boolean(isCollapsed);
      syncPlayerVisualState();
      saveMusicStateToStorage(true);
    },

    pauseForExternalMedia() {
      if (audioElement && !audioElement.paused) {
        audioElement.pause();
      }
    }
  };

  // --- bootstrap aman saat dom siap beserta auto-resume lintas halaman ---
  function bootMusicPlayer() {
    injectMusicStylesOnce();
    injectMusicDomContainers();
    loadMusicStateFromStorage();
    initAudioEngine();
    syncPlayerVisualState();
    renderDefaultSearchHome();

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isDrawerOpen) window.XuCoreMusic.close();
    });

    if (musicState.currentTrack?.videoId) {
      const shouldResume = Boolean(musicState.isPlaying);
      playTrackObject(musicState.currentTrack, {
        startAtSec: Number(musicState.currentTime || 0),
        shouldAutoPlay: shouldResume,
        forceReload: true
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootMusicPlayer);
  } else {
    bootMusicPlayer();
  }
})();
