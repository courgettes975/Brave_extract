// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { describe, expect, it } from 'vitest';
import { DownloadManager, type DownloadsApi } from '../../src/background/download-manager';
import type { DownloadQueueState } from '../../src/shared/messages';
import type { PlannedDownload } from '../../src/shared/services/download-planner';

/** Fake chrome.downloads: lets the test decide when and how each download finishes. */
class FakeDownloads implements DownloadsApi {
  next = 1;
  active = new Set<number>();
  peak = 0;
  started: { id: number; url: string; filename: string }[] = [];
  failFilenameOnce = new Set<string>();
  cancelled: number[] = [];
  paused: number[] = [];
  resumed: number[] = [];
  canResume = false;
  async download(o: { url: string; filename: string }) {
    if (this.failFilenameOnce.has(o.filename)) {
      this.failFilenameOnce.delete(o.filename);
      throw new Error('Invalid filename');
    }
    if (o.url.startsWith('chrome://')) throw new Error('Invalid URL');
    const id = this.next++;
    this.active.add(id);
    this.peak = Math.max(this.peak, this.active.size);
    this.started.push({ id, ...o });
    return id;
  }
  async cancel(id: number) { this.cancelled.push(id); this.active.delete(id); }
  async pause(id: number) { this.paused.push(id); }
  async resume(id: number) { this.resumed.push(id); }
  async search(q: { id: number }) { return [{ id: q.id, state: 'interrupted', canResume: this.canResume }]; }
}

function setup(concurrency = 3, retries = 2) {
  const api = new FakeDownloads();
  let saved: DownloadQueueState | null = null;
  const changes: DownloadQueueState[] = [];
  const manager = new DownloadManager(api, { load: async () => saved, save: async (s) => { saved = JSON.parse(JSON.stringify(s)); } }, {
    concurrency: () => concurrency,
    maxRetries: () => retries,
    onChange: (s) => changes.push(s),
  });
  const complete = async (id: number) => {
    api.active.delete(id);
    await manager.onChanged({ id, state: { current: 'complete' } });
  };
  return { api, manager, complete, changes, getSaved: () => saved };
}

const plan = (n: number): PlannedDownload[] => Array.from({ length: n }, (_, i) => ({ resourceId: `r${i}`, url: `https://e.com/${i}.png`, filename: `Images/${i}.png`, frameId: 0 }));

describe('DownloadManager', () => {
  it('runs a large batch with bounded concurrency and reports completion', async () => {
    const { api, manager, complete, changes } = setup(4);
    await manager.enqueue(1, plan(124));
    expect(api.started).toHaveLength(4);
    while (api.active.size) await complete([...api.active][0]!);
    expect(api.peak).toBe(4);
    expect(api.started).toHaveLength(124);
    expect(manager.snapshot.status).toBe('completed');
    expect(manager.snapshot.items.every((i) => i.status === 'complete')).toBe(true);
    expect(changes.at(-1)!.status).toBe('completed');
  });
  it('retries network errors, gives up after max retries, reports disk full', async () => {
    const { api, manager } = setup(1, 1);
    await manager.enqueue(1, plan(2));
    const first = api.started[0]!.id;
    await manager.onChanged({ id: first, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
    const retry = api.started.at(-1)!;
    expect(retry.url).toBe('https://e.com/0.png');
    await manager.onChanged({ id: retry.id, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
    expect(manager.snapshot.items[0]!.status).toBe('failed');
    const second = api.started.at(-1)!;
    await manager.onChanged({ id: second.id, state: { current: 'interrupted' }, error: { current: 'FILE_NO_SPACE' } });
    expect(manager.snapshot.items[1]!.error).toBe('errDiskFull');
  });
  it('uses chrome resume when the download can be resumed', async () => {
    const { api, manager } = setup(1, 2);
    api.canResume = true;
    await manager.enqueue(1, plan(1));
    await manager.onChanged({ id: 1, state: { current: 'interrupted' }, error: { current: 'NETWORK_DISCONNECTED' } });
    expect(api.resumed).toEqual([1]);
  });
  it('falls back to a safe file name when Chrome rejects one', async () => {
    const { api, manager } = setup(2);
    api.failFilenameOnce.add('Images/0.png');
    await manager.enqueue(1, plan(1));
    expect(api.started[0]!.filename).toMatch(/^Brave_extract\/image-.+\.png$/);
  });
  it('marks invalid URLs as failed without blocking the queue', async () => {
    const { api, manager } = setup(2);
    await manager.enqueue(1, [{ resourceId: 'x', url: 'chrome://x', filename: 'a.png', frameId: 0 }, ...plan(1)]);
    expect(manager.snapshot.items[0]!.status).toBe('failed');
    expect(api.started).toHaveLength(1);
  });
  it('pause / resume / cancel / retry failed', async () => {
    const { api, manager, complete } = setup(2);
    await manager.enqueue(1, plan(6));
    await manager.pause();
    expect(api.paused).toEqual([1, 2]);
    await complete(1);
    expect(api.started).toHaveLength(2); // paused: nothing new starts
    await manager.resume();
    expect(api.resumed).toEqual([2]); // #1 completed while paused
    expect(api.started).toHaveLength(3);
    await manager.cancel();
    expect(manager.snapshot.status).toBe('cancelled');
    expect(manager.snapshot.items.filter((i) => i.status === 'cancelled')).toHaveLength(5);
    expect(api.cancelled.sort()).toEqual([2, 3]);
    await manager.onChanged({ id: 2, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
    await manager.retryFailed();
    expect(manager.snapshot.status).toBe('running');
  });
  it('persists state and resumes after a service worker restart', async () => {
    const first = setup(2);
    await first.manager.enqueue(1, plan(3));
    const saved = first.getSaved();
    expect(saved?.items.filter((i) => i.status === 'active')).toHaveLength(2);
    // New worker instance with the same persisted state: active items are reconciled with Chrome.
    const api = new FakeDownloads();
    api.next = 10;
    const restarted = new DownloadManager(api, { load: async () => saved, save: async () => undefined }, { concurrency: () => 2, maxRetries: () => 0, onChange: () => undefined });
    await restarted.reconcile();
    expect(restarted.snapshot.items.filter((i) => i.status === 'failed')).toHaveLength(2);
    expect(api.started.map((s) => s.url)).toEqual(['https://e.com/2.png']);
  });
});
