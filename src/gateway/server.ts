import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type { GatewayConfig, GatewayStatus } from '../types.js';
import type { AuthStore } from '../security/state.js';
import { buildIosMobileConfig, detectLanIps, resolveTlsCredentials, type ResolvedTlsCredentials } from '../security/tls.js';
import type { DshUpstreamResolver } from './dsh-upstream.js';
import { renderAuthPage, sanitizeRedirectPath } from './auth-ui.js';

export const SESSION_COOKIE_NAME = '__dsh_rm_sess';

const MAX_HTML_INJECT_BYTES = 5 * 1024 * 1024;
const AUTH_PAGE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function stripSessionCookie(cookieHeader: string | undefined): string {
  if (!cookieHeader) return '';
  return cookieHeader
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith(`${SESSION_COOKIE_NAME}=`))
    .join('; ');
}

const MAX_WS_PAYLOAD_BYTES = 16 * 1024 * 1024;
const MAX_WS_PER_SESSION = 16;

const BLOCKED_PROXY_PREFIXES = [
  '/plugins/dsh-remote-mirror/api',
  '/__remote',
  '/ds-harness-remote',
];

function isPrivateOrLoopbackIp(raw: string | undefined): boolean {
  if (!raw) return false;
  const ip = raw.replace(/^::ffff:/i, '').trim().toLowerCase();
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.') || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) {
    return true;
  }
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    if (Number.isFinite(second) && second >= 16 && second <= 31) return true;
  }
  return false;
}

function getClientIp(req: IncomingMessage, trustProxy: boolean): string {
  const remote = req.socket.remoteAddress || 'unknown';
  // Only honor X-Forwarded-For when trustProxy is enabled AND the immediate peer is a local/private reverse proxy
  if (trustProxy && isPrivateOrLoopbackIp(remote)) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
  }
  return remote;
}

function isSecureRequest(req: IncomingMessage, protocol: 'https' | 'http', trustProxy: boolean): boolean {
  if (protocol === 'https') return true;
  if (trustProxy && isPrivateOrLoopbackIp(req.socket.remoteAddress)) {
    const proto = req.headers['x-forwarded-proto'];
    if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
      return true;
    }
  }
  return false;
}

function isSafeProxyPath(rawPathname: string, searchParams: URLSearchParams): boolean {
  if (searchParams.has('token')) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return false;
  }
  if (!decoded.startsWith('/') || decoded.includes('//') || /[\\\u0000-\u001f\u007f]/.test(decoded)) {
    return false;
  }
  const normalized = decoded.replace(/\/{2,}/g, '/');
  const segments = normalized.split('/');
  if (segments.some((s) => s === '.' || s === '..')) return false;
  const lower = normalized.toLowerCase();
  for (const blocked of BLOCKED_PROXY_PREFIXES) {
    if (lower === blocked || lower.startsWith(`${blocked}/`)) {
      return false;
    }
  }
  return true;
}

function stripPort(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end > 0 ? trimmed.slice(1, end) : trimmed;
  }
  const idx = trimmed.lastIndexOf(':');
  return idx > 0 ? trimmed.slice(0, idx) : trimmed;
}

async function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-length', Buffer.byteLength(html));
  res.end(html);
}

function buildMirrorInjection(config: GatewayConfig): string {
  const boot = JSON.stringify({
    desktopViewportWidth: config.desktopViewportWidth || 1366,
    healthPath: '/__dsh_remote/health',
    logoutPath: '/__auth/logout',
    version: '0.1.0',
  });
  return [
    `<!-- dsh-remote-mirror iOS 26/27 & Full PC Layout Layer -->`,
    `<meta name="apple-mobile-web-app-capable" content="yes" />`,
    `<meta name="mobile-web-app-capable" content="yes" />`,
    `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />`,
    `<meta name="apple-mobile-web-app-title" content="DSH Remote" />`,
    `<link rel="manifest" href="/__dsh_remote/manifest.webmanifest" />`,
    `<link rel="apple-touch-icon" href="/__dsh_remote/icon.svg" />`,
    `<script>window.__DSH_REMOTE_MIRROR__=${boot};</script>`,
    `<script src="/__dsh_remote/mirror.js" defer></script>`,
  ].join('\n');
}

