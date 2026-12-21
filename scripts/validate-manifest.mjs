// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// Static checks of the built extension (dist/): Manifest V3 rules, referenced files, locales,
// permissions, no remote code. Usage: node scripts/validate-manifest.mjs [distDir]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, process.argv[2] ?? 'dist');
const problems = [];
const ok = (cond, message) => { if (!cond) problems.push(message); };

const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
ok(manifest.manifest_version === 3, 'manifest_version must be 3');
ok(!!manifest.background?.service_worker && !manifest.background.scripts, 'background must be a service worker');
ok(!manifest.browser_action && !manifest.page_action, 'no Manifest V2 action keys');
ok(!(manifest.host_permissions ?? []).includes('<all_urls>'), '<all_urls> must not be a required host permission');
const allowed = new Set(['activeTab', 'scripting', 'storage', 'downloads', 'contextMenus', 'alarms', 'tabCapture', 'offscreen']);
for (const p of manifest.permissions ?? []) ok(allowed.has(p), `unexpected required permission: ${p}`);
for (const p of manifest.optional_permissions ?? []) ok(['debugger', 'webRequest'].includes(p), `unexpected optional permission: ${p}`);
ok(/script-src 'self'/.test(manifest.content_security_policy?.extension_pages ?? ''), 'CSP must restrict scripts to the package');

const referenced = [
  manifest.background.service_worker,
  manifest.action?.default_popup,
  manifest.options_ui?.page,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
  'content/content-script.js',
  'gallery/gallery.html',
  'offscreen/offscreen.html',
  'offscreen/offscreen.js',
].filter(Boolean);
for (const file of referenced) ok(existsSync(join(dist, file)), `missing file: ${file}`);

// Icons: real PNG files with the declared size.
for (const [size, file] of Object.entries(manifest.icons ?? {})) {
  const buf = readFileSync(join(dist, file));
  ok(buf.readUInt32BE(16) === Number(size) && buf.readUInt32BE(20) === Number(size), `icon ${file} is not ${size}x${size}`);
}

// Locales: valid message names, same keys, every __MSG_x__ resolvable.
const locales = readdirSync(join(dist, '_locales'));
ok(locales.includes(manifest.default_locale), 'default_locale folder missing');
const keysets = locales.map((l) => Object.keys(JSON.parse(readFileSync(join(dist, '_locales', l, 'messages.json'), 'utf8'))));
for (const [i, keys] of keysets.entries()) {
  for (const k of keys) ok(/^[A-Za-z0-9_]+$/.test(k), `invalid message name "${k}" in ${locales[i]} (Chrome refuses to load the extension)`);
  ok(keys.length === keysets[0].length, `locale ${locales[i]} has a different number of keys`);
}
for (const m of JSON.stringify(manifest).matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) ok(keysets[0].includes(m[1]), `missing locale key ${m[1]}`);

// No remote code, no eval, no inline scripts in extension pages.
const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
for (const file of files(dist)) {
  if (file.endsWith('.js')) {
    const src = readFileSync(file, 'utf8');
    ok(!/\beval\(|new Function\(/.test(src), `eval/new Function in ${file}`);
    ok(!/import\(\s*["']https?:/.test(src), `remote import in ${file}`);
  }
  if (file.endsWith('.html')) {
    const html = readFileSync(file, 'utf8');
    ok(!/<script(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(html), `inline script in ${file}`);
    ok(!/<script[^>]+src=["']https?:/i.test(html), `remote script in ${file}`);
    ok(!/\son[a-z]+=["']/i.test(html), `inline event handler in ${file}`);
  }
}

if (problems.length) {
  console.error(`Manifest validation failed (${problems.length}):\n - ${problems.join('\n - ')}`);
  process.exit(1);
}
console.log(`manifest OK: ${manifest.name} ${manifest.version}, MV3, ${referenced.length} referenced files, ${locales.length} locales, permissions: ${manifest.permissions.join(', ')}`);
