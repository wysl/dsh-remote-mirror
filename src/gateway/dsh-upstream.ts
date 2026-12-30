import type { UpstreamTarget } from '../types.js';

const CORDIS_ORIGINAL = Symbol.for('cordis.original');

interface CordisLike {
  get?: (name: string, strict?: boolean) => unknown;
  emit?: (...args: unknown[]) => void;
  events?: unknown;
  root?: CordisLike;
}

interface LegacyConnectionAuth {
  authenticatedUrl: (href: string) => string;
  authorizeIndex: (
    req: { method: string; url: string; headers: Record<string, string> },
    res: { writeHead: (status: number, headers?: Record<string, string>) => void; end: () => void },
  ) => void;
  requestRejection: (req: { headers: Record<string, string> }) => unknown;
}

interface EntryConnectionAuth {
  admit: (req: {
    headers: Record<string, string>;
    method: string;
    url: string;
    transport: 'http';
  }) => { rejection?: unknown; peer?: { signal?: { aborted?: boolean } } } | undefined;
}

interface WebServerLike {
  getOrigin?: () => string;
}

function originalObject<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    const orig = Reflect.get(value as object, CORDIS_ORIGINAL) as T | undefined;
    return orig ?? value;
  }
  return value;
}

function safeGetService(ctx: CordisLike | undefined, name: string): unknown {
  if (!ctx) return undefined;
  try {
    if (typeof ctx.get === 'function') {
      const svc = ctx.get(name, false);
      if (svc) return svc;
    }
    const direct = (ctx as Record<string, unknown>)[name];
    if (direct) return direct;
  } catch {
    // ignore
  }
  if (ctx.root && ctx.root !== ctx) {
    try {
      if (typeof ctx.root.get === 'function') {
        const svc = ctx.root.get(name, false);
        if (svc) return svc;
      }
      return (ctx.root as Record<string, unknown>)[name];
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function extractMintedCookie(headers: Headers): string | undefined {
  const anyHeaders = headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof anyHeaders.getSetCookie === 'function'
      ? anyHeaders.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie') as string]
        : [];
  const pairs: string[] = [];
  for (const headerValue of setCookies) {
    const [pair = '', ...attrs] = headerValue.split(';');
    if (attrs.some((attr) => /^\s*max-age\s*=\s*(?:0|-)/i.test(attr))) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const key = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    if (!key || !val) continue;
    pairs.push(`${key}=${val}`);
  }
  return pairs.length > 0 ? pairs.join('; ') : undefined;
}

function findValidEntryUrl(entries: unknown[], origin: URL): string | undefined {
  for (const candidate of entries) {
    let rawUrl: unknown;
    if (typeof candidate === 'string') {
      rawUrl = candidate;
    } else if (typeof candidate === 'object' && candidate !== null) {
      rawUrl = (candidate as { url?: unknown }).url;
    }
    if (typeof rawUrl !== 'string') continue;
    try {
      const parsed = new URL(rawUrl);
      const tokens = parsed.searchParams.getAll('token');
      if (parsed.origin === origin.origin && parsed.pathname === '/' && tokens.length === 1 && Boolean(tokens[0])) {
        return parsed.href;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return undefined;
}

export class DshUpstreamResolver {
  private cached: { originHref: string; cookie: string | null; mintedAt: number } | null = null;
  private inflight: { originHref: string; generation: number; promise: Promise<string | null> } | null = null;
  private generation = 0;
  private ctx?: CordisLike;

  constructor(
    ctx?: CordisLike,
    private readonly explicitUpstreamUrl?: string,
  ) {
    this.ctx = ctx;
  }

  bindContext(ctx: CordisLike): void {
    this.ctx = ctx;
    this.invalidate();
  }

  invalidate(): void {
    this.generation += 1;
    this.cached = null;
    this.inflight = null;
  }

  getOriginSync(): URL | null {
    if (this.explicitUpstreamUrl) {
      try {
        return new URL(this.explicitUpstreamUrl);
      } catch {
        return null;
      }
    }
    const listener = safeGetService(this.ctx, 'webServer') as WebServerLike | undefined;
    if (typeof listener?.getOrigin !== 'function') return null;
    try {
      const origin = new URL(listener.getOrigin());
      if (origin.protocol === 'http:' || origin.protocol === 'https:') {
        return origin;
      }
      return null;
    } catch {
      return null;
    }
  }

  async resolve(signal?: AbortSignal): Promise<UpstreamTarget | null> {
    const origin = this.getOriginSync();
    if (!origin) return null;

    if (this.explicitUpstreamUrl) {
      return {
        origin,
        cookie: null,
        isCurrent: () => this.getOriginSync()?.href === origin.href,
      };
    }

    // Only reuse cached entry if we actually have a minted cookie (otherwise re-try minting!)
    if (
      this.cached &&
      this.cached.originHref === origin.href &&
      this.cached.cookie &&
      Date.now() - this.cached.mintedAt < 30 * 60_000
    ) {
      return {
        origin,
        cookie: this.cached.cookie,
        isCurrent: () => this.getOriginSync()?.href === origin.href,
      };
    }

    // Deduplicate concurrent cookie-minting requests (e.g. plugin SSE + /state firing simultaneously)
    const gen = this.generation;
    let mintPromise: Promise<string | null>;
    if (this.inflight && this.inflight.originHref === origin.href && this.inflight.generation === gen) {
      mintPromise = this.inflight.promise;
    } else {
      const p = this.mintDshCookie(origin)
        .catch(() => null)
        .then((minted) => {
          if (this.generation === gen && minted) {
            this.cached = { originHref: origin.href, cookie: minted, mintedAt: Date.now() };
          }
          return minted;
        })
        .finally(() => {
          if (this.inflight?.promise === p) {
            this.inflight = null;
          }
        });
      this.inflight = { originHref: origin.href, generation: gen, promise: p };
      mintPromise = p;
    }

    const cookie = await mintPromise;
    return {
      origin,
      cookie,
      isCurrent: () => this.getOriginSync()?.href === origin.href,
    };
  }

  private async mintDshCookie(origin: URL, signal?: AbortSignal): Promise<string | null> {
    const listener = safeGetService(this.ctx, 'webServer');
    const auth = safeGetService(this.ctx, 'connection') as (Partial<LegacyConnectionAuth> & Partial<EntryConnectionAuth>) | undefined;
    if (!auth) return null;

    // 1. Legacy DSH connection service
    if (
      typeof auth.authenticatedUrl === 'function' &&
      typeof auth.authorizeIndex === 'function' &&
      typeof auth.requestRejection === 'function'
    ) {
      try {
        const bootstrap = new URL(auth.authenticatedUrl(origin.href));
        let cookie: string | undefined;
        auth.authorizeIndex(
          { method: 'GET', url: '/' + bootstrap.search, headers: { host: origin.host } },
          {
            writeHead(status, headers) {
              if (status === 303 && headers?.['set-cookie']) {
                cookie = headers['set-cookie'].split(';')[0];
              }
            },
            end() {},
          },
        );
        if (cookie && auth.requestRejection({ headers: { host: origin.host, cookie } }) === undefined) {
          return cookie;
        }
      } catch {
        // Fall through to modern entry-url path
      }
    }

    // 2. Modern DSH webserver/entry-url + admit()
    const rawAuth = originalObject(auth) as Partial<EntryConnectionAuth>;
    if (typeof rawAuth?.admit === 'function' && listener) {
      const entries: unknown[] = [];
      const emitFor = (targetCtx: CordisLike | undefined, targetListener: unknown) => {
        try {
          targetCtx?.emit?.(targetListener, 'webserver/entry-url', origin.href, entries);
        } catch {
          // ignore
        }
      };

      emitFor(this.ctx, listener);
      if (entries.length === 0 && this.ctx?.root && this.ctx.root.events !== this.ctx.events) {
        emitFor(this.ctx.root, listener);
      }
      const rawListener = originalObject(listener);
      if (entries.length === 0 && rawListener !== listener) {
        emitFor(this.ctx, rawListener);
        if (entries.length === 0 && this.ctx?.root) {
          emitFor(this.ctx.root, rawListener);
        }
      }

      const entryUrl = findValidEntryUrl(entries, origin);
      if (entryUrl) {
        try {
          const response = await fetch(entryUrl, { method: 'GET', redirect: 'manual', signal });
          const cookie = extractMintedCookie(response.headers);
          await response.body?.cancel();
          if (response.status === 303 && cookie) {
            const admission = rawAuth.admit({
              headers: { host: origin.host, cookie },
              method: 'GET',
              url: origin.href,
              transport: 'http',
            });
            if (admission && admission.rejection === undefined && admission.peer && !admission.peer.signal?.aborted) {
              return cookie;
            }
          }
        } catch {
          // ignore
        }
      }
    }

    return null;
  }
}
