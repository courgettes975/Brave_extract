// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { AnalysisUpdate, DimensionConfidence } from '../shared/models/image-resource';
import { withTimeout } from '../shared/utils/concurrency-utils';
import { isAnimatedGif, isAnimatedWebp, mimeForFormat, sniffFormat } from '../shared/utils/mime-utils';
import { dataUrlMime, isBlobUrl, isDataUrl, urlExtension } from '../shared/utils/url-utils';

export interface MeasuredSize {
  width: number;
  height: number;
}

export type ImageLoader = (url: string, timeoutMs: number, signal: AbortSignal) => Promise<MeasuredSize>;

/** Decodes an image off-DOM. naturalWidth/naturalHeight = intrinsic size of the file. */
export const browserImageLoader: ImageLoader = (url, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    const cleanup = () => {
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      signal.removeEventListener('abort', onAbort);
      img.src = '';
    };
    const onAbort = () => {
      cleanup();
      reject(new Error('cancelled'));
    };
    img.decoding = 'async';
    img.onload = () => {
      const size = { width: img.naturalWidth, height: img.naturalHeight };
      cleanup();
      if (size.width > 0 && size.height > 0) resolve(size);
      else reject(new Error('errNoIntrinsicSize'));
    };
    img.onerror = () => {
      cleanup();
      reject(new Error('errLoadFailed'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('errTimeout'));
    }, timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });
    img.src = url;
  });

export interface SvgDimensions {
  width: number;
  height: number;
  basis: 'attributes' | 'viewBox';
}

/** Intrinsic size of an SVG document: absolute width/height attributes, else viewBox. */
export function parseSvgDimensions(text: string): SvgDimensions | null {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1]?.trim();
  const toPx = (v: string | undefined): number | null => {
    if (!v) return null;
    const m = /^(\d+(?:\.\d+)?)(px|pt|in|cm|mm)?$/i.exec(v);
    if (!m) return null;
    const n = Number(m[1]);
    const unit = (m[2] ?? 'px').toLowerCase();
    const factor: Record<string, number> = { px: 1, pt: 4 / 3, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 };
    return n > 0 ? Math.round(n * factor[unit]!) : null;
  };
  const w = toPx(attr('width'));
  const h = toPx(attr('height'));
  if (w && h) return { width: w, height: h, basis: 'attributes' };
  const vb = (attr('viewBox') ?? '').split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2]! > 0 && vb[3]! > 0) {
    // Only one absolute dimension: keep viewBox ratio.
    if (w) return { width: w, height: Math.round((w * vb[3]!) / vb[2]!), basis: 'attributes' };
    if (h) return { width: Math.round((h * vb[2]!) / vb[3]!), height: h, basis: 'attributes' };
    return { width: Math.round(vb[2]!), height: Math.round(vb[3]!), basis: 'viewBox' };
  }
  return null;
}

