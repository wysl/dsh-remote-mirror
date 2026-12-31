import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import QRCode from 'qrcode';
import type { GatewayConfig, TlsMode } from './types.js';
import { AuthStore, DEFAULT_DATA_DIR } from './security/state.js';
import { DshUpstreamResolver } from './gateway/dsh-upstream.js';
import { RemoteMirrorGateway } from './gateway/server.js';
import { normalizeNotifyConfig, TaskNotificationWatcher } from './notify/webhook.js';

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
  on?: (event: string, listener: (...args: any[]) => void | Promise<void>) => (() => void) | void;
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
    trustProxy: raw.trustProxy === true,
    allowHttpOnLan: raw.allowHttpOnLan === true,
    desktopViewportWidth:
      Number.isFinite(desktopViewportWidth) && desktopViewportWidth >= 960 && desktopViewportWidth <= 2560
        ? Math.floor(desktopViewportWidth)
        : 1366,
    requireTotp: raw.requireTotp === true,
    sessionTtlDays: Number.isFinite(sessionTtlDays) && sessionTtlDays >= 1 && sessionTtlDays <= 365 ? Math.floor(sessionTtlDays) : 30,
    dataDir: typeof raw.dataDir === 'string' && raw.dataDir.trim() ? raw.dataDir.trim() : DEFAULT_DATA_DIR,
    upstreamUrl: typeof raw.upstreamUrl === 'string' && raw.upstreamUrl.trim() ? raw.upstreamUrl.trim() : undefined,
    notify: normalizeNotifyConfig(raw.notify),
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

async function readBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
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

