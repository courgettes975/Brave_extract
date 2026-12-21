// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, sanitizeFilters, sanitizeSettings } from '../../src/shared/models/extension-settings';
import { sanitizeAnalysis, sanitizeDiscovery, validateContentEvent, validateUiRequest } from '../../src/shared/messages';
import { appendLog, buildDiagnostic } from '../../src/shared/services/logger';
import { Mutex, sleep, TaskPool, throttle } from '../../src/shared/utils/concurrency-utils';
import { mapInjectionError, isRestrictedUrl } from '../../src/background/scan-orchestrator';
import { messageName } from '../../src/shared/utils/i18n';

describe('settings validation', () => {
  it('fills defaults and clamps values', () => {
    const s = sanitizeSettings({ maxConcurrentDownloads: 500, theme: 'neon', autoScroll: 'yes', fileNameTemplate: '' });
    expect(s.maxConcurrentDownloads).toBe(10);
    expect(s.theme).toBe('system');
    expect(s.autoScroll).toBe(false);
    expect(s.fileNameTemplate).toBe(DEFAULT_SETTINGS.fileNameTemplate);
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  });
  it('defaults are safe: no auto-scroll, no debugger, no network capture, no canvas', () => {
    expect(DEFAULT_SETTINGS.autoScroll).toBe(false);
    expect(DEFAULT_SETTINGS.useDebugger).toBe(false);
    expect(DEFAULT_SETTINGS.useWebRequest).toBe(false);
    expect(DEFAULT_SETTINGS.detectCanvas).toBe(false);
    expect(DEFAULT_SETTINGS.maxConcurrentDownloads).toBeGreaterThanOrEqual(3);
    expect(DEFAULT_SETTINGS.maxConcurrentDownloads).toBeLessThanOrEqual(5);
  });
  it('filters drop unknown formats', () => {
    expect(sanitizeFilters({ formats: ['jpeg', 'exe', 42] }).formats).toEqual(['jpeg']);
  });
});

describe('message validation (untrusted page data)', () => {
  it('rejects malformed UI requests', () => {
    expect(validateUiRequest({ type: 'START_QUICK_SCAN', tabId: 3 })).not.toBeNull();
    expect(validateUiRequest({ type: 'START_QUICK_SCAN', tabId: -1 })).toBeNull();
    expect(validateUiRequest({ type: 'NOPE' })).toBeNull();
    expect(validateUiRequest({ type: 'UPDATE_SELECTION', tabId: 1, ids: 'x', mode: 'set' })).toBeNull();
    expect(validateUiRequest({ type: 'UPDATE_SELECTION', tabId: 1, ids: ['a'], mode: 'boom' })).toBeNull();
    expect(validateUiRequest(null)).toBeNull();
  });
  it('sanitises discoveries: schemes, sizes, unknown fields', () => {
    expect(sanitizeDiscovery({ url: 'javascript:alert(1)', source: 'DOM' }, 1000)).toBeNull();
    expect(sanitizeDiscovery({ url: 'https://e.com/a.png', source: 'EVIL' }, 1000)).toBeNull();
    expect(sanitizeDiscovery({ url: `data:image/png;base64,${'A'.repeat(2000)}`, source: 'DOM' }, 1000)).toBeNull();
    const d = sanitizeDiscovery({ url: 'https://e.com/a.png', source: 'DOM', discoveredFrom: 'x'.repeat(500), confirmedWidth: -5, declaredWidth: 1e12, mimeType: 'text/html', mimeSource: 'network', evil: () => 1 }, 1000)!;
    expect(d.discoveredFrom).toHaveLength(200);
    expect(d.confirmedWidth).toBeUndefined();
    expect(d.declaredWidth).toBeUndefined();
    expect(d.mimeType).toBeUndefined();
    expect('evil' in d).toBe(false);
  });
  it('sanitises analysis updates', () => {
    const u = sanitizeAnalysis({ url: 'https://e.com/a.png', width: 100, height: 50, confidence: 'confirmed', contentHash: 'zz<script>', error: 'errHttp:404' }, 1000)!;
    expect(u).toMatchObject({ width: 100, height: 50, confidence: 'confirmed', error: 'errHttp:404' });
    expect(u.contentHash).toBeUndefined();
  });
  it('rejects oversized or malformed content events', () => {
    expect(validateContentEvent({ type: 'IMAGE_DISCOVERED', scanId: 's', items: new Array(6000).fill({}) })).toBeNull();
    expect(validateContentEvent({ type: 'IMAGE_DISCOVERED', scanId: 's', items: [] })).not.toBeNull();
    expect(validateContentEvent({ type: 'CS_SCAN_DONE' })).toBeNull();
  });
});

describe('restricted pages', () => {
  it('maps browser restrictions to explanatory messages', () => {
    expect(isRestrictedUrl('chrome://settings')).toBe('errRestrictedPage');
    expect(isRestrictedUrl('edge://extensions')).toBe('errRestrictedPage');
    expect(isRestrictedUrl('https://chromewebstore.google.com/detail/x')).toBe('errWebStore');
    expect(isRestrictedUrl('https://example.com')).toBeNull();
    expect(mapInjectionError('Cannot access a chrome:// URL')).toBe('errRestrictedPage');
    expect(mapInjectionError('The extensions gallery cannot be scripted.')).toBe('errWebStore');
    expect(mapInjectionError('Cannot access contents of the page. Extension manifest must request permission to access the respective host.')).toBe('errNoPermission');
    expect(mapInjectionError('No tab with id: 12.')).toBe('errTabClosed');
    expect(mapInjectionError('weird')).toBe('errInjectionFailed');
  });
});

