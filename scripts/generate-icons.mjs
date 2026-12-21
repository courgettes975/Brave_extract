// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// Generates the extension icons (16, 32, 48, 128 px): rounded blue tile with a stylised picture
// (mountain + sun) and a download arrow. Anti-aliased by 4x4 supersampling.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng, render } from './png.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'icons');

function inRoundedRect(x, y, s, r) {
  const cx = Math.min(Math.max(x, r), s - r);
  const cy = Math.min(Math.max(y, r), s - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function shade(u, v) {
  // u, v in [0,1]
  if (!inRoundedRect(u, v, 1, 0.22)) return null;
  const sun = (u - 0.7) ** 2 + (v - 0.3) ** 2 <= 0.1 ** 2;
  const mountain1 = v >= 0.78 - (0.4 - Math.abs(u - 0.38)) * 1.1 && v <= 0.8 && u > 0.1 && u < 0.9;
  const mountain2 = v >= 0.8 - (0.3 - Math.abs(u - 0.68)) * 1.1 && v <= 0.8 && u > 0.1 && u < 0.92;
  const arrowShaft = Math.abs(u - 0.5) <= 0.05 && v >= 0.58 && v <= 0.8;
  const arrowHead = v >= 0.74 && v <= 0.9 && Math.abs(u - 0.5) <= (0.9 - v) * 0.9;
  if (arrowShaft || arrowHead) return [255, 212, 59, 255];
  if (sun) return [255, 212, 59, 255];
  if (mountain1) return [255, 255, 255, 235];
  if (mountain2) return [208, 222, 255, 235];
  const t = v;
  return [Math.round(59 + (32 - 59) * t), Math.round(91 + (56 - 91) * t), Math.round(219 + (180 - 219) * t), 255];
}

function icon(size) {
  const ss = 4;
  return render(size, size, (x, y) => {
    let r = 0, g = 0, b = 0, a = 0;
    for (let i = 0; i < ss; i++) {
      for (let j = 0; j < ss; j++) {
        const c = shade((x + (i + 0.5) / ss) / size, (y + (j + 0.5) / ss) / size);
        if (!c) continue;
        const alpha = c[3] / 255;
        r += c[0] * alpha;
        g += c[1] * alpha;
        b += c[2] * alpha;
        a += alpha;
      }
    }
    const n = ss * ss;
    return a ? [Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round((a / n) * 255)] : [0, 0, 0, 0];
  });
}

await mkdir(out, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  await writeFile(join(out, `icon-${size}.png`), encodePng(size, size, icon(size)));
  console.log(`icons/icon-${size}.png`);
}
