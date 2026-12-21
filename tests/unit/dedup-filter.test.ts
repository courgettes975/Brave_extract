// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, type FilterState } from '../../src/shared/models/extension-settings';
import { computeGroups, pickBest } from '../../src/shared/services/deduplication-service';
import { applyFilters, passesDimensions, ratioMatches, sortResources } from '../../src/shared/services/filtering-service';
import { computeOrientation, mergeDiscovery } from '../../src/shared/services/resource-factory';
import { detectTracking } from '../../src/shared/services/tracking-detector';
import { makeResource, resetOrder } from '../helpers';

const opts = { ratioTolerance: 0.03, smallIconMaxSize: 64 };
const f = (patch: Partial<FilterState> = {}): FilterState => ({ ...DEFAULT_FILTERS, hideTracking: false, hideFavicons: false, hideDuplicates: false, ...patch });

beforeEach(() => resetOrder());

describe('ratio and orientation', () => {
  it('computes orientation with square tolerance', () => {
    expect(computeOrientation(1920, 1080)).toBe('landscape');
    expect(computeOrientation(1080, 1920)).toBe('portrait');
    expect(computeOrientation(800, 800)).toBe('square');
    expect(computeOrientation(801, 800, 0.01)).toBe('square');
    expect(computeOrientation(null, 800)).toBe('unknown');
  });
  it('compares ratios with tolerance', () => {
    expect(ratioMatches(1920 / 1080, 16 / 9, 0.03)).toBe(true);
    expect(ratioMatches(1366 / 768, 16 / 9, 0.03)).toBe(true);
    expect(ratioMatches(4 / 3, 16 / 9, 0.03)).toBe(false);
    expect(ratioMatches(null, 1, 0.03)).toBe(false);
  });
});

describe('dimension filters', () => {
  it('requires BOTH minimums and real (not estimated) dimensions', () => {
    const big = makeResource('https://e.com/big.jpg', { width: 3840, height: 2160 });
    const wideButShort = makeResource('https://e.com/wide.jpg', { width: 2000, height: 900 });
    const estimated = makeResource('https://e.com/est.jpg', { descriptorWidth: 4000 });
    const unknown = makeResource('https://e.com/unk.jpg');
    expect(passesDimensions(big, 1920, 1080)).toBe(true);
    expect(passesDimensions(wideButShort, 1920, 1080)).toBe(false);
    expect(estimated.dimensionConfidence).toBe('estimated');
    expect(passesDimensions(estimated, 1920, 0)).toBe(false);
    expect(passesDimensions(unknown, 1, 1)).toBe(false);
    expect(passesDimensions(unknown, 0, 0)).toBe(true);
  });
  it('applies format, orientation, ratio, search and source filters', () => {
    const list = [
      makeResource('https://e.com/a.jpg', { width: 1920, height: 1080 }),
      makeResource('https://e.com/b.png', { width: 1080, height: 1920 }),
      makeResource('https://e.com/c.webp', { width: 800, height: 800, source: 'CSS' }),
      makeResource('https://e.com/d.svg', { width: 480, height: 240, confidence: 'declared' }),
    ];
    const g = computeGroups(list);
    const names = (fs: FilterState) => applyFilters(list, g, fs, opts).map((r) => r.fileName);
    expect(names(f({ formats: ['jpeg'] }))).toEqual(['a.jpg']);
    expect(names(f({ orientation: 'portrait' }))).toEqual(['b.png']);
    expect(names(f({ ratio: '16:9' }))).toEqual(['a.jpg']);
    expect(names(f({ ratio: 'custom', customRatio: 2 }))).toEqual(['d.svg']);
    expect(names(f({ search: 'webp' }))).toEqual(['c.webp']);
    expect(names(f({ sources: ['CSS'] }))).toEqual(['c.webp']);
    expect(names(f({ hideSvg: true }))).toEqual(['a.jpg', 'b.png', 'c.webp']);
    expect(names(f({ minWidth: 1920, minHeight: 1080 }))).toEqual(['a.jpg']);
  });
  it('hides small icons, favicons and probable tracking pixels only when asked', () => {
    const icon = makeResource('https://e.com/favicon.ico', { width: 32, height: 32 });
    const pixel = makeResource('https://e.com/collect/pixel.gif?ev=1', { width: 1, height: 1 });
    const photo = makeResource('https://e.com/photo.jpg', { width: 1200, height: 800 });
    const list = [icon, pixel, photo];
    const g = computeGroups(list);
    expect(icon.isFavicon).toBe(true);
    expect(pixel.isProbablyTracking).toBe(true);
    expect(applyFilters(list, g, f(), opts)).toHaveLength(3);
    expect(applyFilters(list, g, f({ hideSmallIcons: true, hideTracking: true }), opts).map((r) => r.fileName)).toEqual(['photo.jpg']);
    expect(applyFilters(list, g, f({ hideFavicons: true }), opts).map((r) => r.fileName)).toEqual(['pixel.gif', 'photo.jpg']);
  });
});

describe('tracking detection is a probability, not a certainty', () => {
  it('flags 1x1 + measurement URL, not a normal small image', () => {
    const verdict = detectTracking(makeResource('https://www.google-analytics.com/collect?v=1', { width: 1, height: 1 }));
    expect(verdict.probable).toBe(true);
    expect(verdict.reasons).toContain('trackingReason1x1');
    expect(detectTracking(makeResource('https://e.com/thumb.jpg', { width: 50, height: 50 })).probable).toBe(false);
  });
});

