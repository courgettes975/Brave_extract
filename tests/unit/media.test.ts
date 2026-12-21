// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { describe, expect, it } from 'vitest';
import { validateOffscreenEvent, type OffscreenCommand, type OffscreenReply } from '../../src/shared/media-messages';
import { validateUiRequest } from '../../src/shared/messages';
import {
  classifyMedia, formatDuration, IDLE_RECORDING, mapRecordingError, maxRecordingMs, mediaDownloadPath, recordingPath,
  sanitizeRawMedia, type RawMedia, type RecordingState,
} from '../../src/shared/utils/media-utils';
import { RecordingController, type RecorderDeps } from '../../src/background/recorder';
import { MediaService, type MediaDeps, type MediaScanState } from '../../src/background/media-service';

const raw = (r: Partial<RawMedia> & { url: string }): RawMedia => ({ source: 'timing', ...r });

describe('classifyMedia', () => {
  it('keeps direct files and sorts downloadable before stream-only', () => {
    const items = classifyMedia([
      raw({ url: 'blob:https://site.test/abc', source: 'element', hint: 'video' }),
      raw({ url: 'https://cdn.test/a/song.mp3', source: 'link' }),
      raw({ url: 'https://cdn.test/v/clip.mp4?token=1', source: 'source-tag', hint: 'video', mimeType: 'video/mp4', durationSec: 62, width: 1280, height: 720 }),
    ]);
    expect(items.map((i) => i.url)).toEqual(['https://cdn.test/v/clip.mp4?token=1', 'https://cdn.test/a/song.mp3', 'blob:https://site.test/abc']);
    expect(items[0]).toMatchObject({ kind: 'video', delivery: 'direct', downloadable: true, extension: 'mp4', durationSec: 62, width: 1280, height: 720 });
    expect(items[1]).toMatchObject({ kind: 'audio', extension: 'mp3', downloadable: true });
    expect(items[2]).toMatchObject({ delivery: 'blob', downloadable: false });
  });
  it('flags HLS and DASH manifests as not downloadable', () => {
    const items = classifyMedia([raw({ url: 'https://cdn.test/live/master.m3u8' }), raw({ url: 'https://cdn.test/live/manifest.mpd' })]);
    expect(items.map((i) => [i.delivery, i.downloadable])).toEqual([['hls', false], ['dash', false]]);
  });
  it('drops adaptive-streaming segments (YouTube videoplayback, .m4s, .ts)', () => {
    const items = classifyMedia([
      raw({ url: 'https://rr1---sn.googlevideo.com/videoplayback?expire=1&itag=137&range=0-999' }),
      raw({ url: 'https://cdn.test/seg-12.m4s' }),
      raw({ url: 'https://cdn.test/chunk_0003.ts' }),
      raw({ url: 'https://cdn.test/real.webm' }),
    ]);
    expect(items.map((i) => i.url)).toEqual(['https://cdn.test/real.webm']);
  });
  it('ignores timing entries and links that are not media, but keeps a player element source', () => {
    const items = classifyMedia([
      raw({ url: 'https://cdn.test/app.js', hint: 'script' }),
      raw({ url: 'https://cdn.test/page.html', source: 'link' }),
      raw({ url: 'https://cdn.test/stream?id=1', source: 'element', hint: 'audio' }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'audio', downloadable: true });
  });
  it('merges duplicates and keeps the richest data', () => {
    const items = classifyMedia([
      raw({ url: 'https://cdn.test/a.mp4' }),
      raw({ url: 'https://cdn.test/a.mp4', source: 'element', hint: 'video', durationSec: 10, width: 640, height: 360, title: 'Demo' }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ source: 'element', durationSec: 10, title: 'Demo' });
  });
  it('rejects non-http schemes', () => {
    expect(classifyMedia([raw({ url: 'javascript:alert(1).mp4' }), raw({ url: 'file:///a.mp4' }), raw({ url: 'data:video/mp4;base64,AAAA' })])).toEqual([]);
  });
});

describe('sanitizeRawMedia (untrusted page data)', () => {
  it('keeps well-typed fields only', () => {
    expect(sanitizeRawMedia({ url: 'https://a.test/x.mp4', source: 'element', hint: 'VIDEO', durationSec: 5, width: 10, height: 20, title: 'T', evil: 1 }))
      .toEqual({ url: 'https://a.test/x.mp4', source: 'element', hint: 'video', durationSec: 5, width: 10, height: 20, title: 'T' });
  });
  it('rejects bad urls, unknown sources and non-objects', () => {
    expect(sanitizeRawMedia({ url: 'javascript:1', source: 'element' })).toBeNull();
    expect(sanitizeRawMedia({ url: 'https://a.test/x.mp4', source: 'hack' })).toBeNull();
    expect(sanitizeRawMedia({ url: `https://a.test/${'x'.repeat(5000)}`, source: 'link' })).toBeNull();
    expect(sanitizeRawMedia(null)).toBeNull();
    expect(sanitizeRawMedia([])).toBeNull();
  });
  it('drops absurd numbers and non-media mime types', () => {
    const r = sanitizeRawMedia({ url: 'https://a.test/x', source: 'element', durationSec: -1, width: 1e9, height: 5, mimeType: 'text/html' });
    expect(r).toEqual({ url: 'https://a.test/x', source: 'element' });
  });
});

describe('file names and formats', () => {
  it('builds a safe download path from the URL', () => {
    const [item] = classifyMedia([raw({ url: 'https://cdn.test/dir/My%20Song%3A1.mp3?x=1', source: 'link' })]);
    expect(mediaDownloadPath(item!, 'https://www.example.org/page')).toBe('Brave_extract/medias/example.org/My Song_1.mp3');
  });
  it('uses the title when the file name is an opaque id', () => {
    const [item] = classifyMedia([raw({ url: 'https://cdn.test/0123456789abcdef0123456789abcdef.mp4', source: 'element', hint: 'video', title: 'Intro' })]);
    expect(mediaDownloadPath(item!, 'https://example.org/')).toContain('/Intro.mp4');
  });
  it('builds recording paths with date, domain and the right extension', () => {
    const p = recordingPath({ pageUrl: 'https://www.youtube.com/watch?v=1', title: 'Cours: maths/1', mode: 'video', date: new Date(2026, 10, 29, 14, 5, 9) });
    expect(p).toBe('Brave_extract/medias/enregistrements/youtube.com Cours_ maths_1 2026-11-29 14-05-09.avi');
    expect(recordingPath({ pageUrl: 'not a url', title: '', mode: 'audio', date: new Date(2026, 0, 2, 3, 4, 5) })).toMatch(/site 2026-01-02 03-04-05\.wav$/);
  });
  it('limits a recording by mode: video AVI is bounded much shorter than WAV sound', () => {
    expect(maxRecordingMs('video')).toBe(10 * 60 * 1000);
    expect(maxRecordingMs('audio')).toBe(60 * 60 * 1000);
  });
  it('formats durations', () => {
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3723)).toBe('1:02:03');
    expect(formatDuration(null)).toBe('');
    expect(formatDuration(Number.NaN)).toBe('');
  });
  it('maps recording errors to i18n keys', () => {
    expect(mapRecordingError('Extension has not been invoked for the current page (see activeTab permission)')).toBe('errRecordNotInvoked');
    expect(mapRecordingError('Cannot capture a chrome:// page')).toBe('errRecordRestricted');
    expect(mapRecordingError('Cannot capture tab with an active stream')).toBe('errRecordBusy');
    expect(mapRecordingError('empty recording')).toBe('errRecordEmpty');
    expect(mapRecordingError('whatever')).toBe('errRecordFailed');
  });
});

