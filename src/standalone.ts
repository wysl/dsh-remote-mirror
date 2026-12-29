import { normalizeConfig, AuthStore, DshUpstreamResolver, RemoteMirrorGateway } from './index.js';

async function main() {
  const config = normalizeConfig({
    enabled: true,
    bindHost: process.env.DSH_REMOTE_HOST || '0.0.0.0',
    port: Number(process.env.DSH_REMOTE_PORT || 8787),
    tlsMode: process.env.DSH_REMOTE_TLS_MODE || 'self-signed',
    tlsCertPath: process.env.DSH_REMOTE_TLS_CERT,
    tlsKeyPath: process.env.DSH_REMOTE_TLS_KEY,
    tlsCaPath: process.env.DSH_REMOTE_TLS_CA,
    publicUrl: process.env.DSH_REMOTE_PUBLIC_URL,
    allowedDomains: process.env.DSH_REMOTE_DOMAINS || '',
    allowedIps: process.env.DSH_REMOTE_IPS || '',
    desktopViewportWidth: Number(process.env.DSH_REMOTE_VIEWPORT_WIDTH || 1366),
    upstreamUrl: process.env.DSH_UPSTREAM_URL || 'http://127.0.0.1:3000',
    dataDir: process.env.DSH_REMOTE_DATA_DIR,
  });

  const authStore = new AuthStore(config.dataDir);
  if (process.env.DSH_REMOTE_PASSWORD && !authStore.isConfigured()) {
    authStore.setPassword(process.env.DSH_REMOTE_PASSWORD);
    console.log('[dsh-remote-mirror] Initialized admin password from DSH_REMOTE_PASSWORD env.');
  }

  const upstream = new DshUpstreamResolver(undefined, config.upstreamUrl);
  const gateway = new RemoteMirrorGateway(config, authStore, upstream, console);

  await gateway.start();
  const status = gateway.getStatus();
  console.log('[dsh-remote-mirror] Standalone gateway started:', JSON.stringify(status, null, 2));

  const shutdown = async () => {
    await gateway.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[dsh-remote-mirror] Fatal:', err);
  process.exit(1);
});
