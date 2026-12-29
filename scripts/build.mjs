import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');

await mkdir(dist, { recursive: true });

// 1. Build mobile mirror runtime (IIFE injected into proxied DSH PC HTML)
await build({
  entryPoints: [resolve(root, 'src/mobile/mirror-runtime.ts')],
  outfile: resolve(dist, 'mirror-runtime.js'),
  bundle: true,
  format: 'iife',
  target: ['safari18', 'ios18', 'es2022'],
  minify: true,
  sourcemap: false,
});

// 2. Build DSH host plugin entry (ESM)
await build({
  entryPoints: [resolve(root, 'src/index.ts')],
  outfile: resolve(dist, 'index.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
});

// 3. Build standalone CLI runner (ESM) for local testing / reverse-proxy deployments
await build({
  entryPoints: [resolve(root, 'src/standalone.ts')],
  outfile: resolve(dist, 'standalone.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
});

// 4. Copy DSH desktop client UI module (uses window.__ModuleLoader__.load)
await copyFile(resolve(root, 'src/client.js'), resolve(dist, 'client.js'));

console.log('[dsh-remote-mirror] Build complete -> dist/');