describe('deduplication and variant groups', () => {
  it('groups normalized duplicates (level 2)', () => {
    const a = makeResource('https://e.com/img/a.jpg?v=1#x', { width: 100, height: 100 });
    const b = makeResource('http://www.e.com/img/a.jpg', { width: 100, height: 100 });
    const groups = computeGroups([a, b]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.reason).toBe('normalized');
  });
  it('groups CDN variants (level 3) and picks the real best resolution', () => {
    const sizes: [number, number][] = [[640, 360], [1280, 720], [1920, 1080], [2560, 1440], [3840, 2160]];
    const list = sizes.map(([w, h]) => makeResource(`https://cdn.e.com/photo.jpg?w=${w}&q=80`, { width: w, height: h }));
    const groups = computeGroups(list);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.reason).toBe('cdn-params');
    const best = list.find((r) => r.id === groups[0]!.bestId)!;
    expect([best.width, best.height]).toEqual([3840, 2160]);
    // The URL used is the one provided by the site, untouched.
    expect(best.url).toBe('https://cdn.e.com/photo.jpg?w=3840&q=80');
  });
  it('groups srcset candidates of one element', () => {
    const a = makeResource('https://e.com/small.jpg', { elementGroup: 'g1', width: 640, height: 360 });
    const b = makeResource('https://e.com/other-name-large.jpg', { elementGroup: 'g1', width: 1920, height: 1080 });
    const c = makeResource('https://e.com/unrelated.jpg', { width: 3000, height: 2000 });
    const groups = computeGroups([a, b, c]);
    expect(groups).toHaveLength(2);
    const g = groups.find((x) => x.memberIds.includes(a.id))!;
    expect(g.reason).toBe('srcset');
    expect(g.bestId).toBe(b.id);
  });
  it('never designates a best resource from estimates only', () => {
    const a = makeResource('https://e.com/p.jpg?w=640', { descriptorWidth: 640 });
    const b = makeResource('https://e.com/p.jpg?w=3840', { descriptorWidth: 3840 });
    expect(pickBest([a, b])).toEqual({ bestId: null, tie: false });
  });
  it('excludes inaccessible resources and reports ties', () => {
    const a = makeResource('https://e.com/x.jpg?w=1', { width: 4000, height: 3000, accessible: 'inaccessible' });
    const b = makeResource('https://e.com/x.jpg?w=2', { width: 1920, height: 1080 });
    const c = makeResource('https://e.com/x.jpg?w=3', { width: 1080, height: 1920 });
    const result = pickBest([a, b, c]);
    expect(result.bestId).not.toBe(a.id);
    expect(result.tie).toBe(true);
  });
  it('best quality filter keeps only the best of each group, but keeps undecidable groups', () => {
    const v1 = makeResource('https://cdn.e.com/a.jpg?w=640', { width: 640, height: 360 });
    const v2 = makeResource('https://cdn.e.com/a.jpg?w=1920', { width: 1920, height: 1080 });
    const u1 = makeResource('https://cdn.e.com/b.jpg?w=640', { descriptorWidth: 640 });
    const u2 = makeResource('https://cdn.e.com/b.jpg?w=1280', { descriptorWidth: 1280 });
    const list = [v1, v2, u1, u2];
    const shown = applyFilters(list, computeGroups(list), f({ bestQualityOnly: true }), opts).map((r) => r.id);
    expect(shown).toEqual([v2.id, u1.id, u2.id]);
  });
  it('merges several reports of the same URL (level 1) keeping all sources', () => {
    const r = makeResource('https://e.com/a.jpg');
    mergeDiscovery(r, { url: r.url, source: 'CSS', discoveredFrom: 'div.hero {background-image}' });
    mergeDiscovery(r, { url: r.url, source: 'PERFORMANCE', discoveredFrom: 'performance:img', fileSize: 12345 });
    expect(r.sources).toEqual(['DOM', 'CSS', 'PERFORMANCE']);
    expect(r.fileSize).toBe(12345);
  });
  it('confirmed dimensions always win over declared and estimated ones', () => {
    const r = makeResource('https://e.com/og.jpg', { declaredWidth: 1200, declaredHeight: 630 });
    expect(r.dimensionConfidence).toBe('declared');
    mergeDiscovery(r, { url: r.url, source: 'SRCSET', discoveredFrom: 'img', descriptorWidth: 5000 });
    expect(r.width).toBe(1200);
    mergeDiscovery(r, { url: r.url, source: 'DOM', discoveredFrom: 'img', confirmedWidth: 1199, confirmedHeight: 629 });
    expect([r.width, r.height, r.dimensionConfidence]).toEqual([1199, 629, 'confirmed']);
  });
});

describe('sorting', () => {
  it('sorts by every key and puts unknown values last', () => {
    const a = makeResource('https://e.com/b.jpg', { width: 100, height: 400 });
    const b = makeResource('https://e.com/a.jpg', { width: 300, height: 100 });
    const c = makeResource('https://e.com/c.jpg');
    const names = (key: Parameters<typeof sortResources>[1]) => sortResources([a, b, c], key).map((r) => r.fileName);
    expect(names('width-asc')).toEqual(['b.jpg', 'a.jpg', 'c.jpg']);
    expect(names('width-desc')).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(names('height-desc')).toEqual(['b.jpg', 'a.jpg', 'c.jpg']);
    expect(names('pixels-asc')).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(names('name-asc')).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(names('name-desc')).toEqual(['c.jpg', 'b.jpg', 'a.jpg']);
    expect(names('order')).toEqual(['b.jpg', 'a.jpg', 'c.jpg']);
    expect(names('size-desc')).toEqual(['b.jpg', 'a.jpg', 'c.jpg']);
  });
});