export function injectMirrorIntoHtml(html: string, config: GatewayConfig): string {
  // Initial clean full-height mobile-friendly PC viewport; mirror-runtime.js refines exact iPhone 14/15/16/Pro/Pro Max scale immediately
  const desktopWidth = Math.max(760, Math.min(2560, Number(config.desktopViewportWidth) || 1366));
  const viewportTag = `<meta name="viewport" content="width=${desktopWidth}, initial-scale=0.5, minimum-scale=0.22, maximum-scale=3.5, user-scalable=yes, viewport-fit=cover" id="dsh-rm-viewport" />`;
  let out = html.replace(/<meta\s+[^>]*name=["']viewport["'][^>]*>/gi, '');
  const injection = `${viewportTag}\n${buildMirrorInjection(config)}`;
  if (/<head[^>]*>/i.test(out)) {
    out = out.replace(/<head[^>]*>/i, (match) => `${match}\n${injection}`);
  } else {
    out = `${injection}\n${out}`;
  }
  return out;
}

export class RemoteMirrorGateway {
  private server: http.Server | https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private tlsCreds: ResolvedTlsCredentials | null = null;
  private lastError: string | null = null;
  private actualPort: number;
  private readonly assetDir: string;
  private readonly iconPath: string;
  private readonly socketsBySession = new Map<string, Set<WebSocket>>();

  constructor(
    private config: GatewayConfig,
    private readonly authStore: AuthStore,
    private readonly upstream: DshUpstreamResolver,
    private readonly logger?: { info?: (...a: unknown[]) => void; warn?: (...a: unknown[]) => void; error?: (...a: unknown[]) => void },
  ) {
    this.actualPort = config.port;
    const here = dirname(fileURLToPath(import.meta.url));
    // Support both compiled dist/ and vitest src/ execution
    this.assetDir = existsSync(resolve(here, 'mirror-runtime.js'))
      ? here
      : resolve(here, '../../dist');
    this.iconPath = existsSync(resolve(here, '../icon.svg'))
      ? resolve(here, '../icon.svg')
      : resolve(here, '../../icon.svg');
  }

  updateConfig(next: GatewayConfig): void {
    this.config = next;
  }

  getProtocol(): 'https' | 'http' {
    return this.tlsCreds ? 'https' : 'http';
  }

  getPort(): number {
    return this.actualPort;
  }

  getStatus(): GatewayStatus {
    const protocol = this.getProtocol();
    const lanIps = detectLanIps();
    const publicUrls: string[] = [];
    if (this.config.publicUrl) {
      publicUrls.push(this.config.publicUrl.replace(/\/+$/, ''));
    }
    for (const domain of this.config.allowedDomains) {
      const clean = domain.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      if (clean) {
        const url = clean.includes(':') ? `${protocol}://${clean}` : `${protocol}://${clean}:${this.actualPort}`;
        if (!publicUrls.includes(url)) publicUrls.push(url);
      }
    }
    for (const ip of [...this.config.allowedIps, ...lanIps]) {
      const clean = ip.trim();
      if (!clean) continue;
      const url = `${protocol}://${clean}:${this.actualPort}`;
      if (!publicUrls.includes(url)) publicUrls.push(url);
    }

    const upstreamOrigin = this.upstream.getOriginSync();
    return {
      running: Boolean(this.server && this.server.listening),
      configured: this.authStore.isConfigured(),
      bindHost: this.config.bindHost,
      port: this.actualPort,
      tlsMode: this.config.tlsMode,
      protocol,
      upstreamReady: Boolean(upstreamOrigin),
      upstreamOrigin: upstreamOrigin ? upstreamOrigin.origin : null,
      publicUrls,
      lanIps,
      totpEnabled: this.authStore.isTotpEnabled(),
      activeSessionCount: this.authStore.listSessions().length,
      desktopViewportWidth: this.config.desktopViewportWidth,
      lastError: this.lastError,
    };
  }

  async start(): Promise<void> {
    if (this.server) await this.stop();
    this.lastError = null;

    try {
      this.tlsCreds = resolveTlsCredentials(this.config);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }

    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
    const handler = (req: IncomingMessage, res: ServerResponse) => {
      void this.handleHttpRequest(req, res).catch((err) => {
        this.logger?.error?.('[dsh-remote-mirror] HTTP handler error:', err);
        if (!res.writableEnded) {
          sendJson(res, 502, { ok: false, error: 'Bad Gateway' });
        }
      });
    };

    this.server = this.tlsCreds
      ? https.createServer(
          {
            cert: this.tlsCreds.cert,
            key: this.tlsCreds.key,
            ca: this.tlsCreds.ca,
          },
          handler,
        )
      : http.createServer(handler);

    // Protect against slowloris / hung header attacks while allowing long-lived SSE streams
    this.server.headersTimeout = 15_000;
    this.server.keepAliveTimeout = 65_000;
    this.server.requestTimeout = 300_000;

    this.server.on('upgrade', (req, socket, head) => {
      void this.handleUpgrade(req, socket, head).catch((err) => {
        this.logger?.warn?.('[dsh-remote-mirror] WS upgrade error:', err);
        try {
          socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          socket.destroy();
        } catch {
          // ignore
        }
      });
    });

    await new Promise<void>((resolveStart, rejectStart) => {
      const srv = this.server!;
      srv.once('error', (err) => {
        this.lastError = err.message;
        rejectStart(err);
      });
      srv.listen(this.config.port, this.config.bindHost, () => {
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.actualPort = addr.port;
        }
        resolveStart();
      });
    });

    this.logger?.info?.(
      `[dsh-remote-mirror] Listening on ${this.getProtocol()}://${this.config.bindHost}:${this.actualPort} (single-port gateway)`,
    );
  }

  async stop(): Promise<void> {
    const wss = this.wss;
    const srv = this.server;
    this.wss = null;
    this.server = null;

    if (wss) {
      for (const client of wss.clients) {
        try {
          client.close(1001, 'Gateway restarting');
        } catch {
          // ignore
        }
      }
      await new Promise<void>((r) => wss.close(() => r()));
    }

    if (srv) {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }

  private isHostAllowed(hostHeader: string | undefined): boolean {
    if (!hostHeader) return false;
    const hostname = stripPort(hostHeader);
    if (!hostname) return false;
    if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1') return true;

    const explicitAllow = [
      ...this.config.allowedHosts,
      ...this.config.allowedDomains,
      ...this.config.allowedIps,
    ]
      .map((item) => stripPort(item.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')))
      .filter(Boolean);

    if (this.config.publicUrl) {
      try {
        explicitAllow.push(new URL(this.config.publicUrl).hostname.toLowerCase());
      } catch {
        // ignore
      }
    }

    // If user configured explicit host allowlist, enforce it strictly (+ LAN IPs for local fallback)
    if (explicitAllow.length > 0) {
      const lanSet = new Set(detectLanIps().map((ip) => ip.toLowerCase()));
      return explicitAllow.includes(hostname) || lanSet.has(hostname);
    }

    // Otherwise allow any reachable Host (LAN IP, domain, public IP)
    return true;
  }

  private isOriginAllowedForUpgrade(req: IncomingMessage): boolean {
    const originHeader = req.headers.origin;
    if (!originHeader) return true; // Native iOS WKWebView / non-browser clients may omit Origin
    const reqHost = req.headers.host;
    if (!reqHost) return false;
    try {
      const originUrl = new URL(originHeader);
      const originHost = stripPort(originUrl.host);
      const targetHost = stripPort(reqHost);
      return originHost === targetHost && this.isHostAllowed(originUrl.host);
    } catch {
      return false;
    }
  }

  private setSessionCookie(res: ServerResponse, req: IncomingMessage, cookieValue: string): void {
    const secure = isSecureRequest(req, this.getProtocol(), this.config.trustProxy);
    const maxAgeSec = Math.max(1, this.config.sessionTtlDays || 30) * 86400;
    const parts = [
      `${SESSION_COOKIE_NAME}=${cookieValue}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAgeSec}`,
    ];
    if (secure) parts.push('Secure');
    res.setHeader('set-cookie', parts.join('; '));
  }

  private clearSessionCookie(res: ServerResponse, req: IncomingMessage): void {
    const secure = isSecureRequest(req, this.getProtocol(), this.config.trustProxy);
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (secure) parts.push('Secure');
    res.setHeader('set-cookie', parts.join('; '));
  }

  disconnectSession(sessionId: string): number {
    const set = this.socketsBySession.get(sessionId);
    if (!set) return 0;
    let count = 0;
    for (const ws of set) {
      count += 1;
      try {
        ws.close(4001, 'Session revoked');
      } catch {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    }
    this.socketsBySession.delete(sessionId);
    return count;
  }

  disconnectAllSessions(): number {
    let count = 0;
    for (const sessionId of [...this.socketsBySession.keys()]) {
      count += this.disconnectSession(sessionId);
    }
    return count;
  }

  private applySecurityHeaders(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-frame-options', 'SAMEORIGIN');
    if (isSecureRequest(req, this.getProtocol(), this.config.trustProxy)) {
      res.setHeader('strict-transport-security', 'max-age=15552000');
    }
  }

  private isSameOriginMutation(req: IncomingMessage): boolean {
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite === 'cross-site') return false;
    const originHeader = req.headers.origin;
    if (originHeader) {
      const reqHost = req.headers.host;
      if (!reqHost) return false;
      try {
        const originUrl = new URL(originHeader);
        return stripPort(originUrl.host) === stripPort(reqHost);
      } catch {
        return false;
      }
    }
    return true;
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.applySecurityHeaders(req, res);

    const hostHeader = req.headers.host;
    if (!this.isHostAllowed(hostHeader)) {
      sendJson(res, 403, { ok: false, error: 'Host not allowed' });
      return;
    }

    if (!this.isSameOriginMutation(req)) {
      sendJson(res, 403, { ok: false, error: 'Cross-site request blocked' });
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${hostHeader || 'localhost'}`);
    const pathname = urlObj.pathname;

    // 1. Public PWA / Icon / Cert assets (always accessible so login page & iOS install work)
    if (pathname === '/__dsh_remote/icon.svg') {
      const svg = existsSync(this.iconPath)
        ? readFileSync(this.iconPath, 'utf8')
        : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1d4ed8"/></svg>';
      res.statusCode = 200;
      res.setHeader('content-type', 'image/svg+xml; charset=utf-8');
      res.setHeader('cache-control', 'public, max-age=3600');
      res.end(svg);
      return;
    }

    if (pathname === '/__dsh_remote/manifest.webmanifest') {
      const manifest = {
        name: 'DSH Remote Mirror',
        short_name: 'DSH Remote',
        description: 'Full PC DeepSeek Harness Remote Control',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#070d1a',
        theme_color: '#0b1220',
        icons: [
          { src: '/__dsh_remote/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
        ],
      };
      res.statusCode = 200;
      res.setHeader('content-type', 'application/manifest+json; charset=utf-8');
      res.setHeader('cache-control', 'no-cache');
      res.end(JSON.stringify(manifest));
      return;
    }

    if (pathname === '/__dsh_remote/sw.js') {
      const sw = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
`;
      res.statusCode = 200;
      res.setHeader('content-type', 'application/javascript; charset=utf-8');
      res.setHeader('cache-control', 'no-cache');
      res.end(sw);
      return;
    }

    if (pathname === '/__auth/ios-cert.mobileconfig') {
      if (!this.tlsCreds?.installableCertPem) {
        sendJson(res, 404, { ok: false, error: 'Local self-signed certificate is not active.' });
        return;
      }
      // Prevent leaking LAN IP / domain SAN topology to unauthenticated public internet scanners
      const cookiesForCert = parseCookies(req.headers.cookie);
      const hasValidSession = Boolean(this.authStore.validateSessionCookie(cookiesForCert[SESSION_COOKIE_NAME]));
      const clientIp = getClientIp(req, this.config.trustProxy);
      if (!hasValidSession && !isPrivateOrLoopbackIp(clientIp)) {
        sendJson(res, 403, { ok: false, error: 'Local certificate profile is only available on LAN or after authentication.' });
        return;
      }
      const profile = buildIosMobileConfig(this.tlsCreds.installableCertPem);
      res.statusCode = 200;
      res.setHeader('content-type', 'application/x-apple-aspen-config');
      res.setHeader('content-disposition', 'attachment; filename="dsh-remote-mirror.mobileconfig"');
      res.end(profile);
      return;
    }

    // 2. Auth endpoints
    if (pathname === '/__auth/login') {
      await this.handleAuthLogin(req, res, urlObj);
      return;
    }

    if (pathname === '/__auth/pair') {
      await this.handleAuthPair(req, res, urlObj);
      return;
    }

    if (pathname === '/__auth/logout') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed; use POST to logout.' });
        return;
      }
      const cookies = parseCookies(req.headers.cookie);
      const sess = this.authStore.validateSessionCookie(cookies[SESSION_COOKIE_NAME]);
      if (sess) {
        this.authStore.revokeSession(sess.id);
        this.disconnectSession(sess.id);
      }
      this.clearSessionCookie(res, req);
      sendJson(res, 200, { ok: true });
      return;
    }

    // 3. Enforce authentication for everything else (including /__dsh_remote/mirror.js and DSH upstream)
    if (!this.authStore.isConfigured()) {
      sendHtml(
        res,
        503,
        renderAuthPage({
          configured: false,
          totpEnabled: false,
          tlsSelfSigned: Boolean(this.tlsCreds?.installableCertPem),
        }),
      );
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const session = this.authStore.validateSessionCookie(cookies[SESSION_COOKIE_NAME]);
    if (!session) {
      const accept = String(req.headers.accept || '');
      if (req.method === 'GET' && accept.includes('text/html')) {
        const nextPath = encodeURIComponent(urlObj.pathname + urlObj.search);
        res.statusCode = 303;
        res.setHeader('location', `/__auth/login?next=${nextPath}`);
        res.end();
      } else {
        sendJson(res, 401, { ok: false, error: 'Authentication required' });
      }
      return;
    }

    // 4. Authenticated gateway helper endpoints
    if (pathname === '/__dsh_remote/health') {
      sendJson(res, 200, {
        ok: true,
        sessionId: session.id,
        upstreamReady: Boolean(this.upstream.getOriginSync()),
        ts: Date.now(),
      });
      return;
    }

    if (pathname === '/__dsh_remote/mirror.js') {
      const jsPath = resolve(this.assetDir, 'mirror-runtime.js');
      const code = existsSync(jsPath)
        ? readFileSync(jsPath, 'utf8')
        : '/* mirror-runtime not built yet */';
      res.statusCode = 200;
      res.setHeader('content-type', 'application/javascript; charset=utf-8');
      res.setHeader('cache-control', 'no-cache');
      res.end(code);
      return;
    }

    // 5. Reverse-proxy everything else to the local DSH Web GUI
    await this.proxyHttpToUpstream(req, res, urlObj);
  }

  private async handleAuthLogin(req: IncomingMessage, res: ServerResponse, urlObj: URL): Promise<void> {
    if (req.method === 'GET') {
      res.setHeader('content-security-policy', AUTH_PAGE_CSP);
      const next = sanitizeRedirectPath(urlObj.searchParams.get('next') || '/');
      sendHtml(
        res,
        200,
        renderAuthPage({
          configured: this.authStore.isConfigured(),
          totpEnabled: this.authStore.isTotpEnabled(),
          tlsSelfSigned: Boolean(this.tlsCreds?.installableCertPem),
          redirectTo: next,
        }),
      );
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }

    const clientIp = getClientIp(req, this.config.trustProxy);
    const limit = this.authStore.checkRateLimit(clientIp);
    if (!limit.allowed) {
      res.setHeader('retry-after', String(limit.retryAfterSec));
      sendJson(res, 429, { ok: false, error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后再试` });
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
      return;
    }

    const password = typeof body.password === 'string' ? body.password : '';
    const totp = typeof body.totp === 'string' ? body.totp : undefined;
    const label = typeof body.label === 'string' ? body.label.trim() : '';
    const redirect = sanitizeRedirectPath(body.redirect);

    const check = this.authStore.verifyCredentials(password, totp);
    if (!check.ok) {
      this.authStore.recordFailure(clientIp);
      const msg =
        check.reason === 'TOTP_REPLAYED'
          ? '该动态验证码已被使用，请等待下一个 30 秒周期的新验证码'
          : check.reason === 'INVALID_TOTP'
            ? '动态验证码 (TOTP) 不正确'
            : check.reason === 'AUTH_NOT_CONFIGURED'
              ? 'PC 端尚未配置认证密码'
              : '密码不正确';
      sendJson(res, 401, { ok: false, error: msg });
      return;
    }

    this.authStore.clearFailures(clientIp);
    const ua = String(req.headers['user-agent'] || 'Unknown');
    const { cookieValue, session } = this.authStore.createSession({
      label: label || (ua.includes('iPhone') ? 'iPhone' : ua.includes('iPad') ? 'iPad' : 'Remote Browser'),
      userAgent: ua,
      ip: clientIp,
      ttlDays: this.config.sessionTtlDays || 30,
    });

    this.setSessionCookie(res, req, cookieValue);
    sendJson(res, 200, { ok: true, sessionId: session.id, redirect });
  }

  private async handleAuthPair(req: IncomingMessage, res: ServerResponse, urlObj: URL): Promise<void> {
    const clientIp = getClientIp(req, this.config.trustProxy);
    const limit = this.authStore.checkRateLimit(clientIp);
    if (!limit.allowed) {
      sendJson(res, 429, { ok: false, error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后再试` });
      return;
    }

    const ua = String(req.headers['user-agent'] || 'Unknown');

    // GET /__auth/pair?t=<token> (QR code one-tap pairing)
    if (req.method === 'GET') {
      const token = urlObj.searchParams.get('t') || '';
      const redeemed = this.authStore.redeemPairingTicket({
        token,
        userAgent: ua,
        ip: clientIp,
        ttlDays: this.config.sessionTtlDays || 30,
      });
      if (!redeemed) {
        this.authStore.recordFailure(clientIp);
        sendHtml(
          res,
          401,
          renderAuthPage({
            configured: this.authStore.isConfigured(),
            totpEnabled: this.authStore.isTotpEnabled(),
            tlsSelfSigned: Boolean(this.tlsCreds?.installableCertPem),
            errorMessage: '配对二维码已失效或已被使用，请在 PC 端重新生成。',
          }),
        );
        return;
      }
      this.authStore.clearFailures(clientIp);
      this.setSessionCookie(res, req, redeemed.cookieValue);
      res.statusCode = 303;
      res.setHeader('location', '/');
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
      return;
    }

    const pin = typeof body.pin === 'string' ? body.pin : undefined;
    const token = typeof body.token === 'string' ? body.token : undefined;
    const label = typeof body.label === 'string' ? body.label.trim() : undefined;
    const redirect = sanitizeRedirectPath(body.redirect);

    const redeemed = this.authStore.redeemPairingTicket({
      pin,
      token,
      label,
      userAgent: ua,
      ip: clientIp,
      ttlDays: this.config.sessionTtlDays || 30,
    });
    if (!redeemed) {
      this.authStore.recordFailure(clientIp);
      sendJson(res, 401, { ok: false, error: '配对码无效或已过期' });
      return;
    }

    this.authStore.clearFailures(clientIp);
    this.setSessionCookie(res, req, redeemed.cookieValue);
    sendJson(res, 200, { ok: true, sessionId: redeemed.session.id, redirect });
  }

  private async proxyHttpToUpstream(req: IncomingMessage, res: ServerResponse, urlObj: URL): Promise<void> {
    if (!isSafeProxyPath(urlObj.pathname, urlObj.searchParams)) {
      sendJson(res, 403, { ok: false, error: 'Path blocked by remote gateway policy' });
      return;
    }

    const target = await this.upstream.resolve();
    if (!target) {
      sendHtml(
        res,
        503,
        '<!doctype html><meta charset="utf-8"><title>DSH 未就绪</title><body style="font-family:sans-serif;background:#0b1220;color:#e2e8f0;padding:32px"><h2>DSH 本地 Web 服务尚未就绪</h2><p>请确认 PC 端 DeepSeek Harness 正在运行，然后刷新重试。</p></body>',
      );
      return;
    }

    const upstreamUrl = new URL(urlObj.pathname + urlObj.search, target.origin);
    const headers: Record<string, string | string[]> = {};
    for (const [key, val] of Object.entries(req.headers)) {
      if (!val) continue;
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower)) continue;
      if (
        lower === 'host' ||
        lower === 'origin' ||
        lower === 'referer' ||
        lower === 'cookie' ||
        lower === 'authorization' ||
        lower === 'forwarded' ||
        lower.startsWith('x-forwarded-')
      ) {
        continue;
      }
      headers[lower] = val;
    }

    headers.host = target.origin.host;
    if (req.headers.origin) {
      headers.origin = target.origin.origin;
    }
    if (req.headers.referer) {
      try {
        const ref = new URL(String(req.headers.referer));
        headers.referer = new URL(ref.pathname + ref.search, target.origin).href;
      } catch {
        // omit invalid referer
      }
    }

    // Attach DSH's minted loopback cookie (never leak remote gateway cookie to DSH)
    if (target.cookie) {
      headers.cookie = target.cookie;
    } else {
      const passthroughCookies = stripSessionCookie(req.headers.cookie);
      if (passthroughCookies) headers.cookie = passthroughCookies;
    }

    // Request uncompressed HTML on document navigation so we can cleanly inject the iOS/PC mirror script
    const accept = String(req.headers.accept || '');
    const mayBeHtmlDoc = req.method === 'GET' && (accept.includes('text/html') || urlObj.pathname === '/' || urlObj.pathname.endsWith('.html'));
    if (mayBeHtmlDoc) {
      headers['accept-encoding'] = 'identity';
    }

    const transport = target.origin.protocol === 'https:' ? https : http;
    await new Promise<void>((resolveProxy, rejectProxy) => {
      const upstreamReq = transport.request(
        {
          protocol: target.origin.protocol,
          hostname: target.origin.hostname,
          port: target.origin.port || (target.origin.protocol === 'https:' ? 443 : 80),
          method: req.method,
          path: upstreamUrl.pathname + upstreamUrl.search,
          headers,
        },
        (upstreamRes) => {
          // If upstream rejected auth, invalidate cached DSH cookie for next call
          if (upstreamRes.statusCode === 401 || upstreamRes.statusCode === 403) {
            this.upstream.invalidate();
          }

          const contentType = String(upstreamRes.headers['content-type'] || '');
          const isHtml = contentType.toLowerCase().includes('text/html');
          const contentEncoding = String(upstreamRes.headers['content-encoding'] || '').toLowerCase();

          const outHeaders: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v === undefined) continue;
            const lower = k.toLowerCase();
            if (HOP_BY_HOP_HEADERS.has(lower)) continue;
            if (lower === 'set-cookie') {
              // Never let upstream loopback Set-Cookie interfere with our single-port gateway session
              continue;
            }
            if (lower === 'location' && typeof v === 'string') {
              // Rewrite absolute loopback redirect back to relative path
              if (v.startsWith(target.origin.origin)) {
                outHeaders[lower] = v.slice(target.origin.origin.length) || '/';
              } else {
                outHeaders[lower] = v;
              }
              continue;
            }
            // Strip upstream CSP on injected HTML so /__dsh_remote/mirror.js is not blocked
            if (isHtml && (lower === 'content-security-policy' || lower === 'content-length')) {
              continue;
            }
            outHeaders[lower] = v;
          }

          const declaredLen = Number(upstreamRes.headers['content-length'] || 0);
          const canBufferHtml =
            isHtml &&
            (!contentEncoding || contentEncoding === 'identity') &&
            (!Number.isFinite(declaredLen) || declaredLen <= MAX_HTML_INJECT_BYTES);

          if (canBufferHtml) {
            const chunks: Buffer[] = [];
            let bufferedBytes = 0;
            let overflowed = false;
            upstreamRes.on('data', (c) => {
              const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
              if (overflowed) {
                res.write(buf);
                return;
              }
              bufferedBytes += buf.length;
              if (bufferedBytes > MAX_HTML_INJECT_BYTES) {
                overflowed = true;
                res.statusCode = upstreamRes.statusCode || 200;
                for (const [k, v] of Object.entries(outHeaders)) {
                  res.setHeader(k, v);
                }
                for (const prev of chunks) res.write(prev);
                chunks.length = 0;
                res.write(buf);
                return;
              }
              chunks.push(buf);
            });
            upstreamRes.on('end', () => {
              if (overflowed) {
                res.end();
                resolveProxy();
                return;
              }
              const rawHtml = Buffer.concat(chunks).toString('utf8');
              const injected = injectMirrorIntoHtml(rawHtml, this.config);
              res.statusCode = upstreamRes.statusCode || 200;
              for (const [k, v] of Object.entries(outHeaders)) {
                res.setHeader(k, v);
              }
              res.setHeader('content-length', Buffer.byteLength(injected));
              res.end(injected);
              resolveProxy();
            });
            upstreamRes.on('error', rejectProxy);
            return;
          }

          res.statusCode = upstreamRes.statusCode || 200;
          for (const [k, v] of Object.entries(outHeaders)) {
            res.setHeader(k, v);
          }
          upstreamRes.pipe(res);
          upstreamRes.on('end', () => resolveProxy());
          upstreamRes.on('error', rejectProxy);
        },
      );

      // Abort upstream request promptly if mobile client disconnects mid-request
      const onClientClose = () => {
        if (!res.writableEnded) {
          upstreamReq.destroy();
          resolveProxy();
        }
      };
      req.once('aborted', onClientClose);
      res.once('close', onClientClose);

      upstreamReq.on('error', (err) => {
        this.logger?.warn?.('[dsh-remote-mirror] Upstream HTTP proxy error:', err.message);
        if (!res.writableEnded) {
          sendJson(res, 502, { ok: false, error: 'Upstream unavailable' });
        }
        resolveProxy();
      });

      req.pipe(upstreamReq);
    });
  }

  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (!this.wss) {
      socket.destroy();
      return;
    }
    if (!this.authStore.isConfigured()) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!this.isHostAllowed(req.headers.host) || !this.isOriginAllowedForUpgrade(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const wsUrlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (!isSafeProxyPath(wsUrlObj.pathname, wsUrlObj.searchParams)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const session = this.authStore.validateSessionCookie(cookies[SESSION_COOKIE_NAME]);
    if (!session) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const existingSockets = this.socketsBySession.get(session.id);
    if (existingSockets && existingSockets.size >= MAX_WS_PER_SESSION) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }

    const target = await this.upstream.resolve();
    if (!target) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
      return;
    }

    const wsProto = target.origin.protocol === 'https:' ? 'wss:' : 'ws:';
    const upstreamWsUrl = `${wsProto}//${target.origin.host}${req.url || '/'}`;

    const upstreamHeaders: Record<string, string> = {
      origin: target.origin.origin,
      host: target.origin.host,
    };
    if (target.cookie) {
      upstreamHeaders.cookie = target.cookie;
    } else {
      const passthroughCookies = stripSessionCookie(req.headers.cookie);
      if (passthroughCookies) upstreamHeaders.cookie = passthroughCookies;
    }

    const rawProtocols = req.headers['sec-websocket-protocol'];
    const protocols = typeof rawProtocols === 'string'
      ? rawProtocols.split(',').map((p) => p.trim()).filter(Boolean)
      : undefined;

    this.wss.handleUpgrade(req, socket, head, (clientWs) => {
      let bucket = this.socketsBySession.get(session.id);
      if (!bucket) {
        bucket = new Set<WebSocket>();
        this.socketsBySession.set(session.id, bucket);
      }
      bucket.add(clientWs);

      const upstreamWs = protocols?.length
        ? new WebSocket(upstreamWsUrl, protocols, { headers: upstreamHeaders, maxPayload: MAX_WS_PAYLOAD_BYTES })
        : new WebSocket(upstreamWsUrl, { headers: upstreamHeaders, maxPayload: MAX_WS_PAYLOAD_BYTES });

      const pendingClientFrames: Array<{ data: RawData; isBinary: boolean }> = [];
      let closed = false;
      let isAlive = true;

      clientWs.on('pong', () => {
        isAlive = true;
      });

      // Heartbeat with dead-socket reaping so half-open mobile sockets never exhaust MAX_WS_PER_SESSION
      const pingTimer = setInterval(() => {
        if (clientWs.readyState !== WebSocket.OPEN) return;
        if (!isAlive) {
          closeBoth(1001, 'Heartbeat timeout');
          return;
        }
        isAlive = false;
        try {
          clientWs.ping();
        } catch {
          closeBoth(1001, 'Ping failed');
        }
      }, 25_000);

      const closeBoth = (code = 1000, reason = '') => {
        if (closed) return;
        closed = true;
        clearInterval(pingTimer);
        const set = this.socketsBySession.get(session.id);
        if (set) {
          set.delete(clientWs);
          if (set.size === 0) this.socketsBySession.delete(session.id);
        }
        const safeCode = code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000;
        if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
          try {
            clientWs.close(safeCode, reason);
          } catch {
            clientWs.terminate();
          }
        }
        if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) {
          try {
            upstreamWs.close(safeCode, reason);
          } catch {
            upstreamWs.terminate();
          }
        }
      };

      upstreamWs.on('open', () => {
        while (pendingClientFrames.length > 0) {
          const frame = pendingClientFrames.shift()!;
          upstreamWs.send(frame.data, { binary: frame.isBinary });
        }
      });

      upstreamWs.on('message', (data, isBinary) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
        }
      });

      clientWs.on('message', (data, isBinary) => {
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(data, { binary: isBinary });
        } else if (upstreamWs.readyState === WebSocket.CONNECTING && pendingClientFrames.length < 200) {
          pendingClientFrames.push({ data, isBinary });
        }
      });

      upstreamWs.on('unexpected-response', (_req, upstreamRes) => {
        if (upstreamRes.statusCode === 401 || upstreamRes.statusCode === 403) {
          this.upstream.invalidate();
        }
        closeBoth(1011, 'Upstream rejected upgrade');
      });
      upstreamWs.on('close', (code, reason) => closeBoth(code, reason.toString()));
      clientWs.on('close', (code, reason) => closeBoth(code, reason.toString()));
      upstreamWs.on('error', () => closeBoth(1011, 'Upstream error'));
      clientWs.on('error', () => closeBoth(1011, 'Client error'));
    });
  }
}
