// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatFromExtension, formatFromMime, isAnimatedGif, resolveFormat, sniffFormat } from '../../src/shared/utils/mime-utils';

const img = (name: string) => new Uint8Array(readFileSync(join(__dirname, '..', '..', 'test-pages', 'images', name)));

describe('format detection', () => {
  it('maps MIME types and extensions', () => {
    expect(formatFromMime('image/JPEG; charset=x')).toBe('jpeg');
    expect(formatFromMime('image/x-icon')).toBe('ico');
    expect(formatFromMime('image/foo')).toBe('other');
    expect(formatFromMime('text/html')).toBe('unknown');
    expect(formatFromExtension('JPG')).toBe('jpeg');
    expect(formatFromExtension('svgz')).toBe('svg');
  });
  it('sniffs real files by magic numbers', () => {
    expect(sniffFormat(img('landscape-640x360.png'))).toBe('png');
    expect(sniffFormat(img('animated-200x100.gif'))).toBe('gif');
    expect(sniffFormat(img('tiny-1x1.webp'))).toBe('webp');
    expect(sniffFormat(img('logo-480x240.svg'))).toBe('svg');
    expect(sniffFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(sniffFormat(new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]))).toBe('avif');
    expect(sniffFormat(new TextEncoder().encode('<html>'))).toBe('unknown');
  });
  it('detects animated GIFs', () => {
    expect(isAnimatedGif(img('animated-200x100.gif'))).toBe(true);
    expect(isAnimatedGif(img('static-120x80.gif'))).toBe(false);
  });
  it('does not trust the URL extension over better sources', () => {
    expect(resolveFormat({ extension: 'jpg', networkMime: 'image/webp' })).toMatchObject({ format: 'webp', mimeSource: 'network' });
    expect(resolveFormat({ extension: 'jpg', contentFormat: 'png', networkMime: 'image/jpeg' })).toMatchObject({ format: 'png', mimeSource: 'content' });
    expect(resolveFormat({ extension: '' })).toMatchObject({ format: 'unknown', mimeSource: 'unknown' });
    expect(resolveFormat({ extension: 'png', elementType: 'image/avif' })).toMatchObject({ format: 'avif', mimeSource: 'element' });
  });
});
