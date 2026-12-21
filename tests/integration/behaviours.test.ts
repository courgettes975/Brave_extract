// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://127.0.0.1:8080/"}
import { describe, expect, it } from 'vitest';
import { autoScroll } from '../../src/content/auto-scroller';
import { ControlledMutationObserver } from '../../src/content/mutation-observer';
import { parseSvgDimensions } from '../../src/content/dimension-analyzer';
import { collectJsonLdImages } from '../../src/content/metadata-scanner';
import { computeGroups } from '../../src/shared/services/deduplication-service';
import { applyFilters, sortResources } from '../../src/shared/services/filtering-service';
import { DEFAULT_FILTERS } from '../../src/shared/models/extension-settings';
import { MAIN, runScan } from './harness';

function fakeScrollWindow(pageHeight: number, growBy = 0, maxHeight = pageHeight) {
  let y = 0;
  let height = pageHeight;
  const calls: number[] = [];
  const win = {
    get scrollX() { return 0; },
    get scrollY() { return y; },
    innerHeight: 800,
    document: { scrollingElement: { get scrollHeight() { return height; } }, documentElement: {} },
    scrollTo(o: { top: number }) {
      y = Math.max(0, Math.min(o.top, height - 800));
      calls.push(y);
      if (y + 800 >= height - 2 && height < maxHeight) height = Math.min(maxHeight, height + growBy); // infinite scroll
    },
  } as unknown as Window;
  return { win, calls, get y() { return y; } };
}

describe('automatic scrolling', () => {
  it('scrolls progressively to the end, then restores the initial position', async () => {
    const f = fakeScrollWindow(4000);
    const r = await autoScroll(f.win, { stepPx: 1000, delayMs: 5, maxDurationMs: 5000, maxSteps: 50, restorePosition: true }, new AbortController().signal);
    expect(r.reason).toBe('end');
    expect(f.calls.slice(0, 3)).toEqual([1000, 2000, 3000]);
    expect(f.y).toBe(0);
  });
  it('stops infinite scroll pages at the step limit', async () => {
    const f = fakeScrollWindow(2000, 2000, 1e9);
    const r = await autoScroll(f.win, { stepPx: 1000, delayMs: 1, maxDurationMs: 10000, maxSteps: 12, restorePosition: false }, new AbortController().signal);
    expect(r.reason).toBe('max-steps');
    expect(r.steps).toBe(12);
  });
  it('stops at the max duration and can be cancelled', async () => {
    const f = fakeScrollWindow(1e9);
    const r = await autoScroll(f.win, { stepPx: 100, delayMs: 20, maxDurationMs: 100, maxSteps: 1000, restorePosition: true }, new AbortController().signal);
    expect(r.reason).toBe('max-duration');
    const c = new AbortController();
    setTimeout(() => c.abort(), 30);
    const r2 = await autoScroll(fakeScrollWindow(1e9).win, { stepPx: 100, delayMs: 10, maxDurationMs: 10000, maxSteps: 1000, restorePosition: true }, c.signal);
    expect(r2.reason).toBe('cancelled');
  });
});

describe('ControlledMutationObserver', () => {
  it('delivers new elements in batches and stops after the duration', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const seen: Element[] = [];
    const obs = new ControlledMutationObserver(document.body, (els) => seen.push(...els), { durationMs: 150, maxRecords: 1000, debounceMs: 20 });
    obs.start();
    document.getElementById('root')!.innerHTML = '<p><img src="a.png"></p>';
    await obs.done;
    expect(obs.stopReason).toBe('duration');
    expect(seen.some((e) => e.tagName === 'IMG')).toBe(true);
    document.getElementById('root')!.innerHTML = '<img src="late.png">';
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.some((e) => e.getAttribute('src') === 'late.png')).toBe(false);
  });
  it('protects against excessive volumes', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const obs = new ControlledMutationObserver(document.body, () => undefined, { durationMs: 10000, maxRecords: 50 });
    obs.start();
    const root = document.getElementById('root')!;
    for (let i = 0; i < 200; i++) root.append(document.createElement('span'));
    await new Promise((r) => setTimeout(r, 20));
    expect(obs.stopReason).toBe('limit');
  });
});

describe('parsers', () => {
  it('SVG intrinsic dimensions', () => {
    expect(parseSvgDimensions('<svg width="480" height="240"></svg>')).toEqual({ width: 480, height: 240, basis: 'attributes' });
    expect(parseSvgDimensions('<?xml version="1.0"?><svg viewBox="0 0 160 90"/>')).toEqual({ width: 160, height: 90, basis: 'viewBox' });
    expect(parseSvgDimensions('<svg width="2in" height="1in"/>')).toEqual({ width: 192, height: 96, basis: 'attributes' });
    expect(parseSvgDimensions('<svg width="100%" height="100%"/>')).toBeNull();
    expect(parseSvgDimensions('<svg width="300" viewBox="0 0 30 10"/>')).toEqual({ width: 300, height: 100, basis: 'attributes' });
  });
  it('JSON-LD: string, array, ImageObject, nested structures', () => {
    const r = collectJsonLdImages({ '@graph': [{ image: 'a.jpg' }, { image: ['b.jpg', { '@type': 'ImageObject', contentUrl: 'c.jpg', width: { value: 10 }, height: '20' }] }, { publisher: { logo: { url: 'd.png' } } }, { thumbnailUrl: 'e.jpg', name: 'x' }] });
    expect(r.map((i) => i.url)).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.png', 'e.jpg']);
    expect(r[2]).toMatchObject({ width: 10, height: 20 });
  });
});

describe('scale: thousands of simulated images', () => {
  it('scans 2 500 img elements with srcset (10 000 URLs) and filters them quickly', async () => {
    const rows: string[] = [];
    for (let i = 0; i < 2500; i++) {
      rows.push(`<img src="/images/landscape-640x360.png?id=${i}" srcset="/images/landscape-640x360.png?id=${i} 640w, /images/landscape-1280x720.png?id=${i} 1280w, /images/landscape-1920x1080.png?id=${i} 1920w, /images/landscape-3840x2160.png?id=${i} 3840w">`);
    }
    document.documentElement.innerHTML = `<head></head><body>${rows.join('')}</body>`;
    const t0 = Date.now();
    const { state } = await runScan('quick', { maxConcurrentAnalyses: 32, detectCss: false });
    const scanMs = Date.now() - t0;
    expect(state.resources).toHaveLength(10000);
    expect(state.resources.every((r) => r.dimensionConfidence === 'confirmed')).toBe(true);
    const t1 = Date.now();
    const groups = computeGroups(state.resources);
    const filtered = sortResources(applyFilters(state.resources, groups, { ...DEFAULT_FILTERS, minWidth: 1920, minHeight: 1080, bestQualityOnly: true }, { ratioTolerance: 0.03, smallIconMaxSize: 64 }), 'pixels-desc');
    const filterMs = Date.now() - t1;
    expect(groups).toHaveLength(2500);
    expect(filtered).toHaveLength(2500);
    expect(filtered.every((r) => r.width === 3840)).toBe(true);
    expect(filtered[0]!.url.startsWith(`${MAIN}/images/landscape-3840x2160.png?id=`)).toBe(true);
    // Generous bounds: they catch accidental quadratic behaviour, not micro-performance.
    expect(scanMs).toBeLessThan(30000);
    expect(filterMs).toBeLessThan(3000);
  }, 60000);
});
