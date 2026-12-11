// modul global floating music player & full drawer xu core untuk dashboard.html dan chat.html
(function initXuCoreMusicModule() {
  'use strict';

  const MUSIC_STATE_KEY_BASE = 'xu_core_music_player_state_v2';
  const LYRICS_CACHE_STORAGE_KEY = 'xu_core_music_lyrics_cache_v1';
  const MAX_CACHED_LYRICS_CLIENT = 40;
  const OFFLINE_CACHE_NAME = 'xu-core-music-offline-v1';
  const OFFLINE_IDB_NAME = 'xu_core_music_offline_idb_v1';
  const OFFLINE_IDB_STORE = 'audio_blobs';
  const TEMP_CACHE_NAME = 'xu-core-music-temp-24h-v1';
  const TEMP_IDB_NAME = 'xu_core_music_temp_idb_v1';
  const TEMP_IDB_STORE = 'temp_audio_blobs';
  const TEMP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_TEMP_CACHE_ITEMS = 35;
  const PREFETCH_REMAINING_SEC = 15;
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

  let isRecoveringAudio = false;
  let playbackStuckWatchdogTimer = null;
  let lastMediaSessionPosSyncMs = 0;
  let preloadedNextAudio = null;
  let prefetchedPairKey = '';
  let plannedShuffleNextVid = '';

  let currentLyricsData = null;
  let activeLyricIndex = -1;
  let lyricScrollDebounceTimer = null;
  let lyricScrollRafId = null;
  let userLyricScrollPauseUntilMs = 0;

  let isSleepTimerMenuOpen = false;
  let sleepTimerEndAtMs = 0;
  let sleepTimerTickInterval = null;
  let sleepTimerFadeBaseVolume = null;

  let isQueueDraggingActive = false;

  let offlineIdbPromise = null;
  let tempIdbPromise = null;
  const trackRegistryById = new Map();
  const downloadingVideoIds = new Set();
  const lyricsMemoryCache = new Map();
  const inFlightTempCacheJobs = new Map();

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
    isMiniCollapsed: true,
    isMiniDismissed: false,
    recentTracks: [],
    favoriteTracks: [],
    downloadedTracks: []
  };

  // helper escape html, js string, dan format durasi mm:ss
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

  function formatDurationSec(secondsVal, padMinutes = false) {
    const sec = Math.max(0, Math.floor(Number(secondsVal) || 0));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    const minStr = padMinutes ? String(m).padStart(2, '0') : String(m);
    return `${minStr}:${String(s).padStart(2, '0')}`;
  }

  function notifyUser(title, msg, variant = 'info') {
    if (typeof window.showCyberToast === 'function') {
      window.showCyberToast(title, msg, variant);
    }
  }

  let activeMusicAccountUserId = '';

  // menentukan kunci localStorage terisolasi per akun
  function getScopedMusicStateKey() {
    let uid = String(activeMusicAccountUserId || '').trim();
    if (!uid) {
      try {
        const bootHint = JSON.parse(localStorage.getItem('xu_core_ui_boot_hint_v1') || '{}');
        uid = String(bootHint?.uid || '').trim();
      } catch {
        uid = '';
      }
    }
    if (!uid) {
      try {
        uid = String(localStorage.getItem('xu_core_last_chat_uid') || '').trim();
      } catch {
        uid = '';
      }
    }
    return uid ? `${MUSIC_STATE_KEY_BASE}_${uid}` : MUSIC_STATE_KEY_BASE;
  }

  // normalisasi dan registrasi metadata lagu unik berdasarkan videoId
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
      // abaikan jika kuota localStorage penuh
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
        isMiniCollapsed: parsed.isMiniCollapsed !== undefined ? Boolean(parsed.isMiniCollapsed) : true,
        isMiniDismissed: Boolean(parsed.isMiniDismissed),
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
      // abaikan json cache rusak
    }
  }

  // baca cache lirik klien versi terbaru yang sudah memuat terjemahan
  function readLyricsFromClientCache(videoId) {
    const cleanId = String(videoId || '').trim();
    if (!cleanId) return null;
    const memEntry = lyricsMemoryCache.get(cleanId);
    if (memEntry && Number(memEntry.translationVersion || 0) >= 2) {
      return memEntry;
    }
    try {
      const raw = localStorage.getItem(`${LYRICS_CACHE_STORAGE_KEY}_v2`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const entry = parsed?.[cleanId];
      if (entry && Number(entry.translationVersion || 0) >= 2 && entry.lyrics && Array.isArray(entry.lyrics.lines)) {
        lyricsMemoryCache.set(cleanId, entry);
        return entry;
      }
    } catch {
      // abaikan cache lirik rusak
    }
    return null;
  }

  // simpan cache lirik klien dengan penanda versi terjemahan
  function writeLyricsToClientCache(videoId, lyricsPayload) {
    const cleanId = String(videoId || '').trim();
    if (!cleanId || !lyricsPayload?.lyrics?.lines?.length) return;
    const record = {
      videoId: cleanId,
      title: lyricsPayload.title || '',
      artist: lyricsPayload.artist || '',
      lyrics: lyricsPayload.lyrics,
      translationVersion: Number(lyricsPayload.translationVersion || 2),
      cachedAt: Date.now()
    };
    lyricsMemoryCache.set(cleanId, record);

    try {
      const storageKey = `${LYRICS_CACHE_STORAGE_KEY}_v2`;
      const existing = JSON.parse(localStorage.getItem(storageKey) || '{}') || {};
      existing[cleanId] = record;
      const sortedEntries = Object.entries(existing)
        .sort((a, b) => Number(b[1]?.cachedAt || 0) - Number(a[1]?.cachedAt || 0))
        .slice(0, MAX_CACHED_LYRICS_CLIENT);
      localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(sortedEntries)));
    } catch {
      // abaikan jika kuota localStorage penuh
    }
  }

  // penyimpanan audio offline via cache storage api dengan fallback indexeddb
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
        // lanjut ke fallback indexeddb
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
        // lanjut cek indexeddb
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
        // abaikan error hapus cache storage
      }
    }

    const db = await openOfflineMusicIdb();
    if (db) {
      try {
        const tx = db.transaction(OFFLINE_IDB_STORE, 'readwrite');
        tx.objectStore(OFFLINE_IDB_STORE).delete(videoId);
      } catch {
        // abaikan error hapus indexeddb
      }
    }
  }

  // bangun url kunci unik untuk cache audio sementara 24 jam
  function buildTempCacheKey(videoId) {
    return `${window.location.origin}/api/music/temp-audio-24h/${encodeURIComponent(videoId)}`;
  }

  function openTempMusicIdb() {
    if (tempIdbPromise) return tempIdbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    tempIdbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(TEMP_IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(TEMP_IDB_STORE)) {
            db.createObjectStore(TEMP_IDB_STORE, { keyPath: 'videoId' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return tempIdbPromise;
  }

  async function saveAudioBlobToTempCache(videoId, blobObj) {
    if (!videoId || !blobObj || !blobObj.size) return false;
    const cachedAt = Date.now();

    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(TEMP_CACHE_NAME);
        const resp = new Response(blobObj, {
          headers: {
            'Content-Type': blobObj.type || 'audio/mpeg',
            'Content-Length': String(blobObj.size),
            'X-Xu-Cached-At': String(cachedAt)
          }
        });
        await cache.put(buildTempCacheKey(videoId), resp);
        return true;
      } catch {
        // lanjut ke fallback indexeddb
      }
    }

    const db = await openTempMusicIdb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(TEMP_IDB_STORE, 'readwrite');
        tx.objectStore(TEMP_IDB_STORE).put({ videoId, blob: blobObj, cachedAt });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function readAudioBlobFromTempCache(videoId) {
    if (!videoId) return null;
    const nowMs = Date.now();

    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(TEMP_CACHE_NAME);
        const keyUrl = buildTempCacheKey(videoId);
        const matched = await cache.match(keyUrl);
        if (matched) {
          const cachedAt = Number(matched.headers.get('X-Xu-Cached-At') || 0);
          if (cachedAt > 0 && nowMs - cachedAt < TEMP_CACHE_TTL_MS) {
            const blob = await matched.blob();
            if (blob && blob.size > 0) return blob;
          } else {
            await cache.delete(keyUrl);
          }
        }
      } catch {
        // lanjut cek indexeddb
      }
    }

    const db = await openTempMusicIdb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(TEMP_IDB_STORE, 'readwrite');
        const store = tx.objectStore(TEMP_IDB_STORE);
        const req = store.get(videoId);
        req.onsuccess = () => {
          const row = req.result;
          if (!row || !row.blob) {
            resolve(null);
            return;
          }
          const cachedAt = Number(row.cachedAt || 0);
          if (cachedAt > 0 && nowMs - cachedAt < TEMP_CACHE_TTL_MS && row.blob.size > 0) {
            resolve(row.blob);
          } else {
            store.delete(videoId);
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function purgeExpiredTempAudioCache() {
    const nowMs = Date.now();

    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(TEMP_CACHE_NAME);
        const keys = await cache.keys();
        const validEntries = [];

        for (const req of keys) {
          const resp = await cache.match(req);
          const cachedAt = Number(resp?.headers?.get('X-Xu-Cached-At') || 0);
          if (!cachedAt || nowMs - cachedAt >= TEMP_CACHE_TTL_MS) {
            await cache.delete(req);
          } else {
            validEntries.push({ req, cachedAt });
          }
        }

        if (validEntries.length > MAX_TEMP_CACHE_ITEMS) {
          validEntries.sort((a, b) => a.cachedAt - b.cachedAt);
          const overflowCount = validEntries.length - MAX_TEMP_CACHE_ITEMS;
          for (let i = 0; i < overflowCount; i += 1) {
            await cache.delete(validEntries[i].req);
          }
        }
      } catch {
        // abaikan error pembersihan cache storage sementara
      }
    }

    const db = await openTempMusicIdb();
    if (!db) return;
    try {
      const tx = db.transaction(TEMP_IDB_STORE, 'readwrite');
      const store = tx.objectStore(TEMP_IDB_STORE);
      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const rows = Array.isArray(allReq.result) ? allReq.result : [];
        const validRows = [];

        for (const row of rows) {
          const cachedAt = Number(row?.cachedAt || 0);
          if (!cachedAt || nowMs - cachedAt >= TEMP_CACHE_TTL_MS) {
            if (row?.videoId) store.delete(row.videoId);
          } else {
            validRows.push(row);
          }
        }

        if (validRows.length > MAX_TEMP_CACHE_ITEMS) {
          validRows.sort((a, b) => Number(a.cachedAt || 0) - Number(b.cachedAt || 0));
          const excessCount = validRows.length - MAX_TEMP_CACHE_ITEMS;
          for (let i = 0; i < excessCount; i += 1) {
            if (validRows[i]?.videoId) store.delete(validRows[i].videoId);
          }
        }
      };
    } catch {
      // abaikan error pembersihan indexeddb sementara
    }
  }

  function cacheStreamUrlToTempStorage(videoId, streamUrl) {
    const cleanId = String(videoId || '').trim();
    if (!cleanId || !streamUrl) return Promise.resolve(null);
    if (inFlightTempCacheJobs.has(cleanId)) return inFlightTempCacheJobs.get(cleanId);

    const job = (async () => {
      try {
        const res = await fetch(streamUrl, { credentials: 'same-origin' });
        if (!res.ok) return null;
        const contentType = String(res.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/html') || contentType.includes('application/json')) return null;

        const audioBlob = await res.blob();
        if (!audioBlob || audioBlob.size < 4096) return null;
        await saveAudioBlobToTempCache(cleanId, audioBlob);
        return audioBlob;
      } catch {
        return null;
      } finally {
        inFlightTempCacheJobs.delete(cleanId);
      }
    })();

    inFlightTempCacheJobs.set(cleanId, job);
    return job;
  }

  async function resolveAndCacheTrackBlob(trackObj) {
    const videoId = String(trackObj?.videoId || '').trim();
    if (!videoId) return null;

    const offlineBlob = await readAudioBlobFromOfflineStorage(videoId);
    if (offlineBlob && offlineBlob.size > 0) return offlineBlob;

    const tempBlob = await readAudioBlobFromTempCache(videoId);
    if (tempBlob && tempBlob.size > 0) return tempBlob;

    const res = await fetch('/api/music/play', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: videoId })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.status || !json.result?.streamUrl) return null;

    return cacheStreamUrlToTempStorage(videoId, json.result.streamUrl);
  }

  function isTrackFavorited(videoId) {
    return Boolean(videoId && musicState.favoriteTracks.some((t) => t.videoId === videoId));
  }

  function isTrackDownloaded(videoId) {
    return Boolean(videoId && musicState.downloadedTracks.some((t) => t.videoId === videoId));
  }

  // menyuntikkan css animasi equalizer, kinetic lyrics, docked mini player, dan koordinasi fab cs ai
  function injectMusicStylesOnce() {
    if (document.getElementById('xuCoreMusicInlineStyle')) return;
    const styleEl = document.createElement('style');
    styleEl.id = 'xuCoreMusicInlineStyle';
    styleEl.textContent = `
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
        background-color: #fafafa;
        transform-origin: bottom center;
        will-change: transform;
      }
      .xu-eq-b1 { animation: xuEqBounceA 0.72s ease-in-out infinite; }
      .xu-eq-b2 { animation: xuEqBounceB 0.58s ease-in-out infinite; }
      .xu-eq-b3 { animation: xuEqBounceC 0.84s ease-in-out infinite; }
      .xu-eq-b4 { animation: xuEqBounceA 0.64s ease-in-out infinite 0.18s; }
      .xu-eq-paused {
        animation-play-state: paused !important;
        transform: scaleY(0.32) !important;
        opacity: 0.65;
      }

      @keyframes xuLyricsFadeIn {
        from { opacity: 0; transform: translateY(10px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .xu-lyrics-fade-in {
        animation: xuLyricsFadeIn 340ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
      }
      .xu-music-stage-fade {
        transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1), transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
        will-change: opacity, transform;
      }
      .xu-music-stage-loading {
        opacity: 0.48;
        transform: scale(0.98);
      }

      #xuMusicLyricsContainer {
        scroll-behavior: auto;
        padding-top: 0.85rem !important;
        mask-image: linear-gradient(to bottom, transparent 0%, #000000 5%, #000000 90%, transparent 100%);
        -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000000 5%, #000000 90%, transparent 100%);
      }

      .xu-lyric-row {
        transform-origin: center center;
        will-change: transform, opacity, filter;
        transition:
          transform 520ms cubic-bezier(0.22, 1, 0.36, 1),
          opacity 460ms cubic-bezier(0.22, 1, 0.36, 1),
          filter 460ms cubic-bezier(0.22, 1, 0.36, 1),
          color 360ms ease,
          text-shadow 460ms ease;
        opacity: 0.35;
        transform: translate3d(0, 0, 0) scale(0.93);
        filter: blur(0.65px);
        color: rgba(203, 213, 225, 0.85);
        text-shadow: none;
        background: transparent;
        border: none;
      }
      .xu-lyric-row.xu-lyric-past {
        opacity: 0.28;
        transform: translate3d(0, -6px, 0) scale(0.92);
        filter: blur(0.95px);
      }
      .xu-lyric-row.xu-lyric-future {
        opacity: 0.35;
        transform: translate3d(0, 6px, 0) scale(0.93);
        filter: blur(0.65px);
      }
      .xu-lyric-row.xu-lyric-near {
        opacity: 0.48;
        filter: blur(0.3px);
      }
      .xu-lyric-row.xu-lyric-past.xu-lyric-near { transform: translate3d(0, -2px, 0) scale(0.96); }
      .xu-lyric-row.xu-lyric-future.xu-lyric-near { transform: translate3d(0, 2px, 0) scale(0.96); }
      .xu-lyric-row:hover:not(.xu-lyric-active) { opacity: 0.72; filter: blur(0px); }
      .xu-lyric-row.xu-lyric-active {
        opacity: 1 !important;
        transform: translate3d(0, 0, 0) scale(1.05) !important;
        filter: blur(0px) !important;
        color: #ffffff !important;
        text-shadow: 0 0 18px rgba(255, 255, 255, 0.55), 0 0 34px rgba(255, 255, 255, 0.28);
      }
      .xu-lyric-row.xu-lyric-plain {
        opacity: 0.9;
        transform: none;
        filter: none;
        color: #f1f5f9;
      }
      .xu-lyric-trans {
        transition: opacity 380ms ease, color 380ms ease;
        opacity: 0.55;
        color: rgba(148, 163, 184, 0.9);
      }
      .xu-lyric-row.xu-lyric-active .xu-lyric-trans {
        opacity: 0.92;
        color: rgba(226, 232, 240, 0.92);
        text-shadow: 0 0 12px rgba(255, 255, 255, 0.25);
      }

      .xu-queue-drag-handle {
        touch-action: none;
        cursor: grab;
      }
      .xu-queue-item-dragging {
        opacity: 0.96;
        transform: scale(1.015);
        background-color: rgba(30, 41, 59, 0.95) !important;
        border-color: #fafafa !important;
        box-shadow: 0 14px 32px rgba(0, 0, 0, 0.65);
        position: relative;
        z-index: 20;
      }

      .xu-music-range {
        -webkit-appearance: none;
        appearance: none;
        height: 4px;
        border-radius: 9999px;
        background: rgba(63, 63, 70, 0.88);
        outline: none;
      }
      .xu-music-range::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 11px;
        height: 11px;
        border-radius: 9999px;
        background: #ffffff;
        cursor: pointer;
        box-shadow: 0 0 8px rgba(255, 255, 255, 0.45);
      }

      /* overlay full music drawer solid penuh agar dashboard tidak tembus */
      #xuMusicDrawerOverlay {
        position: fixed !important;
        inset: 0 !important;
        z-index: 90 !important;
        background-color: #070b14 !important;
      }
      #xuMusicDrawerOverlay.hidden {
        display: none !important;
      }
      #xuMusicDrawerOverlay > div {
        background-color: #0b0f19 !important;
        position: relative;
        z-index: 91;
      }

      /* mini player menempel rapi di bawah layar tepat di atas bottom nav */
      .xu-music-dock-wrap {
        position: fixed;
        left: 0;
        right: 0;
        bottom: calc(4.15rem + env(safe-area-inset-bottom));
        z-index: 42;
        pointer-events: none;
        display: flex;
        justify-content: center;
        padding: 0 0.75rem;
        transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease;
      }
      .xu-music-dock-wrap.hidden {
        display: none !important;
      }
      .xu-music-dock-wrap.xu-music-dock-chat {
        bottom: calc(4.6rem + env(safe-area-inset-bottom));
      }
      .xu-music-dock-card {
        pointer-events: auto;
        width: 100%;
        max-width: 448px;
        background-color: #111318;
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 18px 42px -10px rgba(0, 0, 0, 0.88), inset 0 1px 0 rgba(255, 255, 255, 0.06);
      }

      /* tombol melayang cs ai otomatis bergeser naik saat mini player tampil */
      .xu-csai-fab {
        transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), background-color 0.18s ease, opacity 0.18s ease !important;
        transform: translate3d(0, calc(-1 * var(--xu-mini-player-offset, 0px)), 0);
      }
      .xu-csai-fab:active {
        transform: translate3d(0, calc(-1 * var(--xu-mini-player-offset, 0px)), 0) scale(0.96);
      }

      /* indikator equalizer mini pada menu musik bottom nav & drawer saat lagu aktif */
      .xu-nav-music-eq {
        display: inline-flex;
        align-items: flex-end;
        gap: 1.5px;
        height: 10px;
      }
      .xu-nav-music-eq span {
        width: 2px;
        height: 9px;
        border-radius: 9999px;
        background-color: #10b981;
        transform-origin: bottom center;
      }
    `;
    document.head.appendChild(styleEl);
  }

  // menyinkronkan posisi tombol cs ai dan indikator musik aktif di bottom nav serta drawer
  function syncMusicExternalIndicators() {
    const dockWrap = document.getElementById('xuMusicFloatingMiniBar');
    const isMiniVisible = Boolean(dockWrap && !dockWrap.classList.contains('hidden') && dockWrap.style.display !== 'none');
    const hasTrack = Boolean(musicState.currentTrack);
    const isActivelyPlaying = Boolean(hasTrack && musicState.isPlaying);
    const isHiddenFlag = Boolean(musicState.isMiniHidden || musicState.isMiniDismissed);
    const isPlayingWhileHidden = Boolean(hasTrack && isHiddenFlag && !isDrawerOpen);

    let offsetPx = 0;
    if (isMiniVisible) {
      const measuredHeight = dockWrap.offsetHeight || (musicState.isMiniCollapsed ? 62 : 148);
      offsetPx = measuredHeight + 10;
    }

    document.documentElement.style.setProperty('--xu-mini-player-offset', `${offsetPx}px`);
    document.documentElement.setAttribute('data-xu-music-mini', isMiniVisible ? (musicState.isMiniCollapsed ? 'compact' : 'expanded') : 'hidden');
    document.documentElement.setAttribute('data-xu-music-playing', isActivelyPlaying ? 'true' : 'false');

    document.querySelectorAll('[data-xu-music-indicator]').forEach((el) => {
      const shouldShow = isActivelyPlaying || isPlayingWhileHidden;
      el.classList.toggle('hidden', !shouldShow);
      el.classList.toggle('inline-flex', shouldShow);
      el.querySelectorAll('.xu-eq-bar, span').forEach((bar) => {
        if (bar.classList.contains('xu-eq-b1') || bar.classList.contains('xu-eq-b2') || bar.classList.contains('xu-eq-b3')) {
          bar.classList.toggle('xu-eq-paused', !isActivelyPlaying);
        }
      });
    });

    document.querySelectorAll('[data-xu-music-track-badge]').forEach((el) => {
      if (hasTrack && (isActivelyPlaying || isPlayingWhileHidden)) {
        el.textContent = isActivelyPlaying ? 'Memutar' : 'Dijeda';
        el.classList.remove('hidden');
      } else {
        el.classList.add('hidden');
      }
    });
  }

  // pasang handler drag-and-drop urutan antrean cerdas (desktop & sentuhan mobile)
  function bindQueueReorderHandlers() {
    const listEl = document.getElementById('xuMusicQueueList');
    if (!listEl || listEl.dataset.reorderBound === '1') return;
    listEl.dataset.reorderBound = '1';

    let activePointerId = null;
    let draggedRowEl = null;
    let draggedVid = '';

    listEl.addEventListener('pointerdown', (e) => {
      const handleEl = e.target.closest('[data-queue-drag-handle]');
      if (!handleEl) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      const rowEl = handleEl.closest('[data-queue-item-vid]');
      if (!rowEl) return;

      e.preventDefault();
      activePointerId = e.pointerId;
      draggedRowEl = rowEl;
      draggedVid = rowEl.getAttribute('data-queue-item-vid') || '';
      isQueueDraggingActive = true;

      rowEl.classList.add('xu-queue-item-dragging');
      try { listEl.setPointerCapture(e.pointerId); } catch {}
    });

    listEl.addEventListener('pointermove', (e) => {
      if (!isQueueDraggingActive || e.pointerId !== activePointerId || !draggedRowEl) return;
      e.preventDefault();

      const listRect = listEl.getBoundingClientRect();
      if (e.clientY < listRect.top + 44) listEl.scrollTop -= 8;
      else if (e.clientY > listRect.bottom - 44) listEl.scrollTop += 8;

      const rows = Array.from(listEl.querySelectorAll('[data-queue-item-vid]'));
      const currentDomIdx = rows.indexOf(draggedRowEl);
      if (currentDomIdx === -1) return;

      for (let i = 0; i < rows.length; i += 1) {
        const candidate = rows[i];
        if (candidate === draggedRowEl) continue;
        const rect = candidate.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;

        if (i < currentDomIdx && e.clientY < midY) {
          listEl.insertBefore(draggedRowEl, candidate);
          reorderQueueArrayInPlace(draggedVid, i);
          break;
        }
        if (i > currentDomIdx && e.clientY > midY) {
          listEl.insertBefore(draggedRowEl, candidate.nextSibling);
          reorderQueueArrayInPlace(draggedVid, i);
          break;
        }
      }
    });

    const finishQueueDrag = (e) => {
      if (!isQueueDraggingActive || e.pointerId !== activePointerId) return;
      if (draggedRowEl) {
        draggedRowEl.classList.remove('xu-queue-item-dragging');
      }
      try { listEl.releasePointerCapture(e.pointerId); } catch {}
      activePointerId = null;
      draggedRowEl = null;
      draggedVid = '';
      isQueueDraggingActive = false;
      saveMusicStateToStorage(true);
    };

    listEl.addEventListener('pointerup', finishQueueDrag);
    listEl.addEventListener('pointercancel', finishQueueDrag);
  }

  function reorderQueueArrayInPlace(movedVid, targetIdx) {
    const oldIdx = musicState.queue.findIndex((item) => item.videoId === movedVid);
    if (oldIdx === -1 || oldIdx === targetIdx) return;

    const [movedTrack] = musicState.queue.splice(oldIdx, 1);
    musicState.queue.splice(targetIdx, 0, movedTrack);

    if (musicState.currentTrack) {
      musicState.queueIndex = musicState.queue.findIndex((item) => item.videoId === musicState.currentTrack.videoId);
    }

    const listEl = document.getElementById('xuMusicQueueList');
    if (listEl) {
      listEl.querySelectorAll('[data-queue-order-num]').forEach((numEl, idx) => {
        numEl.textContent = String(idx + 1);
      });
    }
  }

  // sistem sleep timer dengan hitung mundur & smooth volume fade-out
  function syncSleepTimerVisuals() {
    const btn = document.getElementById('xuMusicSleepTimerBtn');
    const badge = document.getElementById('xuMusicSleepTimerBadge');
    const cancelBtn = document.getElementById('xuMusicSleepCancelBtn');
    const isActive = sleepTimerEndAtMs > 0;

    if (btn) {
      btn.className = isActive
        ? 'relative h-9 px-2.5 rounded-full accent-soft-bg border accent-border accent-text flex items-center justify-center gap-1 transition-all active:scale-90'
        : 'relative w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition-all active:scale-90';
    }
    if (badge) {
      if (isActive) {
        const remSec = Math.max(0, Math.ceil((sleepTimerEndAtMs - Date.now()) / 1000));
        badge.textContent = formatDurationSec(remSec);
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '';
        badge.classList.add('hidden');
      }
    }
    if (cancelBtn) {
      cancelBtn.classList.toggle('hidden', !isActive);
    }
  }

  function clearSleepTimerInternal(restoreVolume = true) {
    if (sleepTimerTickInterval) {
      clearInterval(sleepTimerTickInterval);
      sleepTimerTickInterval = null;
    }
    sleepTimerEndAtMs = 0;
    if (restoreVolume && audioElement && sleepTimerFadeBaseVolume !== null) {
      audioElement.volume = Math.max(0, Math.min(1, Number(musicState.volume ?? sleepTimerFadeBaseVolume)));
    }
    sleepTimerFadeBaseVolume = null;
    syncSleepTimerVisuals();
  }

  function startSleepTimerMinutes(minutes) {
    const parsedMin = Number(minutes || 0);
    if (parsedMin <= 0) {
      clearSleepTimerInternal(true);
      toggleSleepTimerPopover(false);
      notifyUser('Sleep Timer', 'Pengatur waktu tidur dimatikan.', 'info');
      return;
    }

    clearSleepTimerInternal(true);
    sleepTimerEndAtMs = Date.now() + parsedMin * 60 * 1000;
    toggleSleepTimerPopover(false);
    syncSleepTimerVisuals();
    notifyUser('Sleep Timer Aktif', `Musik akan berhenti perlahan dalam ${parsedMin} menit.`, 'success');

    const fadeWindowMs = 4000;
    sleepTimerTickInterval = setInterval(() => {
      const remainingMs = sleepTimerEndAtMs - Date.now();
      if (remainingMs <= 0) {
        if (audioElement && !audioElement.paused) {
          audioElement.pause();
        }
        clearSleepTimerInternal(true);
        notifyUser('Sleep Timer Selesai', 'Pemutaran musik telah dihentikan secara perlahan.', 'info');
        return;
      }

      if (remainingMs <= fadeWindowMs && audioElement && !audioElement.paused) {
        if (sleepTimerFadeBaseVolume === null) {
          sleepTimerFadeBaseVolume = Number(musicState.volume ?? audioElement.volume ?? 0.9);
        }
        const ratio = Math.max(0, Math.min(1, remainingMs / fadeWindowMs));
        audioElement.volume = Math.max(0, Math.min(1, sleepTimerFadeBaseVolume * ratio));
      }

      syncSleepTimerVisuals();
    }, 150);
  }

  function toggleSleepTimerPopover(forceState) {
    isSleepTimerMenuOpen = typeof forceState === 'boolean' ? forceState : !isSleepTimerMenuOpen;
    const pop = document.getElementById('xuMusicSleepTimerPopover');
    if (pop) pop.classList.toggle('hidden', !isSleepTimerMenuOpen);
    syncSleepTimerVisuals();
  }

  // bangun dom floating mini-player bergaya referensi & full drawer layar penuh
  function injectMusicDomContainers() {
    if (document.getElementById('xuMusicDrawerOverlay')) return;
    const isChatPage = window.XU_CORE_PAGE_CONTEXT?.page === 'chat' || window.location.pathname.startsWith('/chat');

    const wrapper = document.createElement('div');
    wrapper.id = 'xuCoreMusicRoot';
    wrapper.innerHTML = `
      <div id="xuMusicFloatingMiniBar" class="hidden xu-music-dock-wrap ${isChatPage ? 'xu-music-dock-chat' : ''}">
        <!-- kartu mini player diperluas seperti gambar referensi -->
        <div id="xuMusicMiniExpanded" class="hidden xu-music-dock-card rounded-2xl p-3.5 space-y-3">
          <div class="flex items-start gap-3">
            <button type="button" onclick="window.XuCoreMusic.open('playing')" class="relative w-16 h-16 rounded-xl overflow-hidden bg-slate-900 border border-white/10 shrink-0 group">
              <img id="xuMusicMiniCover" src="" alt="Cover" class="w-full h-full object-cover" />
              <span id="xuMusicMiniCoverSpinner" class="hidden absolute inset-0 bg-black/65 items-center justify-center">
                <span class="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin"></span>
              </span>
            </button>

            <div class="flex-1 min-w-0 space-y-2">
              <div class="flex items-start justify-between gap-2">
                <button id="xuMusicMiniMetaBtn" type="button" onclick="window.XuCoreMusic.open('playing')" class="xu-music-stage-fade flex-1 min-w-0 text-left">
                  <p id="xuMusicMiniTitle" class="text-sm font-bold text-white truncate">Belum ada lagu</p>
                  <p id="xuMusicMiniArtist" class="text-xs text-slate-400 truncate mt-0.5">-</p>
                </button>
                <div class="flex items-center gap-1 shrink-0">
                  <button type="button" onclick="window.XuCoreMusic.toggleMiniCollapse(true)" title="Mode Ringkas" aria-label="Mode Ringkas" class="w-7 h-7 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-colors">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
                  </button>
                  <button type="button" onclick="window.XuCoreMusic.dismissMini()" title="Sembunyikan (Musik tetap berputar)" aria-label="Tutup Mini Player" class="w-7 h-7 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-colors">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
                  </button>
                </div>
              </div>

              <div class="space-y-1">
                <input id="xuMusicMiniSeekSlider" type="range" min="0" max="100" value="0" step="0.5" oninput="window.XuCoreMusic.seekToRatio(this.value)" class="xu-music-range w-full cursor-pointer block" />
                <div class="flex items-center justify-between text-[10px] font-mono-code text-slate-400">
                  <span id="xuMusicMiniCurrentTime">00:00</span>
                  <span id="xuMusicMiniTotalTime">00:00</span>
                </div>
              </div>

              <div class="flex items-center justify-center gap-5 pt-0.5">
                <button type="button" onclick="window.XuCoreMusic.prev()" title="Lagu Sebelumnya" aria-label="Sebelumnya" class="w-8 h-8 rounded-full hover:bg-white/10 text-slate-200 hover:text-white flex items-center justify-center transition-colors active:scale-90">
                  <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
                </button>
                <button id="xuMusicMiniPlayBtn" type="button" onclick="window.XuCoreMusic.togglePlay()" title="Putar / Jeda" aria-label="Putar / Jeda" class="w-10 h-10 rounded-full bg-white hover:bg-slate-200 text-slate-950 flex items-center justify-center shadow-lg transition-transform active:scale-90">
                  <svg id="xuMusicMiniPlayIcon" class="w-4 h-4 translate-x-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                  <span id="xuMusicMiniBtnSpinner" class="hidden w-4 h-4 rounded-full border-2 border-slate-950 border-t-transparent animate-spin"></span>
                </button>
                <button type="button" onclick="window.XuCoreMusic.next()" title="Lagu Berikutnya" aria-label="Berikutnya" class="w-8 h-8 rounded-full hover:bg-white/10 text-slate-200 hover:text-white flex items-center justify-center transition-colors active:scale-90">
                  <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- bilah mini player ringkas menempel rapi di atas bottom nav seperti gambar referensi -->
        <div id="xuMusicMiniCompactBar" class="xu-music-dock-card rounded-2xl overflow-hidden">
          <div class="h-0.5 w-full bg-white/10">
            <div id="xuMusicMiniProgressFill" class="h-full bg-white transition-all duration-200" style="width: 0%"></div>
          </div>
          <div class="px-3 py-2 flex items-center gap-2.5">
            <button type="button" onclick="window.XuCoreMusic.toggleMiniCollapse(false)" title="Perluas Mini Player" aria-label="Perluas Mini Player" class="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 flex items-end justify-center gap-[2.5px] pb-2 shrink-0 transition-colors">
              <span class="xu-eq-bar xu-eq-b1 xu-mini-eq-bar xu-eq-paused" style="height: 13px;"></span>
              <span class="xu-eq-bar xu-eq-b2 xu-mini-eq-bar xu-eq-paused" style="height: 15px;"></span>
              <span class="xu-eq-bar xu-eq-b3 xu-mini-eq-bar xu-eq-paused" style="height: 11px;"></span>
            </button>

            <button type="button" onclick="window.XuCoreMusic.toggleMiniCollapse(false)" class="flex-1 min-w-0 text-left">
              <p id="xuMusicCompactTitle" class="text-xs font-bold text-white truncate">Belum ada lagu</p>
              <p id="xuMusicCompactArtist" class="text-[11px] text-slate-400 truncate">-</p>
            </button>

            <div class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="window.XuCoreMusic.prev()" title="Sebelumnya" aria-label="Sebelumnya" class="w-7 h-7 rounded-full hover:bg-white/10 text-slate-300 hover:text-white flex items-center justify-center transition-colors">
                <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
              </button>
              <button id="xuMusicCompactPlayBtn" type="button" onclick="window.XuCoreMusic.togglePlay()" title="Putar / Jeda" aria-label="Putar / Jeda" class="w-9 h-9 rounded-full bg-white hover:bg-slate-200 text-slate-950 flex items-center justify-center shadow transition-transform active:scale-90">
                <svg id="xuMusicCompactPlayIcon" class="w-4 h-4 translate-x-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                <span id="xuMusicCompactBtnSpinner" class="hidden w-4 h-4 rounded-full border-2 border-slate-950 border-t-transparent animate-spin"></span>
              </button>
              <button type="button" onclick="window.XuCoreMusic.next()" title="Berikutnya" aria-label="Berikutnya" class="w-7 h-7 rounded-full hover:bg-white/10 text-slate-300 hover:text-white flex items-center justify-center transition-colors">
                <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
              </button>
              <button type="button" onclick="window.XuCoreMusic.dismissMini()" title="Sembunyikan (Musik tetap berputar)" aria-label="Sembunyikan Mini Player" class="w-7 h-7 rounded-full hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-colors ml-0.5">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- full music player drawer layar penuh -->
      <div id="xuMusicDrawerOverlay" onclick="if (event.target === this) window.XuCoreMusic.close()" class="fixed inset-0 z-[75] hidden items-start sm:items-center justify-center bg-[#09090b] sm:bg-black/80 sm:backdrop-blur-md sm:p-4">
        <div onclick="if (!event.target.closest('#xuMusicSleepTimerWrap')) window.XuCoreMusic.toggleSleepTimerMenu(false)" class="w-full max-w-2xl h-[100dvh] sm:h-[88vh] rounded-none sm:rounded-3xl bg-[#0b0b0e] border-0 sm:border sm:border-slate-800/95 shadow-[0_24px_70px_rgba(0,0,0,0.95)] flex flex-col overflow-hidden">
          <div class="shrink-0 px-4 sm:px-5 pt-[max(0.85rem,env(safe-area-inset-top))] pb-3 border-b border-slate-800/85 bg-[#09090b]/95 space-y-3">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                <div class="w-8 h-8 rounded-xl bg-white/10 border border-white/15 text-white flex items-center justify-center shrink-0">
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

          <div id="xuMusicTabSearch" class="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div class="shrink-0 p-3.5 sm:px-5 space-y-2.5 border-b border-slate-800/70">
              <form onsubmit="window.XuCoreMusic.submitSearch(event)" class="relative flex items-center gap-2">
                <div class="relative flex-1 min-w-0">
                  <input id="xuMusicSearchInput" oninput="window.XuCoreMusic.handleSearchInput()" type="text" autocomplete="off" placeholder="Cari lagu, artis, album, atau tempel link YouTube..." class="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900/95 border border-slate-800 focus:border-white/40 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none" />
                  <svg class="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
                  <div id="xuMusicSuggestDropdown" class="hidden absolute left-0 right-0 top-full mt-1.5 rounded-xl bg-[#111114] border border-slate-700/90 shadow-2xl p-1 space-y-0.5 z-30 max-h-56 overflow-y-auto"></div>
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

          <div id="xuMusicTabPlaying" class="hidden flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-5 pt-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] flex-col items-center justify-center gap-5">
            <div id="xuMusicCoverStage" class="xu-music-stage-fade relative w-56 h-56 sm:w-64 sm:h-64 rounded-3xl overflow-hidden bg-slate-900 border border-slate-800 shadow-[0_20px_50px_rgba(0,0,0,0.75)] shrink-0">
              <img id="xuMusicFullCover" src="https://ui-avatars.com/api/?name=XC&background=18181b&color=fafafa&size=512" alt="Album Art" class="w-full h-full object-cover" />
              <span id="xuMusicOfflineModeBadge" class="hidden absolute top-3 left-3 px-2 py-0.5 rounded-full bg-emerald-500/20 backdrop-blur-md border border-emerald-400/40 text-emerald-300 font-mono-code text-[9px] font-bold uppercase">OFFLINE</span>
              <div id="xuMusicLoadingSpinner" class="hidden absolute inset-0 bg-black/65 backdrop-blur-sm flex-col items-center justify-center gap-2.5 px-4 text-center">
                <span class="w-10 h-10 rounded-full border-[3px] border-white border-t-transparent animate-spin"></span>
                <span id="xuMusicLoadingTargetText" class="text-[11px] font-mono-code text-slate-200 truncate max-w-full">Menyiapkan audio...</span>
              </div>
            </div>

            <div id="xuMusicMainMetaWrap" class="xu-music-stage-fade w-full max-w-md flex items-center justify-between gap-3">
              <div class="min-w-0 flex-1 text-left">
                <h3 id="xuMusicFullTitle" class="font-heading-modern text-lg sm:text-xl font-extrabold text-white truncate">Pilih lagu untuk diputar</h3>
                <button id="xuMusicFullArtistBtn" type="button" onclick="window.XuCoreMusic.openCurrentTrackArtist()" class="text-xs sm:text-sm font-medium text-slate-400 hover:text-white transition-colors truncate max-w-full block mt-0.5">-</button>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button id="xuMusicFullFavoriteBtn" type="button" onclick="window.XuCoreMusic.toggleCurrentFavorite()" title="Simpan ke Favorit" aria-label="Simpan ke Favorit" class="w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-rose-400 flex items-center justify-center transition-all active:scale-90">
                  <svg id="xuMusicFullFavoriteIcon" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"/></svg>
                </button>
                <button id="xuMusicFullDownloadBtn" type="button" onclick="window.XuCoreMusic.toggleCurrentOfflineDownload()" title="Unduh untuk Offline" aria-label="Unduh untuk Offline" class="w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition-all active:scale-90">
                  <svg id="xuMusicFullDownloadIcon" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
                </button>
                <div id="xuMusicSleepTimerWrap" class="relative">
                  <button id="xuMusicSleepTimerBtn" type="button" onclick="window.XuCoreMusic.toggleSleepTimerMenu()" title="Pengatur Waktu Tidur (Sleep Timer)" aria-label="Sleep Timer" class="relative w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition-all active:scale-90">
                    <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/></svg>
                    <span id="xuMusicSleepTimerBadge" class="hidden font-mono-code text-[10px] font-bold"></span>
                  </button>
                  <div id="xuMusicSleepTimerPopover" class="hidden absolute right-0 bottom-full mb-2 w-44 rounded-2xl bg-[#111114] border border-slate-700/90 shadow-[0_18px_46px_rgba(0,0,0,0.9)] p-1.5 space-y-0.5 z-40 text-xs">
                    <p class="px-2.5 py-1 text-[10px] font-mono-code font-bold uppercase tracking-wider text-slate-400">Sleep Timer</p>
                    <button type="button" onclick="window.XuCoreMusic.setSleepTimer(5)" class="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-800 text-slate-200 font-semibold transition-colors">5 Menit</button>
                    <button type="button" onclick="window.XuCoreMusic.setSleepTimer(15)" class="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-800 text-slate-200 font-semibold transition-colors">15 Menit</button>
                    <button type="button" onclick="window.XuCoreMusic.setSleepTimer(30)" class="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-800 text-slate-200 font-semibold transition-colors">30 Menit</button>
                    <button type="button" onclick="window.XuCoreMusic.setSleepTimer(60)" class="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-800 text-slate-200 font-semibold transition-colors">60 Menit</button>
                    <button id="xuMusicSleepCancelBtn" type="button" onclick="window.XuCoreMusic.cancelSleepTimer()" class="hidden w-full text-left px-2.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 font-bold transition-colors">Matikan Timer</button>
                  </div>
                </div>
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
              <button id="xuMusicFullPlayBtn" type="button" onclick="window.XuCoreMusic.togglePlay()" title="Putar / Jeda" class="w-14 h-14 rounded-full bg-white hover:bg-slate-200 text-slate-950 flex items-center justify-center shadow-xl transition-transform active:scale-90">
                <svg id="xuMusicFullPlayIcon" class="w-6 h-6 translate-x-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                <span id="xuMusicFullBtnSpinner" class="hidden w-6 h-6 rounded-full border-[2.5px] border-slate-950 border-t-transparent animate-spin"></span>
              </button>
              <button type="button" onclick="window.XuCoreMusic.next()" title="Berikutnya" class="w-11 h-11 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 hover:text-white flex items-center justify-center transition-all active:scale-90">
                <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
              </button>
              <button id="xuMusicRepeatBtn" type="button" onclick="window.XuCoreMusic.cycleRepeat()" title="Mode Ulang" class="w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 flex items-center justify-center transition-colors relative">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 1l4 4-4 4M3 11V9a4 4 0 014-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 01-4 4H3"/></svg>
                <span id="xuMusicRepeatOneBadge" class="hidden absolute -top-1 -right-1 w-4 h-4 rounded-full bg-white text-slate-950 text-[9px] font-bold flex items-center justify-center">1</span>
              </button>
            </div>

            <div class="w-full max-w-xs flex items-center gap-2.5 text-slate-400">
              <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M11 5L6 9H2v6h4l5 4V5z"/></svg>
              <input id="xuMusicVolumeSlider" type="range" min="0" max="1" step="0.05" value="0.9" oninput="window.XuCoreMusic.setVolume(this.value)" class="xu-music-range flex-1 cursor-pointer" />
            </div>
          </div>

          <div id="xuMusicTabLyrics" class="hidden flex-1 min-h-0 flex-col overflow-hidden">
            <div class="shrink-0 px-4 sm:px-5 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2 bg-[#09090b]/80 text-xs">
              <button id="xuMusicSyncLyricsBtn" type="button" onclick="window.XuCoreMusic.syncLyrics()" title="Sinkronkan & Muat Ulang Lirik" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 hover:text-white font-semibold text-[11px] transition-all active:scale-95 disabled:opacity-60">
                <svg id="xuMusicSyncLyricsIcon" class="w-3.5 h-3.5 text-white shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                <span>Sync Lyrics</span>
              </button>
              <div class="flex items-center gap-2 shrink-0">
                <button id="xuMusicAiTranscribeBtn" type="button" onclick="window.XuCoreMusic.requestAiLyrics()" class="hidden px-2.5 py-1 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-300 font-bold text-[11px] transition-colors">Generate Lirik AI</button>
                <button id="xuMusicToggleTransBtn" type="button" onclick="window.XuCoreMusic.toggleLyricsTranslation()" class="px-2.5 py-1 rounded-lg bg-white/10 border border-white/20 text-white font-bold text-[11px] transition-colors">Terjemahan: ON</button>
              </div>
            </div>
            <div id="xuMusicLyricsContainer" class="flex-1 min-h-0 overflow-y-auto px-5 py-8 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-3 text-center"></div>
          </div>

          <div id="xuMusicTabQueue" class="hidden flex-1 min-h-0 flex-col overflow-hidden">
            <div class="shrink-0 px-4 sm:px-5 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2 bg-[#09090b]/80 text-xs">
              <div class="min-w-0">
                <span id="xuMusicQueueCountLabel" class="font-mono-code text-[11px] text-slate-300 block truncate">0 lagu dalam antrean</span>
                <span class="text-[10px] text-slate-500 block">Tahan &amp; geser ikon ⋮⋮ untuk mengubah urutan</span>
              </div>
              <button type="button" onclick="window.XuCoreMusic.clearQueue()" class="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-[11px] font-bold shrink-0">Kosongkan</button>
            </div>
            <div id="xuMusicQueueList" class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 sm:px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-2"></div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrapper);

    const lyricsBox = document.getElementById('xuMusicLyricsContainer');
    if (lyricsBox) {
      const pauseAutoScroll = () => {
        userLyricScrollPauseUntilMs = Date.now() + 2600;
      };
      lyricsBox.addEventListener('wheel', pauseAutoScroll, { passive: true });
      lyricsBox.addEventListener('touchstart', pauseAutoScroll, { passive: true });
    }

    bindQueueReorderHandlers();
  }

  function parseDurationLabelToSec(durationLabel) {
    const clean = String(durationLabel || '').trim();
    if (!clean) return 0;
    const parts = clean.split(':').map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n));
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }

  function clearPlaybackStuckWatchdog() {
    if (playbackStuckWatchdogTimer) {
      clearTimeout(playbackStuckWatchdogTimer);
      playbackStuckWatchdogTimer = null;
    }
  }

  function clearPreloadedNextAudio(keepBlobUrl = '') {
    if (preloadedNextAudio?.blobUrl && preloadedNextAudio.blobUrl !== keepBlobUrl && preloadedNextAudio.blobUrl !== activeOfflineBlobUrl) {
      try { URL.revokeObjectURL(preloadedNextAudio.blobUrl); } catch {}
    }
    preloadedNextAudio = null;
  }

  function resolveNextQueueTrackCandidate(isAutoEnd = false) {
    const queue = musicState.queue;
    if (!Array.isArray(queue) || queue.length === 0) return null;

    const currentVid = pendingTrackTarget?.videoId || musicState.currentTrack?.videoId || '';
    const resolvedIdx = currentVid ? queue.findIndex((t) => t.videoId === currentVid) : musicState.queueIndex;
    const baseIdx = resolvedIdx !== -1 ? resolvedIdx : musicState.queueIndex;

    if (musicState.isShuffled && queue.length > 1) {
      if (plannedShuffleNextVid) {
        const plannedIdx = queue.findIndex((t) => t.videoId === plannedShuffleNextVid);
        if (plannedIdx !== -1 && plannedIdx !== baseIdx) {
          return { track: queue[plannedIdx], index: plannedIdx };
        }
      }
      let randomIdx = baseIdx;
      do {
        randomIdx = Math.floor(Math.random() * queue.length);
      } while (randomIdx === baseIdx);
      plannedShuffleNextVid = queue[randomIdx].videoId;
      return { track: queue[randomIdx], index: randomIdx };
    }

    let nextIdx = baseIdx + 1;
    if (nextIdx >= queue.length) {
      if (musicState.repeatMode === 'all' || !isAutoEnd) nextIdx = 0;
      else return null;
    }
    return { track: queue[nextIdx], index: nextIdx };
  }

  async function prefetchNextQueueTrackIfNeeded(currentSec, totalSec) {
    if (isLoadingAudio || isRecoveringAudio || musicState.repeatMode === 'one') return;
    if (!Number.isFinite(totalSec) || totalSec <= 18) return;
    if (totalSec - currentSec > PREFETCH_REMAINING_SEC) return;

    const currentVid = musicState.currentTrack?.videoId || '';
    const candidate = resolveNextQueueTrackCandidate(true);
    if (!currentVid || !candidate?.track?.videoId) return;
    if (candidate.track.videoId === currentVid) return;

    const pairKey = `${currentVid}->${candidate.track.videoId}`;
    if (prefetchedPairKey === pairKey) return;
    prefetchedPairKey = pairKey;

    try {
      const nextTrack = candidate.track;
      const nextBlob = await resolveAndCacheTrackBlob(nextTrack);
      if (!nextBlob || !nextBlob.size) return;
      if (musicState.currentTrack?.videoId !== currentVid) return;

      const nextBlobUrl = URL.createObjectURL(nextBlob);
      clearPreloadedNextAudio(nextBlobUrl);
      preloadedNextAudio = {
        videoId: nextTrack.videoId,
        track: nextTrack,
        index: candidate.index,
        blobUrl: nextBlobUrl
      };
    } catch {
      // biarkan fallback ke playNextTrack standar bila pre-fetch gagal
    }
  }

  function playPreloadedTrackZeroGap(preloadedObj) {
    if (!preloadedObj?.blobUrl || !preloadedObj?.track || !audioElement) return false;

    const nextTrack = normalizeTrackObj(preloadedObj.track);
    if (!nextTrack) return false;

    const promotedBlobUrl = preloadedObj.blobUrl;
    const prevBlobUrl = activeOfflineBlobUrl;
    preloadedNextAudio = null;
    prefetchedPairKey = '';
    plannedShuffleNextVid = '';

    activeOfflineBlobUrl = promotedBlobUrl;
    isPlayingFromOfflineCache = isTrackDownloaded(nextTrack.videoId);
    pendingTrackTarget = null;
    isLoadingAudio = false;
    clearPlaybackStuckWatchdog();

    const nextQueueIdx = musicState.queue.findIndex((t) => t.videoId === nextTrack.videoId);
    if (nextQueueIdx !== -1) musicState.queueIndex = nextQueueIdx;

    musicState.currentTrack = nextTrack;
    musicState.currentTime = 0;
    musicState.isPlaying = true;
    musicState.recentTracks = [
      nextTrack,
      ...musicState.recentTracks.filter((item) => item.videoId !== nextTrack.videoId)
    ].slice(0, MAX_RECENT_TRACKS);
    currentLyricsData = null;
    activeLyricIndex = -1;

    audioElement.src = promotedBlobUrl;
    audioElement.currentTime = 0;
    const playPromise = audioElement.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        pendingAutoplayResume = true;
        musicState.isPlaying = false;
        syncPlayerVisualState();
      });
    }

    if (prevBlobUrl && prevBlobUrl !== promotedBlobUrl) {
      setTimeout(() => {
        try { URL.revokeObjectURL(prevBlobUrl); } catch {}
      }, 1500);
    }

    if (document.getElementById('xuMusicSeekSlider')) document.getElementById('xuMusicSeekSlider').value = '0';
    if (document.getElementById('xuMusicMiniSeekSlider')) document.getElementById('xuMusicMiniSeekSlider').value = '0';
    if (document.getElementById('xuMusicMiniProgressFill')) document.getElementById('xuMusicMiniProgressFill').style.width = '0%';
    if (document.getElementById('xuMusicCurrentTime')) document.getElementById('xuMusicCurrentTime').textContent = '0:00';
    if (document.getElementById('xuMusicMiniCurrentTime')) document.getElementById('xuMusicMiniCurrentTime').textContent = '00:00';
    if (document.getElementById('xuMusicTotalTime')) document.getElementById('xuMusicTotalTime').textContent = nextTrack.duration || '0:00';
    if (document.getElementById('xuMusicMiniTotalTime')) document.getElementById('xuMusicMiniTotalTime').textContent = nextTrack.duration || '00:00';

    updateBrowserMediaSession(nextTrack);
    renderQueuePanel();
    fetchTrackLyrics(nextTrack, false);
    syncPlayerVisualState();
    syncAllSongRowsActiveState();
    saveMusicStateToStorage(true);
    return true;
  }

  function isAudioBufferUnhealthy() {
    if (!audioElement) return true;
    if (!audioElement.src) return true;
    if (audioElement.error) return true;
    if (audioElement.networkState === 3) return true;
    if (audioElement.readyState < 2) return true;
    if (!Number.isFinite(audioElement.duration) || audioElement.duration <= 0) return true;
    return false;
  }

  function updateMediaSessionPositionState(forceNow = false) {
    if (!('mediaSession' in navigator) || !audioElement) return;
    try {
      navigator.mediaSession.playbackState = musicState.isPlaying ? 'playing' : 'paused';
      if (typeof navigator.mediaSession.setPositionState !== 'function') return;
      const nowMs = Date.now();
      if (!forceNow && nowMs - lastMediaSessionPosSyncMs < 2000) return;
      const dur = Number(audioElement.duration || 0);
      const pos = Number(audioElement.currentTime || 0);
      if (Number.isFinite(dur) && dur > 0 && Number.isFinite(pos) && pos >= 0) {
        lastMediaSessionPosSyncMs = nowMs;
        navigator.mediaSession.setPositionState({
          duration: dur,
          playbackRate: Number(audioElement.playbackRate || 1),
          position: Math.min(pos, dur)
        });
      }
    } catch {
      // abaikan jika browser menolak pembaruan position state
    }
  }

  function startPlaybackStuckWatchdog(expectedSec) {
    clearPlaybackStuckWatchdog();
    const baselineSec = Number(audioElement?.currentTime ?? expectedSec ?? 0);
    const activeVid = musicState.currentTrack?.videoId || '';

    playbackStuckWatchdogTimer = setTimeout(() => {
      playbackStuckWatchdogTimer = null;
      if (!audioElement || isLoadingAudio || isRecoveringAudio) return;
      if (musicState.currentTrack?.videoId !== activeVid) return;
      if (audioElement.paused) return;

      const latestSec = Number(audioElement.currentTime || 0);
      const isFrozen = Math.abs(latestSec - baselineSec) < 0.05 && (audioElement.readyState < 3 || latestSec === 0);
      if (isFrozen) {
        const restoreSec = Math.max(Number(musicState.currentTime || 0), Number(expectedSec || 0), latestSec);
        recoverSuspendedAudioStream({
          shouldAutoPlay: true,
          targetTimeSec: restoreSec,
          forceNetworkRefresh: true
        });
      }
    }, 950);
  }

  async function recoverSuspendedAudioStream({
    shouldAutoPlay = false,
    targetTimeSec = null,
    forceNetworkRefresh = false
  } = {}) {
    if (isRecoveringAudio || isLoadingAudio || !musicState.currentTrack?.videoId) return false;
    initAudioEngine();

    const trackObj = musicState.currentTrack;
    const savedSec = Math.max(
      0,
      Number(targetTimeSec !== null ? targetTimeSec : (musicState.currentTime || audioElement.currentTime || 0))
    );

    isRecoveringAudio = true;
    clearPlaybackStuckWatchdog();
    const seqId = ++trackLoadSeqId;
    let nextBlobUrl = '';

    try {
      let resolvedSrc = '';
      let usedOffline = false;

      if (!forceNetworkRefresh) {
        const offlineBlob = await readAudioBlobFromOfflineStorage(trackObj.videoId);
        if (seqId !== trackLoadSeqId) return false;
        if (offlineBlob && offlineBlob.size > 0) {
          nextBlobUrl = URL.createObjectURL(offlineBlob);
          resolvedSrc = nextBlobUrl;
          usedOffline = true;
        } else {
          const tempBlob = await readAudioBlobFromTempCache(trackObj.videoId);
          if (seqId !== trackLoadSeqId) return false;
          if (tempBlob && tempBlob.size > 0) {
            nextBlobUrl = URL.createObjectURL(tempBlob);
            resolvedSrc = nextBlobUrl;
            usedOffline = isTrackDownloaded(trackObj.videoId);
          }
        }
      }

      if (!resolvedSrc) {
        const res = await fetch('/api/music/play', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: trackObj.videoId })
        });
        const json = await res.json().catch(() => ({}));
        if (seqId !== trackLoadSeqId) return false;
        if (!res.ok || !json.status || !json.result?.streamUrl) {
          throw new Error(json.message || 'Gagal menyegarkan stream audio.');
        }
        resolvedSrc = json.result.streamUrl;
        cacheStreamUrlToTempStorage(trackObj.videoId, resolvedSrc);
      }

      if (activeOfflineBlobUrl && activeOfflineBlobUrl !== nextBlobUrl) {
        try { URL.revokeObjectURL(activeOfflineBlobUrl); } catch {}
      }
      activeOfflineBlobUrl = nextBlobUrl;
      isPlayingFromOfflineCache = usedOffline;

      audioElement.pause();
      audioElement.src = resolvedSrc;
      audioElement.load();

      await waitForAudioReady(audioElement, seqId, savedSec);
      if (seqId !== trackLoadSeqId) return false;

      const dur = Number(audioElement.duration || 0);
      if (savedSec > 0 && Number.isFinite(dur) && dur > 1) {
        const clampedSec = Math.min(savedSec, Math.max(0, dur - 0.5));
        if (Math.abs(audioElement.currentTime - clampedSec) > 0.4) {
          audioElement.currentTime = clampedSec;
        }
      }

      const finalCurr = Number(audioElement.currentTime || savedSec);
      musicState.currentTime = finalCurr;

      const pct = dur > 0 ? Math.min(100, (finalCurr / dur) * 100) : 0;
      if (document.getElementById('xuMusicSeekSlider')) document.getElementById('xuMusicSeekSlider').value = String(pct);
      if (document.getElementById('xuMusicMiniSeekSlider')) document.getElementById('xuMusicMiniSeekSlider').value = String(pct);
      if (document.getElementById('xuMusicMiniProgressFill')) document.getElementById('xuMusicMiniProgressFill').style.width = `${pct}%`;
      if (document.getElementById('xuMusicCurrentTime')) document.getElementById('xuMusicCurrentTime').textContent = formatDurationSec(finalCurr);
      if (document.getElementById('xuMusicMiniCurrentTime')) document.getElementById('xuMusicMiniCurrentTime').textContent = formatDurationSec(finalCurr, true);
      if (document.getElementById('xuMusicTotalTime') && dur > 0) document.getElementById('xuMusicTotalTime').textContent = formatDurationSec(dur);
      if (document.getElementById('xuMusicMiniTotalTime') && dur > 0) document.getElementById('xuMusicMiniTotalTime').textContent = formatDurationSec(dur, true);

      if (shouldAutoPlay) {
        try {
          await audioElement.play();
        } catch {
          pendingAutoplayResume = true;
          musicState.isPlaying = false;
        }
      }

      updateBrowserMediaSession(trackObj);
      updateMediaSessionPositionState(true);
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      return true;
    } catch {
      if (nextBlobUrl && nextBlobUrl !== activeOfflineBlobUrl) {
        try { URL.revokeObjectURL(nextBlobUrl); } catch {}
      }
      return false;
    } finally {
      isRecoveringAudio = false;
    }
  }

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
      updateMediaSessionPositionState(true);
      saveMusicStateToStorage(true);
    });

    audioElement.addEventListener('pause', () => {
      clearPlaybackStuckWatchdog();
      musicState.isPlaying = false;
      if (!isLoadingAudio && !isRecoveringAudio && Number(audioElement.currentTime || 0) > 0) {
        musicState.currentTime = Number(audioElement.currentTime || 0);
      }
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      updateMediaSessionPositionState(true);
      saveMusicStateToStorage(true);
    });

    audioElement.addEventListener('loadedmetadata', () => {
      const dur = Number(audioElement.duration || 0);
      if (Number.isFinite(dur) && dur > 0) {
        const totalEl = document.getElementById('xuMusicTotalTime');
        const miniTotalEl = document.getElementById('xuMusicMiniTotalTime');
        if (totalEl) totalEl.textContent = formatDurationSec(dur);
        if (miniTotalEl) miniTotalEl.textContent = formatDurationSec(dur, true);
      }
      updateMediaSessionPositionState(true);
    });

    audioElement.addEventListener('timeupdate', () => {
      if (isLoadingAudio || isRecoveringAudio) return;
      const curr = Number(audioElement.currentTime || 0);
      const dur = Number(audioElement.duration || 0);

      if (curr > 0 || musicState.currentTime <= 1) {
        musicState.currentTime = curr;
      }

      const pct = dur > 0 ? Math.min(100, (curr / dur) * 100) : 0;
      const seekEl = document.getElementById('xuMusicSeekSlider');
      const miniSeekEl = document.getElementById('xuMusicMiniSeekSlider');
      const miniFill = document.getElementById('xuMusicMiniProgressFill');
      const currEl = document.getElementById('xuMusicCurrentTime');
      const miniCurrEl = document.getElementById('xuMusicMiniCurrentTime');
      const totalEl = document.getElementById('xuMusicTotalTime');
      const miniTotalEl = document.getElementById('xuMusicMiniTotalTime');

      if (seekEl && dur > 0) seekEl.value = String(pct);
      if (miniSeekEl && dur > 0) miniSeekEl.value = String(pct);
      if (miniFill) miniFill.style.width = `${pct}%`;
      if (currEl) currEl.textContent = formatDurationSec(curr);
      if (miniCurrEl) miniCurrEl.textContent = formatDurationSec(curr, true);
      if (totalEl && dur > 0) totalEl.textContent = formatDurationSec(dur);
      if (miniTotalEl && dur > 0) miniTotalEl.textContent = formatDurationSec(dur, true);

      syncActiveLyricHighlight(curr);
      updateMediaSessionPositionState(false);
      prefetchNextQueueTrackIfNeeded(curr, dur);
      saveMusicStateToStorage(false);
    });

    audioElement.addEventListener('ended', () => {
      clearPlaybackStuckWatchdog();
      if (musicState.repeatMode === 'one') {
        audioElement.currentTime = 0;
        audioElement.play().catch(() => {
          recoverSuspendedAudioStream({ shouldAutoPlay: true, targetTimeSec: 0 });
        });
        return;
      }

      const candidate = resolveNextQueueTrackCandidate(true);
      if (candidate?.track && preloadedNextAudio && preloadedNextAudio.videoId === candidate.track.videoId && preloadedNextAudio.blobUrl) {
        if (playPreloadedTrackZeroGap(preloadedNextAudio)) return;
      }
      playNextTrack(true);
    });

    audioElement.addEventListener('error', () => {
      if (isLoadingAudio || isRecoveringAudio) return;
      if (musicState.currentTrack?.videoId) {
        recoverSuspendedAudioStream({
          shouldAutoPlay: Boolean(musicState.isPlaying),
          targetTimeSec: Number(musicState.currentTime || 0),
          forceNetworkRefresh: true
        });
        return;
      }
      musicState.isPlaying = false;
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      notifyUser('Stream Terputus', 'Gagal memuat audio. Coba putar ulang atau pilih lagu lain.', 'danger');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (audioElement && !isLoadingAudio && !isRecoveringAudio && Number(audioElement.currentTime || 0) > 0) {
          musicState.currentTime = Number(audioElement.currentTime || 0);
        }
        saveMusicStateToStorage(true);
        return;
      }

      if (document.visibilityState === 'visible' && musicState.currentTrack?.videoId && !isLoadingAudio && !isRecoveringAudio) {
        const savedSec = Number(musicState.currentTime || 0);
        if (isAudioBufferUnhealthy()) {
          recoverSuspendedAudioStream({
            shouldAutoPlay: Boolean(musicState.isPlaying),
            targetTimeSec: savedSec
          });
        } else {
          if (savedSec > 1 && Number(audioElement.currentTime || 0) < 0.25 && Number.isFinite(audioElement.duration)) {
            try {
              audioElement.currentTime = Math.min(savedSec, Math.max(0, audioElement.duration - 0.5));
            } catch {}
          }
          if (musicState.isPlaying && audioElement.paused) {
            audioElement.play().catch(() => {
              recoverSuspendedAudioStream({ shouldAutoPlay: true, targetTimeSec: savedSec });
            });
          }
          syncPlayerVisualState();
          updateMediaSessionPositionState(true);
        }
      }
    });

    window.addEventListener('pageshow', (event) => {
      if (event.persisted && musicState.currentTrack?.videoId && !isLoadingAudio && isAudioBufferUnhealthy()) {
        recoverSuspendedAudioStream({
          shouldAutoPlay: Boolean(musicState.isPlaying),
          targetTimeSec: Number(musicState.currentTime || 0)
        });
      }
    });

    const resumePendingOnce = () => {
      if (pendingAutoplayResume && audioElement && musicState.currentTrack) {
        pendingAutoplayResume = false;
        window.XuCoreMusic.togglePlay();
      }
    };
    window.addEventListener('pointerdown', resumePendingOnce, { passive: true });
    window.addEventListener('keydown', resumePendingOnce, { passive: true });
    window.addEventListener('beforeunload', () => saveMusicStateToStorage(true));
  }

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
            targetAudio.currentTime = Math.min(startAtSec, Math.max(0, targetAudio.duration - 0.5));
          } catch {}
        }
        if (targetAudio.readyState >= 2) finishOk();
      };

      const onReady = () => {
        if (expectedSeqId !== trackLoadSeqId) {
          finishErr('Stale track request');
          return;
        }
        if (startAtSec > 0 && Number.isFinite(targetAudio.duration) && Math.abs(targetAudio.currentTime - startAtSec) > 1.5) {
          try {
            targetAudio.currentTime = Math.min(startAtSec, Math.max(0, targetAudio.duration - 0.5));
          } catch {}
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

  function updateBrowserMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Xu Core Music',
        artist: track.artist || 'Unknown Artist',
        album: track.album || 'Xu Core',
        artwork: track.thumbnail ? [{ src: track.thumbnail, sizes: '512x512', type: 'image/jpeg' }] : []
      });
      navigator.mediaSession.setActionHandler('play', () => {
        if (audioElement && !audioElement.paused) return;
        window.XuCoreMusic.togglePlay();
      });
      navigator.mediaSession.setActionHandler('pause', () => audioElement?.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => playPreviousTrack());
      navigator.mediaSession.setActionHandler('nexttrack', () => playNextTrack(false));
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (audioElement && typeof details.seekTime === 'number') {
          window.XuCoreMusic.seekToSeconds(details.seekTime);
        }
      });
      updateMediaSessionPositionState(true);
    } catch {
      // abaikan jika browser membatasi mediaSession
    }
  }

  function getHeartIconSvg(isLiked, sizeClass = 'w-4 h-4') {
    if (isLiked) {
      return `<svg class="${sizeClass} text-rose-400" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
    }
    return `<svg class="${sizeClass}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"/></svg>`;
  }

  function getDownloadIconHtml(videoId, sizeClass = 'w-4 h-4') {
    if (downloadingVideoIds.has(videoId)) {
      return '<span class="w-3.5 h-3.5 rounded-full border-2 border-white border-t-transparent animate-spin inline-block"></span>';
    }
    if (isTrackDownloaded(videoId)) {
      return `<svg class="${sizeClass} text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" d="M5 13l4 4L19 7"/></svg>`;
    }
    return `<svg class="${sizeClass}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>`;
  }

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
        titleEl.classList.toggle('text-emerald-400', isCurrent);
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

  // menyinkronkan tampilan full drawer, docked mini player, dan indikator musik bottom nav
  function syncPlayerVisualState() {
    const track = musicState.currentTrack;
    const hasAnyVisualTrack = Boolean(track || pendingTrackTarget);
    const isHiddenFlag = Boolean(musicState.isMiniHidden || musicState.isMiniDismissed);
    const miniWrap = document.getElementById('xuMusicFloatingMiniBar');
    const miniExp = document.getElementById('xuMusicMiniExpanded');
    const miniCompact = document.getElementById('xuMusicMiniCompactBar');

    const shouldShowMini = hasAnyVisualTrack && !isDrawerOpen && !isHiddenFlag;
    if (miniWrap) {
      miniWrap.classList.toggle('hidden', !shouldShowMini);
      miniWrap.style.display = shouldShowMini ? 'flex' : 'none';
    }
    if (miniExp && miniCompact) {
      miniExp.classList.toggle('hidden', Boolean(musicState.isMiniCollapsed));
      miniCompact.classList.toggle('hidden', !musicState.isMiniCollapsed);
    }

    const fallbackCover = 'https://ui-avatars.com/api/?name=XC&background=18181b&color=fafafa&size=512';
    const resolvedCover = track?.thumbnail || fallbackCover;

    ['xuMusicMiniCover', 'xuMusicFullCover'].forEach((id) => {
      const img = document.getElementById(id);
      if (img && img.src !== resolvedCover) img.src = resolvedCover;
    });

    const isEqActive = Boolean(musicState.isPlaying && !isLoadingAudio);
    document.querySelectorAll('.xu-mini-eq-bar').forEach((bar) => {
      bar.classList.toggle('xu-eq-paused', !isEqActive);
    });

    const coverStage = document.getElementById('xuMusicCoverStage');
    const mainMetaWrap = document.getElementById('xuMusicMainMetaWrap');
    const miniMetaBtn = document.getElementById('xuMusicMiniMetaBtn');
    const isSwitchingTrack = Boolean(isLoadingAudio && pendingTrackTarget);

    coverStage?.classList.toggle('xu-music-stage-loading', isSwitchingTrack);
    mainMetaWrap?.classList.toggle('xu-music-stage-loading', isSwitchingTrack);
    miniMetaBtn?.classList.toggle('xu-music-stage-loading', isSwitchingTrack);

    const displayTitle = track?.title || (isSwitchingTrack ? 'Memuat lagu...' : 'Belum ada lagu');
    const displayArtist = isSwitchingTrack
      ? `Menyiapkan: ${pendingTrackTarget?.title || 'audio'}...`
      : (pendingAutoplayResume ? 'Ketuk untuk melanjutkan...' : (track?.artist || '-'));

    if (document.getElementById('xuMusicMiniTitle')) document.getElementById('xuMusicMiniTitle').textContent = displayTitle;
    if (document.getElementById('xuMusicMiniArtist')) document.getElementById('xuMusicMiniArtist').textContent = displayArtist;
    if (document.getElementById('xuMusicCompactTitle')) document.getElementById('xuMusicCompactTitle').textContent = displayTitle;
    if (document.getElementById('xuMusicCompactArtist')) document.getElementById('xuMusicCompactArtist').textContent = displayArtist;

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

    const iconSpinnerPairs = [
      ['xuMusicMiniPlayIcon', 'xuMusicMiniBtnSpinner'],
      ['xuMusicCompactPlayIcon', 'xuMusicCompactBtnSpinner'],
      ['xuMusicFullPlayIcon', 'xuMusicFullBtnSpinner']
    ];
    iconSpinnerPairs.forEach(([iconId, spinnerId]) => {
      const iconEl = document.getElementById(iconId);
      const spinEl = document.getElementById(spinnerId);
      if (!iconEl || !spinEl) return;
      iconEl.classList.toggle('hidden', isLoadingAudio);
      spinEl.classList.toggle('hidden', !isLoadingAudio);
      iconEl.innerHTML = playSvgPath;
      iconEl.classList.toggle('translate-x-0.5', !musicState.isPlaying);
    });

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
        ? 'w-9 h-9 rounded-full bg-white/15 border border-white/30 text-white flex items-center justify-center transition-colors'
        : 'w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 flex items-center justify-center transition-colors';
    }

    const repeatBtn = document.getElementById('xuMusicRepeatBtn');
    const repeatOneBadge = document.getElementById('xuMusicRepeatOneBadge');
    if (repeatBtn) {
      repeatBtn.className = musicState.repeatMode !== 'off'
        ? 'w-9 h-9 rounded-full bg-white/15 border border-white/30 text-white flex items-center justify-center transition-colors relative'
        : 'w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 flex items-center justify-center transition-colors relative';
    }
    if (repeatOneBadge) {
      repeatOneBadge.classList.toggle('hidden', musicState.repeatMode !== 'one');
      repeatOneBadge.classList.toggle('flex', musicState.repeatMode === 'one');
    }

    const volSlider = document.getElementById('xuMusicVolumeSlider');
    if (volSlider) volSlider.value = String(musicState.volume ?? 0.9);
    syncSleepTimerVisuals();
    requestAnimationFrame(syncMusicExternalIndicators);
  }

  // putar lagu dengan prioritas offline permanen, smart temp cache 24 jam, lalu fetch api sekali
  async function playTrackObject(
    rawTrackObj,
    { replaceQueue = null, startAtSec = 0, shouldAutoPlay = true, forceReload = false, switchToPlayingTab = false, keepDismissed = false } = {}
  ) {
    const trackObj = normalizeTrackObj(rawTrackObj);
    if (!trackObj?.videoId) return;
    initAudioEngine();

    // di dalam playTrackObject(), ganti if (!keepDismissed) dengan:
    if (!keepDismissed) {
      musicState.isMiniDismissed = false;
      musicState.isMiniHidden = false;
    }

    const isSameActiveTrack =
      !forceReload &&
      musicState.currentTrack?.videoId === trackObj.videoId &&
      (!pendingTrackTarget || pendingTrackTarget.videoId === trackObj.videoId);

    if (isSameActiveTrack) {
      if (switchToPlayingTab) switchDrawerTab('playing');
      if (isLoadingAudio || isRecoveringAudio) return;

      if (isAudioBufferUnhealthy()) {
        await recoverSuspendedAudioStream({
          shouldAutoPlay: true,
          targetTimeSec: Number(musicState.currentTime || 0)
        });
        return;
      }

      if (audioElement.paused) {
        try {
          await audioElement.play();
          startPlaybackStuckWatchdog(Number(audioElement.currentTime || musicState.currentTime || 0));
        } catch {
          pendingAutoplayResume = true;
        }
      }
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      return;
    }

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

    clearPlaybackStuckWatchdog();
    prefetchedPairKey = '';
    plannedShuffleNextVid = '';

    const seqId = ++trackLoadSeqId;
    pendingTrackTarget = trackObj;
    isLoadingAudio = true;
    if (switchToPlayingTab) switchDrawerTab('playing');
    syncPlayerVisualState();

    let nextObjectUrl = '';
    try {
      let resolvedAudioSrc = '';
      let usedOffline = false;

      if (preloadedNextAudio && preloadedNextAudio.videoId === trackObj.videoId && preloadedNextAudio.blobUrl) {
        nextObjectUrl = preloadedNextAudio.blobUrl;
        resolvedAudioSrc = nextObjectUrl;
        usedOffline = isTrackDownloaded(trackObj.videoId);
        preloadedNextAudio = null;
      } else {
        clearPreloadedNextAudio();

        const offlineBlob = await readAudioBlobFromOfflineStorage(trackObj.videoId);
        if (seqId !== trackLoadSeqId) return;

        if (offlineBlob && offlineBlob.size > 0) {
          nextObjectUrl = URL.createObjectURL(offlineBlob);
          resolvedAudioSrc = nextObjectUrl;
          usedOffline = true;
        } else {
          const tempBlob = await readAudioBlobFromTempCache(trackObj.videoId);
          if (seqId !== trackLoadSeqId) return;

          if (tempBlob && tempBlob.size > 0) {
            nextObjectUrl = URL.createObjectURL(tempBlob);
            resolvedAudioSrc = nextObjectUrl;
            usedOffline = false;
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
            cacheStreamUrlToTempStorage(trackObj.videoId, resolvedAudioSrc);
          }
        }
      }

      if (activeOfflineBlobUrl && activeOfflineBlobUrl !== nextObjectUrl) {
        try { URL.revokeObjectURL(activeOfflineBlobUrl); } catch {}
      }
      activeOfflineBlobUrl = nextObjectUrl;
      isPlayingFromOfflineCache = usedOffline;

      audioElement.pause();
      audioElement.src = resolvedAudioSrc;
      audioElement.load();

      await waitForAudioReady(audioElement, seqId, startAtSec);
      if (seqId !== trackLoadSeqId) return;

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
      if (document.getElementById('xuMusicMiniSeekSlider')) document.getElementById('xuMusicMiniSeekSlider').value = String(pct);
      if (document.getElementById('xuMusicMiniProgressFill')) document.getElementById('xuMusicMiniProgressFill').style.width = `${pct}%`;
      if (document.getElementById('xuMusicCurrentTime')) document.getElementById('xuMusicCurrentTime').textContent = formatDurationSec(curr);
      if (document.getElementById('xuMusicMiniCurrentTime')) document.getElementById('xuMusicMiniCurrentTime').textContent = formatDurationSec(curr, true);
      if (document.getElementById('xuMusicTotalTime')) document.getElementById('xuMusicTotalTime').textContent = formatDurationSec(dur);
      if (document.getElementById('xuMusicMiniTotalTime')) document.getElementById('xuMusicMiniTotalTime').textContent = formatDurationSec(dur, true);

      updateBrowserMediaSession(trackObj);
      renderQueuePanel();
      fetchTrackLyrics(trackObj, false);
      saveMusicStateToStorage(true);

      if (shouldAutoPlay) {
        try {
          await audioElement.play();
          startPlaybackStuckWatchdog(curr);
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
        try { URL.revokeObjectURL(nextObjectUrl); } catch {}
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
    const candidate = resolveNextQueueTrackCandidate(isAutoEnd);
    if (!candidate?.track) return;

    if (preloadedNextAudio && preloadedNextAudio.videoId === candidate.track.videoId && preloadedNextAudio.blobUrl) {
      if (playPreloadedTrackZeroGap(preloadedNextAudio)) return;
    }

    playTrackObject(candidate.track, { forceReload: true, keepDismissed: Boolean(isAutoEnd && musicState.isMiniDismissed) });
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

  async function fetchTrackLyrics(trackObj, allowTranscribe = false, forceRefresh = false) {
    if (!trackObj?.videoId) return;

    if (!allowTranscribe && !forceRefresh) {
      const cachedLyrics = readLyricsFromClientCache(trackObj.videoId);
      if (cachedLyrics?.lyrics?.lines?.length > 0) {
        currentLyricsData = cachedLyrics;
        isLoadingLyrics = false;
        activeLyricIndex = -1;
        renderLyricsPanel(true);
        if (audioElement) {
          syncActiveLyricHighlight(Number(audioElement.currentTime || 0), { forceApply: true, instantJump: true });
        }
        return;
      }
    }

    isLoadingLyrics = true;
    renderLyricsPanel(false);

    try {
      const qs = new URLSearchParams({
        id: trackObj.videoId,
        title: trackObj.title || '',
        artist: trackObj.artist || '',
        transcribe: allowTranscribe ? '1' : '0',
        force: forceRefresh ? '1' : '0'
      });
      const res = await fetch(`/api/music/lyrics?${qs.toString()}`, { credentials: 'same-origin' });
      const json = await res.json().catch(() => ({}));
      if (musicState.currentTrack?.videoId !== trackObj.videoId) return;

      const resolved = json?.result || { lyrics: { type: 'none', lines: [] } };
      currentLyricsData = resolved;
      if (resolved?.lyrics?.lines?.length > 0) {
        writeLyricsToClientCache(trackObj.videoId, resolved);
      }
    } catch {
      if (musicState.currentTrack?.videoId !== trackObj.videoId) return;
      currentLyricsData = { lyrics: { type: 'none', lines: [] } };
    } finally {
      if (musicState.currentTrack?.videoId !== trackObj.videoId) return;
      isLoadingLyrics = false;
      activeLyricIndex = -1;
      renderLyricsPanel(true);
      if (audioElement) {
        syncActiveLyricHighlight(Number(audioElement.currentTime || 0), { forceApply: true, instantJump: true });
      }
    }
  }

  async function triggerManualSyncLyrics() {
    if (!musicState.currentTrack?.videoId) {
      notifyUser('Lirik', 'Putar lagu terlebih dahulu untuk menyinkronkan lirik.', 'info');
      return;
    }

    const btn = document.getElementById('xuMusicSyncLyricsBtn');
    const icon = document.getElementById('xuMusicSyncLyricsIcon');
    if (btn) btn.disabled = true;
    if (icon) icon.classList.add('animate-spin');

    userLyricScrollPauseUntilMs = 0;

    try {
      const lines = currentLyricsData?.lyrics?.lines || [];
      const needsFreshFetch =
        lines.length === 0 ||
        Number(currentLyricsData?.translationVersion || 0) < 2 ||
        (musicState.showTranslation && !lines.some((line) => Boolean(line?.translation)));

      if (needsFreshFetch) {
        lyricsMemoryCache.delete(musicState.currentTrack.videoId);
        await fetchTrackLyrics(musicState.currentTrack, false, true);
      } else if (audioElement) {
        syncActiveLyricHighlight(Number(audioElement.currentTime || 0), { forceApply: true, instantJump: true });
        await new Promise((resolve) => setTimeout(resolve, 380));
      }
    } finally {
      if (icon) icon.classList.remove('animate-spin');
      if (btn) btn.disabled = false;
    }
  }

  function smoothGlideLyricsToRow(containerEl, targetRowEl, instantJump = false) {
    if (!containerEl || !targetRowEl) return;
    if (lyricScrollRafId) {
      cancelAnimationFrame(lyricScrollRafId);
      lyricScrollRafId = null;
    }

    const containerRect = containerEl.getBoundingClientRect();
    const rowRect = targetRowEl.getBoundingClientRect();
    const focalPointY = containerRect.top + containerRect.height * 0.38;
    const targetDelta = (rowRect.top + rowRect.height / 2) - focalPointY;
    const maxScroll = Math.max(0, containerEl.scrollHeight - containerEl.clientHeight);
    const startScroll = containerEl.scrollTop;
    const endScroll = Math.max(0, Math.min(maxScroll, startScroll + targetDelta));

    if (instantJump || Math.abs(endScroll - startScroll) < 1.5) {
      containerEl.scrollTop = endScroll;
      return;
    }

    const durationMs = 520;
    const startTimeMs = performance.now();

    const stepGlide = (nowMs) => {
      if (Date.now() < userLyricScrollPauseUntilMs) {
        lyricScrollRafId = null;
        return;
      }
      const progress = Math.min(1, (nowMs - startTimeMs) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 4);
      containerEl.scrollTop = startScroll + (endScroll - startScroll) * eased;

      if (progress < 1) {
        lyricScrollRafId = requestAnimationFrame(stepGlide);
      } else {
        lyricScrollRafId = null;
      }
    };

    lyricScrollRafId = requestAnimationFrame(stepGlide);
  }

  function renderLyricsPanel(withFadeIn = false) {
    const container = document.getElementById('xuMusicLyricsContainer');
    const transBtn = document.getElementById('xuMusicToggleTransBtn');
    const aiBtn = document.getElementById('xuMusicAiTranscribeBtn');
    if (!container) return;

    const currentVid = String(musicState.currentTrack?.videoId || '');
    const prevRenderedVid = container.getAttribute('data-lyrics-vid') || '';
    const isTrackChanged = currentVid !== prevRenderedVid;
    const hasPendingTopReset = container.getAttribute('data-pending-top-reset') === '1';

    if (transBtn) {
      transBtn.textContent = musicState.showTranslation ? 'Terjemahan: ON' : 'Terjemahan: OFF';
      transBtn.className = musicState.showTranslation
        ? 'px-2.5 py-1 rounded-lg bg-white/10 border border-white/25 text-white font-bold text-[11px] transition-colors'
        : 'px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 font-semibold text-[11px] transition-colors';
    }

    if (isTrackChanged || withFadeIn || isLoadingLyrics || !musicState.currentTrack) {
      if (lyricScrollDebounceTimer) {
        clearTimeout(lyricScrollDebounceTimer);
        lyricScrollDebounceTimer = null;
      }
      if (lyricScrollRafId) {
        cancelAnimationFrame(lyricScrollRafId);
        lyricScrollRafId = null;
      }
      userLyricScrollPauseUntilMs = 0;
      container.setAttribute('data-lyrics-vid', currentVid);
    }

    if (!musicState.currentTrack) {
      aiBtn?.classList.add('hidden');
      container.innerHTML = '<div class="h-full flex items-center justify-center"><p class="text-xs font-mono-code text-slate-500">Putar lagu terlebih dahulu untuk melihat lirik.</p></div>';
      container.scrollTop = 0;
      container.removeAttribute('data-pending-top-reset');
      return;
    }

    if (isLoadingLyrics) {
      aiBtn?.classList.add('hidden');
      container.innerHTML = `
        <div class="h-full min-h-[260px] flex flex-col items-center justify-center gap-3.5">
          <div class="relative w-11 h-11 flex items-center justify-center">
            <span class="absolute inset-0 rounded-full border-2 border-slate-800"></span>
            <span class="w-11 h-11 rounded-full border-2 border-white border-t-transparent animate-spin"></span>
            <span class="absolute w-2.5 h-2.5 rounded-full bg-white animate-pulse"></span>
          </div>
          <p class="text-xs font-mono-code text-slate-400">Memuat lirik sinkron...</p>
        </div>
      `;
      container.scrollTop = 0;
      container.setAttribute('data-pending-top-reset', '1');
      return;
    }

    const lines = currentLyricsData?.lyrics?.lines || [];
    if (lines.length === 0) {
      aiBtn?.classList.remove('hidden');
      container.innerHTML = `
        <div class="h-full min-h-[240px] flex flex-col items-center justify-center gap-3 xu-lyrics-fade-in">
          <p class="text-xs font-mono-code text-slate-400">Lirik belum tersedia untuk lagu ini.</p>
          <button type="button" onclick="window.XuCoreMusic.requestAiLyrics()" class="px-4 py-2 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-300 font-bold text-xs transition-all active:scale-95">
            Generate Lirik AI (Transcribe)
          </button>
        </div>
      `;
      container.scrollTop = 0;
      container.removeAttribute('data-pending-top-reset');
      return;
    }

    aiBtn?.classList.add('hidden');
    const isSynced = currentLyricsData?.lyrics?.type === 'synced';
    const baseRowClass = isSynced
      ? 'xu-lyric-row xu-lyric-future px-3 py-1.5 rounded-2xl text-[20px] sm:text-[23px] font-heading-modern font-extrabold tracking-tight'
      : 'xu-lyric-row xu-lyric-plain px-3 py-1.5 text-[18px] sm:text-[21px] font-heading-modern font-bold tracking-tight';

    const listHtml = lines.map((line, idx) => {
      const canSeek = typeof line.time === 'number' && line.time >= 0;
      const transHtml = musicState.showTranslation && line.translation
        ? `<p class="xu-lyric-trans text-[13px] sm:text-[14px] mt-1 font-sans font-medium leading-snug">${escHtml(line.translation)}</p>`
        : '';
      return `
        <div data-lyric-idx="${idx}" ${canSeek ? `onclick="window.XuCoreMusic.seekToSeconds(${line.time})"` : ''} class="${baseRowClass} ${canSeek ? 'cursor-pointer select-none' : ''}">
          <p class="leading-snug">${escHtml(line.text || '• • •')}</p>
          ${transHtml}
        </div>
      `;
    }).join('');

    container.innerHTML = `<div class="pt-1 pb-24 space-y-3.5 ${withFadeIn ? 'xu-lyrics-fade-in' : ''}">${listHtml}</div>`;

    if (isTrackChanged || withFadeIn || hasPendingTopReset) {
      if (container.offsetParent !== null) {
        container.scrollTop = 0;
        container.removeAttribute('data-pending-top-reset');
        requestAnimationFrame(() => {
          if (activeLyricIndex <= 0 || !isSynced) {
            container.scrollTop = 0;
          }
        });
      } else {
        container.setAttribute('data-pending-top-reset', '1');
      }
    }
  }

  function syncActiveLyricHighlight(currentSec, { forceApply = false, instantJump = false } = {}) {
    const container = document.getElementById('xuMusicLyricsContainer');
    if (!container) return;

    if (currentLyricsData?.lyrics?.type !== 'synced') {
      if (instantJump && activeDrawerTab === 'lyrics' && isDrawerOpen && container.getAttribute('data-pending-top-reset') === '1') {
        container.scrollTop = 0;
        container.removeAttribute('data-pending-top-reset');
      }
      return;
    }

    const lines = currentLyricsData.lyrics.lines || [];
    if (lines.length === 0) return;

    let nextIdx = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (currentSec + 0.2 >= Number(lines[i].time || 0)) nextIdx = i;
      else break;
    }

    if (!forceApply && nextIdx === activeLyricIndex) return;
    activeLyricIndex = nextIdx;

    let activeRowEl = null;
    container.querySelectorAll('.xu-lyric-row').forEach((row) => {
      const idx = Number(row.getAttribute('data-lyric-idx'));
      const diff = activeLyricIndex === -1 ? 1 : (idx - activeLyricIndex);
      const isCurrent = activeLyricIndex !== -1 && diff === 0;
      const isPast = activeLyricIndex !== -1 && diff < 0;
      const isFuture = activeLyricIndex === -1 || diff > 0;
      const isNear = activeLyricIndex !== -1 && Math.abs(diff) === 1;

      row.classList.toggle('xu-lyric-active', isCurrent);
      row.classList.toggle('xu-lyric-past', isPast);
      row.classList.toggle('xu-lyric-future', isFuture);
      row.classList.toggle('xu-lyric-near', isNear);

      if (isCurrent) activeRowEl = row;
    });

    if (activeDrawerTab !== 'lyrics' || !isDrawerOpen) return;

    if (!activeRowEl) {
      if (instantJump || forceApply) {
        if (lyricScrollDebounceTimer) clearTimeout(lyricScrollDebounceTimer);
        if (lyricScrollRafId) {
          cancelAnimationFrame(lyricScrollRafId);
          lyricScrollRafId = null;
        }
        container.scrollTop = 0;
        container.removeAttribute('data-pending-top-reset');
        requestAnimationFrame(() => {
          if (activeLyricIndex === -1) container.scrollTop = 0;
        });
      }
      return;
    }

    container.removeAttribute('data-pending-top-reset');

    if (instantJump) {
      if (lyricScrollDebounceTimer) clearTimeout(lyricScrollDebounceTimer);
      userLyricScrollPauseUntilMs = 0;
      const targetRow = activeRowEl;
      requestAnimationFrame(() => {
        smoothGlideLyricsToRow(container, targetRow, true);
      });
      return;
    }

    if (Date.now() > userLyricScrollPauseUntilMs) {
      if (lyricScrollDebounceTimer) clearTimeout(lyricScrollDebounceTimer);
      const targetRow = activeRowEl;
      lyricScrollDebounceTimer = setTimeout(() => {
        smoothGlideLyricsToRow(container, targetRow, false);
      }, 40);
    }
  }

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
            <p data-song-title-id="${escHtml(vid)}" class="text-xs font-bold ${isCurrent ? 'text-emerald-400' : 'text-white'} truncate">${escHtml(track.title)}</p>
            <p class="text-[11px] text-slate-400 truncate mt-0.5">${escHtml(track.artist)}${track.duration ? ` • ${escHtml(track.duration)}` : ''}</p>
          </div>
        </button>

        <div class="flex items-center gap-1 shrink-0">
          <button type="button" data-fav-btn-id="${escHtml(vid)}" onclick="window.XuCoreMusic.toggleFavoriteById('${escJsArg(vid)}')" title="${liked ? 'Hapus dari Favorit' : 'Tambah ke Favorit'}" aria-label="Favorit" class="w-7 h-7 rounded-lg bg-slate-950/90 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-rose-400 flex items-center justify-center shrink-0 transition-colors">
            ${getHeartIconSvg(liked, 'w-3.5 h-3.5')}
          </button>
          <button type="button" data-dl-btn-id="${escHtml(vid)}" onclick="window.XuCoreMusic.toggleOfflineById('${escJsArg(vid)}')" title="${downloaded ? 'Tersimpan Offline (Ketuk untuk hapus)' : 'Simpan Offline'}" aria-label="Simpan Offline" class="w-7 h-7 rounded-lg bg-slate-950/90 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center shrink-0 transition-colors">
            ${getDownloadIconHtml(vid, 'w-3.5 h-3.5')}
          </button>
          <button type="button" onclick="window.XuCoreMusic.enqueueByVideoId('${escJsArg(vid)}')" title="Tambah ke Antrean" aria-label="Tambah ke Antrean" class="w-7 h-7 rounded-lg bg-slate-950/90 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white flex items-center justify-center shrink-0 transition-colors">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 4v16m8-8H4"/></svg>
          </button>
        </div>
      </div>
    `;
  }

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
          <button type="button" onclick="window.XuCoreMusic.playByVideoId('${escJsArg(firstVid)}', '${collectionType}')" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white text-slate-950 font-bold text-xs whitespace-nowrap shrink-0 active:scale-95 transition-transform">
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
            <button type="button" onclick="window.XuCoreMusic.closeDetailView()" class="inline-flex items-center gap-1.5 text-xs font-semibold text-white hover:underline">← Kembali ke hasil</button>
            <div class="w-full min-w-0 flex items-center gap-3.5 p-3.5 rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
              <img src="${escHtml(album.cover || '')}" alt="Cover" class="w-16 h-16 sm:w-20 sm:h-20 rounded-xl object-cover shrink-0 bg-slate-950" />
              <div class="min-w-0 flex-1 space-y-1.5">
                <h3 class="font-heading-modern text-sm sm:text-base font-extrabold text-white truncate">${escHtml(album.title)}</h3>
                <p class="text-[11px] font-mono-code text-slate-400 truncate">${normalizedSongs.length} lagu</p>
                ${firstVid ? `<button type="button" onclick="window.XuCoreMusic.playByVideoId('${escJsArg(firstVid)}', 'detail')" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white text-slate-950 font-bold text-xs whitespace-nowrap active:scale-95 transition-transform">Putar Semua</button>` : ''}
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
            <button type="button" onclick="window.XuCoreMusic.closeDetailView()" class="inline-flex items-center gap-1.5 text-xs font-semibold text-white hover:underline">← Kembali ke hasil</button>
            <div class="w-full min-w-0 flex items-center gap-3.5 p-3.5 rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
              <img src="${escHtml(artist.cover || '')}" alt="Artis" class="w-16 h-16 sm:w-20 sm:h-20 rounded-full object-cover shrink-0 border border-white/20 bg-slate-950" />
              <div class="min-w-0 flex-1 space-y-1.5">
                <h3 class="font-heading-modern text-sm sm:text-base font-extrabold text-white truncate">${escHtml(artist.name)}</h3>
                <p class="text-[11px] font-mono-code text-slate-400 truncate">${normalizedSongs.length} lagu populer</p>
                ${firstVid ? `<button type="button" onclick="window.XuCoreMusic.playByVideoId('${escJsArg(firstVid)}', 'detail')" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white text-slate-950 font-bold text-xs whitespace-nowrap active:scale-95 transition-transform">Putar Lagu Populer</button>` : ''}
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
        <div data-song-row-id="${escHtml(vid)}" data-queue-item-vid="${escHtml(vid)}" class="w-full min-w-0 rounded-xl bg-slate-900/80 border ${isCurrent ? 'border-white/30' : 'border-slate-800/85'} px-2 py-2 flex items-center gap-2 overflow-hidden transition-transform">
          <div data-queue-drag-handle="1" title="Geser untuk ubah urutan" aria-label="Geser urutan lagu" class="xu-queue-drag-handle w-7 h-9 rounded-lg hover:bg-slate-800/80 text-slate-500 hover:text-slate-200 flex items-center justify-center shrink-0">
            <svg class="w-4 h-4 pointer-events-none" fill="currentColor" viewBox="0 0 24 24"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>
          </div>
          <button type="button" onclick="window.XuCoreMusic.playQueueByVideoId('${escJsArg(vid)}')" class="flex items-center gap-2.5 flex-1 min-w-0 text-left overflow-hidden">
            <span data-queue-order-num="1" class="w-4 text-center font-mono-code text-[10px] ${isCurrent ? 'text-emerald-400 font-bold' : 'text-slate-500'} shrink-0">${idx + 1}</span>
            <div class="relative w-10 h-10 rounded-lg overflow-hidden bg-slate-950 shrink-0">
              <img src="${escHtml(track.thumbnail)}" alt="Cover" class="w-full h-full object-cover" />
              <span data-eq-overlay="${escHtml(vid)}" class="${isCurrent ? 'flex' : 'hidden'} absolute inset-0 bg-black/55 items-end justify-center gap-[2px] pb-2 pointer-events-none">
                <span class="xu-eq-bar xu-eq-b1 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
                <span class="xu-eq-bar xu-eq-b2 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
                <span class="xu-eq-bar xu-eq-b3 ${isEqRunning ? '' : 'xu-eq-paused'}"></span>
              </span>
            </div>
            <div class="min-w-0 flex-1">
              <p data-song-title-id="${escHtml(vid)}" class="text-xs font-bold ${isCurrent ? 'text-emerald-400' : 'text-white'} truncate">${escHtml(track.title)}</p>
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
    toggleSleepTimerPopover(false);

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
        ? 'xu-music-tab-btn py-1.5 rounded-lg font-bold bg-white text-slate-950 transition-all'
        : 'xu-music-tab-btn py-1.5 rounded-lg font-semibold text-slate-400 hover:text-white transition-all';
    });

    if (activeDrawerTab === 'lyrics') {
      renderLyricsPanel(false);
      if (musicState.currentTrack && !currentLyricsData && !isLoadingLyrics) {
        fetchTrackLyrics(musicState.currentTrack, false);
      } else if (audioElement) {
        syncActiveLyricHighlight(Number(audioElement.currentTime || 0), { forceApply: true, instantJump: true });
      }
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

  // api publik global window.XuCoreMusic
  window.XuCoreMusic = {
    // di dalam window.XuCoreMusic = { ... }, ganti method open, close, dismissMini, restoreMini dengan:
    open(defaultTab = '') {
      isDrawerOpen = true;
      musicState.isMiniDismissed = false;
      musicState.isMiniHidden = false;
      const overlay = document.getElementById('xuMusicDrawerOverlay');
      if (overlay) {
        overlay.classList.remove('hidden');
        overlay.classList.add('flex');
        overlay.style.display = 'flex';
      }
      const nextTab = defaultTab || (musicState.currentTrack ? 'playing' : 'search');
      switchDrawerTab(nextTab);
      if (nextTab === 'search' && !lastSearchPayload && !activeDetailView) {
        renderDefaultSearchHome();
      }
      syncPlayerVisualState();
      syncAllSongRowsActiveState();
      saveMusicStateToStorage(true);
    },

    close() {
      isDrawerOpen = false;
      toggleSleepTimerPopover(false);
      const overlay = document.getElementById('xuMusicDrawerOverlay');
      if (overlay) {
        overlay.classList.add('hidden');
        overlay.classList.remove('flex');
        overlay.style.display = 'none';
      }
      document.getElementById('xuMusicSuggestDropdown')?.classList.add('hidden');
      syncPlayerVisualState();
    },

    // menyembunyikan bar mini player tanpa menjeda atau menghentikan pemutaran audio
    dismissMini() {
      musicState.isMiniDismissed = true;
      musicState.isMiniHidden = true;
      const miniWrap = document.getElementById('xuMusicFloatingMiniBar');
      if (miniWrap) {
        miniWrap.classList.add('hidden');
        miniWrap.style.display = 'none';
      }
      syncPlayerVisualState();
      saveMusicStateToStorage(true);
    },

    restoreMini() {
      musicState.isMiniDismissed = false;
      musicState.isMiniHidden = false;
      syncPlayerVisualState();
      saveMusicStateToStorage(true);
    },

    switchTab: switchDrawerTab,

    setSearchFilter(filterKey) {
      activeSearchFilter = filterKey || 'all';
      activeDetailView = null;
      document.querySelectorAll('.xu-music-filter-btn').forEach((btn) => {
        const isMatched = btn.getAttribute('data-music-filter') === activeSearchFilter;
        btn.className = isMatched
          ? 'xu-music-filter-btn px-3 py-1 rounded-full bg-white text-slate-950 font-bold whitespace-nowrap shrink-0'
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
      if (isQueueDraggingActive) return;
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

    toggleSleepTimerMenu: toggleSleepTimerPopover,
    setSleepTimer: startSleepTimerMinutes,
    cancelSleepTimer() {
      startSleepTimerMinutes(0);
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

    async togglePlay() {
      if (isLoadingAudio || isRecoveringAudio) return;
      if (!musicState.currentTrack) {
        this.open('search');
        return;
      }
      initAudioEngine();

      if (audioElement.paused) {
        const savedSec = Number(musicState.currentTime || 0);
        if (isAudioBufferUnhealthy()) {
          await recoverSuspendedAudioStream({
            shouldAutoPlay: true,
            targetTimeSec: savedSec
          });
          return;
        }

        if (savedSec > 1 && Number(audioElement.currentTime || 0) < 0.25 && Number.isFinite(audioElement.duration)) {
          try {
            audioElement.currentTime = Math.min(savedSec, Math.max(0, audioElement.duration - 0.5));
          } catch {}
        }

        try {
          await audioElement.play();
          startPlaybackStuckWatchdog(savedSec);
        } catch {
          await recoverSuspendedAudioStream({
            shouldAutoPlay: true,
            targetTimeSec: savedSec,
            forceNetworkRefresh: true
          });
        }
      } else {
        clearPlaybackStuckWatchdog();
        audioElement.pause();
      }
    },

    next: () => playNextTrack(false),
    prev: () => playPreviousTrack(),

    seekToRatio(percentVal) {
      if (!musicState.currentTrack) return;
      initAudioEngine();
      const ratio = Math.max(0, Math.min(100, Number(percentVal) || 0)) / 100;
      const liveDur = Number(audioElement?.duration || 0);
      const fallbackDur = parseDurationLabelToSec(musicState.currentTrack.duration);
      const resolvedDur = Number.isFinite(liveDur) && liveDur > 0 ? liveDur : fallbackDur;
      if (resolvedDur <= 0) return;

      const targetSec = ratio * resolvedDur;
      musicState.currentTime = targetSec;

      const currEl = document.getElementById('xuMusicCurrentTime');
      const miniCurrEl = document.getElementById('xuMusicMiniCurrentTime');
      const miniFill = document.getElementById('xuMusicMiniProgressFill');
      if (currEl) currEl.textContent = formatDurationSec(targetSec);
      if (miniCurrEl) miniCurrEl.textContent = formatDurationSec(targetSec, true);
      if (miniFill) miniFill.style.width = `${ratio * 100}%`;

      if (isAudioBufferUnhealthy()) {
        recoverSuspendedAudioStream({
          shouldAutoPlay: Boolean(musicState.isPlaying),
          targetTimeSec: targetSec
        });
        return;
      }

      audioElement.currentTime = targetSec;
      syncActiveLyricHighlight(targetSec, { forceApply: true, instantJump: false });
      updateMediaSessionPositionState(true);
    },

    seekToSeconds(sec) {
      if (!musicState.currentTrack) return;
      initAudioEngine();
      const targetSec = Math.max(0, Number(sec) || 0);
      musicState.currentTime = targetSec;

      if (isAudioBufferUnhealthy()) {
        recoverSuspendedAudioStream({
          shouldAutoPlay: true,
          targetTimeSec: targetSec
        });
        return;
      }

      audioElement.currentTime = targetSec;
      if (audioElement.paused) {
        audioElement.play().catch(() => {
          recoverSuspendedAudioStream({ shouldAutoPlay: true, targetTimeSec: targetSec });
        });
      }
      syncActiveLyricHighlight(targetSec, { forceApply: true, instantJump: false });
      updateMediaSessionPositionState(true);
    },

    setVolume(val) {
      const clamped = Math.max(0, Math.min(1, Number(val)));
      musicState.volume = clamped;
      sleepTimerFadeBaseVolume = null;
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

    syncLyrics: triggerManualSyncLyrics,

    toggleLyricsTranslation() {
      musicState.showTranslation = !musicState.showTranslation;
      renderLyricsPanel(false);
      if (
        musicState.showTranslation &&
        musicState.currentTrack?.videoId &&
        currentLyricsData?.lyrics?.lines?.length > 0 &&
        Number(currentLyricsData?.translationVersion || 0) < 2
      ) {
        fetchTrackLyrics(musicState.currentTrack, false, true);
      } else if (audioElement) {
        syncActiveLyricHighlight(Number(audioElement.currentTime || 0), { forceApply: true, instantJump: true });
      }
      saveMusicStateToStorage(true);
    },

    requestAiLyrics() {
      if (!musicState.currentTrack) return;
      notifyUser('Lirik AI', 'Sedang menyusun lirik otomatis, mohon tunggu sebentar...', 'info');
      fetchTrackLyrics(musicState.currentTrack, true);
    },

    toggleMiniCollapse(isCollapsed) {
      musicState.isMiniCollapsed = Boolean(isCollapsed);
      musicState.isMiniDismissed = false;
      syncPlayerVisualState();
      saveMusicStateToStorage(true);
    },

    pauseForExternalMedia() {
      if (audioElement && !audioElement.paused) {
        audioElement.pause();
      }
    },

    syncAccount(userId) {
      const cleanUid = String(userId || '').trim();
      if (!cleanUid) return;
      activeMusicAccountUserId = cleanUid;
      try {
        const scopedRaw = localStorage.getItem(`${MUSIC_STATE_KEY_BASE}_${cleanUid}`);
        if (!scopedRaw) return;
        const parsed = JSON.parse(scopedRaw);
        if (!parsed || typeof parsed !== 'object') return;
        musicState.favoriteTracks = registerTracksList(parsed.favoriteTracks);
        musicState.downloadedTracks = registerTracksList(parsed.downloadedTracks);
        musicState.recentTracks = registerTracksList(parsed.recentTracks).slice(0, MAX_RECENT_TRACKS);
        syncPlayerVisualState();
        syncAllSongRowsActiveState();
      } catch {
        // abaikan error pembacaan state akun musik
      }
    },

    clearPlaybackUiOnLogout() {
      activeMusicAccountUserId = '';
      clearPlaybackStuckWatchdog();
      clearSleepTimerInternal(false);
      if (audioElement) {
        audioElement.pause();
        audioElement.removeAttribute('src');
        audioElement.load();
      }
      pendingTrackTarget = null;
      musicState.currentTrack = null;
      musicState.isPlaying = false;
      musicState.currentTime = 0;
      musicState.isMiniDismissed = false;
      isDrawerOpen = false;
      document.getElementById('xuMusicDrawerOverlay')?.classList.add('hidden');
      document.getElementById('xuMusicFloatingMiniBar')?.classList.add('hidden');
      syncMusicExternalIndicators();
    }
  };

  // inisialisasi modul, jalankan garbage collector cache 24 jam, dan auto-resume lintas halaman
  function bootMusicPlayer() {
    injectMusicStylesOnce();
    injectMusicDomContainers();
    loadMusicStateFromStorage();
    initAudioEngine();
    syncPlayerVisualState();
    renderDefaultSearchHome();

    purgeExpiredTempAudioCache();

    window.addEventListener('resize', () => {
      syncMusicExternalIndicators();
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (isSleepTimerMenuOpen) toggleSleepTimerPopover(false);
        else if (isDrawerOpen) window.XuCoreMusic.close();
      }
    });

    if (musicState.currentTrack?.videoId) {
      const shouldResume = Boolean(musicState.isPlaying);
      playTrackObject(musicState.currentTrack, {
        startAtSec: Number(musicState.currentTime || 0),
        shouldAutoPlay: shouldResume,
        forceReload: true,
        keepDismissed: Boolean(musicState.isMiniDismissed || musicState.isMiniHidden)
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootMusicPlayer);
  } else {
    bootMusicPlayer();
  }
})();