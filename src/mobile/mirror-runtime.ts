/* DSH Remote Mirror — Mobile iOS 26/27 PWA & Native iOS Bridge Runtime */
export {};

interface MirrorBootConfig {
  desktopViewportWidth: number;
  healthPath: string;
  logoutPath: string;
  version: string;
}

interface NativeAppBoot {
  platform: 'ios';
  desktopWidth?: number;
  version?: string;
}

type ViewMode = 'fit' | 'readable' | 'native';

interface DshRemoteMirrorApi {
  setViewportWidth: (width: number) => void;
  setViewMode: (mode: ViewMode) => void;
  setSafeAreaPadding: (enabled: boolean) => void;
  sendKey: (key: string, mods?: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean }) => void;
  moveCursor: (normX: number, normY: number) => void;
  clickAt: (normX: number, normY: number, button?: 'left' | 'right' | 'double') => void;
  wheelAt: (normX: number, normY: number, deltaX: number, deltaY: number) => void;
  setCursorVisible: (visible: boolean) => void;
  checkHealth: () => Promise<boolean>;
  logout: () => void;
  getState: () => {
    viewportWidth: number;
    viewMode: ViewMode;
    isNativeIos: boolean;
    themeColor: string;
  };
}

declare global {
  interface Window {
    __DSH_REMOTE_MIRROR__?: MirrorBootConfig;
    __DSH_NATIVE_APP__?: NativeAppBoot;
    __DSH_RM_API__?: DshRemoteMirrorApi;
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

  const isNativeIos = Boolean(window.__DSH_NATIVE_APP__ || window.webkit?.messageHandlers?.dshRemote);
  const boot: MirrorBootConfig = window.__DSH_REMOTE_MIRROR__ || {
    desktopViewportWidth: window.__DSH_NATIVE_APP__?.desktopWidth || 1366,
    healthPath: '/__dsh_remote/health',
    logoutPath: '/__auth/logout',
    version: '0.2.0',
  };

  const STORAGE_KEY = 'dsh_rm_prefs_v2';
  interface Prefs {
    viewportWidth: number;
    viewMode: ViewMode;
    topSafePadding: boolean;
    rightClickMode: boolean;
  }

  function loadPrefs(): Prefs {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Partial<Prefs>;
      const preferredWidth = window.__DSH_NATIVE_APP__?.desktopWidth || Number(parsed.viewportWidth) || boot.desktopViewportWidth || 1366;
      return {
        viewportWidth: Math.max(960, Math.min(2560, preferredWidth)),
        viewMode: parsed.viewMode === 'native' || parsed.viewMode === 'readable' ? parsed.viewMode : 'fit',
        // Inside native iOS app, SwiftUI handles top/bottom safe area cleanly so full-height Electron layouts don't clip
        topSafePadding: isNativeIos ? false : parsed.topSafePadding !== false,
        rightClickMode: false,
      };
    } catch {
      return {
        viewportWidth: window.__DSH_NATIVE_APP__?.desktopWidth || boot.desktopViewportWidth || 1366,
        viewMode: 'fit',
        topSafePadding: !isNativeIos,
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
          viewMode: p.viewMode,
          topSafePadding: p.topSafePadding,
        }),
      );
    } catch {
      // ignore
    }
  }

  const prefs = loadPrefs();
  const isTouchDevice =
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0 ||
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

  // Register pass-through Service Worker for Safari PWA only
  if (!isNativeIos && 'serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/__dsh_remote/sw.js', { scope: '/' }).catch(() => {});
  }

  function postToNative(type: string, payload?: unknown): void {
    try {
      window.webkit?.messageHandlers?.dshRemote?.postMessage({ type, payload });
    } catch {
      // ignore
    }
  }

  function sampleThemeColor(): string {
    try {
      const candidates = [
        document.querySelector('#root'),
        document.querySelector('#app'),
        document.querySelector('main'),
        document.body,
        document.documentElement,
      ];
      for (const el of candidates) {
        if (!el) continue;
        const bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
          return bg;
        }
      }
    } catch {
      // ignore
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? '#0b1220' : '#ffffff';
  }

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

    const sw = window.screen.width || 390;
    const sh = window.screen.height || 844;
    const isLandscape = window.innerWidth > window.innerHeight || window.orientation === 90 || window.orientation === -90;
    const effectiveScreen = isLandscape ? Math.max(sw, sh) : Math.min(sw, sh);
    const targetWidth = Math.max(960, Math.min(2560, prefs.viewportWidth));
    const fitScale = Math.max(0.24, Math.min(1.0, effectiveScreen / targetWidth));

    let scale = fitScale;
    if (prefs.viewMode === 'readable') {
      scale = Math.min(1.0, Math.max(fitScale * 1.42, 0.45));
    } else if (prefs.viewMode === 'native') {
      scale = 1.0;
    }

    meta.content = `width=${targetWidth}, initial-scale=${scale.toFixed(3)}, minimum-scale=0.22, maximum-scale=4.0, user-scalable=yes, viewport-fit=cover`;
    document.documentElement.style.setProperty('--dsh-rm-pc-width', `${targetWidth}px`);
    document.documentElement.classList.toggle('dsh-rm-safe-top', prefs.topSafePadding);

    postToNative('state', {
      viewportWidth: targetWidth,
      viewMode: prefs.viewMode,
      themeColor: sampleThemeColor(),
    });
  }

  // Inject base styles + virtual trackpad cursor style (used by native iOS trackpad)
  const styleEl = document.createElement('style');
  styleEl.id = 'dsh-rm-styles';
  styleEl.textContent = `
    html {
      -webkit-text-size-adjust: 100%;
      min-height: 100%;
    }
    body {
      min-height: 100%;
    }
    html.dsh-rm-safe-top body {
      padding-top: env(safe-area-inset-top, 0px);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
    #dsh-rm-cursor {
      position: fixed;
      left: 50%;
      top: 50%;
      width: 24px;
      height: 24px;
      pointer-events: none;
      z-index: 2147483647;
      display: none;
      transform: translate(-2px, -2px);
      filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.55));
      transition: transform 0.05s ease-out;
    }
    #dsh-rm-cursor.visible { display: block; }
    #dsh-rm-cursor.clicking { transform: translate(-2px, -2px) scale(0.84); }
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

  // Virtual cursor SVG element (driven by native iOS trackpad)
  const cursorEl = document.createElement('div');
  cursorEl.id = 'dsh-rm-cursor';
  cursorEl.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none">
    <path d="M4 2.5L19.5 12.2L12.6 13.7L9.5 20.5L4 2.5Z" fill="#ffffff" stroke="#0f172a" stroke-width="1.8" stroke-linejoin="round"/>
  </svg>`;

  let lastHoverEl: Element | null = null;
  let cursorClientX = 0;
  let cursorClientY = 0;

  function normToClient(normX: number, normY: number): { x: number; y: number } {
    const vv = window.visualViewport;
    const vx = vv ? vv.offsetLeft : 0;
    const vy = vv ? vv.offsetTop : 0;
    const vw = vv ? vv.width : window.innerWidth;
    const vh = vv ? vv.height : window.innerHeight;
    return {
      x: Math.max(0, Math.min(window.innerWidth - 1, vx + normX * vw)),
      y: Math.max(0, Math.min(window.innerHeight - 1, vy + normY * vh)),
    };
  }

  function findScrollableAncestor(el: Element | null, dx: number, dy: number): Element | null {
    let cur: Element | null = el;
    while (cur && cur !== document.documentElement) {
      const style = getComputedStyle(cur);
      const canY =
        Math.abs(dy) > 0 &&
        /(auto|scroll|overlay)/.test(style.overflowY) &&
        cur.scrollHeight > cur.clientHeight + 2;
      const canX =
        Math.abs(dx) > 0 &&
        /(auto|scroll|overlay)/.test(style.overflowX) &&
        cur.scrollWidth > cur.clientWidth + 2;
      if (canY || canX) return cur;
      cur = cur.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function dispatchPointerMove(x: number, y: number): void {
    cursorClientX = x;
    cursorClientY = y;
    cursorEl.style.left = `${x}px`;
    cursorEl.style.top = `${y}px`;

    const el = document.elementFromPoint(x, y);
    if (el !== lastHoverEl) {
      if (lastHoverEl) {
        lastHoverEl.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: x, clientY: y }));
        lastHoverEl.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false, clientX: x, clientY: y, pointerType: 'mouse' }));
      }
      if (el) {
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: x, clientY: y }));
        el.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, clientX: x, clientY: y, pointerType: 'mouse' }));
      }
      lastHoverEl = el;
    }
    if (el) {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y, pointerType: 'mouse' }));
      el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
    }
  }

  function dispatchClickAt(normX: number, normY: number, button: 'left' | 'right' | 'double' = 'left'): void {
    const { x, y } = normToClient(normX, normY);
    dispatchPointerMove(x, y);
    cursorEl.classList.add('clicking');
    setTimeout(() => cursorEl.classList.remove('clicking'), 120);

    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el) return;

    if (button === 'right') {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, buttons: 2, pointerType: 'mouse' }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, buttons: 2 }));
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
      return;
    }

    const doLeftClick = (detail: number) => {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, pointerType: 'mouse' }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, detail }));
      if (typeof el.focus === 'function') {
        try {
          el.focus({ preventScroll: true });
        } catch {
          el.focus();
        }
      }
      el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerType: 'mouse' }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, detail }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, detail }));
    };

    doLeftClick(1);
    if (button === 'double') {
      doLeftClick(2);
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, detail: 2 }));
    }
  }

  function dispatchWheelAt(normX: number, normY: number, deltaX: number, deltaY: number): void {
    const { x, y } = normToClient(normX, normY);
    const el = document.elementFromPoint(x, y);
    if (el) {
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          deltaX,
          deltaY,
          deltaMode: 0,
        }),
      );
      const scroller = findScrollableAncestor(el, deltaX, deltaY);
      if (scroller) {
        scroller.scrollTop += deltaY;
        scroller.scrollLeft += deltaX;
      }
    }
  }

  function dispatchKey(key: string, mods: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean } = {}): void {
    const active = (document.activeElement as HTMLElement | null) || document.body;
    const init: KeyboardEventInit = {
      key,
      bubbles: true,
      cancelable: true,
      ctrlKey: Boolean(mods.ctrl),
      metaKey: Boolean(mods.meta),
      shiftKey: Boolean(mods.shift),
      altKey: Boolean(mods.alt),
    };
    active.dispatchEvent(new KeyboardEvent('keydown', init));
    active.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  // Only mount the Web Floating Dock when running in Safari/PWA (native iOS app has its own Liquid Glass capsule!)
  let dock: HTMLDivElement | null = null;
  if (!isNativeIos) {
    dock = document.createElement('div');
    dock.id = 'dsh-rm-dock';
    dock.innerHTML = `
      <div id="dsh-rm-panel" role="dialog" aria-label="DSH Remote Controls">
        <div class="dsh-rm-title">PC 桌面视口宽度</div>
        <div class="dsh-rm-row" data-group="width">
          <button class="dsh-rm-btn" data-w="1180">1180</button>
          <button class="dsh-rm-btn" data-w="1280">1280</button>
          <button class="dsh-rm-btn" data-w="1366">1366</button>
          <button class="dsh-rm-btn" data-w="1440">1440</button>
        </div>
        <div class="dsh-rm-title">缩放与 iOS 26/27 适配</div>
        <div class="dsh-rm-row">
          <button class="dsh-rm-btn" data-mode="fit">全览</button>
          <button class="dsh-rm-btn" data-mode="readable">舒适</button>
          <button class="dsh-rm-btn" data-mode="native">1:1</button>
          <button class="dsh-rm-btn" id="dsh-rm-safe">留白</button>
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
  }

  function syncWebDockState(): void {
    if (!dock) return;
    dock.querySelectorAll<HTMLButtonElement>('[data-w]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.w) === prefs.viewportWidth);
    });
    dock.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === prefs.viewMode);
    });
    dock.querySelector('#dsh-rm-safe')?.classList.toggle('active', prefs.topSafePadding);
    dock.querySelector('#dsh-rm-rclick')?.classList.toggle('active', prefs.rightClickMode);
  }

  function mountDomElements(): void {
    if (!document.body) {
      window.addEventListener('DOMContentLoaded', mountDomElements, { once: true });
      return;
    }
    if (!document.getElementById('dsh-rm-cursor')) {
      document.body.appendChild(cursorEl);
    }
    if (dock && !document.getElementById('dsh-rm-dock')) {
      document.body.appendChild(dock);
      syncWebDockState();
    }
    postToNative('ready', {
      title: document.title,
      themeColor: sampleThemeColor(),
      viewportWidth: prefs.viewportWidth,
      viewMode: prefs.viewMode,
    });
    // Re-sample theme color after SPA finishes hydrating light/dark styles
    setTimeout(() => {
      postToNative('state', {
        viewportWidth: prefs.viewportWidth,
        viewMode: prefs.viewMode,
        themeColor: sampleThemeColor(),
      });
    }, 800);
  }

  if (dock && window.visualViewport) {
    const syncVisualViewport = () => {
      const vv = window.visualViewport;
      if (!vv || !dock) return;
      const offsetBottom = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      dock.style.transform = `translate3d(0, ${-Math.round(offsetBottom)}px, 0)`;
    };
    window.visualViewport.addEventListener('resize', syncVisualViewport);
    window.visualViewport.addEventListener('scroll', syncVisualViewport);
  }

  if (dock) {
    dock.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const panel = dock?.querySelector('#dsh-rm-panel');
      if (target.closest('#dsh-rm-pill')) {
        panel?.classList.toggle('open');
        return;
      }
      const wBtn = target.closest<HTMLButtonElement>('[data-w]');
      if (wBtn) {
        prefs.viewportWidth = Number(wBtn.dataset.w) || 1366;
        savePrefs(prefs);
        applyViewport();
        syncWebDockState();
        return;
      }
      const mBtn = target.closest<HTMLButtonElement>('[data-mode]');
      if (mBtn) {
        const m = mBtn.dataset.mode;
        if (m === 'fit' || m === 'readable' || m === 'native') {
          prefs.viewMode = m;
          savePrefs(prefs);
          applyViewport();
          syncWebDockState();
        }
        return;
      }
      if (target.closest('#dsh-rm-safe')) {
        prefs.topSafePadding = !prefs.topSafePadding;
        savePrefs(prefs);
        applyViewport();
        syncWebDockState();
        return;
      }
      if (target.closest('#dsh-rm-rclick')) {
        prefs.rightClickMode = !prefs.rightClickMode;
        syncWebDockState();
        return;
      }
      const keyBtn = target.closest<HTMLButtonElement>('[data-key]');
      if (keyBtn) {
        dispatchKey(keyBtn.dataset.key || '');
        return;
      }
      if (target.closest('#dsh-rm-reload')) {
        window.location.reload();
        return;
      }
      if (target.closest('#dsh-rm-logout')) {
        doLogout();
      }
    });
  }

  function doLogout(): void {
    fetch(boot.logoutPath, { method: 'POST', credentials: 'same-origin' }).finally(() => {
      postToNative('logout');
      window.location.replace('/__auth/login');
    });
  }

  // Long press -> PC Right-Click emulation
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
          syncWebDockState();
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

  async function probeHealth(): Promise<boolean> {
    const dot = dock?.querySelector('#dsh-rm-dot');
    try {
      const res = await fetch(boot.healthPath, { credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401) {
        postToNative('authRequired');
        window.location.replace('/__auth/login');
        return false;
      }
      const data = (await res.json()) as { ok?: boolean; upstreamReady?: boolean };
      const online = Boolean(res.ok && data.ok && data.upstreamReady);
      dot?.classList.toggle('offline', !online);
      postToNative('health', { online, themeColor: sampleThemeColor() });
      return online;
    } catch {
      dot?.classList.add('offline');
      postToNative('health', { online: false });
      return false;
    }
  }

  // Expose structured API for Native iOS SwiftUI Capsule + Virtual Trackpad
  window.__DSH_RM_API__ = {
    setViewportWidth(width: number) {
      prefs.viewportWidth = Math.max(960, Math.min(2560, Math.round(width)));
      savePrefs(prefs);
      applyViewport();
      syncWebDockState();
    },
    setViewMode(mode: ViewMode) {
      prefs.viewMode = mode;
      savePrefs(prefs);
      applyViewport();
      syncWebDockState();
    },
    setSafeAreaPadding(enabled: boolean) {
      prefs.topSafePadding = enabled;
      savePrefs(prefs);
      applyViewport();
      syncWebDockState();
    },
    sendKey: dispatchKey,
    moveCursor(normX: number, normY: number) {
      const { x, y } = normToClient(normX, normY);
      dispatchPointerMove(x, y);
    },
    clickAt: dispatchClickAt,
    wheelAt: dispatchWheelAt,
    setCursorVisible(visible: boolean) {
      cursorEl.classList.toggle('visible', visible);
      if (visible && cursorClientX === 0 && cursorClientY === 0) {
        const { x, y } = normToClient(0.5, 0.4);
        dispatchPointerMove(x, y);
      }
    },
    checkHealth: probeHealth,
    logout: doLogout,
    getState() {
      return {
        viewportWidth: prefs.viewportWidth,
        viewMode: prefs.viewMode,
        isNativeIos,
        themeColor: sampleThemeColor(),
      };
    },
  };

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
    setTimeout(applyViewport, 140);
  });

  applyViewport();
  mountDomElements();
  void probeHealth();
  setInterval(() => {
    if (document.visibilityState === 'visible') void probeHealth();
  }, 30_000);
})();
