// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/** Detection and direct download of audio/video files of a tab (service worker side). */
import { scanMediaInPage, type MediaScanResult } from '../content/media-scanner';
import { classifyMedia, mediaDownloadPath, sanitizeRawMedia, type MediaItem, type RawMedia } from '../shared/utils/media-utils';

export interface MediaScanState {
  tabId: number;
  pageUrl: string;
  pageTitle: string;
  items: MediaItem[];
  scannedAt: number;
}

export interface MediaDeps {
  getTab(tabId: number): Promise<{ url?: string; title?: string }>;
  restrictedReason(url: string | undefined): string | null;
  mapError(message: string, url?: string): string;
  runScan(tabId: number): Promise<{ frameId: number; result: unknown }[]>;
  download(options: { url: string; filename: string }): Promise<number>;
  load(tabId: number): Promise<MediaScanState | null>;
  save(state: MediaScanState): Promise<void>;
  now(): number;
}

/** Real dependencies on top of chrome.* (kept here so the class itself stays testable). */
export function chromeMediaDeps(restrictedReason: MediaDeps['restrictedReason'], mapError: MediaDeps['mapError']): MediaDeps {
  const key = (tabId: number): string => `media:${tabId}`;
  return {
    getTab: (tabId) => chrome.tabs.get(tabId),
    restrictedReason,
    mapError,
    runScan: async (tabId) => {
      const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: scanMediaInPage });
      return results.map((r) => ({ frameId: r.frameId, result: r.result }));
    },
    download: (o) => chrome.downloads.download({ url: o.url, filename: o.filename, conflictAction: 'uniquify', saveAs: false }),
    load: async (tabId) => ((await chrome.storage.session.get(key(tabId)))[key(tabId)] as MediaScanState | undefined) ?? null,
    save: (state) => chrome.storage.session.set({ [key(state.tabId)]: state }),
    now: () => Date.now(),
  };
}

function frameItems(result: unknown): { title: string; raw: RawMedia[] } {
  if (typeof result !== 'object' || result === null) return { title: '', raw: [] };
  const r = result as Partial<MediaScanResult>;
  const list = Array.isArray(r.items) ? r.items.slice(0, 1000) : [];
  const raw = list.map((i) => sanitizeRawMedia(i)).filter((i): i is RawMedia => i !== null);
  return { title: typeof r.pageTitle === 'string' ? r.pageTitle.slice(0, 200) : '', raw };
}

export class MediaService {
  constructor(private readonly deps: MediaDeps) {}

  async scan(tabId: number): Promise<MediaScanState> {
    const tab = await this.deps.getTab(tabId).catch(() => {
      throw new Error('errTabClosed');
    });
    const restricted = this.deps.restrictedReason(tab.url);
    if (restricted) throw new Error(restricted);
    let frames: { frameId: number; result: unknown }[];
    try {
      frames = await this.deps.runScan(tabId);
    } catch (error) {
      throw new Error(this.deps.mapError(error instanceof Error ? error.message : String(error), tab.url), { cause: error });
    }
    const raw: RawMedia[] = [];
    let title = tab.title ?? '';
    for (const frame of frames) {
      const parsed = frameItems(frame.result);
      if (frame.frameId === 0 && parsed.title) title = parsed.title;
      raw.push(...parsed.raw);
    }
    const state: MediaScanState = { tabId, pageUrl: tab.url ?? '', pageTitle: title, items: classifyMedia(raw), scannedAt: this.deps.now() };
    await this.deps.save(state);
    return state;
  }

  /** Downloads only files found by the last scan of this tab (the UI never chooses arbitrary URLs). */
  async download(tabId: number, urls: string[]): Promise<{ started: number; failed: number }> {
    const state = await this.deps.load(tabId);
    if (!state) throw new Error('errNoScan');
    const wanted = new Set(urls);
    const items = state.items.filter((i) => wanted.has(i.url) && i.downloadable);
    if (items.length === 0) throw new Error('errNothingToDownload');
    let started = 0;
    let failed = 0;
    for (const item of items) {
      try {
        await this.deps.download({ url: item.url, filename: mediaDownloadPath(item, state.pageUrl) });
        started++;
      } catch {
        failed++;
      }
    }
    return { started, failed };
  }
}
