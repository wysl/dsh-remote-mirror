/* DSH Remote Mirror — Mobile iOS 26/27 & Full PC Layout Runtime */
export {};

interface MirrorBootConfig {
  desktopViewportWidth: number;
  healthPath: string;
  logoutPath: string;
  version: string;
}

declare global {
  interface Window {
    __DSH_REMOTE_MIRROR__?: MirrorBootConfig;
    webkit?: {
      messageHandlers?: {
        dshRemote?: { postMessage: (msg: unknown) => void };
      };
    };
  }
}

(function initDshRemoteMirror() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if ((window as unknown as Record<string, unknown>).__DSH_RM_INITIALIZED__) return;
  (window as unknown as Record<string, unknown>).__DSH_RM_INITIALIZED__ = true;

  const boot: MirrorBootConfig = window.__DSH_REMOTE_MIRROR__ || {
    desktopViewportWidth: 1366,
    healthPath: '/__dsh_remote/health',
    logoutPath: '/__auth/logout',
    version: '0.1.0',
  };

  const STORAGE_KEY = 'dsh_rm_prefs_v1';
  interface Prefs {
    viewportWidth: number;
    fitMode: 'fit' | 'native';
    topSafePadding: boolean;
    rightClickMode: boolean;
  }

  function loadPrefs(): Prefs {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Partial<Prefs>;
      return {
        viewportWidth: Number(parsed.viewportWidth) || boot.desktopViewportWidth || 1366,
        fitMode: parsed.fitMode === 'native' ? 'native' : 'fit',
        topSafePadding: parsed.topSafePadding !== false,
        rightClickMode: false,
      };
    } catch {
      return {
        viewportWidth: boot.desktopViewportWidth || 1366,
        fitMode: 'fit',
        topSafePadding: true,
        rightClickMode: false,
      };
    }
  }

  function savePrefs(p: Prefs): void {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          viewportWidth: p.viewportWidth,
          fitMode: p.fitMode,
          topSafePadding: p.topSafePadding,
        }),
      );
    } catch {
      // ignore storage quota errors on private browsing
    }
  }

  const prefs = loadPrefs();
  const isTouchDevice =
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0 ||
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

  // Register pass-through Service Worker for iOS 26/27 PWA shell integration
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/__dsh_remote/sw.js', { scope: '/' }).catch(() => {});
  }

  // Notify native iOS WKWebView shell if present
  function postToNative(type: string, payload?: unknown): void {
    try {
      window.webkit?.messageHandlers?.dshRemote?.postMessage({ type, payload });
    } catch {
      // ignore
    }
  }

  // Apply desktop viewport scaling so PC layout never collapses to mobile CSS breakpoints
  function applyViewport(): void {
    let meta = document.getElementById('dsh-rm-viewport') as HTMLMetaElement | null;
    if (!meta) {
      meta = document.querySelector('meta[name="viewport"]') as HTMLMetaElement | null;
    }
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'viewport';
      meta.id = 'dsh-rm-viewport';
      document.head.appendChild(meta);
    }

    const screenWidth = Math.min(window.screen.width || 390, window.screen.height || 844);
    const isLandscape = (window.orientation === 90 || window.orientation === -90) || window.innerWidth > window.innerHeight;
    const effectiveScreen = isLandscape ? Math.max(window.screen.width || 844, window.screen.height || 390) : screenWidth;
    const targetWidth = Math.max(960, Math.min(2560, prefs.viewportWidth));
    const scale = prefs.fitMode === 'native' ? 1.0 : Math.max(0.22, Math.min(1.0, Number((effectiveScreen / targetWidth).toFixed(3))));

    meta.content = `width=${targetWidth}, initial-scale=${scale}, minimum-scale=0.2, maximum-scale=3.0, user-scalable=yes, viewport-fit=cover`;

    // Ensure full-PC min-width on root containers without breaking PC scrolling
    document.documentElement.style.setProperty('--dsh-rm-pc-width', `${targetWidth}px`);
    document.documentElement.classList.toggle('dsh-rm-safe-top', prefs.topSafePadding);
  }

  // Inject base iOS 26 / iOS 27 safe-area & Liquid Glass overlay styles
  const styleEl = document.createElement('style');
  styleEl.id = 'dsh-rm-styles';
  styleEl.textContent = `
    html.dsh-rm-safe-top body {
      padding-top: env(safe-area-inset-top, 0px);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
    #dsh-rm-dock {
      position: fixed;
      right: 16px;
      bottom: calc(18px + env(safe-area-inset-bottom, 0px));
      z-index: 2147483646;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
      user-select: none;
      -webkit-user-select: none;
      touch-action: manipulation;
    }
    #dsh-rm-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.24);
      background: rgba(15, 23, 42, 0.72);
      color: #f8fafc;
      font-size: 13px;
      font-weight: 600;
      backdrop-filter: blur(20px) saturate(160%);
      -webkit-backdrop-filter: blur(20px) saturate(160%);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
      cursor: pointer;
    }
    #dsh-rm-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #22c55e;
      box-shadow: 0 0 8px rgba(34, 197, 94, 0.8);
    }
    #dsh-rm-dot.offline {
      background: #f43f5e;
      box-shadow: 0 0 8px rgba(244, 63, 94, 0.8);
    }
    #dsh-rm-panel {
      display: none;
      position: absolute;
      right: 0;
      bottom: 48px;
      width: 310px;
      padding: 14px;
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(15, 23, 42, 0.88);
      color: #f1f5f9;
      backdrop-filter: blur(26px) saturate(160%);
      -webkit-backdrop-filter: blur(26px) saturate(160%);
      box-shadow: 0 18px 46px rgba(0, 0, 0, 0.52);
    }
    #dsh-rm-panel.open { display: block; }
    .dsh-rm-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 10px;
    }
    .dsh-rm-title {
      font-size: 12px;
      color: #94a3b8;
      margin: 0 0 6px;
      font-weight: 600;
    }
    .dsh-rm-btn {
      flex: 1 1 auto;
      min-height: 34px;
      padding: 6px 10px;
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: rgba(30, 41, 59, 0.72);
      color: #e2e8f0;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .dsh-rm-btn.active {
      border-color: rgba(56, 189, 248, 0.75);
      background: rgba(56, 189, 248, 0.24);
      color: #e0f2fe;
    }
    .dsh-rm-btn.danger {
      border-color: rgba(251, 113, 133, 0.45);
      color: #fecdd3;
    }
  `;
  document.head.appendChild(styleEl);

  // Build floating Liquid Glass control dock
  const dock = document.createElement('div');
  dock.id = 'dsh-rm-dock';
  dock.innerHTML = `
    <div id="dsh-rm-panel" role="dialog" aria-label="DSH Remote Controls">
      <div class="dsh-rm-title">PC 桌面视口宽度</div>
      <div class="dsh-rm-row" data-group="width">
        <button class="dsh-rm-btn" data-w="1280">1280</button>
        <button class="dsh-rm-btn" data-w="1366">1366</button>
        <button class="dsh-rm-btn" data-w="1440">1440</button>
        <button class="dsh-rm-btn" data-w="1680">1680</button>
      </div>
      <div class="dsh-rm-title">缩放与 iOS 26/27 适配</div>
      <div class="dsh-rm-row">
        <button class="dsh-rm-btn" id="dsh-rm-fit">适应屏宽</button>
        <button class="dsh-rm-btn" id="dsh-rm-native">1:1 像素</button>
        <button class="dsh-rm-btn" id="dsh-rm-safe">状态栏留白</button>
      </div>
      <div class="dsh-rm-title">触控模拟 PC 鼠标与快捷键</div>
      <div class="dsh-rm-row">
        <button class="dsh-rm-btn" id="dsh-rm-rclick">单点=右键</button>
        <button class="dsh-rm-btn" data-key="Escape">Esc</button>
        <button class="dsh-rm-btn" data-key="Tab">Tab</button>
        <button class="dsh-rm-btn" data-key="Enter">Enter</button>
      </div>
      <div class="dsh-rm-row" style="margin-bottom:0">
        <button class="dsh-rm-btn" id="dsh-rm-reload">重新连接</button>
        <button class="dsh-rm-btn danger" id="dsh-rm-logout">退出登录</button>
      </div>
    </div>
    <button id="dsh-rm-pill" type="button">
      <span id="dsh-rm-dot"></span>
      <span>PC 控制台</span>
    </button>
  `;

  function mountDock(): void {
    if (!document.body) {
      window.addEventListener('DOMContentLoaded', mountDock, { once: true });
      return;
    }
    if (!document.getElementById('dsh-rm-dock')) {
      document.body.appendChild(dock);
    }
    syncUiState();
  }

  function syncUiState(): void {
    dock.querySelectorAll<HTMLButtonElement>('[data-w]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.w) === prefs.viewportWidth);
    });
    dock.querySelector('#dsh-rm-fit')?.classList.toggle('active', prefs.fitMode === 'fit');
    dock.querySelector('#dsh-rm-native')?.classList.toggle('active', prefs.fitMode === 'native');
    dock.querySelector('#dsh-rm-safe')?.classList.toggle('active', prefs.topSafePadding);
    dock.querySelector('#dsh-rm-rclick')?.classList.toggle('active', prefs.rightClickMode);
  }

  // Keep dock anchored cleanly even after iOS 26 soft keyboard dismiss bug (visualViewport.offsetTop)
  function syncVisualViewport(): void {
    const vv = window.visualViewport;
    if (!vv) return;
    const offsetBottom = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    dock.style.transform = `translate3d(0, ${-Math.round(offsetBottom)}px, 0)`;
  }

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncVisualViewport);
    window.visualViewport.addEventListener('scroll', syncVisualViewport);
  }

  // Event wiring for dock
  dock.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const panel = dock.querySelector('#dsh-rm-panel');
    if (target.closest('#dsh-rm-pill')) {
      panel?.classList.toggle('open');
      return;
    }
    const wBtn = target.closest<HTMLButtonElement>('[data-w]');
    if (wBtn) {
      prefs.viewportWidth = Number(wBtn.dataset.w) || 1366;
      savePrefs(prefs);
      applyViewport();
      syncUiState();
      return;
    }
    if (target.closest('#dsh-rm-fit')) {
      prefs.fitMode = 'fit';
      savePrefs(prefs);
      applyViewport();
      syncUiState();
      return;
    }
    if (target.closest('#dsh-rm-native')) {
      prefs.fitMode = 'native';
      savePrefs(prefs);
      applyViewport();
      syncUiState();
      return;
    }
    if (target.closest('#dsh-rm-safe')) {
      prefs.topSafePadding = !prefs.topSafePadding;
      savePrefs(prefs);
      applyViewport();
      syncUiState();
      return;
    }
    if (target.closest('#dsh-rm-rclick')) {
      prefs.rightClickMode = !prefs.rightClickMode;
      syncUiState();
      return;
    }
    const keyBtn = target.closest<HTMLButtonElement>('[data-key]');
    if (keyBtn) {
      const key = keyBtn.dataset.key || '';
      const active = document.activeElement || document.body;
      active.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      active.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
      return;
    }
    if (target.closest('#dsh-rm-reload')) {
      window.location.reload();
      return;
    }
    if (target.closest('#dsh-rm-logout')) {
      fetch(boot.logoutPath, { method: 'POST', credentials: 'same-origin' })
        .finally(() => {
          postToNative('logout');
          window.location.replace('/__auth/login');
        });
    }
  });

  // Touch -> PC Right-Click emulation (long press 550ms OR single-tap when rightClickMode active)
  if (isTouchDevice) {
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let startX = 0;
    let startY = 0;

    document.addEventListener(
      'touchstart',
      (e) => {
        if ((e.target as HTMLElement | null)?.closest('#dsh-rm-dock')) return;
        if (e.touches.length !== 1) return;
        const touch = e.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;

        if (prefs.rightClickMode) {
          prefs.rightClickMode = false;
          syncUiState();
          e.preventDefault();
          const el = document.elementFromPoint(startX, startY);
          el?.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: startX,
              clientY: startY,
              button: 2,
            }),
          );
          return;
        }

        longPressTimer = setTimeout(() => {
          const el = document.elementFromPoint(startX, startY);
          if (el && !['INPUT', 'TEXTAREA'].includes(el.tagName)) {
            el.dispatchEvent(
              new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: startX,
                clientY: startY,
                button: 2,
              }),
            );
          }
        }, 550);
      },
      { passive: false },
    );

    const cancelLongPress = () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    document.addEventListener('touchmove', (e) => {
      if (!longPressTimer || e.touches.length !== 1) return;
      const t = e.touches[0];
      if (Math.hypot(t.clientX - startX, t.clientY - startY) > 12) {
        cancelLongPress();
      }
    });
    document.addEventListener('touchend', cancelLongPress);
    document.addEventListener('touchcancel', cancelLongPress);
  }

  // Health & iOS foreground resume probe (handles iOS 26/27 background WS suspension cleanly)
  async function probeHealth(): Promise<void> {
    const dot = dock.querySelector('#dsh-rm-dot');
    try {
      const res = await fetch(boot.healthPath, { credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401) {
        window.location.replace('/__auth/login');
        return;
      }
      const data = (await res.json()) as { ok?: boolean; upstreamReady?: boolean };
      const online = Boolean(res.ok && data.ok && data.upstreamReady);
      dot?.classList.toggle('offline', !online);
      postToNative('health', { online });
    } catch {
      dot?.classList.add('offline');
      postToNative('health', { online: false });
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void probeHealth();
    }
  });
  window.addEventListener('pageshow', () => {
    applyViewport();
    void probeHealth();
  });
  window.addEventListener('orientationchange', () => {
    setTimeout(applyViewport, 120);
  });

  applyViewport();
  mountDock();
  void probeHealth();
  setInterval(() => {
    if (document.visibilityState === 'visible') void probeHealth();
  }, 30_000);
})();
