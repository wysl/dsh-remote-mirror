import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { WebSocketServer, WebSocket } from 'ws';
import { generateTotpCode } from '../src/security/crypto.js';
import { AuthStore } from '../src/security/state.js';
import { DshUpstreamResolver } from '../src/gateway/dsh-upstream.js';
import { RemoteMirrorGateway } from '../src/gateway/server.js';
import { normalizeConfig } from '../src/index.js';
import { buildProviderRequest, normalizeNotifyConfig, TaskNotificationWatcher } from '../src/notify/webhook.js';

function httpsRequest(
  port: number,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: options.method || 'GET',
        headers: options.headers,
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('DSH Remote Mirror single-port HTTPS + WS gateway', () => {
  let tempDir: string;
  let mockUpstreamServer: http.Server;
  let mockUpstreamWss: WebSocketServer;
  let upstreamPort: number;
  let authStore: AuthStore;
  let gateway: RemoteMirrorGateway;
  let gwPort: number;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'dsh-rm-test-'));

    // Start a mock DSH local loopback server (HTTP + WebSocket)
    mockUpstreamServer = http.createServer((req, res) => {
      if (req.url === '/') {
        if (req.headers['if-none-match']) {
          res.writeHead(304);
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', etag: '"dsh-v1"' });
        res.end(
          '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>DSH PC</title></head><body><div id="pc-root">Full PC Workspace</div></body></html>',
        );
        return;
      }
      if (req.url === '/ds-harness-remote/plugin.route.resolve') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result: null }));
        return;
      }
      if (req.url === '/ds-harness-remote/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result: { mode: 'local' } }));
        return;
      }
      if (req.url?.startsWith('/dsh-design-studio/api/bundle')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Preview</title></head><body>Preview Canvas</body></html>');
        return;
      }
      if (req.url === '/api/ping') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, hostSeen: req.headers.host, secFetchSiteSeen: req.headers['sec-fetch-site'] || null }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    mockUpstreamWss = new WebSocketServer({ server: mockUpstreamServer, path: '/ws' });
    mockUpstreamWss.on('connection', (ws) => {
      ws.on('message', (msg) => {
        ws.send(`echo:${msg.toString()}`);
      });
    });

    await new Promise<void>((r) => mockUpstreamServer.listen(0, '127.0.0.1', () => r()));
    const addr = mockUpstreamServer.address();
    upstreamPort = typeof addr === 'object' && addr ? addr.port : 0;

    authStore = new AuthStore(tempDir);
    const config = normalizeConfig({
      enabled: true,
      bindHost: '127.0.0.1',
      port: 0,
      tlsMode: 'self-signed',
      allowedDomains: ['dsh.test.local'],
      allowedIps: ['127.0.0.1'],
      desktopViewportWidth: 1366,
      dataDir: tempDir,
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
    });
    const upstream = new DshUpstreamResolver(undefined, config.upstreamUrl);
    gateway = new RemoteMirrorGateway(config, authStore, upstream);
    await gateway.start();
    gwPort = gateway.getPort();
  });

  afterAll(async () => {
    await gateway.stop();
    await new Promise<void>((r) => mockUpstreamWss.close(() => r()));
    await new Promise<void>((r) => mockUpstreamServer.close(() => r()));
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('locks remote access until PC admin password is configured', async () => {
    const res = await httpsRequest(gwPort, '/', { headers: { accept: 'text/html' } });
    expect(res.status).toBe(503);
    expect(res.body).toContain('尚未完成 PC 端认证配置');
  });

  it('serves iOS .mobileconfig profile for self-signed HTTPS', async () => {
    const res = await httpsRequest(gwPort, '/__auth/ios-cert.mobileconfig');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/x-apple-aspen-config');
    expect(res.body).toContain('com.apple.security.pkcs1');
  });

  it('authenticates via password + TOTP and proxies full PC HTML with iOS 26/27 mirror injection', async () => {
    authStore.setPassword('SuperSecret#2026');
    const totp = authStore.setupTotp('DSH-Test');
    const validCode = generateTotpCode(totp.secret);
    expect(authStore.enableTotp(validCode)).toBe(true);

    // Reject missing TOTP
    const badLogin = await httpsRequest(gwPort, '/__auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'SuperSecret#2026' }),
    });
    expect(badLogin.status).toBe(401);

    // Valid password + TOTP
    const goodLogin = await httpsRequest(gwPort, '/__auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'SuperSecret#2026', totp: validCode, label: 'iPhone 17' }),
    });
    expect(goodLogin.status).toBe(200);
    const setCookie = Array.isArray(goodLogin.headers['set-cookie'])
      ? goodLogin.headers['set-cookie'][0]
      : goodLogin.headers['set-cookie'];
    expect(setCookie).toContain('__dsh_rm_sess=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');

    const cookiePair = setCookie!.split(';')[0];

    // Fetch proxied PC HTML
    const page = await httpsRequest(gwPort, '/', {
      headers: { accept: 'text/html', cookie: cookiePair },
    });
    expect(page.status).toBe(200);
    expect(page.body).toContain('Full PC Workspace');
    expect(page.body).toContain('width=1366');
    expect(page.body).toContain('/__dsh_remote/mirror.js');
    expect(page.body).toContain('apple-mobile-web-app-capable');

    // Fetch proxied API (verifies Host header rewritten to loopback upstream)
    const api = await httpsRequest(gwPort, '/api/ping', {
      headers: { cookie: cookiePair },
    });
    expect(api.status).toBe(200);
    const parsed = JSON.parse(api.body) as { ok: boolean; hostSeen: string };
    expect(parsed.ok).toBe(true);
    expect(parsed.hostSeen).toBe(`127.0.0.1:${upstreamPort}`);

    // Proxy WebSocket over the exact same single port
    const echo = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${gwPort}/ws`, {
        rejectUnauthorized: false,
        headers: {
          cookie: cookiePair,
          origin: `https://127.0.0.1:${gwPort}`,
        },
      });
      ws.on('open', () => ws.send('hello-dsh'));
      ws.on('message', (data) => {
        ws.close();
        resolve(data.toString());
      });
      ws.on('error', reject);
    });
    expect(echo).toBe('echo:hello-dsh');

    // Reject cross-origin CSWSH WebSocket upgrade
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`wss://127.0.0.1:${gwPort}/ws`, {
          rejectUnauthorized: false,
          headers: {
            cookie: cookiePair,
            origin: 'https://evil.example.com',
          },
        });
        ws.on('open', () => resolve());
        ws.on('error', (err) => reject(err));
      }),
    ).rejects.toThrow();
  });

  it('supports single-use 6-digit pairing PIN and session revocation', async () => {
    const ticket = authStore.createPairingTicket('iPad Pro');
    const pairRes = await httpsRequest(gwPort, '/__auth/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: ticket.pin, label: 'iPad Pro' }),
    });
    expect(pairRes.status).toBe(200);
    const { sessionId } = JSON.parse(pairRes.body) as { sessionId: string };
    const rawCookie = Array.isArray(pairRes.headers['set-cookie'])
      ? pairRes.headers['set-cookie'][0]
      : pairRes.headers['set-cookie'] || '';
    const cookiePair = rawCookie.split(';')[0];

    // Second use of same PIN must fail
    const replayRes = await httpsRequest(gwPort, '/__auth/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: ticket.pin }),
    });
    expect(replayRes.status).toBe(401);

    // Revoke session -> immediate 401
    expect(authStore.revokeSession(sessionId)).toBe(true);
    const afterRevoke = await httpsRequest(gwPort, '/api/ping', {
      headers: { cookie: cookiePair },
    });
    expect(afterRevoke.status).toBe(401);
  });

  it('mints DSH loopback session cookie from Cordis entry-url object format', async () => {
    const authServer = http.createServer((req, res) => {
      if (req.url === '/?token=test-bootstrap-token') {
        res.writeHead(303, {
          location: '/',
          'set-cookie': 'dsh_sid=minted-ok-123; Path=/; HttpOnly',
        });
        res.end();
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    await new Promise<void>((r) => authServer.listen(0, '127.0.0.1', () => r()));
    const addr = authServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const originHref = `http://127.0.0.1:${port}/`;

    try {
      const listener = { getOrigin: () => originHref };
      const rawAuth = {
        admit: (req: { headers: Record<string, string> }) =>
          req.headers.cookie === 'dsh_sid=minted-ok-123'
            ? { peer: { signal: { aborted: false } } }
            : { rejection: 'unauthorized' },
      };
      const proxiedAuth = { [Symbol.for('cordis.original')]: rawAuth };
      const mockCtx = {
        get: (name: string) => (name === 'webServer' ? listener : name === 'connection' ? proxiedAuth : undefined),
        emit: (...args: unknown[]) => {
          const [, event, origin, entries] = args;
          if (event === 'webserver/entry-url' && typeof origin === 'string' && Array.isArray(entries)) {
            entries.push({ url: `${origin}?token=test-bootstrap-token` });
          }
        },
      };

      const resolver = new DshUpstreamResolver(mockCtx);
      const target = await resolver.resolve();
      expect(target).not.toBeNull();
      expect(target!.cookie).toBe('dsh_sid=minted-ok-123');
    } finally {
      await new Promise<void>((r) => authServer.close(() => r()));
    }
  });

  it('enforces security hardening: blocks remote management API, CSRF, GET logout, PIN brute-force, and kills WS on revoke', async () => {
    // Pair fresh session
    const ticket = authStore.createPairingTicket('SecurityTest');
    const pairRes = await httpsRequest(gwPort, '/__auth/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: ticket.pin }),
    });
    expect(pairRes.status).toBe(200);
    expect(pairRes.headers['x-content-type-options']).toBe('nosniff');
    expect(pairRes.headers['referrer-policy']).toBe('no-referrer');
    expect(pairRes.headers['strict-transport-security']).toContain('max-age=');

    const { sessionId } = JSON.parse(pairRes.body) as { sessionId: string };
    const rawCookie = Array.isArray(pairRes.headers['set-cookie'])
      ? pairRes.headers['set-cookie'][0]
      : pairRes.headers['set-cookie'] || '';
    const cookiePair = rawCookie.split(';')[0];

    // 1. Remote session MUST NOT reach plugin management API through proxy
    const mgmtAttempt = await httpsRequest(gwPort, '/plugins/dsh-remote-mirror/api/config', {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json' },
      body: JSON.stringify({ port: 9999 }),
    });
    expect(mgmtAttempt.status).toBe(403);

    // 2. GET /__auth/logout blocked (CSRF defense)
    const getLogout = await httpsRequest(gwPort, '/__auth/logout', {
      method: 'GET',
      headers: { cookie: cookiePair },
    });
    expect(getLogout.status).toBe(405);

    // 3. Cross-site POST blocked (CSRF defense)
    const crossSite = await httpsRequest(gwPort, '/api/ping', {
      method: 'POST',
      headers: {
        cookie: cookiePair,
        origin: 'https://evil.example.com',
        'sec-fetch-site': 'cross-site',
      },
    });
    expect(crossSite.status).toBe(403);

    // 4. Active WebSocket is terminated immediately when session is disconnected
    const closeCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${gwPort}/ws`, {
        rejectUnauthorized: false,
        headers: {
          cookie: cookiePair,
          origin: `https://127.0.0.1:${gwPort}`,
        },
      });
      ws.on('open', () => {
        authStore.revokeSession(sessionId);
        gateway.disconnectSession(sessionId);
      });
      ws.on('close', (code) => resolve(code));
      ws.on('error', reject);
    });
    expect(closeCode).toBe(4001);

    // 5. PIN ticket burns globally after 5 failed attempts even with spoofed X-Forwarded-For
    const freshTicket = authStore.createPairingTicket('BruteTest');
    for (let i = 0; i < 5; i++) {
      await httpsRequest(gwPort, '/__auth/pair', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': `203.0.113.${i + 10}`,
        },
        body: JSON.stringify({ pin: '000000' }),
      });
    }
    // Even with the real PIN now, ticket must already be burned (or IP rate-limited)
    const afterBurn = await httpsRequest(gwPort, '/__auth/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.99' },
      body: JSON.stringify({ pin: freshTicket.pin }),
    });
    expect([401, 429]).toContain(afterBurn.status);
  });

  it('prevents reflected XSS, open redirect, double-slash proxy bypass, TOTP replay, and oversized passwords', async () => {
    // 1. Login page escapes </script> breakout and sends CSP header
    const xssRes = await httpsRequest(
      gwPort,
      '/__auth/login?next=' + encodeURIComponent('/</script><script>alert(1)</script>'),
    );
    expect(xssRes.status).toBe(200);
    expect(xssRes.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(xssRes.body).not.toContain('</script><script>alert(1)</script>');

    // 2. Open redirect //evil.com is sanitized back to /, and inline login <script> parses cleanly (no SyntaxError)
    const openRedirRes = await httpsRequest(gwPort, '/__auth/login?next=' + encodeURIComponent('//evil.com/phish'));
    expect(openRedirRes.status).toBe(200);
    expect(openRedirRes.body).toContain('data-redirect="/"');
    const scriptMatch = openRedirRes.body.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    expect(() => new vm.Script(scriptMatch![1])).not.toThrow();

    // 3. TOTP replay rejection + password max length
    const tmpAuthDir = mkdtempSync(join(tmpdir(), 'dsh-rm-sec2-'));
    try {
      const store = new AuthStore(tmpAuthDir);
      expect(() => store.setPassword('a'.repeat(300))).toThrow();
      store.setPassword('StrongPass#2026');
      const { secret } = store.setupTotp('SecTest');
      const code = generateTotpCode(secret);
      expect(store.enableTotp(code)).toBe(true);

      // First use succeeds
      const first = store.verifyCredentials('StrongPass#2026', code);
      expect(first.ok).toBe(true);

      // Immediate replay of exact same TOTP code must fail
      const replay = store.verifyCredentials('StrongPass#2026', code);
      expect(replay.ok).toBe(false);
      expect(replay.reason).toBe('TOTP_REPLAYED');

      // Password rotation revokes all existing sessions
      const sess = store.createSession({ label: 'OldPhone', userAgent: 'iOS', ip: '127.0.0.1', ttlDays: 7 });
      expect(store.validateSessionCookie(sess.cookieValue)).not.toBeNull();
      const rotated = store.setPassword('NewStrongPass#2026');
      expect(rotated.revokedSessions).toBe(1);
      expect(store.validateSessionCookie(sess.cookieValue)).toBeNull();
    } finally {
      rmSync(tmpAuthDir, { recursive: true, force: true });
    }

    // 4. Internal double-slash bypass attempt on blocked management prefix must return 403
    const fresh = authStore.createPairingTicket('SlashTest');
    authStore.clearFailures('127.0.0.1');
    const paired = await httpsRequest(gwPort, '/__auth/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: fresh.pin }),
    });
    expect(paired.status).toBe(200);
    const cookieHeader = (Array.isArray(paired.headers['set-cookie'])
      ? paired.headers['set-cookie'][0]
      : paired.headers['set-cookie'] || ''
    ).split(';')[0];

    const doubleSlashAttempt = await httpsRequest(gwPort, '/plugins//dsh-remote-mirror/api/config', {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ port: 9999 }),
    });
    expect(doubleSlashAttempt.status).toBe(403);
  });

  it('strips Sec-Fetch-* on loopback proxy, retries GET once after upstream 401, and deduplicates concurrent mints', async () => {
    // 1. Sec-Fetch-Site is stripped before forwarding to loopback DSH so plugin GET routes never hit false 403
    const fresh = authStore.createPairingTicket('PluginTest');
    authStore.clearFailures('127.0.0.1');
    const paired = await httpsRequest(gwPort, '/__auth/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: fresh.pin }),
    });
    expect(paired.status).toBe(200);
    const cookieHeader = (Array.isArray(paired.headers['set-cookie'])
      ? paired.headers['set-cookie'][0]
      : paired.headers['set-cookie'] || ''
    ).split(';')[0];

    const pingRes = await httpsRequest(gwPort, '/api/ping', {
      headers: {
        cookie: cookieHeader,
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate',
      },
    });
    expect(pingRes.status).toBe(200);
    const pingBody = JSON.parse(pingRes.body) as { ok: boolean; secFetchSiteSeen: string | null };
    expect(pingBody.ok).toBe(true);
    expect(pingBody.secFetchSiteSeen).toBeNull();

    // Cross-site non-navigation subresource GET must be blocked at the gateway (403)
    const crossSiteSubresource = await httpsRequest(gwPort, '/api/ping', {
      headers: {
        cookie: cookieHeader,
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'cors',
      },
    });
    expect(crossSiteSubresource.status).toBe(403);

    // 2. Transparent retry on upstream 401 + concurrent cookie mint deduplication
    let mintCalls = 0;
    let stateHits = 0;
    const retryUpstream = http.createServer((req, res) => {
      if (req.url === '/?token=tok123') {
        mintCalls += 1;
        res.writeHead(303, {
          location: './',
          'set-cookie': `dsh-auth-test=cookie-${mintCalls}; Path=/; HttpOnly`,
        });
        res.end();
        return;
      }
      if (req.url === '/dsh-todo/api/state') {
        stateHits += 1;
        // Reject the 1st cookie with 401 (simulating stale/disposed peer), accept the re-minted 2nd cookie
        if (req.headers.cookie === 'dsh-auth-test=cookie-1') {
          res.writeHead(401, { 'content-type': 'text/plain' });
          res.end('unauthorized');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, cookieSeen: req.headers.cookie }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => retryUpstream.listen(0, '127.0.0.1', () => r()));
    const rAddr = retryUpstream.address();
    const rPort = typeof rAddr === 'object' && rAddr ? rAddr.port : 0;
    const rOrigin = `http://127.0.0.1:${rPort}`;

    const mockCtx = {
      webServer: { getOrigin: () => rOrigin },
      connection: {
        admit: ({ headers }: { headers: Record<string, string> }) =>
          headers.cookie?.startsWith('dsh-auth-test=') ? { peer: { signal: { aborted: false } } } : { rejection: 401 },
      },
      emit(...args: unknown[]) {
        const event = args[1];
        const entries = args[3];
        if (event === 'webserver/entry-url' && Array.isArray(entries)) {
          entries.push({ url: `${rOrigin}/?token=tok123` });
        }
      },
    };
    const resolver = new DshUpstreamResolver(mockCtx);

    // Concurrent resolves should share a single mint call
    const [r1, r2, r3] = await Promise.all([resolver.resolve(), resolver.resolve(), resolver.resolve()]);
    expect(mintCalls).toBe(1);
    expect(r1?.cookie).toBe('dsh-auth-test=cookie-1');
    expect(r2?.cookie).toBe('dsh-auth-test=cookie-1');
    expect(r3?.cookie).toBe('dsh-auth-test=cookie-1');

    // Now test gateway transparent retry when cookie-1 returns 401
    const retryDir = mkdtempSync(join(tmpdir(), 'dsh-rm-retry-'));
    const retryStore = new AuthStore(retryDir);
    retryStore.setPassword('RetryPass#2026');
    const retrySess = retryStore.createSession({ label: 'Phone', userAgent: 'iOS', ip: '127.0.0.1', ttlDays: 7 });
    const retryGw = new RemoteMirrorGateway(
      normalizeConfig({
        enabled: true,
        bindHost: '127.0.0.1',
        port: 0,
        tlsMode: 'self-signed',
        dataDir: retryDir,
      }),
      retryStore,
      resolver,
    );
    await retryGw.start();
    try {
      const stateRes = await httpsRequest(retryGw.getPort(), '/dsh-todo/api/state', {
        headers: { cookie: `__dsh_rm_sess=${retrySess.cookieValue}` },
      });
      expect(stateRes.status).toBe(200);
      expect(stateHits).toBe(2);
      expect(mintCalls).toBe(2);
      const body = JSON.parse(stateRes.body) as { ok: boolean; cookieSeen: string };
      expect(body.ok).toBe(true);
      expect(body.cookieSeen).toBe('dsh-auth-test=cookie-2');
    } finally {
      await retryGw.stop();
      await new Promise<void>((r) => retryUpstream.close(() => r()));
      rmSync(retryDir, { recursive: true, force: true });
    }

    // 3. SPA HTML always bypasses 304 stale cache & includes __DSH_RM_REALM_BRIDGE__,
    // while plugin HTML bundles (/dsh-design-studio/api/bundle) remain untouched
    const spaRes = await httpsRequest(gwPort, '/', {
      headers: {
        cookie: cookieHeader,
        accept: 'text/html',
        'if-none-match': '"dsh-v1"',
      },
    });
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers['cache-control']).toBe('no-cache');
    expect(spaRes.body).toContain('__DSH_RM_REALM_BRIDGE__');

    const bundleHtmlRes = await httpsRequest(gwPort, '/dsh-design-studio/api/bundle?raw=doc', {
      headers: {
        cookie: cookieHeader,
        accept: 'text/html',
      },
    });
    expect(bundleHtmlRes.status).toBe(200);
    expect(bundleHtmlRes.body).toContain('Preview Canvas');
    expect(bundleHtmlRes.body).not.toContain('__DSH_RM_REALM_BRIDGE__');
    expect(bundleHtmlRes.body).not.toContain('/__dsh_remote/mirror.js');

    // 3b. Read-only ds-harness-remote route probes are allowed so co-installed ds-harness-remote
    // does not break third-party plugins, while mutating ds-harness-remote endpoints stay 403
    const probeRes = await httpsRequest(gwPort, '/ds-harness-remote/plugin.route.resolve', {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'GET /dsh-todo/api/state' }),
    });
    expect(probeRes.status).toBe(200);

    const statusProbeRes = await httpsRequest(gwPort, '/ds-harness-remote/status', {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(statusProbeRes.status).toBe(200);

    const blockedRemoteControl = await httpsRequest(gwPort, '/ds-harness-remote/pair', {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(blockedRemoteControl.status).toBe(403);

    // 4. Execute injected inline realm bridge in VM and verify plugin <iframe data-realm="..."> fetch bridging
    const scriptMatch = spaRes.body.match(/<script>(window\.__DSH_REMOTE_MIRROR__=[\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();

    const fetchCalls: Array<{ url: string; init: Record<string, unknown> }> = [];
    class TopHeaders {
      map = new Map<string, string>();
      append(k: string, v: string) {
        this.map.set(k.toLowerCase(), v);
      }
    }
    class TopAbortSignal {
      aborted = false;
      reason: unknown = undefined;
    }
    class TopAbortController {
      signal = new TopAbortSignal();
      abort(r?: unknown) {
        this.signal.aborted = true;
        this.signal.reason = r;
      }
    }
    function ElementProto() {}
    ElementProto.prototype.append = function (..._nodes: unknown[]) {};
    function NodeProto() {}
    NodeProto.prototype.appendChild = function (n: unknown) {
      return n;
    };
    NodeProto.prototype.insertBefore = function (n: unknown) {
      return n;
    };

    const sandboxEnv: Record<string, unknown> = {
      URL,
      URLSearchParams,
      WeakSet,
      Headers: TopHeaders,
      AbortSignal: TopAbortSignal,
      AbortController: TopAbortController,
      Element: ElementProto,
      Node: NodeProto,
      location: { href: 'https://198.51.100.10:8787/', origin: 'https://198.51.100.10:8787' },
      document: { baseURI: 'https://198.51.100.10:8787/', documentElement: null },
      fetch: async (url: string, init: Record<string, unknown>) => {
        fetchCalls.push({ url, init });
        return { status: 200, ok: true };
      },
    };
    sandboxEnv.window = sandboxEnv;
    vm.runInNewContext(scriptMatch![1], sandboxEnv);

    // Simulate @deepseek-ai/dsh-client-script-realm-iframe appending a plugin realm iframe
    const childWin: Record<string, unknown> = {
      fetch: async () => ({ status: 401 }),
    };
    const initialChildKeys = Object.keys(childWin).sort();
    let docOpened = false;
    const childHead = {
      childNodes: [] as unknown[],
      firstChild: null,
      querySelector: () => null,
      insertBefore: (el: unknown) => {
        childHead.childNodes.push(el);
      },
    };
    const childDoc = {
      URL: 'about:blank',
      head: childHead,
      body: { childNodes: [] },
      open: () => {
        docOpened = true;
      },
      write: () => {},
      close: () => {
        childDoc.URL = 'https://198.51.100.10:8787/';
      },
      createElement: () => ({ href: '' }),
    };
    const fakeRealmIframe = {
      nodeType: 1,
      tagName: 'IFRAME',
      contentWindow: childWin,
      contentDocument: childDoc,
      hasAttribute: (attr: string) => attr === 'data-realm',
      getAttribute: (attr: string) => (attr === 'data-realm' ? '@wysl/dsh-sticky-wall' : null),
    };

    const bodyEl = Object.create((sandboxEnv.Element as { prototype: object }).prototype) as {
      append: (n: unknown) => void;
    };
    bodyEl.append(fakeRealmIframe);

    expect(docOpened).toBe(true);
    // Must NOT add extra global keys that could collide with IFrameScriptRealm.expose()
    expect(Object.keys(childWin).sort()).toEqual(initialChildKeys);

    // Simulate foreign-realm AbortSignal + same-origin fetch('/dsh-todo/api/state', { credentials: 'same-origin' })
    let abortListener: (() => void) | null = null;
    const foreignSignal = {
      aborted: false,
      reason: 'cancelled',
      addEventListener: (_ev: string, fn: () => void) => {
        abortListener = fn;
      },
    };
    await (childWin.fetch as (u: string, i: unknown) => Promise<unknown>)('/dsh-todo/api/state', {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: foreignSignal,
    });

    expect(fetchCalls.length).toBe(1);
    expect(fetchCalls[0].url).toBe('https://198.51.100.10:8787/dsh-todo/api/state');
    expect(fetchCalls[0].init.credentials).toBe('include');
    expect(fetchCalls[0].init.signal).toBeInstanceOf(TopAbortSignal);
    abortListener!();
    expect((fetchCalls[0].init.signal as TopAbortSignal).aborted).toBe(true);

    // 7. QR pairing GET /__auth/pair?t=...&label=... records the iOS device name on the created session
    const qrTicket = authStore.createPairingTicket('iPhone');
    const qrRes = await httpsRequest(
      gwPort,
      `/__auth/pair?t=${encodeURIComponent(qrTicket.token)}&label=${encodeURIComponent('iPhone 16 Pro Max (iOS 26)')}`,
    );
    expect(qrRes.status).toBe(303);
    const sessionsAfterQr = authStore.listSessions();
    expect(sessionsAfterQr.some((s) => s.label === 'iPhone 16 Pro Max (iOS 26)')).toBe(true);

    // 8. Cross-endpoint session handoff: authenticated POST /__auth/handoff mints single-use 30s token
    const qrCookie = (Array.isArray(qrRes.headers['set-cookie'])
      ? qrRes.headers['set-cookie'][0]
      : qrRes.headers['set-cookie'] || ''
    ).split(';')[0];
    const unauthHandoff = await httpsRequest(gwPort, '/__auth/handoff', { method: 'POST' });
    expect(unauthHandoff.status).toBe(401);

    const mintedRes = await httpsRequest(gwPort, '/__auth/handoff', {
      method: 'POST',
      headers: { cookie: qrCookie },
    });
    expect(mintedRes.status).toBe(200);
    const mintedData = JSON.parse(mintedRes.body) as { ok: boolean; token: string };
    expect(mintedData.ok).toBe(true);
    expect(typeof mintedData.token).toBe('string');

    // First redemption succeeds with 303 to safe next path and sets the session cookie
    const redeem1 = await httpsRequest(
      gwPort,
      `/__auth/handoff?t=${encodeURIComponent(mintedData.token)}&next=${encodeURIComponent('/chat')}`,
    );
    expect(redeem1.status).toBe(303);
    expect(redeem1.headers.location).toBe('/chat');
    expect(String(redeem1.headers['set-cookie'] || '')).toContain('__dsh_rm_sess=');

    // Replay of the same handoff token must fail (redirect back to login)
    const redeemReplay = await httpsRequest(
      gwPort,
      `/__auth/handoff?t=${encodeURIComponent(mintedData.token)}&next=%2F`,
    );
    expect(redeemReplay.status).toBe(303);
    expect(String(redeemReplay.headers.location || '')).toContain('/__auth/login');
  });

  it('dispatches Bark, Feishu (signed), WeCom, and custom webhook notifications for tasks and approvals', async () => {
    const samplePayload = {
      kind: 'completed' as const,
      status: 'completed',
      title: '任务已完成 · 重构网关',
      body: '所有测试已通过',
      host: 'Test-PC',
      sessionId: 'sess-1',
      sessionTitle: '重构网关',
      durationSec: 42,
      timestamp: '2026-12-31T00:00:00.000Z',
    };

    // 1. Bark payload formatting
    const barkReq = buildProviderRequest(
      normalizeNotifyConfig({ enabled: true, provider: 'bark', url: 'https://api.day.app/testkey' }),
      samplePayload,
    );
    const barkJson = JSON.parse(barkReq.body) as Record<string, unknown>;
    expect(barkJson.title).toBe(samplePayload.title);
    expect(barkJson.group).toBe('DSH Remote');

    // 2. Feishu signed webhook formatting
    const feishuReq = buildProviderRequest(
      normalizeNotifyConfig({
        enabled: true,
        provider: 'feishu',
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
        secret: 'my-secret',
      }),
      samplePayload,
    );
    const feishuJson = JSON.parse(feishuReq.body) as Record<string, unknown>;
    expect(feishuJson.msg_type).toBe('post');
    expect(typeof feishuJson.sign).toBe('string');
    expect(typeof feishuJson.timestamp).toBe('string');

    // 3. WeCom markdown formatting
    const wecomReq = buildProviderRequest(
      normalizeNotifyConfig({
        enabled: true,
        provider: 'wecom',
        url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xyz',
      }),
      samplePayload,
    );
    const wecomJson = JSON.parse(wecomReq.body) as { msgtype: string; markdown: { content: string } };
    expect(wecomJson.msgtype).toBe('markdown');
    expect(wecomJson.markdown.content).toContain('Test-PC');

    // 4. Watcher dispatches approval immediately (deduped) and skips subagents
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) as Record<string, unknown> });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const watcher = new TaskNotificationWatcher(
      normalizeNotifyConfig({
        enabled: true,
        provider: 'webhook',
        url: 'https://hooks.example.test/notify',
        secret: 'tok-123',
        minDurationSec: 0,
      }),
      { hostLabel: 'Lab-PC', fetchImpl: mockFetch },
    );

    try {
      // Subagent must be ignored
      watcher.handleSessionEvent(
        { id: 'sub-1', header: { origin: 'subagent', title: 'Sub' } },
        { type: 'turn/end', data: { reason: { kind: 'completed' } } },
      );

      // Waiting approval fires immediately and deduplicates within 15s
      watcher.handleAgentStatus({
        agent: { id: 'a1', session: { id: 'main-1', header: { title: '部署生产' } } },
        status: 'waiting_approval',
      });
      watcher.handleAgentStatus({
        agent: { id: 'a1', session: { id: 'main-1', header: { title: '部署生产' } } },
        status: 'waiting_approval',
      });

      await new Promise((r) => setTimeout(r, 50));
      expect(sent.length).toBe(1);
      expect(sent[0].body.kind).toBe('approval');
      expect(sent[0].body.sessionTitle).toBe('部署生产');
      expect(watcher.getRuntimeStatus().lastEvent).toBe('approval:waiting_approval');
    } finally {
      watcher.dispose();
    }
  });
});
