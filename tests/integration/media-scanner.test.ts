// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://127.0.0.1:8080/watch"}
import { describe, expect, it } from 'vitest';
import { scanMediaInPage } from '../../src/content/media-scanner';
import { classifyMedia, sanitizeRawMedia } from '../../src/shared/utils/media-utils';

describe('scanMediaInPage (jsdom)', () => {
  it('collects player sources, links and metadata, then classifies them', () => {
    document.body.innerHTML = `
      <video id="v" src="/files/clip.mp4" title="Clip"></video>
      <audio><source src="https://cdn.test/podcast.ogg" type="audio/ogg"><source src="/files/podcast.mp3" type="audio/mpeg"></audio>
      <video id="stream" src="blob:http://127.0.0.1:8080/abc-123"></video>
      <a href="/dl/episode-1.mp3">Episode 1</a>
      <a href="/about">About</a>
      <a href="javascript:void(0)">js</a>`;
    document.head.innerHTML = '<meta property="og:video" content="https://cdn.test/promo.webm"><meta name="description" content="x"><title>Media test</title>';
    const result = scanMediaInPage();
    expect(result.pageTitle).toBe('Media test');
    expect(result.frameUrl).toBe('http://127.0.0.1:8080/watch');

    const clean = result.items.map((i) => sanitizeRawMedia(i)).filter((i) => i !== null);
    const items = classifyMedia(clean);
    const byUrl = Object.fromEntries(items.map((i) => [i.url, i]));
    expect(byUrl['http://127.0.0.1:8080/files/clip.mp4']).toMatchObject({ kind: 'video', downloadable: true, title: 'Clip' });
    expect(byUrl['https://cdn.test/podcast.ogg']).toMatchObject({ kind: 'audio', mimeType: 'audio/ogg', downloadable: true });
    expect(byUrl['http://127.0.0.1:8080/files/podcast.mp3']).toMatchObject({ kind: 'audio' });
    expect(byUrl['http://127.0.0.1:8080/dl/episode-1.mp3']).toMatchObject({ kind: 'audio', source: 'link' });
    expect(byUrl['https://cdn.test/promo.webm']).toMatchObject({ kind: 'video' });
    expect(byUrl['blob:http://127.0.0.1:8080/abc-123']).toMatchObject({ delivery: 'blob', downloadable: false });
    expect(Object.keys(byUrl).some((u) => u.includes('/about') || u.startsWith('javascript:'))).toBe(false);
  });

  it('returns an empty list on a page without media', () => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<p>Nothing here</p><img src="/a.png">';
    expect(classifyMedia(scanMediaInPage().items.map((i) => sanitizeRawMedia(i)).filter((i) => i !== null))).toEqual([]);
  });
});
