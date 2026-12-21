// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// Build: bundles each entry point with esbuild (IIFE, no eval, no remote code) and copies static files.
// Usage: node scripts/build.mjs [--watch] [--e2e]
import { build, context } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const e2e = args.has('--e2e');
const watch = args.has('--watch');
const outdir = join(root, e2e ? 'dist-e2e' : 'dist');

const entries = {
  'background/service-worker': 'src/background/service-worker.ts',
  'content/content-script': 'src/content/content-script.ts',
  'popup/popup': 'src/popup/popup.ts',
  'gallery/gallery': 'src/gallery/gallery.ts',
  'options/options': 'src/options/options.ts',
  'offscreen/offscreen': 'src/offscreen/offscreen.ts',
};

const staticFiles = [
  ['src/popup/popup.html', 'popup/popup.html'],
  ['src/popup/popup.css', 'popup/popup.css'],
  ['src/gallery/gallery.html', 'gallery/gallery.html'],
  ['src/gallery/gallery.css', 'gallery/gallery.css'],
  ['src/options/options.html', 'options/options.html'],
  ['src/options/options.css', 'options/options.css'],
  ['src/ui/theme.css', 'ui/theme.css'],
  ['src/offscreen/offscreen.html', 'offscreen/offscreen.html'],
  ['PRIVACY.html', 'privacy.html'],
  ['LICENSE', 'LICENSE.txt'],
];

async function copyStatic() {
  for (const [from, to] of staticFiles) {
    const target = join(outdir, to);
    await mkdir(dirname(target), { recursive: true });
    await cp(join(root, from), target);
  }
  await cp(join(root, '_locales'), join(outdir, '_locales'), { recursive: true });
  await cp(join(root, 'icons'), join(outdir, 'icons'), { recursive: true });
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  if (e2e) {
    // Test build only: a localhost host permission stands in for the toolbar click (activeTab)
    // that automated browsers cannot perform. Never shipped.
    manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'];
    manifest.name = 'Brave_extract (E2E)';
    // Fixed identity for this build: lets the E2E browser allowlist the extension for tab capture
    // (Chromium only allows it after a toolbar click, which automation cannot perform).
    manifest.key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  }
  await writeFile(join(outdir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

const options = {
  entryPoints: Object.fromEntries(Object.entries(entries).map(([out, src]) => [out, join(root, src)])),
  outdir,
  bundle: true,
  format: 'iife',
  target: ['chrome116'],
  platform: 'browser',
  sourcemap: watch ? 'inline' : false,
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
  charset: 'utf8',
};

if (!existsSync(join(root, 'icons', 'icon-128.png'))) {
  console.error('Icons missing: run "npm run icons" first.');
  process.exit(1);
}

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
if (watch) {
  const ctx = await context(options);
  await copyStatic();
  await ctx.watch();
  console.log(`watching… output: ${outdir}`);
} else {
  await build(options);
  await copyStatic();
  console.log(`build ok → ${outdir}`);
}
