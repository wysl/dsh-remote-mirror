/* DSH Remote Mirror — iPhone 14/15/16 (Standard/Pro/Pro Max) Adaptive PC Layout & Native iOS Bridge */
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
  layoutMode?: LayoutMode;
  autoCollapseOnInput?: boolean;
  screenWidthPt?: number;
  screenHeightPt?: number;
  deviceTier?: string;
  version?: string;
}

type LayoutMode = 'smart' | 'wide' | 'desktop' | 'native';

interface DshRemoteMirrorApi {
  setViewportWidth: (width: number) => void;
  setViewMode: (mode: LayoutMode) => void;
  setAutoCollapseOnInput: (enabled: boolean) => void;
  setSafeAreaPadding: (enabled: boolean) => void;
  toggleSidebar: () => boolean;
  sendKey: (key: string, mods?: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean }) => void;
  moveCursor: (normX: number, normY: number) => void;
  clickAt: (normX: number, normY: number, button?: 'left' | 'right' | 'double') => void;
  wheelAt: (normX: number, normY: number, deltaX: number, deltaY: number) => void;
  setCursorVisible: (visible: boolean) => void;
  syncMetrics: (screenW: number, screenH: number) => void;
  checkHealth: () => Promise<boolean>;
  logout: () => void;
  getState: () => {
    viewportWidth: number;
    viewMode: LayoutMode;
    effectiveWidth: number;
    scale: number;
    sidebarOpen: boolean;
    autoCollapseOnInput: boolean;
    isNativeIos: boolean;
    themeColor: string;
    isDark: boolean;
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
    version: '0.4.9',
  };

  const STORAGE_KEY = 'dsh_rm_prefs_v3';
  interface Prefs {
    desktopWidth: number;
    viewMode: LayoutMode;
    autoCollapseOnInput: boolean;
    topSafePadding: boolean;
    rightClickMode: boolean;
  }

  let nativeScreenW = window.__DSH_NATIVE_APP__?.screenWidthPt || 0;
  let nativeScreenH = window.__DSH_NATIVE_APP__?.screenHeightPt || 0;
  let lastEffectiveWidth = 740;
  let lastScale = 0.58;
  let lastViewportMetaContent = '';
  let lastSidebarOpen: boolean | null = null;
  let activeDrawerEl: HTMLElement | null = null;
  let drawerSyncRaf = 0;
  let zoomUnlockTimer: ReturnType<typeof setTimeout> | null = null;

  function findExpandedSidebarElement(): HTMLElement | null {
    if (!document.body) return null;
    if (activeDrawerEl && document.body.contains(activeDrawerEl)) {
      const style = getComputedStyle(activeDrawerEl);
      const rect = activeDrawerEl.getBoundingClientRect();
      if (style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0 && rect.width >= 160 && rect.height > window.innerHeight * 0.45) {
        return activeDrawerEl;
      }
      activeDrawerEl.removeAttribute('data-dsh-rm-drawer');
      activeDrawerEl = null;
    }

    const vw = window.innerWidth || 740;
    const vh = window.innerHeight || 800;
    const candidates = document.querySelectorAll('aside, [class*="sidebar" i], nav');
    for (const el of candidates) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.closest('#dsh-rm-dock') || el.id === 'dsh-rm-backdrop') continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      const rect = el.getBoundingClientRect();
      // Only match a genuinely expanded sidebar (>= 170px), NOT the 44px compact icon rail
      if (rect.height > vh * 0.45 && rect.left < 60 && rect.right > 165 && rect.width >= 170 && rect.width <= Math.max(420, vw * 0.6)) {
        return el;
      }
    }
    return null;
  }

  function detectSidebarOpen(): boolean {
    return findExpandedSidebarElement() !== null;
  }

  function isEditableElement(el: EventTarget | null): el is HTMLElement {
    if (!(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
    }
    return el.isContentEditable || Boolean(el.closest('[contenteditable="true"], [contenteditable=""]'));
  }

  function writeViewportMeta(targetWidth: number, scale: number, lockMaxScale: boolean): void {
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
    const maxScale = lockMaxScale ? scale.toFixed(4) : '3.5';
    const scalable = lockMaxScale ? 'no' : 'yes';
    const nextContent = `width=${targetWidth}, initial-scale=${scale.toFixed(4)}, minimum-scale=0.22, maximum-scale=${maxScale}, user-scalable=${scalable}, viewport-fit=cover`;
    if (meta.content === nextContent && lastViewportMetaContent === nextContent) return;
    lastViewportMetaContent = nextContent;
    meta.content = nextContent;
  }

  function lockFocusAutoZoom(): void {
    if (zoomUnlockTimer) {
      clearTimeout(zoomUnlockTimer);
      zoomUnlockTimer = null;
    }
    writeViewportMeta(lastEffectiveWidth, lastScale, true);
  }

  function unlockFocusAutoZoomSoon(): void {
    if (zoomUnlockTimer) clearTimeout(zoomUnlockTimer);
    zoomUnlockTimer = setTimeout(() => {
      zoomUnlockTimer = null;
      if (!isEditableElement(document.activeElement)) {
        writeViewportMeta(lastEffectiveWidth, lastScale, false);
      }
    }, 180);
  }

  function loadPrefs(): Prefs {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Partial<Prefs>;
      const preferredWidth =
        window.__DSH_NATIVE_APP__?.desktopWidth || Number(parsed.desktopWidth) || boot.desktopViewportWidth || 1366;
      const modeCandidate = window.__DSH_NATIVE_APP__?.layoutMode || parsed.viewMode || 'smart';
      const validMode: LayoutMode =
        modeCandidate === 'wide' || modeCandidate === 'desktop' || modeCandidate === 'native' ? modeCandidate : 'smart';
      const autoCollapse =
        window.__DSH_NATIVE_APP__?.autoCollapseOnInput !== undefined
          ? window.__DSH_NATIVE_APP__.autoCollapseOnInput
          : parsed.autoCollapseOnInput !== false;
      return {
        desktopWidth: Math.max(760, Math.min(2560, preferredWidth)),
        viewMode: validMode,
        autoCollapseOnInput: autoCollapse,
        topSafePadding: isNativeIos ? false : parsed.topSafePadding !== false,
        rightClickMode: false,
      };
    } catch {
      return {
        desktopWidth: window.__DSH_NATIVE_APP__?.desktopWidth || boot.desktopViewportWidth || 1366,
        viewMode: 'smart',
        autoCollapseOnInput: window.__DSH_NATIVE_APP__?.autoCollapseOnInput !== false,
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
          desktopWidth: p.desktopWidth,
          viewMode: p.viewMode,
          autoCollapseOnInput: p.autoCollapseOnInput,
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

  // iOS WebKit's overflow-anchor does not reliably preserve scrollTop during active WKChildScrollView
  // momentum scrolling when DSH prepends older chat history. Returning false for overflow-anchor makes
  // DSH defer history consumption until scroll momentum settles and use explicit semantic anchoring.
  if (isTouchDevice && typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    const cssAny = CSS as unknown as Record<string, unknown>;
    if (!cssAny.__dshRmPatchedOverflowAnchor) {
      const origSupports = CSS.supports.bind(CSS);
      cssAny.__dshRmPatchedOverflowAnchor = true;
      CSS.supports = function (propOrCondition: string, value?: string): boolean {
        if (typeof propOrCondition === 'string' && propOrCondition.toLowerCase().includes('overflow-anchor')) {
          return false;
        }
        return arguments.length >= 2 ? origSupports(propOrCondition, value as string) : origSupports(propOrCondition);
      };
    }
  }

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

  function parseRgbLuminance(css: string): boolean {
    const m = css.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (m) {
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      return 0.299 * r + 0.587 * g + 0.114 * b < 135;
    }
    if (css.startsWith('#') && css.length === 7) {
      const r = parseInt(css.slice(1, 3), 16);
      const g = parseInt(css.slice(3, 5), 16);
      const b = parseInt(css.slice(5, 7), 16);
      return 0.299 * r + 0.587 * g + 0.114 * b < 135;
    }
    return false;
  }

  function sampleThemeColor(): { color: string; isDark: boolean } {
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
          return { color: bg, isDark: parseRgbLuminance(bg) };
        }
      }
    } catch {
      // ignore
    }
    const dark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    return { color: dark ? '#0b1220' : '#ffffff', isDark: dark };
  }

  /**
   * Compute optimal logical PC width & scale tailored for iPhone 14 / 15 / 16 (Standard, Pro, Pro Max)
   * across both Portrait and Landscape orientations, filling 100% height with ZERO black bars.
   *
   * Portrait logical point widths:
   * - iPhone 14: 390pt -> Smart 780px (0.50x exact Retina 2:1)
   * - iPhone 14 Pro / 15 / 15 Pro / 16: 393pt -> Smart 786px (0.50x)
   * - iPhone 16 Pro: 402pt -> Smart 804px (0.50x)
   * - iPhone 14 Plus / 14 Pro Max: 428pt -> Smart 856px (0.50x)
   * - iPhone 15 Plus / 15 Pro Max / 16 Plus: 430pt -> Smart 860px (0.50x)
   * - iPhone 16 Pro Max: 440pt -> Smart 880px (0.50x)
   *
   * Landscape logical point widths (844pt - 956pt):
   * - Smart width ~ 1180px - 1340px (0.71x desktop MacBook feel)
   */
  function computeViewportMetrics(): {
    targetWidth: number;
    scale: number;
    isLandscape: boolean;
    screenPtW: number;
    screenPtH: number;
  } {
    const rawW = nativeScreenW > 0 ? nativeScreenW : window.screen.width || 393;
    const rawH = nativeScreenH > 0 ? nativeScreenH : window.screen.height || 852;
    const isLandscape =
      nativeScreenW > 0 && nativeScreenH > 0
        ? nativeScreenW > nativeScreenH
        : window.innerWidth > window.innerHeight || window.orientation === 90 || window.orientation === -90;

    const screenPtW = isLandscape ? Math.max(rawW, rawH) : Math.min(rawW, rawH);
    const screenPtH = isLandscape ? Math.min(rawW, rawH) : Math.max(rawW, rawH);

    let targetWidth: number;
    let scale: number;

    if (prefs.viewMode === 'smart') {
      if (isLandscape) {
        // Landscape: full side-by-side PC layout (~1180–1340px at crisp ~0.71x)
        targetWidth = Math.max(1160, Math.min(1366, Math.round(screenPtW * 1.4)));
      } else {
        // Portrait: ALWAYS stay locked at comfortable reading width (700px Standard/Pro, 740px Plus/Pro Max)
        // ZERO zoom jump when opening/closing sidebar — expanded sidebar glides smoothly as a native left drawer!
        targetWidth = screenPtW >= 420 ? 740 : 700;
      }
      scale = Math.max(0.28, Math.min(1.0, screenPtW / targetWidth));
    } else if (prefs.viewMode === 'wide') {
      targetWidth = isLandscape ? Math.max(1280, Math.round(screenPtW * 1.5)) : Math.max(1120, Math.round(screenPtW * 2.7));
      scale = Math.max(0.25, Math.min(1.0, screenPtW / targetWidth));
    } else if (prefs.viewMode === 'desktop') {
      targetWidth = Math.max(1024, Math.min(2560, prefs.desktopWidth || 1280));
      scale = Math.max(0.24, Math.min(1.0, screenPtW / targetWidth));
    } else {
      // 'native' 1:1 crisp pixel view (pan horizontally/vertically across full PC canvas)
      targetWidth = Math.max(1024, Math.min(2560, prefs.desktopWidth || 1280));
      scale = 1.0;
    }

    return { targetWidth, scale, isLandscape, screenPtW, screenPtH };
  }

  function applyViewport(): void {
    const { targetWidth, scale, isLandscape, screenPtH } = computeViewportMetrics();
    lastEffectiveWidth = targetWidth;
    lastScale = scale;

    // Exact height in CSS px corresponding to 100% of the iPhone viewport so Electron-style 100vh apps fill top-to-bottom
    const targetHeightPx = Math.round(screenPtH / scale);

    writeViewportMeta(targetWidth, scale, isEditableElement(document.activeElement));

    const root = document.documentElement;
    root.style.setProperty('--dsh-rm-pc-width', `${targetWidth}px`);
    root.style.setProperty('--dsh-rm-full-height', `${targetHeightPx}px`);
    root.classList.toggle('dsh-rm-safe-top', prefs.topSafePadding);
    root.classList.toggle('dsh-rm-fit-x', prefs.viewMode !== 'native');
    root.classList.toggle('dsh-rm-ios-touch', isTouchDevice);
    root.classList.toggle('dsh-rm-portrait-drawer-mode', !isLandscape && prefs.viewMode === 'smart');
    if (prefs.viewMode !== 'native' && window.scrollX !== 0) {
      window.scrollTo(0, window.scrollY);
    }

    syncSidebarDrawer();

    const theme = sampleThemeColor();
    postToNative('state', {
      viewportWidth: prefs.desktopWidth,
      effectiveWidth: targetWidth,
      scale: Number(scale.toFixed(3)),
      viewMode: prefs.viewMode,
      sidebarOpen: Boolean(lastSidebarOpen),
      themeColor: theme.color,
      isDark: theme.isDark,
    });
  }

  // Translucent backdrop behind floating drawer sidebar in Portrait Smart mode
  const drawerBackdrop = document.createElement('div');
  drawerBackdrop.id = 'dsh-rm-backdrop';
  drawerBackdrop.addEventListener('click', () => {
    toggleDshSidebar();
  });
  let backdropSwipeStartX = 0;
  drawerBackdrop.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 1) backdropSwipeStartX = e.touches[0].clientX;
    },
    { passive: true },
  );
  drawerBackdrop.addEventListener(
    'touchend',
    (e) => {
      const t = e.changedTouches[0];
      if (t && t.clientX - backdropSwipeStartX < -36) {
        toggleDshSidebar();
      }
    },
    { passive: true },
  );

  function syncSidebarDrawer(): void {
    const { isLandscape } = computeViewportMetrics();
    const useDrawer = !isLandscape && prefs.viewMode === 'smart';
    const sidebarEl = findExpandedSidebarElement();
    const nowOpen = sidebarEl !== null;

    if (useDrawer && sidebarEl) {
      if (activeDrawerEl && activeDrawerEl !== sidebarEl) {
        activeDrawerEl.removeAttribute('data-dsh-rm-drawer');
      }
      if (!sidebarEl.hasAttribute('data-dsh-rm-drawer')) {
        const bg = getComputedStyle(sidebarEl).backgroundColor;
        const theme = sampleThemeColor();
        const resolvedBg =
          bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent'
            ? bg
            : theme.isDark
              ? '#111827'
              : '#f8fafc';
        document.documentElement.style.setProperty('--dsh-rm-drawer-bg', resolvedBg);
        sidebarEl.setAttribute('data-dsh-rm-drawer', '1');
      }
      activeDrawerEl = sidebarEl;
      drawerBackdrop.classList.add('open');
    } else {
      if (activeDrawerEl) {
        activeDrawerEl.removeAttribute('data-dsh-rm-drawer');
        activeDrawerEl = null;
      }
      drawerBackdrop.classList.remove('open');
    }

    if (lastSidebarOpen !== nowOpen) {
      lastSidebarOpen = nowOpen;
      postToNative('sidebarChanged', { sidebarOpen: nowOpen });
    }
  }

  function scheduleSidebarRecheck(): void {
    if (drawerSyncRaf) cancelAnimationFrame(drawerSyncRaf);
    drawerSyncRaf = requestAnimationFrame(() => {
      drawerSyncRaf = 0;
      syncSidebarDrawer();
    });
    setTimeout(syncSidebarDrawer, 140);
  }

  // Non-destructive layout polish CSS: preserves 100% of PC layout & all plugins, eliminates black bars & improves touch comfort
  const styleEl = document.createElement('style');
  styleEl.id = 'dsh-rm-styles';
  styleEl.textContent = `
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      min-height: 100dvh !important;
      height: 100dvh;
      -webkit-text-size-adjust: 100%;
      overscroll-behavior: none;
    }
    html.dsh-rm-fit-x, html.dsh-rm-fit-x body {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100dvh;
      overflow: hidden;
    }
    #root, #app {
      min-height: 100dvh;
      width: 100%;
    }
    html.dsh-rm-safe-top body {
      padding-top: env(safe-area-inset-top, 0px);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
    /* iPhone touch ergonomics: preserve 100% PC layout while making sidebar rows, tiny corner icons,
       composer action strip, and bottom footer effortless to tap on 6.1"-6.9" screens */
    html.dsh-rm-ios-touch aside button,
    html.dsh-rm-ios-touch aside a,
    html.dsh-rm-ios-touch [class*="sidebar" i] li,
    html.dsh-rm-ios-touch [class*="sidebar" i] [role="button"] {
      min-height: 36px;
    }
    /* Make tiny top-left/top-right sidebar icons and hover-only '...' buttons easy to tap with thumb */
    html.dsh-rm-ios-touch header button,
    html.dsh-rm-ios-touch aside button[aria-label],
    html.dsh-rm-ios-touch [class*="sidebar" i] button {
      min-width: 30px;
      min-height: 30px;
    }
    html.dsh-rm-ios-touch [class*="sidebar" i] [class*="action" i],
    html.dsh-rm-ios-touch [class*="sidebar" i] [class*="more" i] {
      opacity: 0.78 !important;
      visibility: visible !important;
    }
    /* Bottom breathing room so sidebar footer & composer status line stay symmetric and never kiss keyboard/Home bar */
    html.dsh-rm-ios-touch aside,
    html.dsh-rm-ios-touch [class*="sidebar" i] {
      padding-bottom: max(12px, env(safe-area-inset-bottom, 0px));
    }
    html.dsh-rm-ios-touch main,
    html.dsh-rm-ios-touch [class*="composer" i] {
      padding-bottom: 6px;
    }
    /* Portrait Smart Mode: Expanded sidebar glides smoothly as a native left drawer without squishing chat or jumping zoom */
    #dsh-rm-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.22);
      z-index: 2147483638;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s ease;
    }
    #dsh-rm-backdrop.open {
      opacity: 1;
      pointer-events: auto;
    }
    html.dsh-rm-portrait-drawer-mode [data-dsh-rm-drawer="1"] {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      bottom: 0 !important;
      width: 280px !important;
      min-width: 260px !important;
      max-width: 78vw !important;
      height: 100dvh !important;
      z-index: 2147483639 !important;
      background: var(--dsh-rm-drawer-bg, #f8fafc) !important;
      box-shadow: 12px 0 36px rgba(0, 0, 0, 0.18) !important;
      transform: none !important;
    }
    /* Composer bottom bar: allow clean wrapping & prevent model pill from crushing Send button */
    html.dsh-rm-ios-touch [class*="composer" i] footer,
    html.dsh-rm-ios-touch [class*="composer" i] [class*="toolbar" i],
    html.dsh-rm-ios-touch [class*="composer" i] [class*="actions" i],
    html.dsh-rm-ios-touch form [class*="footer" i] {
      flex-wrap: wrap !important;
      row-gap: 6px;
      column-gap: 6px;
    }
    html.dsh-rm-ios-touch [class*="composer" i] button[type="submit"],
    html.dsh-rm-ios-touch button[aria-label*="发送"],
    html.dsh-rm-ios-touch button[aria-label*="Send" i] {
      min-width: 36px;
      min-height: 36px;
    }
    /* iOS touch: disable DSH's permanent desktop ::-webkit-scrollbar & gutter so only ONE clean native iOS auto-fading indicator appears */
    html.dsh-rm-ios-touch,
    html.dsh-rm-ios-touch * {
      scrollbar-width: thin;
    }
    html.dsh-rm-ios-touch ::-webkit-scrollbar {
      width: 0 !important;
      height: 0 !important;
      display: none !important;
    }
    html.dsh-rm-ios-touch [data-conversation-scroll] {
      scrollbar-gutter: auto !important;
      margin-right: 0 !important;
    }
    #dsh-rm-cursor {
      position: fixed;
      left: 50%;
      top: 50%;
      width: 26px;
      height: 26px;
      pointer-events: none;
      z-index: 2147483647;
      display: none;
      transform: translate(-2px, -2px);
      filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.55));
      transition: transform 0.05s ease-out;
    }
    #dsh-rm-cursor.visible { display: block; }
    #dsh-rm-cursor.clicking { transform: translate(-2px, -2px) scale(0.82); }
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
      background: rgba(15, 23, 42, 0.78);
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
      width: 320px;
      padding: 14px;
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(15, 23, 42, 0.9);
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
  cursorEl.innerHTML = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none">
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

  /**
   * Toggle DSH's own native PC sidebar collapse/expand button so portrait iPhone users
   * can enjoy 100% width chat/code view and pop the sidebar back in 1 tap.
   */
  function toggleDshSidebar(): boolean {
    const selectors = [
      'button[aria-label*="侧边栏"]',
      'button[title*="侧边栏"]',
      'button[aria-label*="sidebar" i]',
      'button[title*="sidebar" i]',
      'aside header button',
      'aside button:first-of-type',
    ];
    for (const sel of selectors) {
      const btn = document.querySelector<HTMLButtonElement>(sel);
      if (btn && btn.offsetParent !== null) {
        btn.click();
        setTimeout(() => window.scrollTo(0, window.scrollY), 60);
        scheduleSidebarRecheck();
        return true;
      }
    }
    // Fallback: look for the small toggle button in the top-left header region (x < 300, y < 70)
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button'));
    for (const btn of buttons) {
      if (btn.closest('#dsh-rm-dock')) continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width >= 18 && rect.width <= 44 && rect.height >= 18 && rect.height <= 44 && rect.top < 70 && rect.left < 300) {
        const text = (btn.textContent || '').trim();
        if (text === '') {
          btn.click();
          setTimeout(() => window.scrollTo(0, window.scrollY), 60);
          scheduleSidebarRecheck();
          return true;
        }
      }
    }
    return false;
  }

  // Only mount Web Floating Dock in Safari/PWA (native iOS app has its own Liquid Glass capsule)
  let dock: HTMLDivElement | null = null;
  if (!isNativeIos) {
    dock = document.createElement('div');
    dock.id = 'dsh-rm-dock';
    dock.innerHTML = `
      <div id="dsh-rm-panel" role="dialog" aria-label="DSH Remote Controls">
        <div class="dsh-rm-title">iPhone 14/15/16 布局模式</div>
        <div class="dsh-rm-row">
          <button class="dsh-rm-btn" data-mode="smart">智能适配</button>
          <button class="dsh-rm-btn" data-mode="wide">宽屏</button>
          <button class="dsh-rm-btn" data-mode="desktop">完整 PC</button>
          <button class="dsh-rm-btn" data-mode="native">1:1</button>
        </div>
        <div class="dsh-rm-title">PC 桌面宽度 (完整 PC 模式)</div>
        <div class="dsh-rm-row" data-group="width">
          <button class="dsh-rm-btn" data-w="1180">1180</button>
          <button class="dsh-rm-btn" data-w="1280">1280</button>
          <button class="dsh-rm-btn" data-w="1366">1366</button>
          <button class="dsh-rm-btn" data-w="1440">1440</button>
        </div>
        <div class="dsh-rm-title">快捷操控</div>
        <div class="dsh-rm-row">
          <button class="dsh-rm-btn" id="dsh-rm-sidebar">收起/展开侧栏</button>
          <button class="dsh-rm-btn" id="dsh-rm-rclick">单点=右键</button>
          <button class="dsh-rm-btn" id="dsh-rm-safe">安全留白</button>
        </div>
        <div class="dsh-rm-row" style="margin-bottom:0">
          <button class="dsh-rm-btn" id="dsh-rm-reload">刷新</button>
          <button class="dsh-rm-btn danger" id="dsh-rm-logout">退出</button>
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
      btn.classList.toggle('active', Number(btn.dataset.w) === prefs.desktopWidth);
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
    if (!document.getElementById('dsh-rm-backdrop')) {
      document.body.appendChild(drawerBackdrop);
    }
    if (!document.getElementById('dsh-rm-cursor')) {
      document.body.appendChild(cursorEl);
    }
    if (dock && !document.getElementById('dsh-rm-dock')) {
      document.body.appendChild(dock);
      syncWebDockState();
    }
    syncSidebarDrawer();
    const theme = sampleThemeColor();
    postToNative('ready', {
      title: document.title,
      themeColor: theme.color,
      isDark: theme.isDark,
      viewportWidth: prefs.desktopWidth,
      effectiveWidth: lastEffectiveWidth,
      viewMode: prefs.viewMode,
      sidebarOpen: Boolean(lastSidebarOpen),
    });
    // Re-sample once React SPA finishes hydrating light/dark styles & sidebar state
    setTimeout(() => {
      applyViewport();
    }, 700);
    // Instant DOM observer so drawer engages on the very first frame DSH opens/closes sidebar (0ms lag, no squish)
    if (typeof MutationObserver !== 'undefined') {
      const mo = new MutationObserver(() => {
        if (drawerSyncRaf) return;
        drawerSyncRaf = requestAnimationFrame(() => {
          drawerSyncRaf = 0;
          syncSidebarDrawer();
        });
      });
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'data-state', 'aria-expanded'],
      });
    }
    document.addEventListener('click', () => scheduleSidebarRecheck(), true);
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
        prefs.desktopWidth = Number(wBtn.dataset.w) || 1366;
        prefs.viewMode = 'desktop';
        savePrefs(prefs);
        applyViewport();
        syncWebDockState();
        return;
      }
      const mBtn = target.closest<HTMLButtonElement>('[data-mode]');
      if (mBtn) {
        const m = mBtn.dataset.mode;
        if (m === 'smart' || m === 'wide' || m === 'desktop' || m === 'native') {
          prefs.viewMode = m;
          savePrefs(prefs);
          applyViewport();
          syncWebDockState();
        }
        return;
      }
      if (target.closest('#dsh-rm-sidebar')) {
        toggleDshSidebar();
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

  // Prevent iOS WebKit auto-zoom blow-up AND top-header bounce when tapping input/textarea/contenteditable
  if (isTouchDevice) {
    const pinOuterScroll = () => {
      if (prefs.viewMode !== 'native' && (window.scrollX !== 0 || window.scrollY !== 0)) {
        window.scrollTo(0, 0);
      }
    };
    window.addEventListener('scroll', pinOuterScroll, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('scroll', pinOuterScroll);
      window.visualViewport.addEventListener('resize', pinOuterScroll);
    }

    document.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 1 && isEditableElement(e.target)) {
          lockFocusAutoZoom();
          pinOuterScroll();
        }
      },
      { capture: true, passive: true },
    );

    document.addEventListener(
      'focusin',
      (e) => {
        if (isEditableElement(e.target)) {
          lockFocusAutoZoom();
          pinOuterScroll();

          // On portrait iPhone in Smart mode, auto-collapse sidebar when keyboard opens using O(1) cached state
          // (avoids synchronous querySelectorAll/getComputedStyle layout thrash during keyboard animation)
          const { isLandscape } = computeViewportMetrics();
          if (!isLandscape && prefs.viewMode === 'smart' && prefs.autoCollapseOnInput && lastSidebarOpen) {
            toggleDshSidebar();
          }
        }
      },
      true,
    );

    document.addEventListener(
      'focusout',
      (e) => {
        if (isEditableElement(e.target)) {
          setTimeout(() => {
            if (!isEditableElement(document.activeElement)) {
              pinOuterScroll();
              unlockFocusAutoZoomSoon();
              postToNative('keyboardDismissed');
            }
          }, 120);
        }
      },
      true,
    );

    // Tap (not drag) on non-interactive message area while keyboard is open -> smoothly dismiss keyboard
    // Exclude the ENTIRE composer box / toolbar so tapping near the input card never accidentally kills focus
    let tapStartX = 0;
    let tapStartY = 0;
    document.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 1) {
          tapStartX = e.touches[0].clientX;
          tapStartY = e.touches[0].clientY;
        }
      },
      { passive: true },
    );
    document.addEventListener(
      'touchend',
      (e) => {
        const active = document.activeElement;
        if (!isEditableElement(active)) return;
        const touch = e.changedTouches[0];
        if (touch && Math.hypot(touch.clientX - tapStartX, touch.clientY - tapStartY) > 10) return;
        const rawTarget = e.target;
        if (!(rawTarget instanceof Element)) return;
        if (isEditableElement(rawTarget)) return;
        if (
          rawTarget.closest(
            'button, a, input, textarea, select, form, footer, [role="button"], [role="textbox"], [contenteditable], [class*="composer" i], [class*="input" i], [class*="prompt" i], [class*="editor" i], [class*="toolbar" i], #dsh-rm-dock',
          )
        ) {
          return;
        }
        active.blur();
      },
      { passive: true },
    );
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
      const theme = sampleThemeColor();
      postToNative('health', { online, themeColor: theme.color, isDark: theme.isDark });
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
      prefs.desktopWidth = Math.max(760, Math.min(2560, Math.round(width)));
      prefs.viewMode = 'desktop';
      savePrefs(prefs);
      applyViewport();
      syncWebDockState();
    },
    setViewMode(mode: LayoutMode) {
      prefs.viewMode = mode;
      savePrefs(prefs);
      applyViewport();
      syncWebDockState();
    },
    setAutoCollapseOnInput(enabled: boolean) {
      prefs.autoCollapseOnInput = enabled;
      savePrefs(prefs);
    },
    setSafeAreaPadding(enabled: boolean) {
      prefs.topSafePadding = enabled;
      savePrefs(prefs);
      applyViewport();
      syncWebDockState();
    },
    toggleSidebar: toggleDshSidebar,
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
    syncMetrics(screenW: number, screenH: number) {
      if (screenW > 0 && screenH > 0) {
        const widthChanged = Math.abs(screenW - nativeScreenW) > 1;
        const orientChanged = (screenW > screenH) !== (nativeScreenW > nativeScreenH);
        nativeScreenW = screenW;
        nativeScreenH = screenH;
        if (widthChanged || orientChanged) {
          applyViewport();
        }
      }
    },
    checkHealth: probeHealth,
    logout: doLogout,
    getState() {
      const theme = sampleThemeColor();
      return {
        viewportWidth: prefs.desktopWidth,
        viewMode: prefs.viewMode,
        effectiveWidth: lastEffectiveWidth,
        scale: lastScale,
        sidebarOpen: detectSidebarOpen(),
        autoCollapseOnInput: prefs.autoCollapseOnInput,
        isNativeIos,
        themeColor: theme.color,
        isDark: theme.isDark,
      };
    },
  };

  // iOS WebKit Prepend Scroll Anchor Guard:
  // When switching into a long conversation and nudging upward, DSH prepends older history pages above the viewport.
  // If iOS WKChildScrollView momentum clobbers scrollTop (leaving the reader near the top of the newly inserted page
  // and triggering a cascading multi-page jump back in history), halt stale momentum and re-pin the reader's anchor row.
  function installIosPrependScrollGuard(): void {
    if (!isTouchDevice || typeof MutationObserver === 'undefined') return;

    let scroller: HTMLElement | null = null;
    let scrollerMo: MutationObserver | null = null;
    let anchorEl: HTMLElement | null = null;
    let anchorTop = 0;
    let lastScrollHeight = 0;
    let lastScrollTop = 0;
    let userTouching = false;
    let explicitJumpUntil = 0;
    let sampleRaf = 0;
    let watchFrames = 0;
    let watchRaf = 0;
    let watchEl: HTMLElement | null = null;
    let watchTargetTop = 0;

    const findVisibleAnchor = (el: HTMLElement): { node: HTMLElement; top: number } | null => {
      const sRect = el.getBoundingClientRect();
      if (sRect.height <= 0) return null;
      const rows = el.querySelectorAll<HTMLElement>(
        '[data-chat-anchor-key]:not([hidden]):not([hidden] *), [data-chat-turn]:not([hidden]):not([hidden] *)',
      );
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const r = row.getBoundingClientRect();
        if (r.height > 0 && r.bottom > sRect.top + 8 && r.top < sRect.bottom - 8) {
          return { node: row, top: r.top - sRect.top };
        }
      }
      return null;
    };

    const stopMomentumAndRestore = (el: HTMLElement, delta: number): void => {
      const prevOverflowY = el.style.overflowY;
      el.style.overflowY = 'hidden';
      void el.offsetHeight;
      el.style.overflowY = prevOverflowY;
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.max(0, Math.min(maxTop, el.scrollTop + delta));
    };

    const sampleAnchor = (): void => {
      sampleRaf = 0;
      if (!scroller || !document.body.contains(scroller)) return;
      if (watchFrames > 0) return;
      lastScrollHeight = scroller.scrollHeight;
      lastScrollTop = scroller.scrollTop;
      const distFromBottom = lastScrollHeight - lastScrollTop - scroller.clientHeight;
      if (distFromBottom <= 60) {
        anchorEl = null;
        return;
      }
      const found = findVisibleAnchor(scroller);
      if (found) {
        anchorEl = found.node;
        anchorTop = found.top;
      }
    };

    const scheduleSample = (): void => {
      if (sampleRaf) return;
      sampleRaf = requestAnimationFrame(sampleAnchor);
    };

    const runWatchFrame = (): void => {
      watchRaf = 0;
      if (!scroller || !watchEl || watchFrames <= 0 || userTouching || Date.now() < explicitJumpUntil) {
        watchFrames = 0;
        watchEl = null;
        scheduleSample();
        return;
      }
      if (!scroller.contains(watchEl)) {
        watchFrames = 0;
        watchEl = null;
        scheduleSample();
        return;
      }
      const sRect = scroller.getBoundingClientRect();
      const drift = watchEl.getBoundingClientRect().top - sRect.top - watchTargetTop;
      if (drift > 140) {
        stopMomentumAndRestore(scroller, drift);
        lastScrollHeight = scroller.scrollHeight;
        lastScrollTop = scroller.scrollTop;
      }
      watchFrames -= 1;
      if (watchFrames > 0) {
        watchRaf = requestAnimationFrame(runWatchFrame);
      } else {
        anchorEl = watchEl;
        anchorTop = watchTargetTop;
        watchEl = null;
        lastScrollHeight = scroller.scrollHeight;
        lastScrollTop = scroller.scrollTop;
      }
    };

    const checkForPrependJump = (): void => {
      if (!scroller || !document.body.contains(scroller)) return;
      const curH = scroller.scrollHeight;
      const prevH = lastScrollHeight;
      const deltaH = curH - prevH;
      const prevDistFromBottom = prevH - lastScrollTop - scroller.clientHeight;

      if (
        deltaH >= 180 &&
        prevDistFromBottom > 60 &&
        !userTouching &&
        Date.now() > explicitJumpUntil &&
        anchorEl &&
        scroller.contains(anchorEl)
      ) {
        const sRect = scroller.getBoundingClientRect();
        const curAnchorTop = anchorEl.getBoundingClientRect().top - sRect.top;
        const shift = curAnchorTop - anchorTop;
        if (shift > 140) {
          stopMomentumAndRestore(scroller, shift);
        }
        // Keep watching for 4 animation frames in case UIKit momentum snaps scrollTop back on the next vsync
        watchEl = anchorEl;
        watchTargetTop = anchorTop;
        watchFrames = 4;
        if (!watchRaf) watchRaf = requestAnimationFrame(runWatchFrame);
        lastScrollHeight = scroller.scrollHeight;
        lastScrollTop = scroller.scrollTop;
        return;
      }

      lastScrollHeight = curH;
      lastScrollTop = scroller.scrollTop;
    };

    const onScrollerScroll = (): void => {
      if (!scroller) return;
      if (watchFrames > 0 && watchEl && !userTouching && Date.now() > explicitJumpUntil && scroller.contains(watchEl)) {
        const drift = watchEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top - watchTargetTop;
        if (drift > 140) {
          stopMomentumAndRestore(scroller, drift);
          lastScrollHeight = scroller.scrollHeight;
          lastScrollTop = scroller.scrollTop;
          return;
        }
      }
      scheduleSample();
    };

    const onTouchStart = (): void => {
      userTouching = true;
      watchFrames = 0;
      watchEl = null;
      scheduleSample();
    };

    const onTouchEnd = (e: TouchEvent): void => {
      userTouching = e.touches.length > 0;
      scheduleSample();
    };

    const bindScroller = (el: HTMLElement | null): void => {
      if (el === scroller) return;
      if (scroller) {
        scroller.removeEventListener('scroll', onScrollerScroll);
        scroller.removeEventListener('touchstart', onTouchStart);
        scroller.removeEventListener('touchend', onTouchEnd);
        scroller.removeEventListener('touchcancel', onTouchEnd);
      }
      scrollerMo?.disconnect();
      scrollerMo = null;
      scroller = el;
      anchorEl = null;
      watchFrames = 0;
      watchEl = null;
      if (!scroller) return;

      lastScrollHeight = scroller.scrollHeight;
      lastScrollTop = scroller.scrollTop;
      scroller.addEventListener('scroll', onScrollerScroll, { passive: true });
      scroller.addEventListener('touchstart', onTouchStart, { passive: true });
      scroller.addEventListener('touchend', onTouchEnd, { passive: true });
      scroller.addEventListener('touchcancel', onTouchEnd, { passive: true });
      scrollerMo = new MutationObserver(() => {
        checkForPrependJump();
      });
      scrollerMo.observe(scroller, { childList: true, subtree: true });
      scheduleSample();
    };

    document.addEventListener(
      'click',
      (e) => {
        const target = e.target as Element | null;
        if (target?.closest('button, a, aside, [role="button"], [role="listitem"]')) {
          explicitJumpUntil = Date.now() + 500;
          watchFrames = 0;
          watchEl = null;
        }
      },
      true,
    );

    const syncScroller = () => {
      const candidate = document.querySelector<HTMLElement>('[data-conversation-scroll]');
      bindScroller(candidate);
    };

    syncScroller();
    const rootMo = new MutationObserver(() => {
      if (!scroller || !document.body.contains(scroller)) {
        syncScroller();
      }
    });
    if (document.body) {
      rootMo.observe(document.body, { childList: true, subtree: true });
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
    setTimeout(applyViewport, 160);
  });

  applyViewport();
  mountDomElements();
  if (document.body) {
    installIosPrependScrollGuard();
  } else {
    window.addEventListener('DOMContentLoaded', installIosPrependScrollGuard, { once: true });
  }
  void probeHealth();
  setInterval(() => {
    if (document.visibilityState === 'visible') void probeHealth();
  }, 30_000);
})();
