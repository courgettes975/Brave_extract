// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { describe, expect, it } from 'vitest';
import {
  dataUrlByteSize, dataUrlMime, looksLikeImageUrl, normalizeUrl, redactUrl, resolveUrl, urlExtension, urlFileName, urlSizeHint, variantKey,
} from '../../src/shared/utils/url-utils';

describe('resolveUrl', () => {
  const base = 'https://example.com/dir/page.html';
  it('resolves relative and protocol-relative URLs', () => {
    expect(resolveUrl('img/a.jpg', base)).toBe('https://example.com/dir/img/a.jpg');
    expect(resolveUrl('/a.jpg', base)).toBe('https://example.com/a.jpg');
    expect(resolveUrl('//cdn.example.com/a.jpg', base)).toBe('https://cdn.example.com/a.jpg');
    expect(resolveUrl('  ../a.png  ', base)).toBe('https://example.com/a.png');
  });
  it('rejects invalid and dangerous URLs', () => {
    expect(resolveUrl('javascript:alert(1)', base)).toBeNull();
    expect(resolveUrl('http://[invalid', base)).toBeNull();
    expect(resolveUrl('', base)).toBeNull();
    expect(resolveUrl('#', base)).toBeNull();
    expect(resolveUrl('ftp://example.com/a.png', base)).toBeNull();
    expect(resolveUrl('data:text/html,<b>x</b>', base)).toBeNull();
  });
  it('keeps data and blob URLs', () => {
    expect(resolveUrl('data:image/png;base64,AAAA', base)).toBe('data:image/png;base64,AAAA');
    expect(resolveUrl('blob:https://example.com/123', base)).toBe('blob:https://example.com/123');
  });
});

describe('normalizeUrl (comparison only)', () => {
  it('ignores scheme, www, default port, fragment, non visual params and param order', () => {
    const a = normalizeUrl('https://www.Example.com:443/img/a.jpg?b=2&a=1#x');
    const b = normalizeUrl('http://example.com/img/a.jpg?a=1&b=2&utm_source=n');
    expect(a).toBe(b);
  });
  it('keeps visual parameters (different files)', () => {
    expect(normalizeUrl('https://e.com/a.jpg?w=100')).not.toBe(normalizeUrl('https://e.com/a.jpg?w=200'));
  });
  it('decodes the path', () => {
    expect(normalizeUrl('https://e.com/caf%C3%A9.jpg')).toBe(normalizeUrl('https://e.com/café.jpg'));
  });
});

describe('variantKey (CDN variants)', () => {
  it('groups size / quality / format parameters', () => {
    const keys = [640, 1280, 1920, 3840].map((w) => variantKey(`https://cdn.e.com/photo.jpg?w=${w}&q=80&fm=webp`));
    expect(new Set(keys).size).toBe(1);
  });
  it('groups size suffixes and path segments', () => {
    expect(variantKey('https://e.com/p/photo-640x360.jpg')).toBe(variantKey('https://e.com/p/photo-1920x1080.jpg'));
    expect(variantKey('https://e.com/p/photo@2x.png')).toBe(variantKey('https://e.com/p/photo.png'));
    expect(variantKey('https://res.e.com/image/upload/w_640,c_fill/photo.jpg')).toBe(variantKey('https://res.e.com/image/upload/w_1920,c_fill/photo.jpg'));
  });
  it('keeps unrelated images apart and keeps auth params in the key', () => {
    expect(variantKey('https://e.com/a.jpg')).not.toBe(variantKey('https://e.com/b.jpg'));
    expect(variantKey('https://e.com/a.jpg?token=1')).not.toBe(variantKey('https://e.com/a.jpg?token=2'));
  });
});

describe('misc helpers', () => {
  it('reads size hints, file names and extensions', () => {
    expect(urlSizeHint('https://e.com/a.jpg?w=1920&h=1080')).toEqual({ width: 1920, height: 1080 });
    expect(urlSizeHint('https://e.com/a.jpg')).toEqual({});
    expect(urlFileName('https://e.com/dir/caf%C3%A9.JPG?x=1')).toBe('café.JPG');
    expect(urlExtension('https://e.com/dir/a.JPEG?x=1')).toBe('jpeg');
    expect(urlExtension('https://e.com/endpoint/photo')).toBe('');
  });
  it('handles data URLs', () => {
    expect(dataUrlMime('data:image/svg+xml;utf8,<svg/>')).toBe('image/svg+xml');
    expect(dataUrlByteSize('data:image/png;base64,AAAA')).toBe(3);
  });
  it('redacts secrets for diagnostics', () => {
    const r = redactUrl('https://user:pw@e.com/a.jpg?token=abc&w=100&X-Amz-Signature=zzz');
    expect(r).not.toContain('abc');
    expect(r).not.toContain('zzz');
    expect(r).not.toContain('pw@');
    expect(r).toContain('w=100');
  });
  it('detects image-like data-* values prudently', () => {
    expect(looksLikeImageUrl('/images/a.webp')).toBe(true);
    expect(looksLikeImageUrl('https://cdn.e.com/media/123?w=800')).toBe(true);
    expect(looksLikeImageUrl('hello world')).toBe(false);
    expect(looksLikeImageUrl('{"a":1}')).toBe(false);
    expect(looksLikeImageUrl('/api/users/12')).toBe(false);
    expect(looksLikeImageUrl('javascript:void(0)')).toBe(false);
  });
});
