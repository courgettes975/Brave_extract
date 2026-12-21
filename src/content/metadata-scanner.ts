// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { RawDiscovery } from '../shared/models/image-resource';
import { cleanMime } from '../shared/utils/mime-utils';
import type { ScanContext } from './scan-context';

type Base = Omit<RawDiscovery, 'url'>;

const OG_IMAGE = new Set(['og:image', 'og:image:url', 'og:image:secure_url']);
const TWITTER_IMAGE = new Set(['twitter:image', 'twitter:image:src']);

function toPositive(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === 'string') {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
  }
  if (value && typeof value === 'object' && 'value' in value) return toPositive((value as { value: unknown }).value);
  return undefined;
}

/**
 * Open Graph & Twitter Cards. og:image:width/height/type apply to the og:image that precedes them
 * (Open Graph "structured properties").
 */
export function scanMetaTags(doc: Document, ctx: ScanContext): void {
  interface Pending { url: string; width?: number; height?: number; type?: string; from: string }
  const items: Pending[] = [];
  let current: Pending | null = null;
  doc.querySelectorAll('meta[property], meta[name], meta[itemprop]').forEach((meta) => {
    const key = (meta.getAttribute('property') ?? meta.getAttribute('name') ?? meta.getAttribute('itemprop') ?? '').trim().toLowerCase();
    const content = meta.getAttribute('content')?.trim();
    if (!content) return;
    if (OG_IMAGE.has(key)) {
      // og:image:url / secure_url right after og:image describe the same image.
      if (current && (key === 'og:image:url' || key === 'og:image:secure_url') && !current.width) {
        items.push({ url: content, from: `meta[${key}]`, ...(current.type ? { type: current.type } : {}) });
        return;
      }
      current = { url: content, from: `meta[${key}]` };
      items.push(current);
    } else if (key === 'og:image:width' && current) current.width = toPositive(content);
    else if (key === 'og:image:height' && current) current.height = toPositive(content);
    else if (key === 'og:image:type' && current) current.type = cleanMime(content);
    else if (TWITTER_IMAGE.has(key)) items.push({ url: content, from: `meta[${key}]` });
    else if (key === 'image' || key === 'thumbnailurl' || key === 'msapplication-tileimage') items.push({ url: content, from: `meta[${key}]` });
  });
  for (const item of items) {
    const d: Base = { source: 'META', discoveredFrom: item.from, visible: false };
    if (item.width && item.height) {
      d.declaredWidth = item.width;
      d.declaredHeight = item.height;
    }
    if (item.type?.startsWith('image/')) {
      d.mimeType = item.type;
      d.mimeSource = 'metadata';
    }
    ctx.emit(item.url, d);
  }
  // Microdata: <img itemprop="image">, <link itemprop="image" href>
  doc.querySelectorAll('[itemprop~="image"]:not(meta), [itemprop~="thumbnailUrl"]:not(meta)').forEach((el) => {
    const value = el.getAttribute('src') ?? el.getAttribute('href') ?? el.getAttribute('content');
    if (value) ctx.emit(value, { source: 'META', discoveredFrom: `[itemprop=${el.getAttribute('itemprop')}]`, visible: false });
  });
}

const IMAGE_KEYS = new Set(['image', 'thumbnailurl', 'contenturl', 'logo', 'primaryimageofpage', 'associatedmedia', 'photo', 'thumbnail', 'screenshot']);
const MAX_NODES = 5000;
const MAX_DEPTH = 10;

interface JsonImage { url: string; width?: number; height?: number; type?: string; key: string }

/** Walks JSON-LD data and collects image references (strings, arrays, ImageObject). */
export function collectJsonLdImages(data: unknown): JsonImage[] {
  const out: JsonImage[] = [];
  let visited = 0;
  const fromValue = (value: unknown, key: string, depth: number): void => {
    if (depth > MAX_DEPTH || ++visited > MAX_NODES) return;
    if (typeof value === 'string') {
      out.push({ url: value, key });
    } else if (Array.isArray(value)) {
      value.forEach((v) => fromValue(v, key, depth + 1));
    } else if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      // Under an image key, an object is an ImageObject (or equivalent): its url is the image.
      const url = obj.contentUrl ?? obj.url ?? obj['@id'];
      if (typeof url === 'string') {
        const img: JsonImage = { url, key };
        const w = toPositive(obj.width);
        const h = toPositive(obj.height);
        if (w) img.width = w;
        if (h) img.height = h;
        if (typeof obj.encodingFormat === 'string') img.type = cleanMime(obj.encodingFormat);
        out.push(img);
        if (typeof obj.thumbnailUrl === 'string') out.push({ url: obj.thumbnailUrl, key: 'thumbnailUrl' });
        return;
      }
      walk(obj, depth + 1);
    }
  };
  const walk = (node: unknown, depth: number): void => {
    if (depth > MAX_DEPTH || ++visited > MAX_NODES || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, depth + 1));
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (IMAGE_KEYS.has(k.toLowerCase())) fromValue(v, k, depth + 1);
      else if (v && typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(data, 0);
  return out;
}

/** Only <script type="application/ld+json"> is parsed — never arbitrary page scripts. */
export function scanJsonLd(doc: Document, ctx: ScanContext): void {
  doc.querySelectorAll('script[type="application/ld+json" i]').forEach((script, index) => {
    const text = script.textContent ?? '';
    if (!text.trim() || text.length > 2_000_000) return;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      ctx.log('info', 'logJsonLdInvalid', `bloc JSON-LD n°${index + 1} invalide, ignoré`);
      return;
    }
    for (const img of collectJsonLdImages(data)) {
      if (!/^(https?:|\/|\.|data:image)/i.test(img.url) && !/\.(jpe?g|png|webp|avif|gif|svg)/i.test(img.url)) continue;
      const d: Base = { source: 'JSON-LD', discoveredFrom: `ld+json:${img.key}`, visible: false };
      if (img.width && img.height) {
        d.declaredWidth = img.width;
        d.declaredHeight = img.height;
      }
      if (img.type?.startsWith('image/')) {
        d.mimeType = img.type;
        d.mimeSource = 'metadata';
      }
      ctx.emit(img.url, d);
    }
  });
}
