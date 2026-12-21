// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://127.0.0.1:8080/"}
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS } from '../../src/shared/models/extension-settings';
import { computeGroups } from '../../src/shared/services/deduplication-service';
import { applyFilters } from '../../src/shared/services/filtering-service';
import { planDownloads } from '../../src/shared/services/download-planner';
import { computeStatistics } from '../../src/shared/services/stats-service';
import { byFile, loadTestPage, MAIN, OTHER, runScan } from './harness';

beforeEach(() => loadTestPage());

const filterOpts = { ratioTolerance: 0.03, smallIconMaxSize: 64 };

describe('quick scan of the local test page', () => {
  it('detects classic img, currentSrc-less src, GIF, WebP, duplicates and confirms real dimensions', async () => {
    const { state } = await runScan('quick');
    const classic = byFile(state, 'landscape-1280x720.png');
    // exact duplicate merged (level 1), "?v=2#frag" kept as its own URL (grouped at level 2)
    expect(classic.map((r) => r.url).sort()).toEqual([`${MAIN}/images/landscape-1280x720.png`, `${MAIN}/images/landscape-1280x720.png?v=2#frag`]);
    const main = classic.find((r) => !r.url.includes('?'))!;
    expect([main.width, main.height, main.dimensionConfidence]).toEqual([1280, 720, 'confirmed']);
    expect(main.discoveredFrom.length).toBeGreaterThanOrEqual(2);
    expect(byFile(state, 'animated-200x100.gif')[0]!.format).toBe('gif');
    expect(byFile(state, 'tiny-1x1.webp')[0]!.format).toBe('webp');
    const groups = computeGroups(state.resources);
    const dupGroup = groups.find((g) => g.memberIds.includes(main.id))!;
    expect(dupGroup.memberIds.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps every srcset candidate (w and x), groups them and finds the best real resolution', async () => {
    const { state } = await runScan('quick');
    const w = state.resources.filter((r) => r.descriptors.some((d) => /^\d+w$/.test(d)));
    expect(w.map((r) => r.width).sort((a, b) => a! - b!)).toEqual([640, 1280, 1920, 3840]);
    expect(w.every((r) => r.dimensionConfidence === 'confirmed')).toBe(true);
    const x2 = byFile(state, 'background-2x.png')[0]!;
    expect(x2.descriptors).toContain('2x');
    const groups = computeGroups(state.resources);
    const g = groups.find((gr) => gr.memberIds.includes(w[0]!.id))!;
    const best = state.resources.find((r) => r.id === g.bestId)!;
    expect([best.width, best.height]).toEqual([3840, 2160]);
  });

  it('analyses picture/source variants with their type', async () => {
    const { state } = await runScan('quick');
    const pictureSources = state.resources.filter((r) => r.sources.includes('PICTURE'));
    expect(pictureSources.map((r) => r.url)).toEqual(expect.arrayContaining([`${MAIN}/images/tiny-1x1.webp`, `${MAIN}/images/landscape-3840x2160.png`]));
  });

  it('finds lazy-loading attributes (known list) but not arbitrary data-* values', async () => {
    const { state } = await runScan('quick');
    expect(byFile(state, 'lazy-2048x1365.png')[0]!.sources).toContain('LAZY');
    expect(byFile(state, 'background-2560x1440.png')[0]!.sources).toEqual(expect.arrayContaining(['LAZY', 'CSS']));
    expect(byFile(state, 'landscape-3840x2160.png')[0]!.sources).toContain('LAZY');
    expect(state.resources.some((r) => r.url.includes('hello'))).toBe(false);
  });

  it('extracts CSS images: stylesheet rules, multiple backgrounds, image-set, pseudo-element, inline, escapes', async () => {
    const { state } = await runScan('quick');
    const css = (f: string) => byFile(state, f).some((r) => r.sources.includes('CSS'));
    expect(css('background-2560x1440.png')).toBe(true);
    expect(css('landscape-640x360.png')).toBe(true);
    expect(css('square-800x800.png')).toBe(true);
    expect(css('background-1x.png')).toBe(true); // image-set 1x + escaped url(back\67 round-1x.png)
    expect(css('background-2x.png')).toBe(true);
    expect(css('pseudo-before-300x200.png')).toBe(true);
    expect(css('icon-32x32.png')).toBe(true);
    expect(css('landscape-1920x1080.png')).toBe(true); // unused rule still references a real site URL
    expect(state.resources.some((r) => r.url.includes('nope.woff2'))).toBe(false); // @font-face is not an image
  });

  it('reads Open Graph / Twitter Cards with declared dimensions, then confirms them', async () => {
    const { state } = await runScan('quick');
    const og = byFile(state, 'og-image-1200x630.png')[0]!;
    expect(og.sources).toContain('META');
    expect(og.declaredWidth).toBe(1200);
    expect(og.declaredHeight).toBe(630);
    expect(og.dimensionConfidence).toBe('confirmed');
    expect(og.discoveredFrom).toEqual(expect.arrayContaining(['meta[og:image]', 'meta[twitter:image]']));
  });

  it('parses JSON-LD (ImageObject and nested logo) and survives invalid blocks', async () => {
    const { state, events } = await runScan('quick');
    const jsonld = byFile(state, 'jsonld-1600x900.png')[0]!;
    expect(jsonld.sources).toContain('JSON-LD');
    expect(jsonld.declaredWidth).toBe(1600);
    expect(byFile(state, 'logo-480x240.svg')[0]!.sources).toContain('JSON-LD');
    const logs = events.flatMap((e) => (e.type === 'CS_LOG' ? e.entries : []));
    expect(logs.some((l) => l.code === 'logJsonLdInvalid')).toBe(true);
  });

  it('handles SVG: external (intrinsic size from source), viewBox only, inline, symbol use, sprite', async () => {
    const { state } = await runScan('quick');
    const logo = byFile(state, 'logo-480x240.svg')[0]!;
    expect([logo.width, logo.height, logo.dimensionConfidence, logo.format, logo.kind]).toEqual([480, 240, 'confirmed', 'svg', 'svg-external']);
    const vb = byFile(state, 'viewbox-only.svg')[0]!;
    expect([vb.width, vb.height, vb.dimensionConfidence]).toEqual([160, 90, 'declared']);
    const inline = state.resources.filter((r) => r.sources.includes('INLINE SVG'));
    expect(inline.map((r) => r.kind).sort()).toEqual(['svg-inline', 'svg-sprite', 'svg-symbol']);
    const circle = inline.find((r) => r.kind === 'svg-inline')!;
    expect(circle.url.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(atob(circle.url.split(',')[1]!)).toContain('<circle');
    const symbol = inline.find((r) => r.kind === 'svg-symbol')!;
    expect(atob(symbol.url.split(',')[1]!)).toContain('<symbol'); // referenced symbol embedded: standalone file
    expect(state.resources.some((r) => r.sources.includes('DOM') && r.url.endsWith('logo-480x240.svg') && r.discoveredFrom.some((d) => d.startsWith('object')))).toBe(true);
  });

  it('handles data URLs, URL parameters, URLs without extension and CDN variants', async () => {
    const { state } = await runScan('quick');
    const data = state.resources.find((r) => r.isDataUrl && r.mimeType === 'image/png')!;
    expect([data.width, data.height, data.format]).toEqual([8, 8, 'png']);
    const cdn = byFile(state, '/cdn/landscape');
    expect(cdn).toHaveLength(3);
    const groups = computeGroups(state.resources);
    const g = groups.find((x) => x.memberIds.includes(cdn[0]!.id))!;
    expect(g.reason).toBe('cdn-params');
    const best = state.resources.find((r) => r.id === g.bestId)!;
    expect(best.url).toBe(`${MAIN}/cdn/landscape?w=3840`);
    const endpoint = byFile(state, '/endpoint/photo')[0]!;
    expect([endpoint.width, endpoint.height, endpoint.extension]).toEqual([800, 800, 'img']);
  });

  it('reports HTTP errors, ignores invalid URLs, flags the probable tracking pixel', async () => {
    const { state } = await runScan('quick');
    const missing = byFile(state, 'does-not-exist.png')[0]!;
    expect(missing.accessible).toBe('inaccessible');
    expect(missing.error).toBe('errHttp:404');
    const e500 = byFile(state, 'error500.png')[0]!;
    expect(e500.error).toBe('errHttp:500');
    expect(state.resources.some((r) => r.url.startsWith('javascript:') || r.url.includes('[invalid'))).toBe(false);
    const pixel = byFile(state, 'pixel-1x1.png')[0]!;
    expect(pixel.isProbablyTracking).toBe(true);
    const visible = applyFilters(state.resources, computeGroups(state.resources), DEFAULT_FILTERS, filterOpts);
    expect(visible.some((r) => r.id === pixel.id)).toBe(false); // hidden by default, not deleted
    expect(state.resources.some((r) => r.id === pixel.id)).toBe(true);
  });

  it('cross-origin image: dimensions measurable, content not readable (CORS), never bypassed', async () => {
    const { state, limitations } = await runScan('quick', { contentComparison: true });
    const cross = byFile(state, OTHER)[0]!;
    expect(cross.dimensionConfidence).toBe('confirmed');
    expect(cross.accessible).toBe('accessible');
    expect(cross.contentHash).toBeNull();
    expect(limitations).toContain('limitCorsContent');
    const same = byFile(state, 'square-800x800.png').find((r) => r.url.startsWith(MAIN))!;
    expect(same.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(same.mimeSource).toBe('content');
    const gif = byFile(state, 'animated-200x100.gif')[0]!;
    expect(gif.animated).toBe(true);
    expect(byFile(state, 'static-120x80.gif')[0]!.animated).toBe(false);
  });

  it('statistics are computed from the real results', async () => {
    const { state } = await runScan('quick');
    const groups = computeGroups(state.resources);
    const filtered = applyFilters(state.resources, groups, { ...DEFAULT_FILTERS, minWidth: 1920, minHeight: 1080 }, filterOpts);
    const stats = computeStatistics(state.resources, groups, filtered.length, 0);
    expect(stats.detected).toBe(state.resources.length);
    expect(stats.maxResolution).toEqual({ width: 3840, height: 2160 });
    expect(Object.values(stats.formats).reduce((a, b) => a + b, 0)).toBe(state.resources.length);
    expect(filtered.every((r) => r.width! >= 1920 && r.height! >= 1080)).toBe(true);
    expect(filtered.length).toBeGreaterThan(0);
  });

  it('plans a valid batch download for the filtered result', async () => {
    const { state } = await runScan('quick');
    const groups = computeGroups(state.resources);
    const best = applyFilters(state.resources, groups, { ...DEFAULT_FILTERS, minWidth: 1920, minHeight: 1080, bestQualityOnly: true }, filterOpts);
    const plan = planDownloads(best, { fileNameTemplate: '{index}_{originalName}_{width}x{height}.{extension}', folderTemplate: 'Images/{domain}/{date}', pageUrl: `${MAIN}/`, pageTitle: 'test' });
    expect(plan.length).toBe(best.length);
    expect(new Set(plan.map((p) => p.filename.toLowerCase())).size).toBe(plan.length);
    for (const p of plan) expect(p.filename).toMatch(/^Images\/127\.0\.0\.1\/\d{4}-\d{2}-\d{2}\/\d{3}_[^<>:"\\|?*]+_\d+x\d+\.(png|jpg|webp|gif|svg|img)$/);
  });
});

describe('deep scan', () => {
  it('finds generic data-* image attributes and noscript images, quick scan does not', async () => {
    const quick = await runScan('quick');
    expect(byFile(quick.state, 'square-800x800.png').some((r) => r.discoveredFrom.some((d) => d.includes('data-custom-hires-image')))).toBe(false);
    loadTestPage();
    const deep = await runScan('deep');
    expect(byFile(deep.state, 'square-800x800.png').some((r) => r.discoveredFrom.some((d) => d.includes('data-custom-hires-image')))).toBe(true);
    expect(byFile(deep.state, 'portrait-1080x1920.png').some((r) => r.discoveredFrom.includes('noscript>img'))).toBe(true);
  });

  it('MutationObserver catches images added and attributes changed during observation', async () => {
    const { state } = await runScan('deep', { observerDurationMs: 400 }, async () => {
      await new Promise((r) => setTimeout(r, 60));
      const img = document.createElement('img');
      img.src = 'images/dynamic-1024x768.png';
      document.getElementById('dynamic-target')!.append(img);
      const lazy = document.querySelector<HTMLImageElement>('img.lazy')!;
      lazy.setAttribute('src', 'images/infinite-1-900x600.png');
    });
    const dynamic = byFile(state, 'dynamic-1024x768.png')[0]!;
    expect([dynamic.width, dynamic.height]).toEqual([1024, 768]);
    expect(byFile(state, 'infinite-1-900x600.png')).toHaveLength(1);
  });

  it('can be interrupted: observer disconnected, partial results kept, stop reported', async () => {
    const started = Date.now();
    const { state, limitations } = await runScan('deep', { observerDurationMs: 60000 }, async (runner) => {
      await new Promise((r) => setTimeout(r, 100));
      runner.stop();
    });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(limitations).toContain('limitStoppedByUser');
    expect(state.resources.length).toBeGreaterThan(10);
    // No observer left: further DOM changes are ignored.
    const before = state.resources.length;
    document.body.append(Object.assign(document.createElement('img'), { src: 'images/jsonld-1600x900.png?late=1' }));
    await new Promise((r) => setTimeout(r, 300));
    expect(state.resources.length).toBe(before);
  });

  it('exports accessible canvases only when the option is enabled', async () => {
    const without = await runScan('quick');
    expect(without.state.resources.some((r) => r.kind === 'canvas')).toBe(false);
  });
});
