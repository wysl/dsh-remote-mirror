import type { IncomingMessage, ServerResponse } from 'node:http';
import QRCode from 'qrcode';
import type { GatewayConfig, TlsMode } from './types.js';
import { AuthStore, DEFAULT_DATA_DIR } from './security/state.js';
import { DshUpstreamResolver } from './gateway/dsh-upstream.js';
import { RemoteMirrorGateway } from './gateway/server.js';

export const name = '@wysl/dsh-remote-mirror';

const API_PREFIX = '/plugins/dsh-remote-mirror/api';

interface CordisContextLike {
  logger?: { info?: (...a: unknown[]) => void; warn?: (...a: unknown[]) => void; error?: (...a: unknown[]) => void };
  webServer?: {
    getOrigin?: () => string;
    register?: (route: {
      kind: 'prefix' | 'exact';
      path: string;
      auth?: 'required' | 'optional' | 'none';
      handler: (req: IncomingMessage, res: ServerResponse, peer?: { principal?: { kind?: string } }) => void | Promise<void>;
    }) => () => void;
  };
  inject?: (deps: string[], callback: (subCtx: CordisContextLike) => void) => void;
  on?: (event: string, listener: () => void | Promise<void>) => void;
  effect?: (fn: () => (() => void) | void, label?: string) => void;
  get?: (name: string, strict?: boolean) => unknown;
  emit?: (...args: unknown[]) => void;
  events?: unknown;
  root?: CordisContextLike;
}

function normalizeStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof val === 'string') {
    return val.split(/[\s,，\n]+/).map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

export function normalizeConfig(raw: Record<string, unknown> = {}): GatewayConfig {
  const tlsModeRaw = String(raw.tlsMode || 'self-signed');
  const tlsMode: TlsMode =
    tlsModeRaw === 'custom' || tlsModeRaw === 'http' || tlsModeRaw === 'self-signed'
      ? tlsModeRaw
      : 'self-signed';

  const port = Number(raw.port);
  const desktopViewportWidth = Number(raw.desktopViewportWidth);
  const sessionTtlDays = Number(raw.sessionTtlDays);

  return {
    enabled: raw.enabled !== false,
    bindHost: typeof raw.bindHost === 'string' && raw.bindHost.trim() ? raw.bindHost.trim() : '0.0.0.0',
    port: Number.isFinite(port) && port >= 0 && port <= 65535 ? Math.floor(port) : 8787,
    tlsMode,
    tlsCertPath: typeof raw.tlsCertPath === 'string' && raw.tlsCertPath.trim() ? raw.tlsCertPath.trim() : undefined,
    tlsKeyPath: typeof raw.tlsKeyPath === 'string' && raw.tlsKeyPath.trim() ? raw.tlsKeyPath.trim() : undefined,
    tlsCaPath: typeof raw.tlsCaPath === 'string' && raw.tlsCaPath.trim() ? raw.tlsCaPath.trim() : undefined,
    publicUrl: typeof raw.publicUrl === 'string' && raw.publicUrl.trim() ? raw.publicUrl.trim() : undefined,
    allowedHosts: normalizeStringArray(raw.allowedHosts),
    allowedDomains: normalizeStringArray(raw.allowedDomains),
    allowedIps: normalizeStringArray(raw.allowedIps),
    trustProxy: raw.trustProxy !== false,
    allowHttpOnLan: raw.allowHttpOnLan === true,
    desktopViewportWidth:
      Number.isFinite(desktopViewportWidth) && desktopViewportWidth >= 960 && desktopViewportWidth <= 2560
        ? Math.floor(desktopViewportWidth)
        : 1366,
    requireTotp: raw.requireTotp === true,
    sessionTtlDays: Number.isFinite(sessionTtlDays) && sessionTtlDays >= 1 && sessionTtlDays <= 365 ? Math.floor(sessionTtlDays) : 30,
    dataDir: typeof raw.dataDir === 'string' && raw.dataDir.trim() ? raw.dataDir.trim() : DEFAULT_DATA_DIR,
    upstreamUrl: typeof raw.upstreamUrl === 'string' && raw.upstreamUrl.trim() ? raw.upstreamUrl.trim() : undefined,
  };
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

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

export function apply(ctx: CordisContextLike, rawConfig: Record<string, unknown> = {}): void {
  let config = normalizeConfig(rawConfig);
  const logger = ctx.logger;
  const authStore = new AuthStore(config.dataDir);
  const upstream = new DshUpstreamResolver(ctx, config.upstreamUrl);
  const gateway = new RemoteMirrorGateway(config, authStore, upstream, logger);

  const startGateway = async () => {
    if (!config.enabled) return;
    try {
      await gateway.start();
    } catch (err) {
      logger?.error?.('[dsh-remote-mirror] Failed to start single-port gateway:', err);
    }
  };

  void startGateway();

  // Register DSH desktop management API once webServer service is ready (never block plugin startup)
  const registerControlApi = (webCtx: CordisContextLike) => {
    const webServer = webCtx.webServer;
    if (!webServer || typeof webServer.register !== 'function') return;

    // Bind the resolved webCtx so upstream auto-discovery sees webServer.getOrigin() immediately
    upstream.bindContext(webCtx);

    const registerRoute = () =>
      webServer.register!({
        kind: 'prefix',
        path: API_PREFIX,
        handler: async (req, res, peer) => {
          if (peer && peer.principal?.kind !== 'owner') {
            sendJson(res, 403, { ok: false, error: '需要已登录的 DSH 所有者会话' });
            return;
          }
          const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
          const subPath = reqUrl.pathname.startsWith(API_PREFIX)
            ? reqUrl.pathname.slice(API_PREFIX.length) || '/'
            : reqUrl.pathname;

          try {
            if (req.method === 'GET' && subPath === '/status') {
              sendJson(res, 200, {
                ok: true,
                status: gateway.getStatus(),
                config: {
                  enabled: config.enabled,
                  bindHost: config.bindHost,
                  port: config.port,
                  tlsMode: config.tlsMode,
                  tlsCertPath: config.tlsCertPath || '',
                  tlsKeyPath: config.tlsKeyPath || '',
                  tlsCaPath: config.tlsCaPath || '',
                  publicUrl: config.publicUrl || '',
                  allowedDomains: config.allowedDomains,
                  allowedIps: config.allowedIps,
                  trustProxy: config.trustProxy,
                  desktopViewportWidth: config.desktopViewportWidth,
                  sessionTtlDays: config.sessionTtlDays,
                },
                sessions: authStore.listSessions(),
              });
              return;
            }

            if (req.method === 'POST' && subPath === '/auth/password') {
              const body = await readBody(req);
              const password = typeof body.password === 'string' ? body.password : '';
              authStore.setPassword(password);
              sendJson(res, 200, { ok: true, configured: authStore.isConfigured() });
              return;
            }

            if (req.method === 'POST' && subPath === '/auth/totp/setup') {
              const body = await readBody(req);
              const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim() : 'DSH-PC';
              const setup = authStore.setupTotp(label);
              const qrDataUrl = await QRCode.toDataURL(setup.uri, { width: 240, margin: 1 });
              sendJson(res, 200, { ok: true, secret: setup.secret, uri: setup.uri, qrDataUrl });
              return;
            }

            if (req.method === 'POST' && subPath === '/auth/totp/enable') {
              const body = await readBody(req);
              const code = typeof body.code === 'string' ? body.code : '';
              const enabled = authStore.enableTotp(code);
              if (!enabled) {
                sendJson(res, 400, { ok: false, error: '动态验证码校验失败，请确认手机时间与密钥一致。' });
                return;
              }
              sendJson(res, 200, { ok: true, totpEnabled: true });
              return;
            }

            if (req.method === 'POST' && subPath === '/auth/totp/disable') {
              authStore.disableTotp();
              sendJson(res, 200, { ok: true, totpEnabled: false });
              return;
            }

            if (req.method === 'POST' && subPath === '/auth/pair') {
              if (!authStore.isConfigured()) {
                sendJson(res, 400, { ok: false, error: '请先设置管理员密码完成初始化认证，再生成配对二维码。' });
                return;
              }
              const body = await readBody(req);
              const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim() : 'iPhone';
              const ticket = authStore.createPairingTicket(label);
              const status = gateway.getStatus();
              const baseUrl =
                (typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim().replace(/\/+$/, '') : '') ||
                status.publicUrls[0] ||
                `${status.protocol}://127.0.0.1:${status.port}`;
              const pairUrl = `${baseUrl}/__auth/pair?t=${encodeURIComponent(ticket.token)}`;
              const qrDataUrl = await QRCode.toDataURL(pairUrl, { width: 260, margin: 1 });
              sendJson(res, 200, {
                ok: true,
                pin: ticket.pin,
                pairUrl,
                qrDataUrl,
                expiresAt: ticket.expiresAt,
              });
              return;
            }

            if (req.method === 'POST' && subPath === '/sessions/revoke') {
              const body = await readBody(req);
              const id = typeof body.id === 'string' ? body.id : '';
              const removed = authStore.revokeSession(id);
              sendJson(res, 200, { ok: true, removed, sessions: authStore.listSessions() });
              return;
            }

            if (req.method === 'POST' && subPath === '/sessions/revoke-all') {
              const count = authStore.revokeAllSessions();
              sendJson(res, 200, { ok: true, count, sessions: [] });
              return;
            }

            if (req.method === 'POST' && subPath === '/config') {
              const body = await readBody(req);
              config = normalizeConfig({ ...config, ...body });
              gateway.updateConfig(config);
              await gateway.stop();
              if (config.enabled) {
                await gateway.start();
              }
              sendJson(res, 200, { ok: true, status: gateway.getStatus() });
              return;
            }

            sendJson(res, 404, { ok: false, error: 'Not found' });
          } catch (err) {
            sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
          }
        },
      });

    if (typeof webCtx.effect === 'function') {
      webCtx.effect(registerRoute, 'dsh-remote-mirror: control API');
    } else {
      const dispose = registerRoute();
      if (typeof webCtx.on === 'function') webCtx.on('dispose', dispose);
    }
  };

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], registerControlApi);
    ctx.inject(['connection'], () => upstream.invalidate());
  } else if (ctx.webServer) {
    registerControlApi(ctx);
  }

  if (typeof ctx.on === 'function') {
    ctx.on('dispose', async () => {
      await gateway.stop();
    });
  }
}

export { AuthStore, DshUpstreamResolver, RemoteMirrorGateway };
export type { GatewayConfig };