describe('message validation', () => {
  it('validates the new UI requests', () => {
    expect(validateUiRequest({ type: 'SCAN_MEDIA', tabId: 1 })).not.toBeNull();
    expect(validateUiRequest({ type: 'SCAN_MEDIA' })).toBeNull();
    expect(validateUiRequest({ type: 'DOWNLOAD_MEDIA', tabId: 1, urls: ['https://a.test/x.mp4'] })).not.toBeNull();
    expect(validateUiRequest({ type: 'DOWNLOAD_MEDIA', tabId: 1, urls: [1] })).toBeNull();
    expect(validateUiRequest({ type: 'START_RECORDING', tabId: 1, mode: 'video' })).not.toBeNull();
    expect(validateUiRequest({ type: 'START_RECORDING', tabId: 1, mode: 'screen' })).toBeNull();
    expect(validateUiRequest({ type: 'START_RECORDING', mode: 'audio' })).toBeNull();
    expect(validateUiRequest({ type: 'STOP_RECORDING' })).not.toBeNull();
    expect(validateUiRequest({ type: 'GET_RECORDING_STATE' })).not.toBeNull();
  });
  it('accepts offscreen files only with a blob URL of this extension', () => {
    const ok = { type: 'REC_FILE', url: 'blob:chrome-extension://abc/1234', mimeType: 'video/x-msvideo', size: 10, durationMs: 1000, reason: 'stopped' };
    expect(validateOffscreenEvent(ok, 'abc')).toEqual(ok);
    expect(validateOffscreenEvent({ ...ok, url: 'blob:chrome-extension://evil/1234' }, 'abc')).toBeNull();
    expect(validateOffscreenEvent({ ...ok, url: 'https://evil.test/x' }, 'abc')).toBeNull();
    expect(validateOffscreenEvent({ ...ok, mimeType: 'text/html' }, 'abc')).toBeNull();
    expect(validateOffscreenEvent({ ...ok, reason: 'x' }, 'abc')).toBeNull();
    expect(validateOffscreenEvent({ type: 'REC_ERROR', error: 'boom' }, 'abc')).toEqual({ type: 'REC_ERROR', error: 'boom' });
    expect(validateOffscreenEvent({ type: 'NOPE' }, 'abc')).toBeNull();
  });
});