describe('diagnostics never leak secrets', () => {
  it('redacts tokens and cookies in log entries', () => {
    const log = appendLog([], [{ time: 1, level: 'error', code: 'x', message: 'failed https://e.com/a.jpg?token=SECRET123 cookie=abc', url: 'https://e.com/b.jpg?sig=SIG999' }], 'info');
    const text = buildDiagnostic({ extensionVersion: '1', userAgent: 'ua', pageOrigin: 'https://e.com', settings: {}, stats: {}, permissions: {}, log });
    expect(text).not.toContain('SECRET123');
    expect(text).not.toContain('SIG999');
    expect(text).not.toContain('cookie=abc');
  });
  it('respects the log level threshold (debug off by default)', () => {
    expect(appendLog([], [{ time: 1, level: 'debug', code: 'd', message: 'x' }], DEFAULT_SETTINGS.logLevel)).toHaveLength(0);
  });
});

describe('concurrency', () => {
  it('TaskPool never exceeds the limit and survives failing tasks', async () => {
    let running = 0;
    let peak = 0;
    const pool = new TaskPool<number>(async (n) => {
      running++;
      peak = Math.max(peak, running);
      await sleep(5);
      running--;
      if (n % 7 === 0) throw new Error('boom');
    }, 3);
    pool.push(...Array.from({ length: 40 }, (_, i) => i));
    await pool.whenIdle();
    expect(peak).toBe(3);
    expect(pool.progress).toEqual({ done: 40, total: 40, failed: 6 });
  });
  it('TaskPool pause / resume / cancel', async () => {
    const done: number[] = [];
    const pool = new TaskPool<number>(async (n, signal) => {
      await sleep(10, signal);
      done.push(n);
    }, 2);
    pool.push(...Array.from({ length: 20 }, (_, i) => i));
    await sleep(15);
    pool.pause();
    await sleep(40);
    const whilePaused = done.length;
    await sleep(40);
    expect(done.length).toBe(whilePaused);
    pool.resume();
    await sleep(25);
    pool.cancel();
    await pool.whenIdle();
    expect(done.length).toBeLessThan(20);
    expect(pool.isCancelled).toBe(true);
  });
  it('Mutex serialises and throttle delivers the last call', async () => {
    const m = new Mutex();
    const order: number[] = [];
    await Promise.all([1, 2, 3].map((n) => m.run(async () => {
      await sleep(5 - n);
      order.push(n);
    })));
    expect(order).toEqual([1, 2, 3]);
    const calls: number[] = [];
    const th = throttle((n: number) => calls.push(n), 30);
    th(1);
    th(2);
    th(3);
    await sleep(60);
    expect(calls).toEqual([1, 3]);
  });
});

describe('i18n', () => {
  const root = join(__dirname, '..', '..');
  const fr = JSON.parse(readFileSync(join(root, '_locales/fr/messages.json'), 'utf8')) as Record<string, { message: string }>;
  const en = JSON.parse(readFileSync(join(root, '_locales/en/messages.json'), 'utf8')) as Record<string, { message: string }>;
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
  const sources = files(join(root, 'src')).map((p) => readFileSync(p, 'utf8')).join('\n') + readFileSync(join(root, 'manifest.json'), 'utf8');

  it('French and English have the same keys and no empty or $ messages', () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
    // Chrome refuses to load an extension whose message names contain other characters.
    for (const k of Object.keys(fr)) expect(/^[A-Za-z0-9_]+$/.test(k), k).toBe(true);
    for (const [k, v] of Object.entries(fr)) {
      expect(v.message.length, k).toBeGreaterThan(0);
      expect(v.message.includes('$'), k).toBe(false);
    }
  });
  it('every literal key used in the code exists', () => {
    const keys = new Set<string>();
    for (const m of sources.matchAll(/\bt\('([A-Za-z0-9_-]+)'/g)) keys.add(m[1]!);
    for (const m of sources.matchAll(/data-i18n(?:-[a-z-]+)?="([A-Za-z0-9_-]+)"/g)) keys.add(m[1]!);
    for (const m of sources.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) keys.add(m[1]!);
    for (const m of sources.matchAll(/'((?:err|limit|trackingReason|preset)[A-Z][A-Za-z0-9]+)'/g)) keys.add(m[1]!);
    const missing = [...keys].filter((k) => !(messageName(k) in fr));
    expect(missing).toEqual([]);
  });
  it('dynamic key families are complete', () => {
    const families: Record<string, string[]> = {
      phase_: ['inject', 'discover', 'observe', 'scroll', 'network', 'analyze', 'content', 'done'],
      status_: ['idle', 'starting', 'scanning', 'analyzing', 'paused', 'completed', 'stopped', 'error'],
      confidence_: ['confirmed', 'declared', 'estimated', 'unknown'],
      access_: ['accessible', 'inaccessible', 'unknown'],
      frame_: ['main', 'same-origin', 'cross-origin'],
      groupReason_: ['exact', 'normalized', 'cdn-params', 'srcset', 'content-hash', 'single'],
      filter_: ['hideDuplicates', 'hideSmallIcons', 'hideFavicons', 'hideTracking', 'onlyVisible', 'onlyAccessible', 'onlyKnownDimensions', 'hideDataUrls', 'hideSvg', 'hideAnimatedGif', 'hideTransparent'],
      format_: ['jpeg', 'png', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico', 'other'],
      sort_: ['order', 'width-asc', 'width-desc', 'height-asc', 'height-desc', 'pixels-asc', 'pixels-desc', 'name-asc', 'name-desc', 'format', 'ratio', 'source', 'url', 'size-asc', 'size-desc'],
    };
    for (const [prefix, values] of Object.entries(families)) for (const v of values) expect(messageName(prefix + v) in fr, prefix + v).toBe(true);
  });
});
