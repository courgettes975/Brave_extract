// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ContentEvent, ScanMode, ScanState, UiEvent } from '../shared/messages';
import { sanitizeAnalysis, sanitizeDiscovery } from '../shared/messages';
import type { ExtensionSettings } from '../shared/models/extension-settings';
import type { FrameType, RawDiscovery } from '../shared/models/image-resource';
import type { FrameContext } from '../shared/services/resource-factory';
import { loadSettings } from '../shared/services/storage-service';
import { throttle } from '../shared/utils/concurrency-utils';
import { hasPermission, isDebuggerAttached, startDebuggerCapture, startWebRequestCapture, stopDebuggerCapture, stopWebRequestCapture } from './network-capture';
import { newScanState, ScanStateStore } from './state-store';

const CONTENT_SCRIPT = 'content/content-script.js';
const RESTRICTED = /^(chrome|edge|brave|opera|vivaldi|about|chrome-extension|devtools|view-source|chrome-search|chrome-untrusted|moz-extension):/i;
const WEB_STORES = /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons|addons\.opera\.com)/i;
const SCAN_TIMEOUT_MS = 10 * 60 * 1000;

export function broadcast(event: UiEvent): void {
  chrome.runtime.sendMessage(event).catch(() => {
    /* no UI open */
  });
}