// ------------------------------------------------------------------------------------ controllers
function recorderHarness(overrides: Partial<RecorderDeps> = {}) {
  let saved: RecordingState | null = null;
  let offscreen = false;
  const sent: OffscreenCommand[] = [];
  const downloads: { url: string; filename: string }[] = [];
  const badges: string[] = [];
  const deps: RecorderDeps = {
    getTab: async () => ({ url: 'https://example.org/watch', title: 'Video' }),
    restrictedReason: (url) => (url?.startsWith('chrome://') ? 'errRestrictedPage' : null),
    getStreamId: async () => 'stream-1',
    hasOffscreen: async () => offscreen,
    createOffscreen: async () => { offscreen = true; },
    closeOffscreen: async () => { offscreen = false; },
    sendOffscreen: async (cmd): Promise<OffscreenReply> => { sent.push(cmd); return cmd.type === 'REC_START' ? { ok: true, mimeType: 'video/x-msvideo' } : { ok: true }; },
    download: async (o) => { downloads.push(o); return 42; },
    load: async () => saved,
    save: async (s) => { saved = s; },
    badge: (_tab, text) => { badges.push(text); },
    now: () => new Date(2026, 10, 29, 10, 0, 0).getTime(),
    ...overrides,
  };
  return { controller: new RecordingController(deps), sent, downloads, badges, isOffscreen: () => offscreen, saved: () => saved };
}

const file = (over: Partial<Parameters<RecordingController['onFile']>[0]> = {}) =>
  ({ type: 'REC_FILE' as const, url: 'blob:chrome-extension://abc/1', mimeType: 'video/x-msvideo', size: 1000, durationMs: 5000, reason: 'stopped' as const, ...over });

