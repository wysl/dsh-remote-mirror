export type TlsMode = 'self-signed' | 'custom' | 'http';
export type NotifyProvider = 'bark' | 'feishu' | 'wecom' | 'webhook';

export interface NotifyConfig {
  enabled: boolean;
  provider: NotifyProvider;
  /** Bark server/device URL (e.g. https://api.day.app/<key>) or Feishu / WeCom / Custom Webhook URL */
  url: string;
  /** Optional Feishu signing secret or Custom Webhook Bearer token */
  secret?: string;
  /** Push when a top-level task completes */
  onCompleted: boolean;
  /** Push when a top-level task fails or is interrupted */
  onFailed: boolean;
  /** Push when an agent waits for human approval / confirmation */
  onApproval: boolean;
  /** Minimum turn duration (seconds) before notifying on completion (0 = always) */
  minDurationSec: number;
  /** Optional URL to open when tapping notification (e.g. Bark click url) */
  clickUrl?: string;
}

export interface NotifyRuntimeStatus {
  lastSentAt: number | null;
  lastEvent: string | null;
  lastError: string | null;
}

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
  /** Optional mobile push notifications for long task completion / approval requests */
  notify?: NotifyConfig;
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
