// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * URL helpers. Golden rule: normalisation is ONLY for comparison.
 * The original URL provided by the site is always the one used to load or download.
 */

const ALLOWED_SCHEMES = new Set(['http:', 'https:', 'data:', 'blob:']);
export const MAX_URL_LENGTH = 8192;

/** Resolve a possibly relative URL against a base. Returns null for invalid / unsupported URLs. */
export function resolveUrl(raw: string | null | undefined, base: string): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value === '#' || value.toLowerCase() === 'about:blank') return null;
  if (/^javascript:/i.test(value)) return null;
  // data URLs can be large; they are validated separately and not passed through URL().
  if (/^data:/i.test(value)) return isValidDataUrl(value) ? value : null;
  if (value.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(value, base);
    if (!ALLOWED_SCHEMES.has(url.protocol)) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function isValidDataUrl(value: string): boolean {
  return /^data:image\/[a-z0-9.+-]+(;[a-z0-9=._+-]+)*(;base64)?,/i.test(value);
}

export function isDataUrl(url: string): boolean {
  return /^data:/i.test(url);
}

export function isBlobUrl(url: string): boolean {
  return /^blob:/i.test(url);
}

export function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** Extract the MIME type of a data URL, lower-cased. */
export function dataUrlMime(url: string): string | null {
  const match = /^data:([a-z0-9.+/-]+)[;,]/i.exec(url);
  return match ? match[1]!.toLowerCase() : null;
}

/** Approximate decoded byte size of a data URL. */
export function dataUrlByteSize(url: string): number {
  const comma = url.indexOf(',');
  if (comma < 0) return 0;
  const header = url.slice(0, comma);
  const payload = url.slice(comma + 1);
  if (/;base64$/i.test(header)) {
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
  }
  try {
    return decodeURIComponent(payload).length;
  } catch {
    return payload.length;
  }
}

/** Parameters that never change the picture itself (tracking, cache busting). Comparison only. */
const NON_VISUAL_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid',
  'cb', 'cachebuster', '_', 'v', 'ver', 'version', 't', 'ts', 'timestamp',
]);

/** Parameters that typically select a size/format/quality variant on image CDNs. */
export const CDN_VARIANT_PARAMS = new Set([
  'width', 'height', 'w', 'h', 'size', 'resize', 'quality', 'q', 'format', 'fm', 'fit', 'crop', 'dpr',
  'auto', 'scale', 'sz', 'maxwidth', 'maxheight', 'mw', 'mh', 'imwidth', 'tr', 'output-format',
]);

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Level 2 normalisation (comparison key): lower-case scheme/host, default port removed,
 * fragment removed, path decoded, non visual params dropped, params sorted.
 */
export function normalizeUrl(url: string): string {
  if (isDataUrl(url)) return url.length > 200 ? `data:${dataUrlMime(url) ?? 'unknown'}:${simpleHash(url)}` : url;
  if (isBlobUrl(url)) return url;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const port = u.port && !((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) ? `:${u.port}` : '';
    const path = safeDecode(u.pathname).replace(/\/{2,}/g, '/');
    const params = [...u.searchParams.entries()]
      .filter(([k]) => !NON_VISUAL_PARAMS.has(k.toLowerCase()))
      .map(([k, v]) => `${k.toLowerCase()}=${v}`)
      .sort();
    // http and https are considered equivalent for comparison.
    return `//${host}${port}${path}${params.length ? `?${params.join('&')}` : ''}`;
  } catch {
    return url;
  }
}

/** Known path segments used by CDNs to encode a size, e.g. /w_640/, /640x360/, -640x360.jpg */
const PATH_SIZE_PATTERNS: RegExp[] = [
  /\/(?:w|h|c|q|f|dpr|ar|g|fl)_[^/]+(?=\/)/gi, // Cloudinary-like transformation segments
  /\/(?:\d{2,5}x\d{2,5}|\d{2,5}w|w\d{2,5}|s\d{2,5}(?:-c)?)(?=\/)/gi,
  /\/(?:fit-in\/)?\d{2,5}x\d{2,5}(?:\/filters:[^/]+)?(?=\/)/gi, // thumbor-like
];

/**
 * Level 3 key: removes size/format/quality hints so that probable variants of the same
 * picture share a key. Returns the normalized URL itself when nothing was stripped.
 */