describe('RecordingController', () => {
  it('records, stops, saves the file and closes the offscreen document after the download', async () => {
    const h = recorderHarness();
    const started = await h.controller.start(7, 'video');
    expect(started).toMatchObject({ status: 'recording', tabId: 7, mode: 'video', mimeType: 'video/x-msvideo' });
    expect(h.sent[0]).toMatchObject({ type: 'REC_START', streamId: 'stream-1', mode: 'video' });
    expect(h.badges).toContain('REC');
    expect((await h.controller.stop()).status).toBe('saving');
    await h.controller.onFile(file());
    expect(h.downloads).toEqual([{ url: 'blob:chrome-extension://abc/1', filename: 'Brave_extract/medias/enregistrements/example.org Video 2026-11-29 10-00-00.avi' }]);
    expect(h.controller.snapshot).toMatchObject({ status: 'idle', downloadId: 42, errorCode: null });
    expect(h.isOffscreen()).toBe(true); // blob must outlive the download
    await h.controller.onDownloadEnded(41);
    expect(h.isOffscreen()).toBe(true);
    await h.controller.onDownloadEnded(42);
    expect(h.isOffscreen()).toBe(false);
    expect(h.badges.at(-1)).toBe('');
  });
  it('refuses a second recording and restricted pages', async () => {
    const h = recorderHarness();
    await h.controller.start(1, 'audio');
    await expect(h.controller.start(2, 'audio')).rejects.toThrow('errRecordBusy');
    const r = recorderHarness({ getTab: async () => ({ url: 'chrome://settings' }) });
    await expect(r.controller.start(1, 'video')).rejects.toThrow('errRecordRestricted');
    expect(r.controller.snapshot.status).toBe('idle');
  });
  it('maps a tabCapture refusal, resets to idle and cleans up', async () => {
    const h = recorderHarness({ getStreamId: async () => { throw new Error('Extension has not been invoked for the current page'); } });
    await expect(h.controller.start(3, 'video')).rejects.toThrow('errRecordNotInvoked');
    expect(h.controller.snapshot).toMatchObject({ status: 'idle', errorCode: 'errRecordNotInvoked' });
    await h.controller.clearError();
    expect(h.controller.snapshot.errorCode).toBeNull();
  });
  it('reports a recorder that refuses to start', async () => {
    const h = recorderHarness({ sendOffscreen: async () => ({ ok: false, error: 'no supported recording format' }) });
    await expect(h.controller.start(3, 'video')).rejects.toThrow('errRecordFailed');
    expect(h.isOffscreen()).toBe(false);
  });
  it('treats an empty file or a failed download as an error, and ignores files when idle', async () => {
    const h = recorderHarness();
    await h.controller.onFile(file());
    expect(h.downloads).toHaveLength(0);
    await h.controller.start(1, 'video');
    await h.controller.onFile(file({ size: 0 }));
    expect(h.controller.snapshot).toMatchObject({ status: 'idle', errorCode: 'errRecordEmpty' });
    const f = recorderHarness({ download: async () => { throw new Error('disk full'); } });
    await f.controller.start(1, 'video');
    await f.controller.onFile(file());
    expect(f.controller.snapshot.errorCode).toBe('errRecordSaveFailed');
  });
  it('flags the time limit, and recovers from a lost offscreen document after a worker restart', async () => {
    const h = recorderHarness();
    await h.controller.start(1, 'video');
    await h.controller.onFile(file({ reason: 'limit' }));
    expect(h.controller.snapshot.errorCode).toBe('recordLimitReached');

    const lost = recorderHarness();
    await lost.controller.start(1, 'video');
    const stale = lost.saved()!;
    const fresh = recorderHarness({ load: async () => stale, hasOffscreen: async () => false });
    expect((await fresh.controller.init())).toMatchObject({ status: 'idle', errorCode: 'errRecordLost' });
  });
  it('does not drop a recording that is still starting when polled', async () => {
    let release: (() => void) | undefined;
    const h = recorderHarness({ getStreamId: () => new Promise((resolve) => { release = () => resolve('s'); }) });
    const pending = h.controller.start(1, 'video');
    while (!release) await new Promise((r) => setTimeout(r, 0));
    expect((await h.controller.init()).status).toBe('starting');
    release?.();
    await pending;
    expect(h.controller.snapshot.status).toBe('recording');
  });
  it('starts from the idle state constant', () => {
    expect(IDLE_RECORDING.status).toBe('idle');
  });
});

