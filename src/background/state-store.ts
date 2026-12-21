// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { AnalysisUpdate, ImageResource, RawDiscovery } from '../shared/models/image-resource';
import type { ScanMode, ScanState } from '../shared/messages';
import { DEFAULT_FILTERS, type FilterState } from '../shared/models/extension-settings';
import { applyAnalysis, createResource, mergeDiscovery, type FrameContext } from '../shared/services/resource-factory';
import { appendLog, type LogEntry } from '../shared/services/logger';
import type { LogLevel } from '../shared/models/extension-settings';

/**
 * Scan states live in memory while the service worker is awake and are mirrored to
 * chrome.storage.session (RAM only, cleared with the browser) so that a restarted worker or a
 * reopened popup/gallery can resume. Writes are debounced.
 */
const KEY_PREFIX = 'scan:';
const SAVE_DELAY_MS = 400;
export const MAX_RESOURCES = 20000;

interface Entry {
  state: ScanState;
  index: Map<string, number>;
  saveTimer: ReturnType<typeof setTimeout> | null;
}

export interface StorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export function newScanState(tabId: number, scanId: string, mode: ScanMode, filters: FilterState = DEFAULT_FILTERS): ScanState {
  return {
    tabId,
    scanId,
    mode,
    status: 'starting',
    startedAt: Date.now(),
    finishedAt: null,
    pageUrl: '',
    pageTitle: '',
    resources: [],
    selected: [],
    filters,
    progress: { phase: 'inject', analyzed: 0, toAnalyze: 0, frames: [] },
    log: [],
    errorCode: null,
    limitations: [],
    network: { webRequest: false, debugger: false },
    revision: 1,
  };
}

function buildIndex(resources: ImageResource[]): Map<string, number> {
  const index = new Map<string, number>();
  resources.forEach((r, i) => index.set(r.url, i));
  return index;
}

export class ScanStateStore {
  private entries = new Map<number, Entry>();

  constructor(private readonly storage: StorageArea, private readonly squareTolerance = () => 0.01) {}

  async get(tabId: number): Promise<ScanState | null> {
    const cached = this.entries.get(tabId);
    if (cached) return cached.state;
    const stored = await this.storage.get(KEY_PREFIX + tabId);
    const state = stored[KEY_PREFIX + tabId] as ScanState | undefined;
    if (!state || typeof state !== 'object' || !Array.isArray(state.resources)) return null;
    this.entries.set(tabId, { state, index: buildIndex(state.resources), saveTimer: null });
    return state;
  }

  set(state: ScanState): void {
    const existing = this.entries.get(state.tabId);
    if (existing?.saveTimer) clearTimeout(existing.saveTimer);
    this.entries.set(state.tabId, { state, index: buildIndex(state.resources), saveTimer: null });
    this.scheduleSave(state.tabId);
  }

  async delete(tabId: number): Promise<void> {
    const entry = this.entries.get(tabId);
    if (entry?.saveTimer) clearTimeout(entry.saveTimer);
    this.entries.delete(tabId);
    await this.storage.remove(KEY_PREFIX + tabId);
  }

  touch(tabId: number): void {
    const entry = this.entries.get(tabId);
    if (!entry) return;
    entry.state.revision++;
    this.scheduleSave(tabId);
  }

  /** Level 1 deduplication: one resource per exact URL. */
  addDiscoveries(tabId: number, items: RawDiscovery[], ctx: FrameContext): number {
    const entry = this.entries.get(tabId);
    if (!entry) return 0;
    let added = 0;
    for (const item of items) {
      const i = entry.index.get(item.url);
      if (i !== undefined) {
        mergeDiscovery(entry.state.resources[i]!, item, this.squareTolerance());
        continue;
      }
      if (entry.state.resources.length >= MAX_RESOURCES) {
        if (!entry.state.limitations.includes('limitMaxResources')) entry.state.limitations.push('limitMaxResources');
        break;
      }
      const resource = createResource(item, ctx, entry.state.resources.length, this.squareTolerance());
      entry.index.set(item.url, entry.state.resources.length);
      entry.state.resources.push(resource);
      added++;
    }
    this.touch(tabId);
    return added;
  }

  applyAnalysis(tabId: number, updates: AnalysisUpdate[]): number {
    const entry = this.entries.get(tabId);
    if (!entry) return 0;
    let applied = 0;
    for (const u of updates) {
      const i = entry.index.get(u.url);
      if (i === undefined) continue;
      applyAnalysis(entry.state.resources[i]!, u, this.squareTolerance());
      applied++;
    }
    if (applied) this.touch(tabId);
    return applied;
  }

  appendLog(tabId: number, entries: LogEntry[], level: LogLevel): void {
    const entry = this.entries.get(tabId);
    if (!entry) return;
    entry.state.log = appendLog(entry.state.log, entries, level);
    this.touch(tabId);
  }

  private scheduleSave(tabId: number): void {
    const entry = this.entries.get(tabId);
    if (!entry || entry.saveTimer) return;
    entry.saveTimer = setTimeout(() => {
      entry.saveTimer = null;
      void this.save(tabId);
    }, SAVE_DELAY_MS);
  }

  /** Persists now. On quota errors, large data: URLs are dropped from the persisted copy only. */
  async save(tabId: number): Promise<void> {
    const entry = this.entries.get(tabId);
    if (!entry) return;
    try {
      await this.storage.set({ [KEY_PREFIX + tabId]: entry.state });
    } catch {
      const slim: ScanState = {
        ...entry.state,
        resources: entry.state.resources.filter((r) => !(r.isDataUrl && r.url.length > 20000)).map((r) => (r.resolvedUrl && r.resolvedUrl.length > 20000 ? { ...r, resolvedUrl: null } : r)),
        limitations: [...new Set([...entry.state.limitations, 'limitStorageQuota'])],
      };
      try {
        await this.storage.set({ [KEY_PREFIX + tabId]: slim });
      } catch {
        /* keep the in-memory state; persistence is best effort */
      }
    }
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((tabId) => this.save(tabId)));
  }

  /** Lists tab ids with a persisted state (used for cleanup after a worker restart). */
  async storedTabIds(): Promise<number[]> {
    const all = await this.storage.get(null);
    return Object.keys(all).filter((k) => k.startsWith(KEY_PREFIX)).map((k) => Number(k.slice(KEY_PREFIX.length))).filter(Number.isInteger);
  }
}
