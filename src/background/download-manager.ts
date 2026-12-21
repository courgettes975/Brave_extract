// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { DownloadItemState, DownloadQueueState } from '../shared/messages';
import type { PlannedDownload } from '../shared/services/download-planner';
import { sanitizeFileName } from '../shared/utils/file-utils';

/** Subset of chrome.downloads used by the queue (injected so the queue can be unit tested). */
export interface DownloadsApi {
  download(options: { url: string; filename: string; conflictAction: 'uniquify'; saveAs: false }): Promise<number>;
  cancel(id: number): Promise<void>;
  pause(id: number): Promise<void>;
  resume(id: number): Promise<void>;
  search(query: { id: number }): Promise<{ id: number; state: string; error?: string; canResume?: boolean; bytesReceived?: number; totalBytes?: number }[]>;
}

export interface QueuePersistence {
  load(): Promise<DownloadQueueState | null>;
  save(state: DownloadQueueState): Promise<void>;
}

export interface QueueOptions {
  concurrency: () => Promise<number> | number;
  maxRetries: () => Promise<number> | number;
  onChange: (state: DownloadQueueState) => void;
}

const MAX_ITEMS = 10000;

export function emptyQueue(): DownloadQueueState {
  return { status: 'idle', items: [], startedAt: null, revision: 0 };
}

/** Error codes from chrome.downloads that are worth retrying. */
const RETRYABLE = /^(NETWORK_|SERVER_FAILED|SERVER_NO_RANGE|SERVER_UNREACHABLE|FILE_TRANSIENT_ERROR|CRASH)/;

/**
 * Download queue (spec §30-31): bounded concurrency, pause/resume/cancel, retries, error log.
 * State is persisted in chrome.storage.session so that a restarted service worker resumes it.
 */
export class DownloadManager {
  private state: DownloadQueueState = emptyQueue();
  private loaded = false;
  private pumping = false;
  private seq = 0;

  constructor(private readonly api: DownloadsApi, private readonly persistence: QueuePersistence, private readonly o: QueueOptions) {}

  async init(): Promise<DownloadQueueState> {
    if (this.loaded) return this.state;
    const stored = await this.persistence.load();
    if (stored && Array.isArray(stored.items)) this.state = stored;
    this.loaded = true;
    return this.state;
  }

  get snapshot(): DownloadQueueState {
    return this.state;
  }

  private async commit(): Promise<void> {
    this.state.revision++;
    const s = this.state;
    const pending = s.items.some((i) => i.status === 'queued' || i.status === 'active');
    if (!pending && s.status === 'running') s.status = 'completed';
    await this.persistence.save(s);
    this.o.onChange(s);
  }

  async enqueue(tabId: number, planned: PlannedDownload[]): Promise<number> {
    await this.init();
    // Completed history is kept for display but trimmed.
    if (this.state.items.length + planned.length > MAX_ITEMS) {
      this.state.items = this.state.items.filter((i) => i.status === 'queued' || i.status === 'active');
    }
    const items: DownloadItemState[] = planned.slice(0, MAX_ITEMS).map((p) => ({
      key: `d${Date.now().toString(36)}_${(this.seq++).toString(36)}`,
      tabId,
      resourceId: p.resourceId,
      url: p.url,
      filename: p.filename,
      frameId: p.frameId,
      status: 'queued',
      downloadId: null,
      attempts: 0,
      error: null,
      bytesReceived: 0,
      totalBytes: 0,
    }));
    this.state.items.push(...items);
    if (this.state.status !== 'paused') this.state.status = 'running';
    this.state.startedAt ??= Date.now();
    await this.commit();
    await this.pump();
    return items.length;
  }

  /** Starts queued items up to the concurrency limit. */
  async pump(): Promise<void> {
    await this.init();
    if (this.pumping || this.state.status !== 'running') return;
    this.pumping = true;
    try {
      const limit = Math.max(1, await this.o.concurrency());
      while (this.state.status === 'running') {
        const active = this.state.items.filter((i) => i.status === 'active').length;
        const next = this.state.items.find((i) => i.status === 'queued');
        if (!next || active >= limit) break;
        await this.start(next);
      }
    } finally {
      this.pumping = false;
    }
    await this.commit();
  }

