// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageFormat, MimeSource } from '../models/image-resource';

const MIME_TO_FORMAT: Record<string, ImageFormat> = {
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/pjpeg': 'jpeg',
  'image/png': 'png',
  'image/apng': 'apng',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'image/tiff': 'tiff',
  'image/jxl': 'jxl',
  'image/heic': 'heic',
  'image/heif': 'heic',
};

const EXT_TO_FORMAT: Record<string, ImageFormat> = {
  jpg: 'jpeg', jpeg: 'jpeg', jpe: 'jpeg', jfif: 'jpeg', pjpeg: 'jpeg',
  png: 'png', apng: 'apng', webp: 'webp', avif: 'avif', gif: 'gif',
  svg: 'svg', svgz: 'svg', bmp: 'bmp', ico: 'ico', cur: 'ico',
  tif: 'tiff', tiff: 'tiff', jxl: 'jxl', heic: 'heic', heif: 'heic',
};

const FORMAT_TO_EXT: Record<ImageFormat, string> = {
  jpeg: 'jpg', png: 'png', apng: 'png', webp: 'webp', avif: 'avif', gif: 'gif', svg: 'svg',
  bmp: 'bmp', ico: 'ico', tiff: 'tiff', jxl: 'jxl', heic: 'heic', other: 'img', unknown: 'img',
};

const FORMAT_TO_MIME: Partial<Record<ImageFormat, string>> = {
  jpeg: 'image/jpeg', png: 'image/png', apng: 'image/apng', webp: 'image/webp', avif: 'image/avif',
  gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', tiff: 'image/tiff',
  jxl: 'image/jxl', heic: 'image/heic',
};

/** Normalises a Content-Type header value ("image/JPEG; charset=…" → "image/jpeg"). */
export function cleanMime(mime: string | null | undefined): string {
  if (!mime) return '';
  return mime.split(';')[0]!.trim().toLowerCase();
}

export function isImageMime(mime: string | null | undefined): boolean {
  return cleanMime(mime).startsWith('image/');
}

export function formatFromMime(mime: string | null | undefined): ImageFormat {
  const m = cleanMime(mime);
  if (!m) return 'unknown';
  return MIME_TO_FORMAT[m] ?? (m.startsWith('image/') ? 'other' : 'unknown');
}

export function formatFromExtension(ext: string | null | undefined): ImageFormat {
  if (!ext) return 'unknown';
  return EXT_TO_FORMAT[ext.toLowerCase()] ?? 'unknown';
}

export function extensionForFormat(format: ImageFormat): string {
  return FORMAT_TO_EXT[format];
}

export function mimeForFormat(format: ImageFormat): string {
  return FORMAT_TO_MIME[format] ?? '';
}

/** Ranking of MIME sources — a more reliable source overrides a less reliable one. */
const SOURCE_RANK: Record<MimeSource, number> = {
  content: 6, network: 5, 'data-url': 5, element: 3, metadata: 2, extension: 1, unknown: 0,
};

export function isMoreReliableMime(candidate: MimeSource, current: MimeSource): boolean {
  return SOURCE_RANK[candidate] > SOURCE_RANK[current];
}

/** Detects a format from the first bytes of a file (magic numbers). */
export function sniffFormat(bytes: Uint8Array): ImageFormat {
  const b = bytes;
  const at = (i: number) => b[i] ?? -1;
  const ascii = (start: number, text: string) => {
    for (let i = 0; i < text.length; i++) if (at(start + i) !== text.charCodeAt(i)) return false;
    return true;
  };
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'jpeg';
  if (at(0) === 0x89 && ascii(1, 'PNG')) return hasApngChunk(b) ? 'apng' : 'png';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'webp';
  if (ascii(4, 'ftyp')) {
    const brand = String.fromCharCode(at(8), at(9), at(10), at(11));
    if (brand === 'avif' || brand === 'avis') return 'avif';
    if (['heic', 'heix', 'mif1', 'msf1', 'heis'].includes(brand)) return 'heic';
  }
  if (at(0) === 0x42 && at(1) === 0x4d) return 'bmp';
  if (at(0) === 0 && at(1) === 0 && (at(2) === 1 || at(2) === 2) && at(3) === 0) return 'ico';
  if ((ascii(0, 'II') && at(2) === 42) || (ascii(0, 'MM') && at(3) === 42)) return 'tiff';
  if ((at(0) === 0xff && at(1) === 0x0a) || ascii(4, 'JXL ')) return 'jxl';
  // SVG: text starting with optional BOM/whitespace then <svg or <?xml … <svg
  const head = new TextDecoder('utf-8', { fatal: false }).decode(b.slice(0, Math.min(b.length, 1024))).trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'svg';
  return 'unknown';
}

function hasApngChunk(bytes: Uint8Array): boolean {
  // acTL must appear before IDAT; scan the first 4 KB only.
  const limit = Math.min(bytes.length - 4, 4096);
  for (let i = 8; i < limit; i++) {
    if (bytes[i] === 0x61 && bytes[i + 1] === 0x63 && bytes[i + 2] === 0x54 && bytes[i + 3] === 0x4c) return true;
  }
  return false;
}

/** Counts GIF frames (graphic control extensions followed by image descriptors). */
export function isAnimatedGif(bytes: Uint8Array): boolean {
  let frames = 0;
  for (let i = 0; i < bytes.length - 3; i++) {
    if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) {
      frames++;
      if (frames > 1) return true;
    }
  }
  return false;
}

/** Animated WebP contains an ANIM chunk. */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length - 4, 8192);
  for (let i = 12; i < limit; i++) {
    if (bytes[i] === 0x41 && bytes[i + 1] === 0x4e && bytes[i + 2] === 0x49 && bytes[i + 3] === 0x4d) return true;
  }
  return false;
}

export interface FormatHints {
  contentFormat?: ImageFormat;
  networkMime?: string;
  dataUrlMime?: string;
  elementType?: string;
  metadataType?: string;
  extension?: string;
}

/**
 * Determines the format from several hints, most reliable first:
 * content > network headers > data URL > element type attribute > metadata > URL extension.
 */
export function resolveFormat(h: FormatHints): { format: ImageFormat; mimeType: string; mimeSource: MimeSource } {
  const tries: [MimeSource, ImageFormat, string][] = [];
  if (h.contentFormat && h.contentFormat !== 'unknown') tries.push(['content', h.contentFormat, mimeForFormat(h.contentFormat)]);
  if (isImageMime(h.networkMime)) tries.push(['network', formatFromMime(h.networkMime), cleanMime(h.networkMime)]);
  if (isImageMime(h.dataUrlMime)) tries.push(['data-url', formatFromMime(h.dataUrlMime), cleanMime(h.dataUrlMime)]);
  if (isImageMime(h.elementType)) tries.push(['element', formatFromMime(h.elementType), cleanMime(h.elementType)]);
  if (isImageMime(h.metadataType)) tries.push(['metadata', formatFromMime(h.metadataType), cleanMime(h.metadataType)]);
  const extFormat = formatFromExtension(h.extension);
  if (extFormat !== 'unknown') tries.push(['extension', extFormat, mimeForFormat(extFormat)]);
  const first = tries[0];
  if (!first) return { format: 'unknown', mimeType: '', mimeSource: 'unknown' };
  return { mimeSource: first[0], format: first[1], mimeType: first[2] };
}
