// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScanStateStore, newScanState, type StorageArea } from '../../src/background/state-store';
import { ScanRunner } from '../../src/content/scan-runner';
import type { ImageLoader } from '../../src/content/dimension-analyzer';
import { sanitizeAnalysis, sanitizeDiscovery, type ContentEvent, type ScanMode, type ScanState } from '../../src/shared/messages';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../../src/shared/models/extension-settings';
import type { RawDiscovery } from '../../src/shared/models/image-resource';

export const ROOT = join(__dirname, '..', '..');
export const MAIN = 'http://127.0.0.1:8080';
export const OTHER = 'http://127.0.0.1:8081';

/** Loads test-pages/index.html into the jsdom document (scripts are not executed). */
export function loadTestPage(): void {
  const html = readFileSync(join(ROOT, 'test-pages', 'index.html'), 'utf8').replaceAll('{{OTHER_ORIGIN}}', OTHER);
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.documentElement.innerHTML = parsed.documentElement.innerHTML;
  // jsdom does not fetch <link rel=stylesheet>: inline the same CSS so CSSOM and computed styles work.
  const style = document.createElement('style');
  style.textContent = readFileSync(join(ROOT, 'test-pages', 'styles.css'), 'utf8');
  document.head.append(style);
}

/** Real sizes of the test files, derived from the server routes (no image decoding in jsdom). */
export function sizeFromUrl(url: string): { width: number; height: number } | null {
  if (url.startsWith('data:image/png')) return { width: 8, height: 8 };
  if (url.startsWith('data:image/svg')) return { width: 64, height: 64 };
  const u = new URL(url);
  if (u.pathname === '/cdn/landscape') {
    const map: Record<string, [number, number]> = { 640: [640, 360], 1280: [1280, 720], 1920: [1920, 1080], 3840: [3840, 2160] };
    const v = map[u.searchParams.get('w') ?? ''];
    return v ? { width: v[0], height: v[1] } : null;
  }
  if (u.pathname === '/endpoint/photo') return { width: 800, height: 800 };
  const known: Record<string, [number, number]> = {
    'background-1x.png': [1200, 600], 'background-2x.png': [2400, 1200], 'tiny-1x1.webp': [1, 1],
    'animated-200x100.gif': [200, 100], 'static-120x80.gif': [120, 80], 'logo-480x240.svg': [480, 240], 'viewbox-only.svg': [300, 150],
  };
  const name = u.pathname.split('/').pop() ?? '';
  if (known[name]) return { width: known[name][0], height: known[name][1] };
  const m = /(\d+)x(\d+)\.(png|gif|webp|svg)$/.exec(name);
  if (m && /^\/images\//.test(u.pathname)) return { width: Number(m[1]), height: Number(m[2]) };
  return null;
}

export const fakeLoader: ImageLoader = async (url) => {
  const size = sizeFromUrl(url);
  if (!size) throw new Error('errLoadFailed');
  return size;
};

/** Fake fetch with browser-like CORS: same origin files are served, other origins fail. */
export const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    const b64 = /;base64$/.test(url.slice(0, comma));
    const bytes = b64 ? Buffer.from(url.slice(comma + 1), 'base64') : Buffer.from(decodeURIComponent(url.slice(comma + 1)));
    return new Response(bytes, { status: 200, headers: { 'content-type': url.slice(5, url.indexOf(';')) } });
  }
  const u = new URL(url);
  if (u.origin !== MAIN) throw new TypeError('Failed to fetch (CORS)');
  if (u.pathname === '/error500.png') return new Response('boom', { status: 500 });
  try {
    const body = readFileSync(join(ROOT, 'test-pages', decodeURIComponent(u.pathname)));
    return new Response(init?.method === 'HEAD' ? null : body, { status: 200 });
  } catch {
    return new Response(null, { status: 404 });
  }
};

export class MemoryStorage implements StorageArea {
  data: Record<string, unknown> = {};
  async get(keys: string | string[] | null) {
    if (keys === null) return { ...this.data };
    const list = Array.isArray(keys) ? keys : [keys];
    return Object.fromEntries(list.filter((k) => k in this.data).map((k) => [k, this.data[k]]));
  }
  async set(items: Record<string, unknown>) {
    Object.assign(this.data, JSON.parse(JSON.stringify(items)));
  }
  async remove(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete this.data[k];
  }
}

export interface RunResult {
  state: ScanState;
  events: ContentEvent[];
  limitations: string[];
  runner: ScanRunner;
}

/**
 * Runs the real content-side ScanRunner and feeds its messages through the same validation and
 * merging code as the service worker.
 */
export async function runScan(mode: ScanMode, patch: Partial<ExtensionSettings> = {}, during?: (runner: ScanRunner) => void | Promise<void>): Promise<RunResult> {
  const settings: ExtensionSettings = { ...DEFAULT_SETTINGS, analysisTimeoutMs: 2000, observerDurationMs: 200, ...patch };
  const store = new ScanStateStore(new MemoryStorage());
  const state = newScanState(1, 'scan1', mode);
  state.pageUrl = `${MAIN}/`;
  store.set(state);
  const events: ContentEvent[] = [];
  let limitations: string[] = [];
  const maxData = settings.maxInlinePayloadBytes * 2;
  const runner = new ScanRunner({ scanId: 'scan1', mode, settings }, {
    win: window,
    doc: document,
    loadImage: fakeLoader,
    fetch: fakeFetch,
    pageOrigin: MAIN,
    send: (e) => {
      events.push(e);
      if (e.type === 'IMAGE_DISCOVERED') {
        const items = e.items.map((i) => sanitizeDiscovery(i, maxData)).filter((i): i is RawDiscovery => i !== null);
        store.addDiscoveries(1, items, { pageUrl: `${MAIN}/`, pageTitle: 'test', frameUrl: `${MAIN}/`, frameId: 0, frameType: 'main' });
      } else if (e.type === 'IMAGE_ANALYZED') {
        store.applyAnalysis(1, e.updates.map((u) => sanitizeAnalysis(u, maxData)).filter((u) => u !== null));
      } else if (e.type === 'CS_SCAN_DONE') {
        limitations = e.limitations;
      }
    },
  });
  const done = runner.run();
  if (during) await during(runner);
  await done;
  return { state: (await store.get(1))!, events, limitations, runner };
}

export function byFile(state: ScanState, fragment: string) {
  return state.resources.filter((r) => r.url.includes(fragment));
}
