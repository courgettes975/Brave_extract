// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { describe, expect, it } from 'vitest';
import { extractCssUrls, parseSrcset, unescapeCss } from '../../src/shared/utils/srcset-utils';

describe('parseSrcset', () => {
  it('parses w descriptors', () => {
    const r = parseSrcset('a-640.jpg 640w, a-1280.jpg 1280w,a-1920.jpg 1920w, a-3840.jpg 3840w');
    expect(r.map((c) => [c.url, c.width])).toEqual([['a-640.jpg', 640], ['a-1280.jpg', 1280], ['a-1920.jpg', 1920], ['a-3840.jpg', 3840]]);
  });
  it('parses x descriptors and implicit 1x', () => {
    const r = parseSrcset('a.jpg, a@2x.jpg 2x, a@3x.jpg 3x');
    expect(r.map((c) => c.density)).toEqual([1, 2, 3]);
  });
  it('keeps commas inside URLs (Cloudinary style)', () => {
    const r = parseSrcset('https://res.e.com/w_640,c_fill/a.jpg 640w, https://res.e.com/w_1280,c_fill/a.jpg 1280w');
    expect(r).toHaveLength(2);
    expect(r[0]!.url).toBe('https://res.e.com/w_640,c_fill/a.jpg');
    expect(r[1]!.width).toBe(1280);
  });
  it('handles newlines, extra spaces, trailing commas and invalid descriptors', () => {
    const r = parseSrcset('\n  a.jpg   100w ,\n b.jpg 2x,, c.jpg foo  ');
    expect(r.map((c) => c.url)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(r[2]!.width).toBeUndefined();
    expect(r[2]!.density).toBeUndefined();
  });
  it('returns [] for empty input', () => {
    expect(parseSrcset('')).toEqual([]);
    expect(parseSrcset(null)).toEqual([]);
  });
});

describe('extractCssUrls', () => {
  it('extracts quoted and unquoted url()', () => {
    expect(extractCssUrls(`url("a.png")`).map((m) => m.url)).toEqual(['a.png']);
    expect(extractCssUrls(`url('b.png')`).map((m) => m.url)).toEqual(['b.png']);
    expect(extractCssUrls(`url(c.png)`).map((m) => m.url)).toEqual(['c.png']);
  });
  it('extracts several URLs from one property, ignoring gradients', () => {
    const v = `url(a.png), linear-gradient(red, blue), url("b.jpg") no-repeat, radial-gradient(circle, url(c.webp), #fff)`;
    expect(extractCssUrls(v).map((m) => m.url)).toEqual(['a.png', 'b.jpg', 'c.webp']);
  });
  it('parses image-set and -webkit-image-set with descriptors', () => {
    const r = extractCssUrls(`image-set("a-1x.jpg" 1x, url(a-2x.jpg) 2x, "a.avif" type("image/avif"))`);
    expect(r.map((m) => [m.url, m.descriptor, m.fromImageSet])).toEqual([['a-1x.jpg', '1x', true], ['a-2x.jpg', '2x', true], ['a.avif', '1x', true]]);
    expect(r[2]!.type).toBe('image/avif');
    const w = extractCssUrls(`-webkit-image-set(url(a.png) 1x, url(b.png) 192dpi)`);
    expect(w[1]!.density).toBe(2);
  });
  it('handles CSS escapes and quotes inside URLs', () => {
    expect(extractCssUrls(`url(back\\67 round.png)`)[0]!.url).toBe('background.png');
    expect(extractCssUrls(`url("a\\"b.png")`)[0]!.url).toBe('a"b.png');
    expect(extractCssUrls(`url("with space.png")`)[0]!.url).toBe('with space.png');
    expect(unescapeCss('\\26 B')).toBe('&B');
  });
  it('handles data URLs with parentheses and commas', () => {
    const svg = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E")`;
    expect(extractCssUrls(svg)[0]!.url.startsWith('data:image/svg+xml,')).toBe(true);
  });
  it('ignores none and malformed input without throwing', () => {
    expect(extractCssUrls('none')).toEqual([]);
    expect(extractCssUrls('url(')).toEqual([]);
    expect(extractCssUrls('image-set(')).toEqual([]);
    expect(extractCssUrls('myurl(a.png)')).toEqual([]);
  });
});