/** Maps Chrome scripting errors to user-facing i18n keys (spec §46-47). */
export function mapInjectionError(message: string, url?: string): string {
  if (url && WEB_STORES.test(url)) return 'errWebStore';
  if (url && RESTRICTED.test(url)) return 'errRestrictedPage';
  if (/extensions gallery|web store/i.test(message)) return 'errWebStore';
  if (/chrome:\/\/|edge:\/\/|cannot access a chrome|cannot be scripted|restricted|about:/i.test(message)) return 'errRestrictedPage';
  if (/file:\/\//i.test(message) || (url && url.startsWith('file:'))) return 'errFileUrl';
  if (/permission|cannot access contents|host/i.test(message)) return 'errNoPermission';
  if (/no tab with id|tab was closed/i.test(message)) return 'errTabClosed';
  if (/error page|frame with id 0 is showing error/i.test(message)) return 'errErrorPage';
  return 'errInjectionFailed';
}

export function isRestrictedUrl(url: string | undefined): string | null {
  if (!url) return null;
  if (WEB_STORES.test(url)) return 'errWebStore';
  if (RESTRICTED.test(url)) return 'errRestrictedPage';
  return null;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

interface ActiveScan {
  scanId: string;
  frames: Map<number, { url: string; status: 'running' | 'done' | 'error'; analyzed: number; toAnalyze: number }>;
  contentScanId: string | null;
  contentPending: number;
  settings: ExtensionSettings;
  startedAt: number;
}

export class ScanOrchestrator {
  readonly store: ScanStateStore;
  private active = new Map<number, ActiveScan>();
  private progressBroadcasters = new Map<number, ReturnType<typeof throttle<[ScanState]>>>();

  constructor() {
    this.store = new ScanStateStore(chrome.storage.session as unknown as ConstructorParameters<typeof ScanStateStore>[0]);
  }

  activeTabIds(): Set<number> {
    return new Set(this.active.keys());
  }

  private progressBroadcast(state: ScanState): void {
    let fn = this.progressBroadcasters.get(state.tabId);
    if (!fn) {
      fn = throttle((s: ScanState) => broadcast({ type: 'SCAN_PROGRESS', tabId: s.tabId, status: s.status, progress: s.progress, count: s.resources.length, revision: s.revision }), 250);
      this.progressBroadcasters.set(state.tabId, fn);
    }
    fn(state);
  }

  async startScan(tabId: number, mode: ScanMode): Promise<ScanState> {
    const settings = await loadSettings();
    const previous = await this.store.get(tabId);
    if (this.active.has(tabId)) await this.stopScan(tabId);
    const scanId = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const state = newScanState(tabId, scanId, mode, previous?.filters ?? settings.defaultFilters);
    this.store.set(state);

    let tabUrl: string | undefined;
    try {
      const tab = await chrome.tabs.get(tabId);
      tabUrl = tab.url ?? tab.pendingUrl;
      state.pageTitle = tab.title ?? '';
    } catch {
      return this.fail(state, 'errTabClosed');
    }
    const restricted = isRestrictedUrl(tabUrl);
    if (restricted) return this.fail(state, restricted);
    if (tabUrl) state.pageUrl = tabUrl;

    let results: chrome.scripting.InjectionResult<unknown>[];
    try {
      results = await chrome.scripting.executeScript({ target: { tabId, allFrames: settings.scanIframes }, files: [CONTENT_SCRIPT] });
    } catch (error) {
      return this.fail(state, mapInjectionError(error instanceof Error ? error.message : String(error), tabUrl));
    }
    const scan: ActiveScan = { scanId, frames: new Map(), contentScanId: null, contentPending: 0, settings, startedAt: Date.now() };
    this.active.set(tabId, scan);
    state.status = 'scanning';
    state.progress.phase = 'discover';

    await Promise.all(results.map(async (r) => {
      try {
        const reply = (await chrome.tabs.sendMessage(tabId, { type: 'CS_RUN_SCAN', config: { scanId, mode, settings } }, { frameId: r.frameId })) as { ok?: boolean } | undefined;
        if (reply?.ok) scan.frames.set(r.frameId, { url: '', status: 'running', analyzed: 0, toAnalyze: 0 });
      } catch {
        // A frame that navigated away or refused the message is skipped.
      }
    }));
    if (scan.frames.size === 0) {
      this.active.delete(tabId);
      return this.fail(state, 'errInjectionFailed');
    }
    if (settings.scanIframes && results.length === 1) {
      // Only the main frame was reachable: other frames (if any) need the optional host permission.
      const broad = await hasPermission([], ['<all_urls>']);
      if (!broad) state.limitations.push('limitFramesActiveTab');
    }
    if (mode === 'deep') await this.startNetwork(tabId, state, settings);
    this.updateProgress(tabId, state);
    void chrome.alarms.create(`scan-timeout:${tabId}`, { when: Date.now() + SCAN_TIMEOUT_MS });
    return state;
  }

  private async startNetwork(tabId: number, state: ScanState, settings: ExtensionSettings): Promise<void> {
    const sink = (t: number, frameId: number, items: RawDiscovery[]) => this.ingestNetwork(t, frameId, items);
    if (settings.useWebRequest) {
      if (await hasPermission(['webRequest'], ['<all_urls>'])) {
        state.network.webRequest = startWebRequestCapture(tabId, sink, settings.includeIcons);
      } else {
        state.limitations.push('limitWebRequestPermission');
      }
    }
    if (settings.useDebugger) {
      if (await hasPermission(['debugger'])) {
        try {
          await startDebuggerCapture(tabId, sink, settings.includeIcons);
          state.network.debugger = true;
        } catch (error) {
          const code = error instanceof Error ? error.message : 'errDebuggerAttach';
          state.limitations.push(code === 'errDebuggerBusy' ? 'limitDebuggerBusy' : 'limitDebuggerFailed');
          this.store.appendLog(tabId, [{ time: Date.now(), level: 'warn', code, message: 'mode DevTools indisponible' }], settings.logLevel);
        }
      } else {
        state.limitations.push('limitDebuggerPermission');
      }
    }
  }

  private ingestNetwork(tabId: number, frameId: number, items: RawDiscovery[]): void {
    const scan = this.active.get(tabId);
    void this.store.get(tabId).then((state) => {
      if (!state || !scan) return;
      this.store.addDiscoveries(tabId, items, this.frameContext(state, frameId, ''));
      this.progressBroadcast(state);
    });
  }

  private async stopNetwork(tabId: number): Promise<void> {
    stopWebRequestCapture(tabId);
    if (isDebuggerAttached(tabId)) await stopDebuggerCapture(tabId);
  }

  private fail(state: ScanState, errorCode: string): ScanState {
    state.status = 'error';
    state.errorCode = errorCode;
    state.finishedAt = Date.now();
    this.store.set(state);
    broadcast({ type: 'SCAN_ERROR', tabId: state.tabId, errorCode });
    return state;
  }

  async stopScan(tabId: number): Promise<void> {
    const scan = this.active.get(tabId);
    if (!scan) return;
    await Promise.allSettled([...scan.frames.keys()].map((frameId) => chrome.tabs.sendMessage(tabId, { type: 'CS_STOP', scanId: scan.scanId }, { frameId })));
    await this.finish(tabId, 'stopped');
  }

  async pauseScan(tabId: number, paused: boolean): Promise<void> {
    const scan = this.active.get(tabId);
    const state = await this.store.get(tabId);
    if (!scan || !state) return;
    await Promise.allSettled([...scan.frames.keys()].map((frameId) => chrome.tabs.sendMessage(tabId, { type: paused ? 'CS_PAUSE' : 'CS_RESUME', scanId: scan.scanId }, { frameId })));
    state.status = paused ? 'paused' : 'analyzing';
    this.store.touch(tabId);
    this.progressBroadcast(state);
  }

  /** Called when all frames reported, on stop, on timeout. Always releases network capture. */
  async finish(tabId: number, status: 'completed' | 'stopped' | 'error'): Promise<void> {
    const scan = this.active.get(tabId);
    this.active.delete(tabId);
    await this.stopNetwork(tabId);
    void chrome.alarms.clear(`scan-timeout:${tabId}`);
    const state = await this.store.get(tabId);
    if (!state || (scan && state.scanId !== scan.scanId)) return;
    state.status = status;
    state.finishedAt = Date.now();
    state.progress.phase = 'done';
    // Cross-origin frames that were actually scanned (extended access) are not a limitation.
    if (state.resources.some((r) => r.frameType === 'cross-origin')) state.limitations = state.limitations.filter((l) => l !== 'limitCrossOriginIframe');
    this.store.touch(tabId);
    await this.store.save(tabId);
    this.progressBroadcasters.get(tabId)?.flush();
    broadcast({ type: 'SCAN_COMPLETED', tabId, count: state.resources.length, revision: state.revision });
    void chrome.action.setBadgeBackgroundColor({ tabId, color: '#3b5bdb' }).catch(() => undefined);
    void chrome.action.setBadgeText({ tabId, text: state.resources.length > 999 ? '999+' : String(state.resources.length) }).catch(() => undefined);
  }

  private frameContext(state: ScanState, frameId: number, frameUrl: string): FrameContext {
    let frameType: FrameType = 'main';
    if (frameId !== 0) frameType = originOf(frameUrl) && originOf(frameUrl) === originOf(state.pageUrl) ? 'same-origin' : 'cross-origin';
    return { pageUrl: state.pageUrl, pageTitle: state.pageTitle, frameUrl: frameUrl || state.pageUrl, frameId, frameType };
  }

  private updateProgress(tabId: number, state: ScanState): void {
    const scan = this.active.get(tabId);
    if (!scan) return;
    let analyzed = 0;
    let toAnalyze = 0;
    for (const f of scan.frames.values()) {
      analyzed += f.analyzed;
      toAnalyze += f.toAnalyze;
    }
    state.progress.analyzed = analyzed;
    state.progress.toAnalyze = toAnalyze;
    state.progress.frames = [...scan.frames.entries()].map(([frameId, f]) => ({ frameId, url: f.url, status: f.status }));
    this.progressBroadcast(state);
  }

  /** Handles a validated message coming from a content script. */
  async handleContentEvent(event: ContentEvent, sender: chrome.runtime.MessageSender): Promise<void> {
    const tabId = sender.tab?.id;
    const frameId = sender.frameId ?? 0;
    if (tabId === undefined) return;
    const scan = this.active.get(tabId);
    const state = await this.store.get(tabId);
    if (!state) return;
    const isMain = scan?.scanId === event.scanId && state.scanId === event.scanId;
    const isContent = scan?.contentScanId === event.scanId || state.scanId === event.scanId;
    if (!isMain && !(event.type === 'IMAGE_ANALYZED' && isContent) && !(event.type === 'CS_SCAN_DONE' && isContent)) return;
    const settings = scan?.settings ?? (await loadSettings());
    const maxData = Math.ceil(settings.maxInlinePayloadBytes * 1.4) + 100;

    switch (event.type) {
      case 'IMAGE_DISCOVERED': {
        if (frameId === 0) {
          if (event.pageUrl) state.pageUrl = event.pageUrl.slice(0, 4000);
          if (event.pageTitle) state.pageTitle = event.pageTitle.slice(0, 300);
        }
        const frame = scan?.frames.get(frameId);
        if (frame && typeof event.frameUrl === 'string') frame.url = event.frameUrl.slice(0, 2000);
        const items = event.items.map((i) => sanitizeDiscovery(i, maxData)).filter((i): i is RawDiscovery => i !== null);
        this.store.addDiscoveries(tabId, items, this.frameContext(state, frameId, String(event.frameUrl ?? '')));
        break;
      }
      case 'IMAGE_ANALYZED': {
        const updates = event.updates.map((u) => sanitizeAnalysis(u, maxData)).filter((u) => u !== null);
        this.store.applyAnalysis(tabId, updates);
        break;
      }
      case 'CS_SCAN_PROGRESS': {
        const frame = scan?.frames.get(frameId);
        if (frame) {
          frame.analyzed = Math.max(0, Number(event.analyzed) || 0);
          frame.toAnalyze = Math.max(0, Number(event.toAnalyze) || 0);
        }
        if (frameId === 0 && ['discover', 'observe', 'scroll', 'analyze', 'content'].includes(event.phase)) {
          state.progress.phase = event.phase;
          if (state.status !== 'paused') state.status = event.phase === 'analyze' ? 'analyzing' : 'scanning';
        }
        break;
      }
      case 'CS_LOG':
        this.store.appendLog(tabId, event.entries.slice(0, 500), settings.logLevel);
        break;
      case 'CS_SCAN_ERROR':
        this.store.appendLog(tabId, [{ time: Date.now(), level: 'error', code: 'logFrameError', message: String(event.message).slice(0, 300) }], settings.logLevel);
        if (scan?.frames.get(frameId)) scan.frames.get(frameId)!.status = 'error';
        break;
      case 'CS_SCAN_DONE': {
        const codes = (Array.isArray(event.limitations) ? event.limitations : []).filter((c): c is string => typeof c === 'string' && /^limit[A-Za-z]+$/.test(c));
        state.limitations = [...new Set([...state.limitations, ...codes])];
        if (scan && scan.contentScanId === event.scanId) {
          scan.contentPending--;
          if (scan.contentPending <= 0) {
            scan.contentScanId = null;
            // Content analysis started without a running scan: release the temporary entry.
            if (scan.frames.size === 0) {
              this.active.delete(tabId);
              void chrome.alarms.clear(`scan-timeout:${tabId}`);
            }
          }
          break;
        }
        const frame = scan?.frames.get(frameId);
        if (frame && frame.status === 'running') frame.status = 'done';
        if (scan && [...scan.frames.values()].every((f) => f.status !== 'running')) {
          this.updateProgress(tabId, state);
          await this.finish(tabId, codes.includes('limitStoppedByUser') ? 'stopped' : 'completed');
          return;
        }
        break;
      }
      default:
        break;
    }
    this.store.touch(tabId);
    this.updateProgress(tabId, state);
    if (!scan) this.progressBroadcast(state);
  }

  /** Optional content comparison of the already discovered resources (spec §28). */
  async analyzeContent(tabId: number): Promise<void> {
    const state = await this.store.get(tabId);
    if (!state) throw new Error('errNoScan');
    const settings = await loadSettings();
    const scanId = `c${Date.now().toString(36)}`;
    let scan = this.active.get(tabId);
    if (!scan) {
      scan = { scanId: state.scanId, frames: new Map(), contentScanId: null, contentPending: 0, settings, startedAt: Date.now() };
      this.active.set(tabId, scan);
    }
    scan.contentScanId = scanId;
    const byFrame = new Map<number, string[]>();
    for (const r of state.resources) {
      if (r.isBlob) continue;
      const list = byFrame.get(r.frameId) ?? [];
      list.push(r.url);
      byFrame.set(r.frameId, list);
    }
    scan.contentPending = byFrame.size;
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [...byFrame.keys()] }, files: [CONTENT_SCRIPT] });
    } catch (error) {
      throw new Error(mapInjectionError(error instanceof Error ? error.message : String(error), state.pageUrl), { cause: error });
    }
    await Promise.allSettled([...byFrame.entries()].map(([frameId, urls]) => chrome.tabs.sendMessage(tabId, { type: 'CS_ANALYZE_URLS', scanId, urls, settings }, { frameId })));
    // The temporary entry is released when the frames report CS_SCAN_DONE; keep a safety timeout.
    void chrome.alarms.create(`scan-timeout:${tabId}`, { when: Date.now() + SCAN_TIMEOUT_MS });
  }

  /** Cache invalidation: navigation / reload / tab closed (spec §39). */
  async invalidate(tabId: number): Promise<void> {
    if (this.active.has(tabId)) {
      this.active.delete(tabId);
      await this.stopNetwork(tabId);
    }
    await this.store.delete(tabId);
    void chrome.alarms.clear(`scan-timeout:${tabId}`);
    void chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
  }
}