  private async start(item: DownloadItemState): Promise<void> {
    item.status = 'active';
    item.attempts++;
    item.error = null;
    try {
      item.downloadId = await this.api.download({ url: item.url, filename: item.filename, conflictAction: 'uniquify', saveAs: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/filename/i.test(message) && item.attempts <= 1) {
        // Some file systems reject names we considered valid: retry once with a minimal safe name.
        const ext = /\.([a-z0-9]{1,5})$/i.exec(item.filename)?.[1] ?? 'img';
        item.filename = `Brave_extract/${sanitizeFileName(`image-${item.key}.${ext}`)}`;
        item.status = 'queued';
        return;
      }
      item.status = 'failed';
      item.error = /invalid url|not allowed/i.test(message) ? 'errDownloadUrl' : message.slice(0, 200);
      item.downloadId = null;
    }
  }

  /** chrome.downloads.onChanged handler. */
  async onChanged(delta: { id: number; state?: { current?: string }; error?: { current?: string } }): Promise<void> {
    await this.init();
    const item = this.state.items.find((i) => i.downloadId === delta.id);
    if (!item) return;
    const state = delta.state?.current;
    if (state === 'complete') {
      item.status = 'complete';
      await this.pump();
      return;
    }
    if (state === 'interrupted' || delta.error?.current) {
      await this.handleInterrupted(item, delta.error?.current ?? 'INTERRUPTED');
      await this.pump();
    }
  }

  private async handleInterrupted(item: DownloadItemState, code: string): Promise<void> {
    if (code === 'USER_CANCELED') {
      item.status = 'cancelled';
      item.error = 'errDownloadCancelled';
      return;
    }
    const maxRetries = await this.o.maxRetries();
    if (RETRYABLE.test(code) && item.attempts <= maxRetries) {
      // Try a real resume first, then a new download.
      if (item.downloadId !== null) {
        const [info] = await this.api.search({ id: item.downloadId }).catch(() => []);
        if (info?.canResume) {
          try {
            await this.api.resume(item.downloadId);
            item.attempts++;
            return;
          } catch {
            /* fall back to a fresh download */
          }
        }
      }
      item.status = 'queued';
      item.downloadId = null;
      return;
    }
    item.status = 'failed';
    item.error = code.startsWith('FILE_NO_SPACE') ? 'errDiskFull' : code.startsWith('FILE_') ? `errFile:${code}` : `errNetwork:${code}`;
  }

  async pause(): Promise<void> {
    await this.init();
    if (this.state.status !== 'running') return;
    this.state.status = 'paused';
    await Promise.allSettled(this.state.items.filter((i) => i.status === 'active' && i.downloadId !== null).map((i) => this.api.pause(i.downloadId!)));
    await this.commit();
  }

  async resume(): Promise<void> {
    await this.init();
    if (this.state.status !== 'paused') return;
    this.state.status = 'running';
    await Promise.allSettled(this.state.items.filter((i) => i.status === 'active' && i.downloadId !== null).map((i) => this.api.resume(i.downloadId!)));
    await this.pump();
  }

  async cancel(): Promise<void> {
    await this.init();
    for (const item of this.state.items) {
      if (item.status === 'queued') item.status = 'cancelled';
      else if (item.status === 'active') {
        item.status = 'cancelled';
        if (item.downloadId !== null) await this.api.cancel(item.downloadId).catch(() => undefined);
      }
    }
    this.state.status = 'cancelled';
    await this.commit();
  }

  async retryFailed(): Promise<void> {
    await this.init();
    let n = 0;
    for (const item of this.state.items) {
      if (item.status === 'failed' || (item.status === 'cancelled' && item.error !== null)) {
        item.status = 'queued';
        item.attempts = 0;
        item.error = null;
        item.downloadId = null;
        n++;
      }
    }
    if (n) this.state.status = 'running';
    await this.commit();
    await this.pump();
  }

  async clear(): Promise<void> {
    await this.init();
    this.state.items = this.state.items.filter((i) => i.status === 'active' || i.status === 'queued');
    if (!this.state.items.length) this.state = { ...emptyQueue(), revision: this.state.revision };
    await this.commit();
  }

  /** After a service worker restart: reconcile "active" items with Chrome's real state. */
  async reconcile(): Promise<void> {
    await this.init();
    for (const item of this.state.items.filter((i) => i.status === 'active')) {
      if (item.downloadId === null) {
        item.status = 'queued';
        continue;
      }
      const [info] = await this.api.search({ id: item.downloadId }).catch(() => []);
      if (!info) item.status = 'queued';
      else if (info.state === 'complete') item.status = 'complete';
      else if (info.state === 'interrupted') await this.handleInterrupted(item, info.error ?? 'INTERRUPTED');
      else {
        item.bytesReceived = info.bytesReceived ?? 0;
        item.totalBytes = info.totalBytes ?? 0;
      }
    }
    await this.pump();
  }

  get isActive(): boolean {
    return this.state.status === 'running' || this.state.status === 'paused';
  }
}