export function variantKey(url: string): string {
  if (isDataUrl(url) || isBlobUrl(url)) return normalizeUrl(url);
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    let path = safeDecode(u.pathname).replace(/\/{2,}/g, '/');
    for (const pattern of PATH_SIZE_PATTERNS) path = path.replace(pattern, '');
    // file-640x360.jpg, file@2x.png, file-1920w.webp, file_large.jpg
    path = path
      .replace(/([-_.@])(?:\d{2,5}x\d{2,5}|\d{2,5}w|[1-4]x)(?=\.[a-z0-9]{2,5}$)/i, '')
      .replace(/([-_])(?:thumb|thumbnail|small|medium|large|xlarge|xl|orig|original|full|hires|hd)(?=\.[a-z0-9]{2,5}$)/i, '');
    // Extension is ignored too: the same image is often offered as jpg/webp/avif.
    path = path.replace(/\.(?:jpe?g|png|webp|avif|gif|jxl)$/i, '');
    const params = [...u.searchParams.entries()]
      .filter(([k]) => {
        const key = k.toLowerCase();
        return !NON_VISUAL_PARAMS.has(key) && !CDN_VARIANT_PARAMS.has(key);
      })
      .map(([k, v]) => `${k.toLowerCase()}=${v}`)
      .sort();
    return `//${host}${path}${params.length ? `?${params.join('&')}` : ''}`;
  } catch {
    return url;
  }
}

/** Returns size hints (w/h) that a CDN URL announces. Used only as an estimate. */
export function urlSizeHint(url: string): { width?: number; height?: number } {
  if (!isHttpUrl(url)) return {};
  try {
    const u = new URL(url);
    const read = (...names: string[]): number | undefined => {
      for (const name of names) {
        const value = u.searchParams.get(name);
        if (value && /^\d{1,5}$/.test(value)) return Number(value);
      }
      return undefined;
    };
    const width = read('w', 'width', 'mw', 'maxwidth', 'imwidth');
    const height = read('h', 'height', 'mh', 'maxheight');
    const result: { width?: number; height?: number } = {};
    if (width) result.width = width;
    if (height) result.height = height;
    return result;
  } catch {
    return {};
  }
}

/** Last path segment, decoded, without query. Empty when none. */
export function urlFileName(url: string): string {
  if (isDataUrl(url) || isBlobUrl(url)) return '';
  try {
    const u = new URL(url);
    const segments = u.pathname.split('/').filter(Boolean);
    return segments.length ? safeDecode(segments[segments.length - 1]!) : '';
  } catch {
    return '';
  }
}

/** File extension from the URL path (lower-case, no dot). */
export function urlExtension(url: string): string {
  const name = urlFileName(url);
  const match = /\.([a-z0-9]{2,5})$/i.exec(name);
  return match ? match[1]!.toLowerCase() : '';
}

export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Small non-cryptographic hash (FNV-1a) used for ids and keys. */
export function simpleHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

const SENSITIVE_PARAM = /(token|sig|signature|key|auth|session|sess|secret|password|pwd|credential|expires|policy|x-amz-|x-goog-|jwt|code|hmac|hash)/i;

/** Remove credentials and the values of sensitive query parameters (for diagnostics only). */
export function redactUrl(url: string): string {
  if (isDataUrl(url)) return `data:${dataUrlMime(url) ?? 'unknown'};… (${dataUrlByteSize(url)} octets)`;
  try {
    const u = new URL(url);
    u.username = '';
    u.password = '';
    for (const key of [...u.searchParams.keys()]) {
      if (SENSITIVE_PARAM.test(key)) u.searchParams.set(key, 'REDACTED');
    }
    return u.href;
  } catch {
    return '[URL invalide]';
  }
}

/** Heuristic: does this string look like it points to an image? (used for data-* attributes) */
export function looksLikeImageUrl(value: string): boolean {
  const v = value.trim();
  if (!v || v.length > MAX_URL_LENGTH) return false;
  // Whitespace is only acceptable in data URLs (checked below) — srcset values are parsed elsewhere.
  if (/\s/.test(v) && !/^data:image\//i.test(v)) return false;
  if (/^data:image\//i.test(v)) return true;
  if (/^blob:/i.test(v)) return true;
  if (/^(javascript|mailto|tel):/i.test(v)) return false;
  if (/^[{[]/.test(v)) return false; // JSON blobs
  const pathPart = v.split(/[?#]/)[0] ?? '';
  if (/\.(jpe?g|png|gif|webp|avif|svg|bmp|ico|tiff?|jxl|heic|apng)$/i.test(pathPart)) return true;
  // Extension-less CDN endpoints: require an image-ish path segment or size parameters.
  if (/^(https?:)?\/\//i.test(v) || v.startsWith('/')) {
    if (/\/(images?|img|media|photos?|pictures?|thumbs?|thumbnails?|uploads?|assets\/img)\//i.test(v)) return true;
    if (/[?&](w|width|h|height|fm|format|auto)=/i.test(v)) return true;
  }
  return false;
}
