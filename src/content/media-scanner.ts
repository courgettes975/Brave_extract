// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * In-page media collector. It is injected with chrome.scripting.executeScript({ func }), so it MUST be
 * fully self-contained (no imports, no outer variables). It only collects raw facts; classification,
 * filtering and validation happen in the service worker (media-utils.ts).
 */
import type { RawMedia } from '../shared/utils/media-utils';

export interface MediaScanResult {
  frameUrl: string;
  pageTitle: string;
  items: RawMedia[];
}

export function scanMediaInPage(): MediaScanResult {
  const items: RawMedia[] = [];
  const LIMIT = 400;
  const abs = (value: string | null | undefined): string => {
    if (!value) return '';
    try {
      return new URL(value, document.baseURI).href;
    } catch {
      return '';
    }
  };
  const push = (item: RawMedia): void => {
    if (item.url && items.length < LIMIT) items.push(item);
  };
  const num = (v: number): number | undefined => (Number.isFinite(v) && v > 0 ? v : undefined);

  // 1. <video> and <audio> elements, with their <source> children.
  document.querySelectorAll<HTMLMediaElement>('video, audio').forEach((el) => {
    const tag = el.tagName.toLowerCase();
    const video = el as HTMLVideoElement;
    const title = (el.getAttribute('title') || el.getAttribute('aria-label') || '').trim();
    const base = {
      hint: tag,
      durationSec: num(el.duration),
      width: tag === 'video' ? num(video.videoWidth) : undefined,
      height: tag === 'video' ? num(video.videoHeight) : undefined,
      title: title || undefined,
    };
    const current = abs(el.currentSrc || el.getAttribute('src'));
    if (current) push({ url: current, source: 'element', ...base });
    el.querySelectorAll<HTMLSourceElement>('source[src]').forEach((s) => {
      const url = abs(s.getAttribute('src'));
      if (url) push({ url, source: 'source-tag', mimeType: s.getAttribute('type') || undefined, ...base });
    });
  });

  // 2. Direct links to media files (podcast pages, download lists).
  document.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    if (items.length >= LIMIT) return;
    const url = abs(a.getAttribute('href'));
    if (/^https?:/i.test(url)) push({ url, source: 'link', title: (a.textContent || '').trim().slice(0, 120) || undefined });
  });

  // 3. Open Graph / Twitter metadata.
  document.querySelectorAll<HTMLMetaElement>('meta[property], meta[name]').forEach((m) => {
    const key = (m.getAttribute('property') || m.getAttribute('name') || '').toLowerCase();
    if (!/^(og:(video|audio)(:(url|secure_url))?|twitter:player:stream)$/.test(key)) return;
    const url = abs(m.getAttribute('content'));
    if (url) push({ url, source: 'meta', hint: key.includes('audio') ? 'audio' : 'video' });
  });

  // 4. Resource Timing: media files the page already requested (no extra network request).
  try {
    for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
      if (items.length >= LIMIT) break;
      push({ url: entry.name, source: 'timing', hint: entry.initiatorType });
    }
  } catch {
    /* Resource Timing unavailable */
  }

  return { frameUrl: location.href, pageTitle: document.title, items };
}
