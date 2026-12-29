export type TlsMode = 'self-signed' | 'custom' | 'http';

export interface GatewayConfig {
  enabled: boolean;
  bindHost: string;
  port: number;
  tlsMode: TlsMode;
  tlsCertPath?: string;
  tlsKeyPath?: string;
  tlsCaPath?: string;
  /** Public base URL (e.g. https://dsh.example.com:8787) used for QR codes & redirects */
  publicUrl?: string;
  /** Allowed Host headers (domains and/or IPs, with or without port). Empty = allow configured domains/IPs + LAN. */
  allowedHosts: string[];
  allowedDomains: string[];
  allowedIps: string[];
  /** Trust X-Forwarded-For / X-Forwarded-Proto when behind Nginx/Caddy */
  trustProxy: boolean;
  /** Allow plain HTTP on LAN without reverse proxy (not recommended for iOS PWA) */
  allowHttpOnLan: boolean;
  /** Default PC desktop layout logical viewport width on mobile */
  desktopViewportWidth: number;
  /** Require TOTP second factor on password login */
  requireTotp: boolean;
  /** Session lifetime in days */
  sessionTtlDays: number;
  /** Data directory for persistent auth state & generated certificates */
  dataDir?: string;
  /** Optional explicit upstream URL (for standalone mode or tests) */
  upstreamUrl?: string;
}

export interface DeviceSession {
  id: string;
  label: string;
  userAgent: string;
  ip: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface PairingTicket {
  id: string;
  pin: string;
  tokenHash: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  used: boolean;
}

export interface PersistedAuthState {
  schemaVersion: 1;
  cookieSecret: string;
  passwordHash: string | null;
  totpEnabled: boolean;
  totpSecret: string | null;
  sessions: DeviceSession[];
  updatedAt: number;
}

export interface GatewayStatus {
  running: boolean;
  configured: boolean;
  bindHost: string;
  port: number;
  tlsMode: TlsMode;
  protocol: 'https' | 'http';
  upstreamReady: boolean;
  upstreamOrigin: string | null;
  publicUrls: string[];
  lanIps: string[];
  totpEnabled: boolean;
  activeSessionCount: number;
  desktopViewportWidth: number;
  lastError: string | null;
}

export interface UpstreamTarget {
  origin: URL;
  cookie: string | null;
  isCurrent: () => boolean;
}