describe('MediaService', () => {
  function serviceHarness(frames: { frameId: number; result: unknown }[], overrides: Partial<MediaDeps> = {}) {
    const store = new Map<number, MediaScanState>();
    const downloads: { url: string; filename: string }[] = [];
    const deps: MediaDeps = {
      getTab: async () => ({ url: 'https://example.org/page', title: 'Tab title' }),
      restrictedReason: (url) => (url?.startsWith('chrome://') ? 'errRestrictedPage' : null),
      mapError: (m) => (/denied/.test(m) ? 'errNoPermission' : 'errInjectionFailed'),
      runScan: async () => frames,
      download: async (o) => { downloads.push(o); return downloads.length; },
      load: async (id) => store.get(id) ?? null,
      save: async (s) => { store.set(s.tabId, s); },
      now: () => 1,
      ...overrides,
    };
    return { service: new MediaService(deps), downloads };
  }
  const frame = (items: unknown[], pageTitle = 'Page') => ({ frameId: 0, result: { frameUrl: 'https://example.org/page', pageTitle, items } });

  it('scans, validates frame data and classifies', async () => {
    const { service } = serviceHarness([
      frame([{ url: 'https://cdn.test/a.mp4', source: 'source-tag', hint: 'video' }, { url: 'javascript:1', source: 'link' }, 'garbage']),
      { frameId: 3, result: { items: [{ url: 'https://cdn.test/b.mp3', source: 'link' }] } },
      { frameId: 4, result: null },
    ]);
    const state = await service.scan(5);
    expect(state.pageTitle).toBe('Page');
    expect(state.items.map((i) => i.url)).toEqual(['https://cdn.test/a.mp4', 'https://cdn.test/b.mp3']);
  });
  it('maps restricted pages and injection errors', async () => {
    await expect(serviceHarness([], { getTab: async () => ({ url: 'chrome://extensions' }) }).service.scan(1)).rejects.toThrow('errRestrictedPage');
    const denied = serviceHarness([], { runScan: async () => { throw new Error('Cannot access contents: denied'); } });
    await expect(denied.service.scan(1)).rejects.toThrow('errNoPermission');
  });
  it('downloads only downloadable files found by the last scan', async () => {
    const { service, downloads } = serviceHarness([frame([
      { url: 'https://cdn.test/a.mp4', source: 'source-tag', hint: 'video' },
      { url: 'blob:https://example.org/xyz', source: 'element', hint: 'video' },
    ])]);
    await expect(service.download(5, ['https://cdn.test/a.mp4'])).rejects.toThrow('errNoScan');
    await service.scan(5);
    expect(await service.download(5, ['https://cdn.test/a.mp4', 'blob:https://example.org/xyz', 'https://evil.test/x.mp4'])).toEqual({ started: 1, failed: 0 });
    expect(downloads).toEqual([{ url: 'https://cdn.test/a.mp4', filename: 'Brave_extract/medias/example.org/a.mp4' }]);
    await expect(service.download(5, ['https://evil.test/x.mp4'])).rejects.toThrow('errNothingToDownload');
  });
  it('counts failed downloads', async () => {
    const { service } = serviceHarness([frame([{ url: 'https://cdn.test/a.mp4', source: 'link' }])], { download: async () => { throw new Error('nope'); } });
    await service.scan(5);
    expect(await service.download(5, ['https://cdn.test/a.mp4'])).toEqual({ started: 0, failed: 1 });
  });
});
