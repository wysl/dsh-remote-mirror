import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import selfsigned from 'selfsigned';
import type { GatewayConfig } from '../types.js';
import { DEFAULT_DATA_DIR } from './state.js';

export interface ResolvedTlsCredentials {
  cert: Buffer;
  key: Buffer;
  ca?: Buffer;
  /** DER-encoded cert (or CA) for iOS profile installation */
  installableCertPem?: string;
  sanDns: string[];
  sanIps: string[];
}

export function detectLanIps(): string[] {
  const nets = networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.internal) continue;
      if (info.family === 'IPv4' && !ips.includes(info.address)) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

function normalizeHost(raw: string): string {
  return raw.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').toLowerCase();
}

function isIpAddress(value: string): boolean {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(value) || value.includes(':');
}

export function resolveTlsCredentials(config: GatewayConfig): ResolvedTlsCredentials | null {
  if (config.tlsMode === 'http') {
    return null;
  }

  if (config.tlsMode === 'custom') {
    if (!config.tlsCertPath || !config.tlsKeyPath) {
      throw new Error('tlsMode="custom" requires both tlsCertPath and tlsKeyPath.');
    }
    const cert = readFileSync(config.tlsCertPath);
    const key = readFileSync(config.tlsKeyPath);
    const ca = config.tlsCaPath ? readFileSync(config.tlsCaPath) : undefined;
    return {
      cert,
      key,
      ca,
      sanDns: config.allowedDomains.map(normalizeHost).filter(Boolean),
      sanIps: config.allowedIps.map(normalizeHost).filter(isIpAddress),
    };
  }

  // tlsMode === 'self-signed': generate/reuse a SAN certificate covering domains + LAN/custom IPs + localhost
  const dataDir = config.dataDir || DEFAULT_DATA_DIR;
  const tlsDir = join(dataDir, 'tls');
  mkdirSync(tlsDir, { recursive: true });

  const sanDnsSet = new Set<string>(['localhost']);
  const sanIpSet = new Set<string>(['127.0.0.1', ...detectLanIps()]);

  if (config.publicUrl) {
    try {
      const host = new URL(config.publicUrl).hostname.toLowerCase();
      if (isIpAddress(host)) sanIpSet.add(host);
      else if (host) sanDnsSet.add(host);
    } catch {
      // ignore invalid publicUrl
    }
  }
  for (const d of config.allowedDomains) {
    const h = normalizeHost(d);
    if (h) sanDnsSet.add(h);
  }
  for (const ip of config.allowedIps) {
    const h = normalizeHost(ip);
    if (isIpAddress(h)) sanIpSet.add(h);
  }
  for (const host of config.allowedHosts) {
    const h = normalizeHost(host);
    if (!h) continue;
    if (isIpAddress(h)) sanIpSet.add(h);
    else sanDnsSet.add(h);
  }

  const sanDns = [...sanDnsSet].sort();
  const sanIps = [...sanIpSet].sort();
  const fingerprint = JSON.stringify({ sanDns, sanIps });
  const metaPath = join(tlsDir, 'cert-meta.json');
  const certPath = join(tlsDir, 'server.crt');
  const keyPath = join(tlsDir, 'server.key');

  if (existsSync(metaPath) && existsSync(certPath) && existsSync(keyPath)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { fingerprint?: string; expiresAt?: number };
      if (meta.fingerprint === fingerprint && typeof meta.expiresAt === 'number' && meta.expiresAt > Date.now() + 7 * 86400_000) {
        const cert = readFileSync(certPath);
        const key = readFileSync(keyPath);
        return { cert, key, installableCertPem: cert.toString('utf8'), sanDns, sanIps };
      }
    } catch {
      // regenerate
    }
  }

  const altNames: Array<{ type: number; value?: string; ip?: string }> = [
    ...sanDns.map((value) => ({ type: 2, value })),
    ...sanIps.map((ip) => ({ type: 7, ip })),
  ];

  // iOS 13+ / iOS 26 / iOS 27 require TLS leaf validity <= 398 days (we use 365 days) + SHA-256 + SAN
  const pems = selfsigned.generate(
    [{ name: 'commonName', value: sanDns[0] || sanIps[0] || 'dsh-remote-mirror.local' }],
    {
      keySize: 2048,
      days: 365,
      algorithm: 'sha256',
      extensions: [
        { name: 'basicConstraints', cA: true },
        { name: 'keyUsage', keyCertSign: true, digitalSignature: true, keyEncipherment: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames },
      ],
    },
  );

  writeFileSync(certPath, pems.cert, { mode: 0o644 });
  writeFileSync(keyPath, pems.private, { mode: 0o600 });
  writeFileSync(
    metaPath,
    JSON.stringify({ fingerprint, expiresAt: Date.now() + 365 * 86400_000, sanDns, sanIps }, null, 2),
    { mode: 0o600 },
  );

  return {
    cert: Buffer.from(pems.cert, 'utf8'),
    key: Buffer.from(pems.private, 'utf8'),
    installableCertPem: pems.cert,
    sanDns,
    sanIps,
  };
}

/**
 * Generate an iOS Configuration Profile (.mobileconfig) wrapping the self-signed certificate
 * so iOS 26/27 users can install and trust it cleanly via Settings -> General -> VPN & Device Management.
 */
export function buildIosMobileConfig(certPem: string, displayName = 'DSH Remote Mirror Local HTTPS'): string {
  const base64Body = certPem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');

  const escapeXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key>
      <string>dsh-remote-mirror.cer</string>
      <key>PayloadContent</key>
      <data>${base64Body}</data>
      <key>PayloadDescription</key>
      <string>Trust local HTTPS certificate for DSH Remote Mirror</string>
      <key>PayloadDisplayName</key>
      <string>${escapeXml(displayName)}</string>
      <key>PayloadIdentifier</key>
      <string>com.wysl.dsh-remote-mirror.cert</string>
      <key>PayloadType</key>
      <string>com.apple.security.pkcs1</string>
      <key>PayloadUUID</key>
      <string>7B6A21D1-9E3A-4B53-8B3F-1B83D4A4C901</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Enables trusted HTTPS/WSS &amp; PWA access to your PC DeepSeek Harness gateway on iOS 26/27.</string>
  <key>PayloadDisplayName</key>
  <string>${escapeXml(displayName)}</string>
  <key>PayloadIdentifier</key>
  <string>com.wysl.dsh-remote-mirror.profile</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>4C12F991-313E-4B1B-AFCE-5B3A0E2D8E02</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}
