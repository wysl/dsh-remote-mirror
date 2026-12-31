import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import {
  buildTotpUri,
  generateTotpSecret,
  hashPassword,
  MAX_PASSWORD_LENGTH,
  randomPin,
  randomToken,
  safeEqualStr,
  sha256Hex,
  signValue,
  verifyPassword,
  verifySignedValue,
  verifyTotpWithStep,
} from './crypto.js';
import type { DeviceSession, PairingTicket, PersistedAuthState } from '../types.js';

export const DEFAULT_DATA_DIR = join(homedir(), '.dsh', 'dsh-remote-mirror');
const MAX_FAILED_ATTEMPTS = 6;
const MAX_PIN_ATTEMPTS_PER_TICKET = 5;
const MAX_RATE_LIMIT_ENTRIES = 5000;
const LOCKOUT_WINDOW_MS = 10 * 60 * 1000;
const PAIRING_TTL_MS = 5 * 60 * 1000;
const HANDOFF_TTL_MS = 30 * 1000;
const MAX_HANDOFF_TOKENS = 128;

interface HandoffEntry {
  tokenHash: string;
  sessionId: string;
  cookieValue: string;
  expiresAt: number;
  used: boolean;
}

interface RateEntry {
  failures: number;
  firstFailedAt: number;
  lockedUntil: number;
}

interface InternalPairingTicket extends PairingTicket {
  failedAttempts: number;
}

export interface PersistedAuthStateExtended extends PersistedAuthState {
  lastTotpStep?: number;
}

export class AuthStore {
  private readonly filePath: string;
  private state: PersistedAuthStateExtended;
  private readonly pairingTickets = new Map<string, InternalPairingTicket>();
  private readonly handoffTokens = new Map<string, HandoffEntry>();
  private readonly rateLimits = new Map<string, RateEntry>();

  constructor(dataDir = DEFAULT_DATA_DIR) {
    this.filePath = join(dataDir, 'auth-state.json');
    this.state = this.load();
  }

