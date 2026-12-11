// modul splash screen monogram xu dan transisi antar halaman
(function initXuCoreGlobalSplash() {
  'use strict';

  if (window._xuGlobalSplashBooted) return;
  window._xuGlobalSplashBooted = true;

  const THEME_STORAGE_KEY = 'xucore_theme_pref';
  const SPLASH_BOX_SIZE = 118;
  const VIEWBOX_SIZE = 64;
  const MONOGRAM_PATHS = [
    'M 12.8 17.5 C 14.5 15.5, 17.8 15.2, 19.8 17.6 C 21.2 19.3, 21.0 22.0, 19.8 25.4 C 18.2 29.8, 16.4 34.6, 15.6 38.6 C 15.0 41.5, 15.4 43.2, 17.2 43.6 C 20.0 44.2, 23.5 40.5, 27.2 35.4 C 29.8 31.8, 32.2 27.5, 33.6 24.2 C 34.8 21.4, 36.2 18.5, 38.2 17.8 C 40.8 16.9, 43.5 18.6, 43.2 22.2 C 42.8 27.2, 40.6 33.8, 39.8 38.4 C 39.2 41.8, 40.2 43.5, 42.2 43.5 C 44.5 43.5, 47.8 38.4, 50.4 32.8 C 52.4 28.5, 54.2 24.0, 55.0 21.8 C 55.6 20.2, 54.2 19.0, 52.6 20.8 C 49.6 24.2, 46.5 32.4, 44.6 37.8 C 43.4 41.2, 41.8 44.8, 38.6 44.8 C 35.4 44.8, 33.8 40.5, 34.8 34.2 C 35.8 28.2, 38.2 21.2, 35.8 19.6 C 33.6 18.2, 29.2 25.5, 25.4 32.2 C 21.4 39.2, 17.2 45.4, 13.8 46.2 C 10.6 47.0, 8.5 44.0, 9.4 37.5 C 10.2 31.8, 12.8 24.2, 10.4 19.6 C 9.8 18.4, 11.2 16.2, 12.8 17.5 Z',
    'M 12.5 41.2 C 14.5 38.2, 19.2 32.2, 24.6 25.8 C 28.5 21.2, 32.2 17.8, 33.2 18.5 C 34.2 19.2, 31.2 24.2, 26.5 30.5 C 21.5 37.2, 15.8 43.5, 14.2 43.8 C 13.2 44.0, 11.8 42.2, 12.5 41.2 Z'
  ];

  // memastikan atribut data-theme aktif sebelum splash digambar
  function resolveActiveTheme() {
    const existing = document.documentElement.getAttribute('data-theme');
    if (existing === 'light' || existing === 'dark') return existing;
    let saved = null;
    try {
      saved = localStorage.getItem(THEME_STORAGE_KEY);
    } catch {}
    if (!saved) {
      saved = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    document.documentElement.setAttribute('data-theme', saved);
    document.documentElement.classList.toggle('dark', saved === 'dark');
    return saved;
  }

  const initialTheme = resolveActiveTheme();

  // memastikan font brand shrikhand tersedia di halaman non-dashboard secara non-blocking
  if (document.head && !document.querySelector('link[href*="Shrikhand"]')) {
    const fontLink = document.createElement('link');
    fontLink.rel = 'stylesheet';
    fontLink.href = 'https://fonts.googleapis.com/css2?family=Shrikhand&display=swap';
    document.head.appendChild(fontLink);
  }

  // menyuntikkan css splash secara sinkron ke head tanpa efek aura dan menyertakan gaya teks brand
  if (!document.getElementById('xuCoreSplashStyle')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'xuCoreSplashStyle';
    styleEl.textContent = [
      '@keyframes xuMonogramTrace{0%{stroke-dashoffset:100}100%{stroke-dashoffset:0}}',
      '.xu-page-splash{position:fixed;inset:0;z-index:99990;background-color:#09090b;contain:layout style paint;opacity:1;visibility:visible;will-change:opacity;transition:opacity 200ms cubic-bezier(.22,1,.36,1),visibility 200ms ease}',
      ':root[data-theme="light"] .xu-page-splash{background-color:#f6f6f7}',
      '.xu-page-splash.xu-splash-entering{transition:opacity 110ms ease-out,visibility 110ms ease-out}',
      '.xu-page-splash.xu-splash-hidden{opacity:0;visibility:hidden;pointer-events:none}',
      '.xu-splash-center{position:absolute;top:50vh;top:50svh;left:50vw;transform:translate3d(-50%,-50%,0);display:flex;flex-direction:column;align-items:center;justify-content:center}',
      `.xu-splash-xu-box{position:relative;width:${SPLASH_BOX_SIZE}px;height:${SPLASH_BOX_SIZE}px;display:flex;align-items:center;justify-content:center}`,
      '.xu-splash-xu-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;opacity:0}',
      '.xu-splash-xu-svg{position:relative;width:100%;height:100%;overflow:visible}',
      '.xu-splash-xu-base{fill:rgba(255,255,255,.045);stroke:rgba(255,255,255,.18);stroke-width:1.35;stroke-linejoin:round;stroke-linecap:round}',
      '.xu-splash-xu-halo{fill:none;stroke:rgba(255,255,255,.26);stroke-width:3.6;stroke-linejoin:round;stroke-linecap:round;stroke-dasharray:24 76;stroke-dashoffset:100;animation:xuMonogramTrace 1.4s linear infinite;animation-delay:var(--xu-splash-delay,0ms)}',
      '.xu-splash-xu-beam{fill:none;stroke:#fff;stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round;stroke-dasharray:24 76;stroke-dashoffset:100;animation:xuMonogramTrace 1.4s linear infinite;animation-delay:var(--xu-splash-delay,0ms)}',
      '.xu-splash-brand-text{display:inline-block;margin-top:-16px;font-family:"Shrikhand","Arial Black","Outfit","Poppins",sans-serif;font-size:1.52rem;font-weight:400;line-height:1;font-style:normal;letter-spacing:0.015em;padding-right:4px;transform:skewX(8deg);color:#ffffff;user-select:none;white-space:nowrap}',
      ':root[data-theme="light"] .xu-splash-xu-base{fill:rgba(9,9,11,.05);stroke:rgba(9,9,11,.18)}',
      ':root[data-theme="light"] .xu-splash-xu-halo{stroke:rgba(9,9,11,.18)}',
      ':root[data-theme="light"] .xu-splash-xu-beam{stroke:#09090b}',
      ':root[data-theme="light"] .xu-splash-brand-text{color:#09090b}'
    ].join('');
    (document.head || document.documentElement).appendChild(styleEl);
  }

  // memasang elemen splash langsung di root html agar tampil di frame pertama
  let splashEl = document.getElementById('xuPageTransitionSplash');
  if (!splashEl) {
    splashEl = document.createElement('div');
    splashEl.id = 'xuPageTransitionSplash';
    splashEl.className = 'xu-page-splash';
    splashEl.setAttribute('aria-hidden', 'true');
    splashEl.innerHTML = [
      '<div class="xu-splash-center">',
      '  <div class="xu-splash-xu-box">',
      '    <canvas id="xuSplashCanvas" class="xu-splash-xu-canvas"></canvas>',
      `    <svg id="xuSplashFallbackSvg" class="xu-splash-xu-svg" viewBox="0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}" fill="none" xmlns="http://www.w3.org/2000/svg">`,
      `      <path id="xuSplashMeasurePath0" class="xu-splash-xu-base" d="${MONOGRAM_PATHS[0]}" />`,
      `      <path id="xuSplashMeasurePath1" class="xu-splash-xu-base" d="${MONOGRAM_PATHS[1]}" />`,
      `      <path class="xu-splash-xu-halo" pathLength="100" d="${MONOGRAM_PATHS[0]}" />`,
      `      <path class="xu-splash-xu-halo" pathLength="100" d="${MONOGRAM_PATHS[1]}" />`,
      `      <path class="xu-splash-xu-beam" pathLength="100" d="${MONOGRAM_PATHS[0]}" />`,
      `      <path class="xu-splash-xu-beam" pathLength="100" d="${MONOGRAM_PATHS[1]}" />`,
      '    </svg>',
      '  </div>',
      '  <span class="xu-splash-brand-text">Xu Core</span>',
      '</div>'
    ].join('');
    document.documentElement.appendChild(splashEl);
  }

  splashEl.style.setProperty('--xu-splash-delay', `${-(Date.now() % 1400)}ms`);

  // menjalankan animasi kontur kedua path monogram pada worker terpisah tanpa blank frame
  const canvasEl = document.getElementById('xuSplashCanvas');
  const svgEl = document.getElementById('xuSplashFallbackSvg');
  const measurePath0 = document.getElementById('xuSplashMeasurePath0');
  const measurePath1 = document.getElementById('xuSplashMeasurePath1');
  let workerCtl = null;

  if (
    canvasEl &&
    measurePath0 &&
    measurePath1 &&
    typeof canvasEl.transferControlToOffscreen === 'function' &&
    typeof Worker !== 'undefined'
  ) {
    try {
      const len0 = typeof measurePath0.getTotalLength === 'function' ? measurePath0.getTotalLength() : 215;
      const len1 = typeof measurePath1.getTotalLength === 'function' ? measurePath1.getTotalLength() : 78;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const isLight = initialTheme === 'light';

      const workerSource = [
        'var ctx=null,xuPaths=[],vbSize=64,isLight=false,isActive=true,rafId=null;',
        'var reqFrame=self.requestAnimationFrame||function(cb){return setTimeout(cb,16);};',
        'var cancelFrame=self.cancelAnimationFrame||clearTimeout;',
        'function draw(){',
        '  if(!isActive||!ctx||!xuPaths.length){rafId=null;return;}',
        '  ctx.clearRect(0,0,vbSize,vbSize);',
        '  ctx.setLineDash([]);',
        '  ctx.fillStyle=isLight?"rgba(9,9,11,0.05)":"rgba(255,255,255,0.045)";',
        '  ctx.strokeStyle=isLight?"rgba(9,9,11,0.18)":"rgba(255,255,255,0.18)";',
        '  ctx.lineWidth=1.35;',
        '  for(var i=0;i<xuPaths.length;i++){ctx.fill(xuPaths[i].path);ctx.stroke(xuPaths[i].path);}',
        '  var p=(Date.now()%1400)/1400;',
        '  ctx.strokeStyle=isLight?"rgba(9,9,11,0.18)":"rgba(255,255,255,0.26)";',
        '  ctx.lineWidth=3.6;',
        '  for(var j=0;j<xuPaths.length;j++){',
        '    var lj=xuPaths[j].len;',
        '    ctx.setLineDash([lj*0.24,lj*0.76]);',
        '    ctx.lineDashOffset=lj*(1-p);',
        '    ctx.stroke(xuPaths[j].path);',
        '  }',
        '  ctx.strokeStyle=isLight?"#09090b":"#ffffff";',
        '  ctx.lineWidth=1.6;',
        '  for(var k=0;k<xuPaths.length;k++){',
        '    var lk=xuPaths[k].len;',
        '    ctx.setLineDash([lk*0.24,lk*0.76]);',
        '    ctx.lineDashOffset=lk*(1-p);',
        '    ctx.stroke(xuPaths[k].path);',
        '  }',
        '  rafId=reqFrame(draw);',
        '}',
        'self.onmessage=function(ev){',
        '  var m=ev.data||{};',
        '  if(m.type==="init"){',
        '    if(typeof Path2D==="undefined"||!Array.isArray(m.paths)){self.postMessage({type:"fail"});return;}',
        '    var c=m.canvas;var d=m.dpr||1;vbSize=m.viewBoxSize||64;isLight=Boolean(m.isLight);',
        '    c.width=Math.round(m.width*d);c.height=Math.round(m.height*d);',
        '    ctx=c.getContext("2d");',
        '    if(!ctx){self.postMessage({type:"fail"});return;}',
        '    xuPaths=[];',
        '    for(var idx=0;idx<m.paths.length;idx++){',
        '      xuPaths.push({path:new Path2D(m.paths[idx].d),len:m.paths[idx].len||100});',
        '    }',
        '    ctx.setTransform(d*(m.width/vbSize),0,0,d*(m.height/vbSize),0,0);',
        '    ctx.lineJoin="round";ctx.lineCap="round";',
        '    isActive=true;draw();self.postMessage({type:"ready"});',
        '  }else if(m.type==="state"){',
        '    isActive=Boolean(m.active);',
        '    if(typeof m.isLight==="boolean")isLight=m.isLight;',
        '    if(isActive&&rafId===null){draw();}',
        '    else if(!isActive&&rafId!==null){cancelFrame(rafId);rafId=null;}',
        '  }',
        '};'
      ].join('');

      const blobUrl = URL.createObjectURL(new Blob([workerSource], { type: 'application/javascript' }));
      const splashWorker = new Worker(blobUrl);
      const offscreen = canvasEl.transferControlToOffscreen();

      splashWorker.onmessage = function (ev) {
        if (ev.data && ev.data.type === 'ready') {
          canvasEl.style.opacity = '1';
          if (svgEl) svgEl.style.display = 'none';
          URL.revokeObjectURL(blobUrl);
        } else if (ev.data && ev.data.type === 'fail') {
          canvasEl.style.opacity = '0';
          if (svgEl) svgEl.style.display = '';
          splashWorker.terminate();
          URL.revokeObjectURL(blobUrl);
        }
      };

      splashWorker.postMessage(
        {
          type: 'init',
          canvas: offscreen,
          width: SPLASH_BOX_SIZE,
          height: SPLASH_BOX_SIZE,
          viewBoxSize: VIEWBOX_SIZE,
          dpr,
          paths: [
            { d: MONOGRAM_PATHS[0], len: len0 },
            { d: MONOGRAM_PATHS[1], len: len1 }
          ],
          isLight
        },
        [offscreen]
      );

      workerCtl = {
        setActive: function (active, lightMode) {
          try {
            splashWorker.postMessage({ type: 'state', active: Boolean(active), isLight: lightMode });
          } catch {}
        }
      };
      window._xuSplashWorkerCtl = workerCtl;
    } catch {
      if (svgEl) svgEl.style.display = '';
    }
  }

  // mengelola transisi masuk dan keluar antar halaman internal
  let failsafeTimer = null;
  let workerPauseTimer = null;

  function clearTimers() {
    if (failsafeTimer) {
      clearTimeout(failsafeTimer);
      failsafeTimer = null;
    }
    if (workerPauseTimer) {
      clearTimeout(workerPauseTimer);
      workerPauseTimer = null;
    }
  }

  function hideSplash() {
    clearTimers();
    if (!splashEl) return;
    splashEl.classList.remove('xu-splash-entering');
    splashEl.classList.add('xu-splash-hidden');
    workerPauseTimer = setTimeout(() => {
      if (workerCtl) workerCtl.setActive(false);
    }, 240);
  }

  function showSplash() {
    clearTimers();
    if (!splashEl) return;
    const isLightNow = document.documentElement.getAttribute('data-theme') === 'light';
    if (workerCtl) workerCtl.setActive(true, isLightNow);
    splashEl.style.setProperty('--xu-splash-delay', `${-(Date.now() % 1400)}ms`);
    splashEl.classList.add('xu-splash-entering');
    splashEl.classList.remove('xu-splash-hidden');
  }

  function scheduleInitialHide() {
    setTimeout(() => {
      requestAnimationFrame(hideSplash);
    }, 260);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleInitialHide, { once: true });
  } else {
    scheduleInitialHide();
  }

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const linkEl = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!linkEl) return;
    if (linkEl.target === '_blank' || linkEl.hasAttribute('download')) return;

    const rawHref = String(linkEl.getAttribute('href') || '').trim();
    if (
      !rawHref ||
      rawHref.startsWith('#') ||
      rawHref.startsWith('javascript:') ||
      rawHref.startsWith('mailto:') ||
      rawHref.startsWith('tel:')
    ) {
      return;
    }

    let targetUrl;
    try {
      targetUrl = new URL(linkEl.href, window.location.origin);
    } catch {
      return;
    }
    if (targetUrl.origin !== window.location.origin) return;
    if (targetUrl.pathname === window.location.pathname && targetUrl.search === window.location.search) return;

    event.preventDefault();
    showSplash();
    failsafeTimer = setTimeout(hideSplash, 3500);
    setTimeout(() => {
      window.location.href = targetUrl.href;
    }, 130);
  });

  window.addEventListener('pageshow', (event) => {
    clearTimers();
    if (event.persisted) hideSplash();
  });

  window.addEventListener('pagehide', clearTimers);

  window.XuCoreSplash = {
    show: showSplash,
    hide: hideSplash,
    syncTheme: function () {
      const isLightNow = document.documentElement.getAttribute('data-theme') === 'light';
      if (workerCtl) {
        workerCtl.setActive(!splashEl.classList.contains('xu-splash-hidden'), isLightNow);
      }
    }
  };
})();

