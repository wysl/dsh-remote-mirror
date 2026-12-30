import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { generateTotpCode } from '../src/security/crypto.js';
import { AuthStore } from '../src/security/state.js';
import { DshUpstreamResolver } from '../src/gateway/dsh-upstream.js';
import { RemoteMirrorGateway } from '../src/gateway/server.js';
import { normalizeConfig } from '../src/index.js';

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
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>DSH PC</title></head><body><div id="pc-root">Full PC Workspace</div></body></html>',
        );
        return;
      }
      if (req.url === '/api/ping') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, hostSeen: req.headers.host }));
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

    // 2. Open redirect //evil.com is sanitized back to /
    const openRedirRes = await httpsRequest(gwPort, '/__auth/login?next=' + encodeURIComponent('//evil.com/phish'));
    expect(openRedirRes.status).toBe(200);
    expect(openRedirRes.body).toContain('data-redirect="/"');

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
});
