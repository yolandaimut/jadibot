// --- modul splash screen monogram xu & transisi antar halaman (single-file) ---
(function initXuCoreGlobalSplash() {
  'use strict';

  if (window._xuGlobalSplashBooted) return;
  window._xuGlobalSplashBooted = true;

  const THEME_STORAGE_KEY = 'xucore_theme_pref';
  const MONOGRAM_PATH_D = 'M 10 12 H 21 L 27.5 23 L 34 12 H 45 L 33 32 L 39 41 Q 44.5 48 50 41 V 12 H 61 V 32 A 11 10 0 0 0 83 32 V 12 H 94 V 32 A 22 20 0 0 1 72 52 H 34 L 27.5 41 L 21 52 H 10 L 22 32 Z';

  // --- pastikan atribut data-theme sudah aktif sebelum splash digambar ---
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

  // --- suntikkan css splash secara sinkron ke head agar tidak terjadi flicker ---
  if (!document.getElementById('xuCoreSplashStyle')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'xuCoreSplashStyle';
    styleEl.textContent = [
      '@keyframes xuMonogramTrace{0%{stroke-dashoffset:100}100%{stroke-dashoffset:0}}',
      '.xu-page-splash{position:fixed;inset:0;z-index:99990;background-color:#09090b;contain:layout style paint;opacity:1;visibility:visible;will-change:opacity;transition:opacity 200ms cubic-bezier(.22,1,.36,1),visibility 200ms ease}',
      ':root[data-theme="light"] .xu-page-splash{background-color:#f6f6f7}',
      '.xu-page-splash.xu-splash-entering{transition:opacity 110ms ease-out,visibility 110ms ease-out}',
      '.xu-page-splash.xu-splash-hidden{opacity:0;visibility:hidden;pointer-events:none}',
      '.xu-splash-xu-box{position:absolute;top:50vh;top:50svh;left:50vw;transform:translate3d(-50%,-50%,0);width:117px;height:72px;display:flex;align-items:center;justify-content:center}',
      '.xu-splash-xu-aura{position:absolute;inset:-16px -22px;border-radius:9999px;background:radial-gradient(ellipse at center,rgba(255,255,255,.1) 0,transparent 68%);pointer-events:none}',
      '.xu-splash-xu-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;opacity:0}',
      '.xu-splash-xu-svg{position:relative;width:100%;height:100%;overflow:visible}',
      '.xu-splash-xu-base{fill:rgba(255,255,255,.035);stroke:rgba(255,255,255,.18);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}',
      '.xu-splash-xu-halo{fill:none;stroke:rgba(255,255,255,.24);stroke-width:5.5;stroke-linejoin:round;stroke-linecap:round;stroke-dasharray:24 76;stroke-dashoffset:100;animation:xuMonogramTrace 1.4s linear infinite;animation-delay:var(--xu-splash-delay,0ms)}',
      '.xu-splash-xu-beam{fill:none;stroke:#fff;stroke-width:2.3;stroke-linejoin:round;stroke-linecap:round;stroke-dasharray:24 76;stroke-dashoffset:100;animation:xuMonogramTrace 1.4s linear infinite;animation-delay:var(--xu-splash-delay,0ms)}',
      ':root[data-theme="light"] .xu-splash-xu-aura{background:radial-gradient(ellipse at center,rgba(9,9,11,.07) 0,transparent 68%)}',
      ':root[data-theme="light"] .xu-splash-xu-base{fill:rgba(9,9,11,.04);stroke:rgba(9,9,11,.18)}',
      ':root[data-theme="light"] .xu-splash-xu-halo{stroke:rgba(9,9,11,.18)}',
      ':root[data-theme="light"] .xu-splash-xu-beam{stroke:#09090b}'
    ].join('');
    (document.head || document.documentElement).appendChild(styleEl);
  }

  // --- pasang elemen splash langsung di root html agar tampil di frame pertama ---
  let splashEl = document.getElementById('xuPageTransitionSplash');
  if (!splashEl) {
    splashEl = document.createElement('div');
    splashEl.id = 'xuPageTransitionSplash';
    splashEl.className = 'xu-page-splash';
    splashEl.setAttribute('aria-hidden', 'true');
    splashEl.innerHTML = [
      '<div class="xu-splash-xu-box">',
      '  <span class="xu-splash-xu-aura"></span>',
      '  <canvas id="xuSplashCanvas" class="xu-splash-xu-canvas"></canvas>',
      '  <svg id="xuSplashFallbackSvg" class="xu-splash-xu-svg" viewBox="0 0 104 64" fill="none" xmlns="http://www.w3.org/2000/svg">',
      `    <path id="xuSplashMeasurePath" class="xu-splash-xu-base" d="${MONOGRAM_PATH_D}" />`,
      `    <path class="xu-splash-xu-halo" pathLength="100" d="${MONOGRAM_PATH_D}" />`,
      `    <path class="xu-splash-xu-beam" pathLength="100" d="${MONOGRAM_PATH_D}" />`,
      '  </svg>',
      '</div>'
    ].join('');
    document.documentElement.appendChild(splashEl);
  }

  splashEl.style.setProperty('--xu-splash-delay', `${-(Date.now() % 1400)}ms`);

  // --- jalankan animasi kontur monogram pada thread terpisah tanpa blank frame ---
  const canvasEl = document.getElementById('xuSplashCanvas');
  const svgEl = document.getElementById('xuSplashFallbackSvg');
  const pathEl = document.getElementById('xuSplashMeasurePath');
  let workerCtl = null;

  if (canvasEl && pathEl && typeof canvasEl.transferControlToOffscreen === 'function' && typeof Worker !== 'undefined') {
    try {
      const totalLen = typeof pathEl.getTotalLength === 'function' ? pathEl.getTotalLength() : 358;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const isLight = initialTheme === 'light';

      const workerSource = [
        'var ctx=null,xuPath=null,totalLen=358,isLight=false,isActive=true,rafId=null;',
        'var reqFrame=self.requestAnimationFrame||function(cb){return setTimeout(cb,16);};',
        'var cancelFrame=self.cancelAnimationFrame||clearTimeout;',
        'function draw(){',
        '  if(!isActive||!ctx||!xuPath){rafId=null;return;}',
        '  ctx.clearRect(0,0,104,64);',
        '  ctx.setLineDash([]);',
        '  ctx.fillStyle=isLight?"rgba(9,9,11,0.04)":"rgba(255,255,255,0.035)";',
        '  ctx.fill(xuPath);',
        '  ctx.strokeStyle=isLight?"rgba(9,9,11,0.18)":"rgba(255,255,255,0.18)";',
        '  ctx.lineWidth=2;ctx.stroke(xuPath);',
        '  var p=(Date.now()%1400)/1400;',
        '  ctx.setLineDash([totalLen*0.24,totalLen*0.76]);',
        '  ctx.lineDashOffset=totalLen*(1-p);',
        '  ctx.strokeStyle=isLight?"rgba(9,9,11,0.2)":"rgba(255,255,255,0.28)";',
        '  ctx.lineWidth=5.5;ctx.stroke(xuPath);',
        '  ctx.strokeStyle=isLight?"#09090b":"#ffffff";',
        '  ctx.lineWidth=2.3;ctx.stroke(xuPath);',
        '  rafId=reqFrame(draw);',
        '}',
        'self.onmessage=function(ev){',
        '  var m=ev.data||{};',
        '  if(m.type==="init"){',
        '    if(typeof Path2D==="undefined"){self.postMessage({type:"fail"});return;}',
        '    var c=m.canvas;var d=m.dpr||1;totalLen=m.totalLen||358;isLight=Boolean(m.isLight);',
        '    c.width=Math.round(m.width*d);c.height=Math.round(m.height*d);',
        '    ctx=c.getContext("2d");xuPath=new Path2D(m.pathD);',
        '    if(!ctx){self.postMessage({type:"fail"});return;}',
        '    ctx.setTransform(d*(m.width/104),0,0,d*(m.height/64),0,0);',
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
          width: 117,
          height: 72,
          dpr,
          totalLen,
          pathD: MONOGRAM_PATH_D,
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

  // --- kelola transisi masuk & keluar antar halaman internal ---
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