function loadPersistedConfig(dataDir: string): Record<string, unknown> {
  const cfgPath = join(dataDir, 'gateway-config.json');
  if (!existsSync(cfgPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(cfgPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function savePersistedConfig(dataDir: string, cfg: GatewayConfig): void {
  const cfgPath = join(dataDir, 'gateway-config.json');
  mkdirSync(dirname(cfgPath), { recursive: true });
  const tmp = `${cfgPath}.tmp`;
  writeFileSync(
    tmp,
    JSON.stringify(
      {
        enabled: cfg.enabled,
        bindHost: cfg.bindHost,
        port: cfg.port,
        tlsMode: cfg.tlsMode,
        tlsCertPath: cfg.tlsCertPath,
        tlsKeyPath: cfg.tlsKeyPath,
        tlsCaPath: cfg.tlsCaPath,
        publicUrl: cfg.publicUrl,
        allowedHosts: cfg.allowedHosts,
        allowedDomains: cfg.allowedDomains,
        allowedIps: cfg.allowedIps,
        trustProxy: cfg.trustProxy,
        desktopViewportWidth: cfg.desktopViewportWidth,
        sessionTtlDays: cfg.sessionTtlDays,
        notify: cfg.notify,
      },
      null,
      2,
    ),
    { mode: 0o600, encoding: 'utf8' },
  );
  renameSync(tmp, cfgPath);
}

export function apply(ctx: CordisContextLike, rawConfig: Record<string, unknown> = {}): void {
  const baseConfig = normalizeConfig(rawConfig);
  const dataDir = baseConfig.dataDir || DEFAULT_DATA_DIR;
  let config = normalizeConfig({ ...rawConfig, ...loadPersistedConfig(dataDir) });
  const logger = ctx.logger;
  const authStore = new AuthStore(config.dataDir);
  const upstream = new DshUpstreamResolver(ctx, config.upstreamUrl);
  const gateway = new RemoteMirrorGateway(config, authStore, upstream, logger);
  const notifier = new TaskNotificationWatcher(config.notify || normalizeNotifyConfig(undefined), { logger });

  const attachTaskListeners = () => {
    if (typeof ctx.on !== 'function') return undefined;
    const offSession = ctx.on('session/event', (session, event) => {
      notifier.handleSessionEvent(session, event);
    });
    const offStatus = ctx.on('agent/status', (payload) => {
      notifier.handleAgentStatus(payload);
    });
    return () => {
      try {
        if (typeof offSession === 'function') offSession();
      } catch {
        // ignore
      }
      try {
        if (typeof offStatus === 'function') offStatus();
      } catch {
        // ignore
      }
    };
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(attachTaskListeners, 'dsh-remote-mirror: task notification listeners');
  } else {
    attachTaskListeners();
  }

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
              const notifyCfg = config.notify || normalizeNotifyConfig(undefined);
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
                notify: {
                  enabled: notifyCfg.enabled,
                  provider: notifyCfg.provider,
                  url: notifyCfg.url,
                  hasSecret: Boolean(notifyCfg.secret),
                  onCompleted: notifyCfg.onCompleted,
                  onFailed: notifyCfg.onFailed,
                  onApproval: notifyCfg.onApproval,
                  minDurationSec: notifyCfg.minDurationSec,
                  clickUrl: notifyCfg.clickUrl || '',
                },
                notifyStatus: notifier.getRuntimeStatus(),
                sessions: authStore.listSessions(),
              });
              return;
            }

            if (req.method === 'POST' && subPath === '/auth/password') {
              const body = await readBody(req);
              const password = typeof body.password === 'string' ? body.password : '';
              const { revokedSessions } = authStore.setPassword(password);
              if (revokedSessions > 0) {
                gateway.disconnectAllSessions();
              }
              sendJson(res, 200, { ok: true, configured: authStore.isConfigured(), revokedSessions });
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
              const explicitBase =
                typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim().replace(/\/+$/, '') : '';
              const candidates = [explicitBase, ...status.publicUrls]
                .map((u) => u.trim().replace(/\/+$/, ''))
                .filter((u) => /^https?:\/\//i.test(u));
              const deduped: string[] = [];
              const seen = new Set<string>();
              for (const u of candidates) {
                const k = u.toLowerCase();
                if (!seen.has(k)) {
                  seen.add(k);
                  deduped.push(u);
                }
                if (deduped.length >= 3) break;
              }
              const baseUrl = deduped[0] || `${status.protocol}://127.0.0.1:${status.port}`;
              const extraUrls = deduped.slice(1, 3);
              const pcHost = hostname().trim().slice(0, 48);
              const params = new URLSearchParams({ t: ticket.token });
              if (extraUrls.length > 0) {
                params.set('alts', extraUrls.join(','));
              }
              if (pcHost) {
                params.set('host', pcHost);
              }
              const pairUrl = `${baseUrl}/__auth/pair?${params.toString()}`;
              const qrDataUrl = await QRCode.toDataURL(pairUrl, { width: 280, margin: 1 });
              sendJson(res, 200, {
                ok: true,
                pin: ticket.pin,
                pairUrl,
                bundledUrls: [baseUrl, ...extraUrls],
                pcName: pcHost,
                qrDataUrl,
                expiresAt: ticket.expiresAt,
              });
              return;
            }

            if (req.method === 'POST' && subPath === '/notify/config') {
              const body = await readBody(req);
              const nextNotify = normalizeNotifyConfig(body, config.notify?.secret);
              config = { ...config, notify: nextNotify };
              savePersistedConfig(config.dataDir || DEFAULT_DATA_DIR, config);
              notifier.updateConfig(nextNotify);
              sendJson(res, 200, {
                ok: true,
                notify: {
                  enabled: nextNotify.enabled,
                  provider: nextNotify.provider,
                  url: nextNotify.url,
                  hasSecret: Boolean(nextNotify.secret),
                  onCompleted: nextNotify.onCompleted,
                  onFailed: nextNotify.onFailed,
                  onApproval: nextNotify.onApproval,
                  minDurationSec: nextNotify.minDurationSec,
                  clickUrl: nextNotify.clickUrl || '',
                },
                notifyStatus: notifier.getRuntimeStatus(),
              });
              return;
            }

            if (req.method === 'POST' && subPath === '/notify/test') {
              const body = await readBody(req);
              if (body && typeof body.url === 'string' && body.url.trim()) {
                const tempCfg = normalizeNotifyConfig(body, config.notify?.secret);
                const tempWatcher = new TaskNotificationWatcher(tempCfg, { logger });
                await tempWatcher.sendTest();
                sendJson(res, 200, { ok: true, notifyStatus: tempWatcher.getRuntimeStatus() });
              } else {
                await notifier.sendTest();
                sendJson(res, 200, { ok: true, notifyStatus: notifier.getRuntimeStatus() });
              }
              return;
            }

            if (req.method === 'POST' && subPath === '/sessions/revoke') {
              const body = await readBody(req);
              const id = typeof body.id === 'string' ? body.id : '';
              const removed = authStore.revokeSession(id);
              gateway.disconnectSession(id);
              sendJson(res, 200, { ok: true, removed, sessions: authStore.listSessions() });
              return;
            }

            if (req.method === 'POST' && subPath === '/sessions/revoke-all') {
              const count = authStore.revokeAllSessions();
              gateway.disconnectAllSessions();
              sendJson(res, 200, { ok: true, count, sessions: [] });
              return;
            }

            if (req.method === 'POST' && subPath === '/config') {
              const body = await readBody(req);
              const nextConfig = normalizeConfig({ ...config, ...body });
              if (nextConfig.tlsMode === 'custom') {
                if (!nextConfig.tlsCertPath || !existsSync(nextConfig.tlsCertPath)) {
                  sendJson(res, 400, { ok: false, error: '自定义证书文件不存在，请检查 tlsCertPath。' });
                  return;
                }
                if (!nextConfig.tlsKeyPath || !existsSync(nextConfig.tlsKeyPath)) {
                  sendJson(res, 400, { ok: false, error: '自定义私钥文件不存在，请检查 tlsKeyPath。' });
                  return;
                }
              }
              config = nextConfig;
              savePersistedConfig(config.dataDir || DEFAULT_DATA_DIR, config);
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
      notifier.dispose();
      await gateway.stop();
    });
  }
}

export { AuthStore, DshUpstreamResolver, RemoteMirrorGateway, TaskNotificationWatcher };
export type { GatewayConfig };
