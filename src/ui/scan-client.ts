// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { AnalysisUpdate } from '../shared/models/image-resource';
import type { FilterState } from '../shared/models/extension-settings';
import { sendToBackground, type DownloadQueueState, type ScanState, type UiEvent } from '../shared/messages';
import { throttle } from '../shared/utils/concurrency-utils';

type Listener = (state: ScanState | null) => void;
type DownloadListener = (state: DownloadQueueState) => void;

/**
 * Keeps a UI page in sync with the scan state held by the service worker.
 * The worker broadcasts lightweight events; the client re-fetches the full state (throttled).
 */
export class ScanClient {
  state: ScanState | null = null;
  downloads: DownloadQueueState | null = null;
  private listeners: Listener[] = [];
  private downloadListeners: DownloadListener[] = [];
  private refreshThrottled = throttle(() => void this.refresh(), 400);
  private pendingMeasurements: AnalysisUpdate[] = [];
  private flushMeasurements = throttle(() => void this.sendMeasurements(), 800);

  constructor(readonly tabId: number) {
    chrome.runtime.onMessage.addListener((msg: UiEvent) => {
      if (!msg || typeof msg !== 'object') return;
      if ((msg.type === 'SCAN_PROGRESS' || msg.type === 'SCAN_COMPLETED' || msg.type === 'SCAN_ERROR') && msg.tabId === this.tabId) {
        if (msg.type === 'SCAN_COMPLETED') this.refreshThrottled.flush();
        this.refreshThrottled();
        if (msg.type === 'SCAN_COMPLETED') setTimeout(() => void this.refresh(), 50);
      } else if (msg.type === 'DOWNLOAD_PROGRESS' || msg.type === 'DOWNLOAD_COMPLETED') {
        this.downloads = msg.state;
        this.downloadListeners.forEach((l) => l(msg.state));
      }
    });
  }

  onChange(listener: Listener): void {
    this.listeners.push(listener);
  }

  onDownloads(listener: DownloadListener): void {
    this.downloadListeners.push(listener);
  }

  async refresh(): Promise<ScanState | null> {
    const reply = await sendToBackground<ScanState | { unchanged: true; revision: number } | null>({
      type: 'GET_STATE',
      tabId: this.tabId,
      ...(this.state ? { sinceRevision: this.state.revision } : {}),
    }).catch(() => null);
    if (reply && 'unchanged' in reply) return this.state;
    this.state = reply;
    this.listeners.forEach((l) => l(this.state));
    return this.state;
  }

  async refreshDownloads(): Promise<DownloadQueueState> {
    const state = await sendToBackground<DownloadQueueState>({ type: 'GET_DOWNLOAD_STATE' });
    this.downloads = state;
    this.downloadListeners.forEach((l) => l(state));
    return state;
  }

  async scan(mode: 'quick' | 'deep'): Promise<ScanState> {
    const state = await sendToBackground<ScanState>({ type: mode === 'deep' ? 'START_DEEP_SCAN' : 'START_QUICK_SCAN', tabId: this.tabId });
    this.state = state;
    this.listeners.forEach((l) => l(state));
    return state;
  }

  async stop(): Promise<void> {
    await sendToBackground({ type: 'STOP_SCAN', tabId: this.tabId });
    await this.refresh();
  }

  async pause(paused: boolean): Promise<void> {
    await sendToBackground({ type: paused ? 'PAUSE_SCAN' : 'RESUME_SCAN', tabId: this.tabId });
  }

  async setFilters(filters: FilterState): Promise<void> {
    if (this.state) this.state.filters = filters;
    await sendToBackground({ type: 'UPDATE_FILTERS', tabId: this.tabId, filters }).catch(() => undefined);
  }

  /** Optimistic local update, then persisted in the worker. */
  async select(ids: string[], mode: 'set' | 'add' | 'remove'): Promise<void> {
    if (this.state) {
      const current = new Set(this.state.selected);
      if (mode === 'set') this.state.selected = [...new Set(ids)];
      else if (mode === 'add') this.state.selected = [...new Set([...current, ...ids])];
      else {
        const remove = new Set(ids);
        this.state.selected = this.state.selected.filter((id) => !remove.has(id));
      }
      this.listeners.forEach((l) => l(this.state));
    }
    await sendToBackground({ type: 'UPDATE_SELECTION', tabId: this.tabId, ids, mode }).catch(() => undefined);
  }

  async download(ids: string[]): Promise<number> {
    return sendToBackground<number>({ type: 'START_DOWNLOAD', tabId: this.tabId, ids });
  }

  /** Sizes measured when previews load in the extension page (not subject to the page CSP). */
  reportMeasurement(update: AnalysisUpdate): void {
    this.pendingMeasurements.push(update);
    this.flushMeasurements();
  }

  private async sendMeasurements(): Promise<void> {
    const updates = this.pendingMeasurements.splice(0, 2000);
    if (!updates.length) return;
    await sendToBackground({ type: 'REPORT_MEASUREMENTS', tabId: this.tabId, updates }).catch(() => undefined);
  }
}
