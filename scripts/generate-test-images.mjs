// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// Generates the real image files used by test-pages/ (PNG of several sizes, animated GIF, SVG, WebP).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng, render } from './png.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'test-pages', 'images');
await mkdir(out, { recursive: true });

function gradient(w, h, hue) {
  return render(w, h, (x, y) => {
    const u = x / w;
    const v = y / h;
    const stripe = ((Math.floor(x / Math.max(8, w / 16)) + Math.floor(y / Math.max(8, h / 9))) % 2) * 25;
    return [Math.round(40 + 160 * u + stripe) % 256, Math.round(60 + 120 * v + hue) % 256, Math.round(180 - 100 * u + stripe) % 256, 255];
  });
}

async function png(name, w, h, hue = 0, alpha = false) {
  let px = gradient(w, h, hue);
  if (alpha) px = render(w, h, (x) => [200, 80, 80, Math.round(255 * (x / w))]);
  await writeFile(join(out, name), encodePng(w, h, px));
  console.log(`${name} ${w}x${h}`);
}

// Variants of the same picture (CDN-like and srcset) with REAL dimensions.
await png('landscape-640x360.png', 640, 360, 10);
await png('landscape-1280x720.png', 1280, 720, 10);
await png('landscape-1920x1080.png', 1920, 1080, 10);
await png('landscape-3840x2160.png', 3840, 2160, 10);
await png('portrait-1080x1920.png', 1080, 1920, 70);
await png('square-800x800.png', 800, 800, 130);
await png('background-2560x1440.png', 2560, 1440, 190);
await png('background-1x.png', 1200, 600, 220);
await png('background-2x.png', 2400, 1200, 220);
await png('pseudo-before-300x200.png', 300, 200, 30);
await png('og-image-1200x630.png', 1200, 630, 50);
await png('jsonld-1600x900.png', 1600, 900, 90);
await png('lazy-2048x1365.png', 2048, 1365, 150);
await png('dynamic-1024x768.png', 1024, 768, 170);
await png('infinite-1-900x600.png', 900, 600, 200);
await png('infinite-2-900x600.png', 900, 600, 230);
await png('transparent-400x400.png', 400, 400, 0, true);
await png('icon-32x32.png', 32, 32, 5);
await png('pixel-1x1.png', 1, 1, 0);

// --- GIF (89a) encoder: 9-bit LZW codes with a clear code every 254 pixels (valid, uncompressed-ish).
function gif(w, h, frames) {
  const bytes = [];
  const push = (...b) => bytes.push(...b);
  const u16 = (n) => push(n & 0xff, (n >> 8) & 0xff);
  push(...Buffer.from('GIF89a'));
  u16(w); u16(h);
  push(0xf7, 0, 0); // global color table, 256 colors
  for (let i = 0; i < 256; i++) push(i, (i * 3) & 0xff, 255 - i);
  push(0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0); // loop forever
  for (const frame of frames) {
    push(0x21, 0xf9, 0x04, 0x00, 50, 0, 0, 0); // graphic control extension, 0.5 s
    push(0x2c); u16(0); u16(0); u16(w); u16(h); push(0);
    push(8); // LZW min code size
    const codes = [];
    const CLEAR = 256, END = 257;
    codes.push(CLEAR);
    let n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      codes.push(frame(x, y) & 0xff);
      if (++n % 254 === 0) codes.push(CLEAR);
    }
    codes.push(END);
    const data = [];
    let acc = 0, bits = 0;
    for (const c of codes) {
      acc |= c << bits; bits += 9;
      while (bits >= 8) { data.push(acc & 0xff); acc >>= 8; bits -= 8; }
    }
    if (bits) data.push(acc & 0xff);
    for (let i = 0; i < data.length; i += 255) {
      const block = data.slice(i, i + 255);
      push(block.length, ...block);
    }
    push(0);
  }
  push(0x3b);
  return Buffer.from(bytes);
}
await writeFile(join(out, 'animated-200x100.gif'), gif(200, 100, [(x) => x, (x, y) => y * 2]));
await writeFile(join(out, 'static-120x80.gif'), gif(120, 80, [(x, y) => (x + y) % 256]));
console.log('animated-200x100.gif, static-120x80.gif');

// --- SVG files
await writeFile(join(out, 'logo-480x240.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240"><rect width="480" height="240" rx="24" fill="#3b5bdb"/><circle cx="120" cy="120" r="70" fill="#ffd43b"/><text x="220" y="135" font-size="44" font-family="sans-serif" fill="#fff">SVG</text></svg>\n');
await writeFile(join(out, 'viewbox-only.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect width="160" height="90" fill="#2b8a3e"/></svg>\n');
console.log('logo-480x240.svg, viewbox-only.svg');

// --- WebP: 1x1 lossless WebP (well-known minimal file used by feature detection libraries).
await writeFile(join(out, 'tiny-1x1.webp'), Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64'));
console.log('tiny-1x1.webp');
