// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { cleanMime, isImageMime } from '../shared/utils/mime-utils';
import type { ScanContext } from './scan-context';

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico|tiff?|jxl|heic|apng)(?:$|[?#])/i;
const NON_IMAGE_INITIATORS = new Set(['script', 'xmlhttprequest', 'fetch', 'beacon', 'navigation', 'iframe', 'link', 'video', 'audio', 'track', 'other', 'early-hints']);

type TimingEntry = PerformanceResourceTiming & { contentType?: string; responseStatus?: number };

/** Does this Resource Timing entry probably describe an image? */
export function isImageEntry(e: TimingEntry, includeIcons: boolean): boolean {
  if (e.contentType && isImageMime(e.contentType)) {
    return includeIcons || !/icon/.test(cleanMime(e.contentType));
  }
  if (e.initiatorType === 'img' || e.initiatorType === 'image' || e.initiatorType === 'input') return true;
  if (e.initiatorType === 'css') return IMAGE_EXT.test(e.name) || !/\.(woff2?|ttf|otf|eot|css)(?:$|[?#])/i.test(e.name);
  if (NON_IMAGE_INITIATORS.has(e.initiatorType) && !IMAGE_EXT.test(e.name)) return false;
  return IMAGE_EXT.test(e.name);
}

/** Emits one discovery per image-like Resource Timing entry (with file size when exposed). */
export function emitTimingEntry(e: TimingEntry, ctx: ScanContext): void {
  if (!/^https?:/i.test(e.name)) return;
  if (e.responseStatus !== undefined && e.responseStatus >= 400) {
    ctx.log('debug', 'logTimingHttpError', `HTTP ${e.responseStatus}`, 'performance', e.name);
    return;
  }
  const d: Parameters<ScanContext['emit']>[1] = { source: 'PERFORMANCE', discoveredFrom: `performance:${e.initiatorType || 'resource'}`, visible: false, loaded: true };
  // decodedBodySize is 0 for cross-origin resources without Timing-Allow-Origin: then unknown.
  if (e.decodedBodySize > 0) d.fileSize = e.decodedBodySize;
  if (e.contentType && isImageMime(e.contentType)) {
    d.mimeType = cleanMime(e.contentType);
    d.mimeSource = 'network';
  }
  ctx.emit(e.name, d);
}

export function scanPerformance(win: Window, ctx: ScanContext, includeIcons: boolean): number {
  const perf = win.performance;
  if (!perf?.getEntriesByType) {
    ctx.limitation('limitNoResourceTiming');
    return 0;
  }
  const entries = perf.getEntriesByType('resource') as TimingEntry[];
  let count = 0;
  for (const e of entries) {
    if (isImageEntry(e, includeIcons)) {
      emitTimingEntry(e, ctx);
      count++;
    }
  }
  // The buffer holds 250 entries by default: older resources may have been dropped by the page.
  if (entries.length >= 250) ctx.limitation('limitResourceTimingBuffer');
  return count;
}

/** Watches new Resource Timing entries during a deep scan. Returns a disconnect function. */
export function observePerformance(win: Window, ctx: ScanContext, includeIcons: boolean): () => void {
  const Ctor = (win as Window & { PerformanceObserver?: typeof PerformanceObserver }).PerformanceObserver;
  if (typeof Ctor !== 'function') return () => undefined;
  try {
    const observer = new Ctor((list: PerformanceObserverEntryList) => {
      for (const e of list.getEntries() as TimingEntry[]) if (isImageEntry(e, includeIcons)) emitTimingEntry(e, ctx);
    });
    observer.observe({ type: 'resource', buffered: false });
    return () => observer.disconnect();
  } catch {
    return () => undefined;
  }
}