// pengendali mode layar penuh global lintas halaman xu core
(function initXuCoreGlobalFullscreen() {
  'use strict';

  if (window._xuGlobalFullscreenBooted) return;
  window._xuGlobalFullscreenBooted = true;

  const FULLSCREEN_PREF_KEY = 'xucore_fullscreen_pref';
  let isNavigatingAway = false;
  let hasEnteredFullscreenOnPage = false;
  let navResetTimer = null;

  // menyuntikkan css pergantian ikon dan latar layar penuh secara global
  if (!document.getElementById('xuCoreFullscreenStyle')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'xuCoreFullscreenStyle';
    styleEl.textContent = [
      ':fullscreen, :-webkit-full-screen { background-color: var(--bg-page, #09090b); }',
      '[data-xu-fullscreen-btn] .fullscreen-icon-exit, #fullscreenToggleBtn .fullscreen-icon-exit { display: none !important; }',
      '[data-xu-fullscreen-btn] .fullscreen-icon-enter, #fullscreenToggleBtn .fullscreen-icon-enter { display: block !important; }',
      '[data-xu-fullscreen-btn][data-fullscreen="true"] .fullscreen-icon-enter, #fullscreenToggleBtn[data-fullscreen="true"] .fullscreen-icon-enter { display: none !important; }',
      '[data-xu-fullscreen-btn][data-fullscreen="true"] .fullscreen-icon-exit, #fullscreenToggleBtn[data-fullscreen="true"] .fullscreen-icon-exit { display: block !important; }'
    ].join('');
    (document.head || document.documentElement).appendChild(styleEl);
  }

  // mengambil elemen yang sedang aktif dalam mode layar penuh
  function getActiveFullscreenElement() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement ||
      null
    );
  }

  // membaca preferensi layar penuh tersimpan di browser
  function isFullscreenPreferred() {
    try {
      return localStorage.getItem(FULLSCREEN_PREF_KEY) === '1';
    } catch {
      return false;
    }
  }

  // menyimpan preferensi layar penuh agar tetap sinkron lintas halaman
  function setFullscreenPreference(isEnabled) {
    try {
      localStorage.setItem(FULLSCREEN_PREF_KEY, isEnabled ? '1' : '0');
    } catch {}
  }

  // meminta mode layar penuh pada elemen root dokumen dengan dukungan chrome mobile
  async function enterFullscreenMode(showFeedback = false) {
    const rootEl = document.documentElement;
    if (getActiveFullscreenElement()) return true;

    try {
      if (typeof rootEl.requestFullscreen === 'function') {
        try {
          await rootEl.requestFullscreen({ navigationUI: 'hide' });
        } catch {
          await rootEl.requestFullscreen();
        }
        return true;
      }
      if (typeof rootEl.webkitRequestFullscreen === 'function') {
        await rootEl.webkitRequestFullscreen();
        return true;
      }
      if (typeof rootEl.msRequestFullscreen === 'function') {
        await rootEl.msRequestFullscreen();
        return true;
      }
      if (showFeedback && typeof window.showCyberToast === 'function') {
        window.showCyberToast('Tidak Didukung', 'Browser ini tidak mendukung mode layar penuh.', 'info');
      }
      return false;
    } catch {
      if (showFeedback && typeof window.showCyberToast === 'function') {
        window.showCyberToast('Layar Penuh', 'Gagal mengaktifkan layar penuh di browser ini.', 'info');
      }
      return false;
    }
  }

  // keluar dari mode layar penuh kembali ke ukuran semula
  async function exitFullscreenMode() {
    if (!getActiveFullscreenElement()) return true;
    try {
      if (typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen();
        return true;
      }
      if (typeof document.webkitExitFullscreen === 'function') {
        await document.webkitExitFullscreen();
        return true;
      }
      if (typeof document.msExitFullscreen === 'function') {
        await document.msExitFullscreen();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  // menyinkronkan status ikon dan label seluruh tombol layar penuh di halaman aktif
  function syncAllFullscreenControls() {
    const isFs = Boolean(getActiveFullscreenElement());

    if (isFs) {
      hasEnteredFullscreenOnPage = true;
    } else if (hasEnteredFullscreenOnPage && !isNavigatingAway) {
      hasEnteredFullscreenOnPage = false;
      setFullscreenPreference(false);
    }

    document.querySelectorAll('[data-xu-fullscreen-btn], #fullscreenToggleBtn').forEach((btnEl) => {
      btnEl.setAttribute('data-fullscreen', isFs ? 'true' : 'false');
      const nextTitle = isFs ? 'Kembali ke Ukuran Semula' : 'Layar Penuh';
      btnEl.title = nextTitle;
      btnEl.setAttribute('aria-label', nextTitle);
    });

    document.querySelectorAll('[data-xu-fullscreen-label]').forEach((labelEl) => {
      labelEl.textContent = isFs ? 'Keluar Layar Penuh' : 'Layar Penuh';
    });
  }

  // mengubah mode layar penuh saat tombol ditekan pengguna
  async function toggleXuCoreFullscreen(event) {
    if (event && typeof event.stopPropagation === 'function') {
      event.stopPropagation();
    }

    const isCurrentlyFs = Boolean(getActiveFullscreenElement());
    if (!isCurrentlyFs) {
      const ok = await enterFullscreenMode(true);
      if (ok) {
        hasEnteredFullscreenOnPage = true;
        setFullscreenPreference(true);
      }
    } else {
      hasEnteredFullscreenOnPage = false;
      setFullscreenPreference(false);
      await exitFullscreenMode();
    }

    syncAllFullscreenControls();
  }

  window.toggleXuCoreFullscreen = toggleXuCoreFullscreen;
  window.toggleDashboardFullscreen = toggleXuCoreFullscreen;

  // menandai perpindahan halaman internal dan memulihkan layar penuh pada interaksi pertama
  document.addEventListener('click', (event) => {
    const targetEl = event.target instanceof Element ? event.target : null;
    if (!targetEl) return;

    const linkEl = targetEl.closest('a[href]');
    if (linkEl && linkEl.target !== '_blank' && !linkEl.hasAttribute('download')) {
      const rawHref = String(linkEl.getAttribute('href') || '').trim();
      if (rawHref && !rawHref.startsWith('#') && !rawHref.startsWith('javascript:')) {
        isNavigatingAway = true;
        if (navResetTimer) clearTimeout(navResetTimer);
        navResetTimer = setTimeout(() => {
          isNavigatingAway = false;
        }, 2500);
        return;
      }
    }

    if (targetEl.closest('[data-xu-fullscreen-btn], #fullscreenToggleBtn')) {
      return;
    }

    if (isFullscreenPreferred() && !getActiveFullscreenElement() && !isNavigatingAway) {
      enterFullscreenMode(false).then((entered) => {
        if (entered) hasEnteredFullscreenOnPage = true;
        syncAllFullscreenControls();
      });
    }
  }, true);

  window.addEventListener('beforeunload', () => {
    isNavigatingAway = true;
  });
  window.addEventListener('pagehide', () => {
    isNavigatingAway = true;
  });

  ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach((eventName) => {
    document.addEventListener(eventName, syncAllFullscreenControls);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncAllFullscreenControls);
  } else {
    syncAllFullscreenControls();
  }
})();