  private load(): PersistedAuthStateExtended {
    if (existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PersistedAuthStateExtended>;
        if (raw && raw.schemaVersion === 1 && typeof raw.cookieSecret === 'string') {
          return {
            schemaVersion: 1,
            cookieSecret: raw.cookieSecret,
            passwordHash: typeof raw.passwordHash === 'string' ? raw.passwordHash : null,
            totpEnabled: raw.totpEnabled === true,
            totpSecret: typeof raw.totpSecret === 'string' ? raw.totpSecret : null,
            lastTotpStep: typeof raw.lastTotpStep === 'number' ? raw.lastTotpStep : -1,
            sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
            updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
          };
        }
      } catch {
        // Fall through to clean initialization if corrupted
      }
    }
    const fresh: PersistedAuthStateExtended = {
      schemaVersion: 1,
      cookieSecret: randomToken(32),
      passwordHash: null,
      totpEnabled: false,
      totpSecret: null,
      lastTotpStep: -1,
      sessions: [],
      updatedAt: Date.now(),
    };
    this.save(fresh);
    return fresh;
  }

  private save(next: PersistedAuthState = this.state): void {
    next.updatedAt = Date.now();
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600, encoding: 'utf8' });
    renameSync(tmp, this.filePath);
  }

  isConfigured(): boolean {
    return typeof this.state.passwordHash === 'string' && this.state.passwordHash.length > 0;
  }

  isTotpEnabled(): boolean {
    return this.state.totpEnabled && Boolean(this.state.totpSecret);
  }

  setPassword(newPassword: string): { revokedSessions: number } {
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      throw new Error('Password must be at least 8 characters long.');
    }
    if (newPassword.length > MAX_PASSWORD_LENGTH) {
      throw new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters long.`);
    }
    const hadPassword = Boolean(this.state.passwordHash);
    this.state.passwordHash = hashPassword(newPassword);
    let revokedSessions = 0;
    if (hadPassword && this.state.sessions.length > 0) {
      // Rotate cookie secret & revoke old sessions on password change
      revokedSessions = this.state.sessions.length;
      this.state.sessions = [];
      this.state.cookieSecret = randomToken(32);
    }
    this.save();
    return { revokedSessions };
  }

  setupTotp(accountLabel = 'DSH-PC'): { secret: string; uri: string } {
    const secret = generateTotpSecret();
    this.state.totpSecret = secret;
    this.state.totpEnabled = false;
    this.state.lastTotpStep = -1;
    this.save();
    return { secret, uri: buildTotpUri(secret, accountLabel) };
  }

  enableTotp(code: string): boolean {
    if (!this.state.totpSecret) return false;
    const matchedStep = verifyTotpWithStep(this.state.totpSecret, code);
    if (matchedStep === null) return false;
    this.state.totpEnabled = true;
    // Allow first login with the next time step (do not consume enrollment code to avoid locking out immediate login if same 30s)
    this.state.lastTotpStep = matchedStep - 1;
    this.save();
    return true;
  }

  disableTotp(): void {
    this.state.totpEnabled = false;
    this.state.totpSecret = null;
    this.state.lastTotpStep = -1;
    this.save();
  }

  checkRateLimit(clientKey: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const entry = this.rateLimits.get(clientKey);
    if (!entry) return { allowed: true, retryAfterSec: 0 };
    if (entry.lockedUntil > now) {
      return { allowed: false, retryAfterSec: Math.ceil((entry.lockedUntil - now) / 1000) };
    }
    if (now - entry.firstFailedAt > LOCKOUT_WINDOW_MS) {
      this.rateLimits.delete(clientKey);
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(clientKey: string): void {
    const now = Date.now();
    // Cap map size to prevent memory exhaustion under spoofed/distributed attacks
    if (this.rateLimits.size >= MAX_RATE_LIMIT_ENTRIES && !this.rateLimits.has(clientKey)) {
      for (const [k, v] of this.rateLimits.entries()) {
        if (v.lockedUntil <= now && now - v.firstFailedAt > LOCKOUT_WINDOW_MS) {
          this.rateLimits.delete(k);
        }
      }
      if (this.rateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
        const oldestKey = this.rateLimits.keys().next().value;
        if (oldestKey !== undefined) this.rateLimits.delete(oldestKey);
      }
    }
    const existing = this.rateLimits.get(clientKey);
    if (!existing || now - existing.firstFailedAt > LOCKOUT_WINDOW_MS) {
      this.rateLimits.set(clientKey, { failures: 1, firstFailedAt: now, lockedUntil: 0 });
      return;
    }
    existing.failures += 1;
    if (existing.failures >= MAX_FAILED_ATTEMPTS) {
      const backoffSec = Math.min(900, 30 * 2 ** (existing.failures - MAX_FAILED_ATTEMPTS));
      existing.lockedUntil = now + backoffSec * 1000;
    }
  }

  clearFailures(clientKey: string): void {
    this.rateLimits.delete(clientKey);
  }

  verifyCredentials(password: string, totpCode?: string): { ok: boolean; reason?: string } {
    if (!this.state.passwordHash) {
      return { ok: false, reason: 'AUTH_NOT_CONFIGURED' };
    }
    if (!verifyPassword(password, this.state.passwordHash)) {
      return { ok: false, reason: 'INVALID_PASSWORD' };
    }
    if (this.isTotpEnabled()) {
      if (!totpCode || !this.state.totpSecret) {
        return { ok: false, reason: 'INVALID_TOTP' };
      }
      const matchedStep = verifyTotpWithStep(this.state.totpSecret, totpCode);
      if (matchedStep === null) {
        return { ok: false, reason: 'INVALID_TOTP' };
      }
      // RFC 6238 anti-replay: reject reusing a TOTP code from the same or earlier 30s step
      if (typeof this.state.lastTotpStep === 'number' && matchedStep <= this.state.lastTotpStep) {
        return { ok: false, reason: 'TOTP_REPLAYED' };
      }
      this.state.lastTotpStep = matchedStep;
      this.save();
    }
    return { ok: true };
  }

  createPairingTicket(label = 'iPhone'): { id: string; pin: string; token: string; expiresAt: number } {
    this.prunePairingTickets();
    const id = randomToken(8);
    const pin = randomPin(6);
    const token = randomToken(24);
    const now = Date.now();
    const ticket: InternalPairingTicket = {
      id,
      pin,
      tokenHash: sha256Hex(token),
      label: label.slice(0, 60) || 'Mobile Device',
      createdAt: now,
      expiresAt: now + PAIRING_TTL_MS,
      used: false,
      failedAttempts: 0,
    };
    this.pairingTickets.set(id, ticket);
    return { id, pin, token, expiresAt: ticket.expiresAt };
  }

  redeemPairingTicket(params: {
    token?: string;
    pin?: string;
    userAgent: string;
    ip: string;
    label?: string;
    ttlDays: number;
  }): { cookieValue: string; session: DeviceSession } | null {
    this.prunePairingTickets();
    const now = Date.now();
    let matched: InternalPairingTicket | undefined;

    if (params.token) {
      const hash = sha256Hex(params.token);
      for (const ticket of this.pairingTickets.values()) {
        if (!ticket.used && ticket.expiresAt > now && safeEqualStr(ticket.tokenHash, hash)) {
          matched = ticket;
          break;
        }
      }
    } else if (params.pin) {
      const normalizedPin = params.pin.replace(/\s+/g, '');
      for (const ticket of this.pairingTickets.values()) {
        if (!ticket.used && ticket.expiresAt > now && safeEqualStr(ticket.pin, normalizedPin)) {
          matched = ticket;
          break;
        }
      }
      // Global anti-brute-force: burn active PIN tickets after 5 failed guesses regardless of source IP
      if (!matched) {
        for (const [id, ticket] of this.pairingTickets.entries()) {
          ticket.failedAttempts += 1;
          if (ticket.failedAttempts >= MAX_PIN_ATTEMPTS_PER_TICKET) {
            this.pairingTickets.delete(id);
          }
        }
      }
    }

    if (!matched) return null;
    matched.used = true;
    this.pairingTickets.delete(matched.id);

    return this.createSession({
      label: params.label?.trim() || matched.label,
      userAgent: params.userAgent,
      ip: params.ip,
      ttlDays: params.ttlDays,
    });
  }

  createSession(params: {
    label: string;
    userAgent: string;
    ip: string;
    ttlDays: number;
  }): { cookieValue: string; session: DeviceSession } {
    this.pruneExpiredSessions();
    const now = Date.now();
    const rawToken = randomToken(32);
    const session: DeviceSession = {
      id: randomToken(10),
      label: params.label.slice(0, 80) || 'Mobile Device',
      userAgent: params.userAgent.slice(0, 240),
      ip: params.ip.slice(0, 64),
      tokenHash: sha256Hex(rawToken),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + Math.max(1, params.ttlDays) * 24 * 60 * 60 * 1000,
    };
    this.state.sessions.push(session);
    this.save();
    return {
      cookieValue: signValue(`${session.id}:${rawToken}`, this.state.cookieSecret),
      session,
    };
  }

  validateSessionCookie(cookieValue: string | undefined): DeviceSession | null {
    if (!cookieValue) return null;
    const unsigned = verifySignedValue(cookieValue, this.state.cookieSecret);
    if (!unsigned) return null;
    const sep = unsigned.indexOf(':');
    if (sep <= 0) return null;
    const sessionId = unsigned.slice(0, sep);
    const rawToken = unsigned.slice(sep + 1);
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    const session = this.state.sessions.find((item) => item.id === sessionId && item.tokenHash === tokenHash);
    if (!session) return null;
    if (session.expiresAt <= now) {
      this.revokeSession(session.id);
      return null;
    }
    if (now - session.lastSeenAt > 60_000) {
      session.lastSeenAt = now;
      this.save();
    }
    return session;
  }

  listSessions(): Array<Omit<DeviceSession, 'tokenHash'>> {
    this.pruneExpiredSessions();
    return this.state.sessions.map(({ tokenHash: _omit, ...rest }) => rest);
  }

  createHandoffToken(cookieValue: string): { token: string; expiresAt: number } | null {
    const session = this.validateSessionCookie(cookieValue);
    if (!session) return null;
    this.pruneHandoffTokens();
    if (this.handoffTokens.size >= MAX_HANDOFF_TOKENS) {
      const oldest = this.handoffTokens.keys().next().value;
      if (oldest !== undefined) this.handoffTokens.delete(oldest);
    }
    const token = randomToken(32);
    const tokenHash = sha256Hex(token);
    const expiresAt = Date.now() + HANDOFF_TTL_MS;
    this.handoffTokens.set(tokenHash, {
      tokenHash,
      sessionId: session.id,
      cookieValue,
      expiresAt,
      used: false,
    });
    return { token, expiresAt };
  }

  redeemHandoffToken(token: string, ip?: string): { cookieValue: string; session: DeviceSession } | null {
    if (!token) return null;
    this.pruneHandoffTokens();
    const tokenHash = sha256Hex(token);
    const entry = this.handoffTokens.get(tokenHash);
    if (!entry || entry.used || entry.expiresAt <= Date.now()) {
      return null;
    }
    entry.used = true;
    this.handoffTokens.delete(tokenHash);

    const session = this.validateSessionCookie(entry.cookieValue);
    if (!session || session.id !== entry.sessionId) {
      return null;
    }
    if (ip) {
      session.ip = ip;
      session.lastSeenAt = Date.now();
      this.save();
    }
    return { cookieValue: entry.cookieValue, session };
  }

  revokeSession(sessionId: string): boolean {
    const before = this.state.sessions.length;
    this.state.sessions = this.state.sessions.filter((item) => item.id !== sessionId);
    for (const [k, h] of this.handoffTokens.entries()) {
      if (h.sessionId === sessionId) this.handoffTokens.delete(k);
    }
    if (this.state.sessions.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  revokeAllSessions(): number {
    const count = this.state.sessions.length;
    this.state.sessions = [];
    this.handoffTokens.clear();
    this.save();
    return count;
  }

  private pruneHandoffTokens(): void {
    const now = Date.now();
    for (const [k, entry] of this.handoffTokens.entries()) {
      if (entry.used || entry.expiresAt <= now) {
        this.handoffTokens.delete(k);
      }
    }
  }

  private prunePairingTickets(): void {
    const now = Date.now();
    for (const [id, ticket] of this.pairingTickets.entries()) {
      if (ticket.used || ticket.expiresAt <= now) {
        this.pairingTickets.delete(id);
      }
    }
  }

  private pruneExpiredSessions(): void {
    const now = Date.now();
    const active = this.state.sessions.filter((item) => item.expiresAt > now);
    if (active.length !== this.state.sessions.length) {
      this.state.sessions = active;
      this.save();
    }
  }
}