function decodeDataUrlText(url: string): string {
  const comma = url.indexOf(',');
  const header = url.slice(0, comma);
  const payload = url.slice(comma + 1);
  if (/;base64$/i.test(header)) {
    const bin = atob(payload);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  return decodeURIComponent(payload);
}

function isSvgUrl(url: string): boolean {
  if (isDataUrl(url)) return dataUrlMime(url) === 'image/svg+xml';
  return urlExtension(url) === 'svg' || urlExtension(url) === 'svgz';
}

export function isSameOrigin(url: string, pageOrigin: string): boolean {
  try {
    return new URL(url).origin === pageOrigin;
  } catch {
    return false;
  }
}

export interface AnalyzerDeps {
  loadImage: ImageLoader;
  fetch: typeof fetch;
  pageOrigin: string;
}

export interface AnalyzerOptions {
  timeoutMs: number;
  maxBlobBytes: number;
  contentComparison: boolean;
  maxContentBytes: number;
}

async function readBlobAsDataUrl(blob: Blob): Promise<string> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < buffer.length; i += 0x8000) binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`;
}

/** blob: URLs only live in the page that created them; we read them when the browser allows it. */
async function analyzeBlob(url: string, o: AnalyzerOptions, d: AnalyzerDeps, signal: AbortSignal): Promise<AnalysisUpdate> {
  let blob: Blob;
  try {
    const response = await withTimeout(d.fetch(url, { signal }), o.timeoutMs, 'errTimeout');
    blob = await response.blob();
  } catch {
    return { url, accessible: 'inaccessible', previewable: false, error: 'errBlobUnavailable' };
  }
  const update: AnalysisUpdate = { url, fileSize: blob.size };
  if (blob.type.startsWith('image/')) {
    update.mimeType = blob.type;
    update.mimeSource = 'network';
  }
  try {
    const size = await d.loadImage(url, o.timeoutMs, signal);
    Object.assign(update, { width: size.width, height: size.height, confidence: 'confirmed', accessible: 'accessible' });
  } catch {
    update.accessible = 'inaccessible';
  }
  if (blob.size <= o.maxBlobBytes && blob.type.startsWith('image/')) {
    update.resolvedDataUrl = await readBlobAsDataUrl(blob);
    update.previewable = true;
  } else {
    update.previewable = false;
    update.error = blob.size > o.maxBlobBytes ? 'errBlobTooLarge' : update.error ?? null;
  }
  return update;
}

async function analyzeSvg(url: string, o: AnalyzerOptions, d: AnalyzerDeps, signal: AbortSignal): Promise<AnalysisUpdate | null> {
  let text: string | null = null;
  if (isDataUrl(url)) {
    try {
      text = decodeDataUrlText(url);
    } catch {
      text = null;
    }
  } else if (isSameOrigin(url, d.pageOrigin)) {
    try {
      const response = await withTimeout(d.fetch(url, { signal, credentials: 'same-origin' }), o.timeoutMs, 'errTimeout');
      if (response.ok) text = await response.text();
      else return { url, accessible: 'inaccessible', previewable: false, error: `errHttp:${response.status}` };
    } catch {
      text = null;
    }
  }
  if (text === null) return null;
  const dims = parseSvgDimensions(text);
  const update: AnalysisUpdate = { url, accessible: 'accessible', previewable: true, mimeType: 'image/svg+xml', mimeSource: 'content', fileSize: new TextEncoder().encode(text).length };
  if (dims) {
    update.width = dims.width;
    update.height = dims.height;
    // Absolute width/height = intrinsic size (confirmed); viewBox only = declared user units.
    update.confidence = dims.basis === 'attributes' ? 'confirmed' : 'declared';
  }
  return update;
}

async function httpStatusHint(url: string, d: AnalyzerDeps, o: AnalyzerOptions): Promise<string> {
  if (!isSameOrigin(url, d.pageOrigin)) return 'errLoadFailed';
  try {
    const response = await withTimeout(d.fetch(url, { method: 'HEAD', credentials: 'same-origin' }), o.timeoutMs, 'errTimeout');
    return response.ok ? 'errDecodeFailed' : `errHttp:${response.status}`;
  } catch {
    return 'errLoadFailed';
  }
}

/** Measures one URL. Never throws: failures are described in the returned update. */
export async function analyzeUrl(url: string, o: AnalyzerOptions, d: AnalyzerDeps, signal: AbortSignal): Promise<AnalysisUpdate> {
  if (isBlobUrl(url)) return analyzeBlob(url, o, d, signal);
  if (isSvgUrl(url)) {
    const svg = await analyzeSvg(url, o, d, signal);
    if (svg) return svg;
  }
  try {
    const size = await d.loadImage(url, o.timeoutMs, signal);
    // Cross-origin SVG without readable source: Chrome may fall back to a default size.
    const confidence: DimensionConfidence = isSvgUrl(url) ? 'estimated' : 'confirmed';
    return { url, width: size.width, height: size.height, confidence, accessible: 'accessible', previewable: true, error: null };
  } catch (error) {
    const code = error instanceof Error ? error.message : 'errLoadFailed';
    if (code === 'cancelled') return { url };
    const detail = code === 'errLoadFailed' ? await httpStatusHint(url, d, o) : code;
    return { url, accessible: 'inaccessible', previewable: false, error: detail };
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** dHash (9×8 grayscale differences) + transparency sampling. Requires an untainted decode. */
async function perceptualInfo(blob: Blob): Promise<{ hash?: string; transparent?: boolean }> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return {};
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(9, 8);
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) return {};
    g.drawImage(bitmap, 0, 0, 9, 8);
    const px = g.getImageData(0, 0, 9, 8).data;
    let bits = '';
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const i = (y * 9 + x) * 4;
        const j = i + 4;
        const l = px[i]! * 0.299 + px[i + 1]! * 0.587 + px[i + 2]! * 0.114;
        const r = px[j]! * 0.299 + px[j + 1]! * 0.587 + px[j + 2]! * 0.114;
        bits += l > r ? '1' : '0';
      }
    }
    let hash = '';
    for (let k = 0; k < 64; k += 4) hash += parseInt(bits.slice(k, k + 4), 2).toString(16);
    const sample = new OffscreenCanvas(32, 32);
    const sg = sample.getContext('2d', { willReadFrequently: true });
    let transparent = false;
    if (sg) {
      sg.drawImage(bitmap, 0, 0, 32, 32);
      const data = sg.getImageData(0, 0, 32, 32).data;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i]! < 250) {
          transparent = true;
          break;
        }
      }
    }
    return { hash, transparent };
  } finally {
    bitmap.close();
  }
}

/**
 * Optional content analysis (spec §28): downloads the bytes the page can read (CORS applies),
 * computes SHA-256, sniffs the real format, detects animation/transparency.
 */
export async function analyzeContent(url: string, o: AnalyzerOptions, d: AnalyzerDeps, signal: AbortSignal): Promise<AnalysisUpdate> {
  try {
    const response = await withTimeout(d.fetch(url, { signal, credentials: isSameOrigin(url, d.pageOrigin) ? 'same-origin' : 'omit' }), o.timeoutMs, 'errTimeout');
    if (!response.ok) return { url, error: `errHttp:${response.status}` };
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > o.maxContentBytes) return { url, fileSize: length, error: 'errContentTooLarge' };
    const blob = await response.blob();
    if (blob.size > o.maxContentBytes) return { url, fileSize: blob.size, error: 'errContentTooLarge' };
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const format = sniffFormat(bytes);
    const update: AnalysisUpdate = { url, fileSize: bytes.length, contentHash: await sha256Hex(bytes) };
    if (format !== 'unknown') {
      update.mimeType = mimeForFormat(format);
      update.mimeSource = 'content';
    }
    if (format === 'gif') update.animated = isAnimatedGif(bytes);
    else if (format === 'webp') update.animated = isAnimatedWebp(bytes);
    else if (format === 'apng') update.animated = true;
    else if (format !== 'unknown') update.animated = false;
    if (format === 'jpeg') update.transparent = false;
    else if (format !== 'svg' && format !== 'unknown') {
      try {
        const p = await perceptualInfo(blob);
        if (p.hash) update.perceptualHash = p.hash;
        if (p.transparent !== undefined) update.transparent = p.transparent;
      } catch {
        /* decode not possible in this context */
      }
    }
    return update;
  } catch (error) {
    const msg = error instanceof Error ? error.message : '';
    // A failed fetch for a cross-origin URL is almost always CORS: the image itself may still be fine.
    return { url, error: msg === 'errTimeout' ? 'errTimeout' : isSameOrigin(url, d.pageOrigin) || isDataUrl(url) ? 'errContentFailed' : 'errCorsContent' };
  }
}

