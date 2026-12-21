// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * Manifest V3 service worker. It is ephemeral: every listener is registered synchronously at the
 * top level, and all durable state is in chrome.storage (session for scans and downloads, sync for
 * settings). In-memory maps are only caches rebuilt from storage after a restart.
 */
import { sanitizeAnalysis, validateContentEvent, validateUiRequest, type DownloadQueueState, type UiRequest } from '../shared/messages';
import { sanitizeFilters } from '../shared/models/extension-settings';
import type { AnalysisUpdate } from '../shared/models/image-resource';
import { planDownloads } from '../shared/services/download-planner';
import { loadSettings } from '../shared/services/storage-service';
import { createResource } from '../shared/services/resource-factory';
import { resolveUrl } from '../shared/utils/url-utils';
import { DownloadManager } from './download-manager';
import { detachLeftoverDebuggers } from './network-capture';
import { validateOffscreenEvent } from '../shared/media-messages';
import type { RecordingState } from '../shared/utils/media-utils';
import { chromeMediaDeps, MediaService } from './media-service';
import { RecordingController } from './recorder';
import { broadcast, isRestrictedUrl, mapInjectionError, ScanOrchestrator } from './scan-orchestrator';

const BOOT_TIME = Date.now();
const orchestrator = new ScanOrchestrator();
const DOWNLOADS_KEY = 'downloads';
const DOWNLOAD_ALARM = 'downloads-tick';

const downloads = new DownloadManager(
  {
    download: (o) => chrome.downloads.download(o),
    cancel: (id) => chrome.downloads.cancel(id),
    pause: (id) => chrome.downloads.pause(id),
    resume: (id) => chrome.downloads.resume(id),
    search: (q) => chrome.downloads.search(q),
  },
  {
    load: async () => ((await chrome.storage.session.get(DOWNLOADS_KEY))[DOWNLOADS_KEY] as DownloadQueueState | undefined) ?? null,
    save: async (state) => {
      await chrome.storage.session.set({ [DOWNLOADS_KEY]: state }).catch(() => undefined);
    },
  },
  {
    concurrency: async () => (await loadSettings()).maxConcurrentDownloads,
    maxRetries: async () => (await loadSettings()).maxDownloadRetries,
    onChange: (state) => {
      broadcast({ type: state.status === 'completed' ? 'DOWNLOAD_COMPLETED' : 'DOWNLOAD_PROGRESS', state });
      // An alarm wakes the worker while downloads run, so the queue survives a worker restart.
      if (state.status === 'running' || state.status === 'paused') void chrome.alarms.create(DOWNLOAD_ALARM, { periodInMinutes: 0.5 });
      else void chrome.alarms.clear(DOWNLOAD_ALARM);
    },
  },
);

const media = new MediaService(chromeMediaDeps(isRestrictedUrl, mapInjectionError));
const RECORDING_KEY = 'recording';
const OFFSCREEN_URL = 'offscreen/offscreen.html';

async function hasOffscreen(): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
  return contexts.length > 0;
}

const recorder = new RecordingController({
  getTab: (tabId) => chrome.tabs.get(tabId),
  restrictedReason: isRestrictedUrl,
  getStreamId: (tabId) => chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }),
  hasOffscreen,
  createOffscreen: () =>
    chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.USER_MEDIA, chrome.offscreen.Reason.AUDIO_PLAYBACK],
      justification: 'Record the audio/video of the tab chosen by the user and keep it audible while recording.',
    }),
  closeOffscreen: async () => {
    if (await hasOffscreen()) await chrome.offscreen.closeDocument();
  },
  sendOffscreen: (command) => chrome.runtime.sendMessage(command),
  download: (o) => chrome.downloads.download({ url: o.url, filename: o.filename, conflictAction: 'uniquify', saveAs: false }),
  load: async () => ((await chrome.storage.session.get(RECORDING_KEY))[RECORDING_KEY] as RecordingState | undefined) ?? null,
  save: async (state) => {
    await chrome.storage.session.set({ [RECORDING_KEY]: state }).catch(() => undefined);
  },
  badge: (tabId, text) => {
    void chrome.action.setBadgeBackgroundColor({ tabId, color: '#c92a2a' }).catch(() => undefined);
    void chrome.action.setBadgeText({ tabId, text }).catch(() => undefined);
  },
  now: () => Date.now(),
});

// ----------------------------------------------------------------------------- helpers
async function flashBadge(tabId: number | undefined, text: string, color: string): Promise<void> {
  if (tabId === undefined) return;
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
    setTimeout(() => void chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined), 4000);
  } catch {
    /* tab closed */
  }
}

async function openGallery(tabId: number, focusUrl?: string): Promise<void> {
  const base = chrome.runtime.getURL('gallery/gallery.html');
  const params = new URLSearchParams({ tabId: String(tabId) });
  if (focusUrl) params.set('focus', focusUrl.slice(0, 2000));
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
    const existing = contexts.find((c) => c.documentUrl?.startsWith(`${base}?tabId=${tabId}`) && c.tabId !== -1);
    if (existing && existing.tabId >= 0) {
      await chrome.tabs.update(existing.tabId, { active: true, ...(focusUrl ? { url: `${base}?${params}` } : {}) });
      if (existing.windowId >= 0) await chrome.windows.update(existing.windowId, { focused: true });
      return;
    }
  } catch {
    /* getContexts unavailable: open a new tab */
  }
  await chrome.tabs.create({ url: `${base}?${params}` });
}

async function startDownloadForIds(tabId: number, ids: string[]): Promise<number> {
  const state = await orchestrator.store.get(tabId);
  if (!state) throw new Error('errNoScan');
  const settings = await loadSettings();
  const wanted = new Set(ids);
  const resources = state.resources.filter((r) => wanted.has(r.id) && !(r.isBlob && !r.resolvedUrl));
  if (resources.length === 0) throw new Error('errNothingToDownload');
  const planned = planDownloads(resources, {
    fileNameTemplate: settings.fileNameTemplate,
    folderTemplate: settings.folderTemplate,
    pageUrl: state.pageUrl,
    pageTitle: state.pageTitle,
  });
  return downloads.enqueue(tabId, planned);
}

async function applyUiMeasurements(tabId: number, updates: AnalysisUpdate[]): Promise<number> {
  const state = await orchestrator.store.get(tabId);
  if (!state) return 0;
  const settings = await loadSettings();
  const byUrl = new Map(state.resources.map((r) => [r.url, r]));
  const clean = updates
    .map((u) => sanitizeAnalysis(u, settings.maxInlinePayloadBytes * 2))
    .filter((u): u is AnalysisUpdate => u !== null)
    .map((u) => {
      const r = byUrl.get(u.url);
      // An extension page can decode the image but cannot read SVG source: SVG sizes stay estimates.
      if (r && r.format === 'svg') u.confidence = 'estimated';
      return u;
    });
  const n = orchestrator.store.applyAnalysis(tabId, clean);
  if (n) broadcast({ type: 'SCAN_PROGRESS', tabId, status: state.status, progress: state.progress, count: state.resources.length, revision: state.revision });
  return n;
}

// ----------------------------------------------------------------------------- UI requests
async function handleUiRequest(req: UiRequest): Promise<unknown> {
  switch (req.type) {
    case 'START_QUICK_SCAN':
      return orchestrator.startScan(req.tabId, 'quick');
    case 'START_DEEP_SCAN':
      return orchestrator.startScan(req.tabId, 'deep');
    case 'STOP_SCAN':
      await orchestrator.stopScan(req.tabId);
      return orchestrator.store.get(req.tabId);
    case 'PAUSE_SCAN':
    case 'RESUME_SCAN':
      await orchestrator.pauseScan(req.tabId, req.type === 'PAUSE_SCAN');
      return true;
    case 'GET_STATE': {
      const state = await orchestrator.store.get(req.tabId);
      if (state && req.sinceRevision !== undefined && state.revision === req.sinceRevision) return { unchanged: true, revision: state.revision };
      return state;
    }
    case 'CLEAR_STATE':
      await orchestrator.invalidate(req.tabId);
      return true;
    case 'UPDATE_FILTERS': {
      const state = await orchestrator.store.get(req.tabId);
      if (!state) return false;
      state.filters = sanitizeFilters(req.filters, state.filters);
      orchestrator.store.touch(req.tabId);
      return state.revision;
    }
    case 'UPDATE_SELECTION': {
      const state = await orchestrator.store.get(req.tabId);
      if (!state) return false;
      const known = new Set(state.resources.map((r) => r.id));
      const ids = req.ids.filter((id) => known.has(id));
      if (req.mode === 'set') state.selected = ids;
      else if (req.mode === 'add') state.selected = [...new Set([...state.selected, ...ids])];
      else {
        const remove = new Set(ids);
        state.selected = state.selected.filter((id) => !remove.has(id));
      }
      orchestrator.store.touch(req.tabId);
      return { selected: state.selected.length, revision: state.revision };
    }
    case 'START_DOWNLOAD':
      return startDownloadForIds(req.tabId, req.ids);
    case 'PAUSE_DOWNLOADS':
      await downloads.pause();
      return downloads.snapshot;
    case 'RESUME_DOWNLOADS':
      await downloads.resume();
      return downloads.snapshot;
    case 'CANCEL_DOWNLOADS':
      await downloads.cancel();
      return downloads.snapshot;
    case 'RETRY_FAILED_DOWNLOADS':
      await downloads.retryFailed();
      return downloads.snapshot;
    case 'CLEAR_DOWNLOADS':
      await downloads.clear();
      return downloads.snapshot;
    case 'GET_DOWNLOAD_STATE':
      return downloads.init();
    case 'ANALYZE_CONTENT':
      await orchestrator.analyzeContent(req.tabId);
      return true;
    case 'OPEN_GALLERY':
      await openGallery(req.tabId, req.focusUrl);
      return true;
    case 'REPORT_MEASUREMENTS':
      return applyUiMeasurements(req.tabId, req.updates);
    case 'SETTINGS_CHANGED':
      return true;
    case 'SCAN_MEDIA':
      return media.scan(req.tabId);
    case 'DOWNLOAD_MEDIA':
      return media.download(req.tabId, req.urls);
    case 'GET_RECORDING_STATE':
      return recorder.init();
    case 'START_RECORDING':
      await recorder.init();
      return recorder.start(req.tabId, req.mode);
    case 'STOP_RECORDING':
      await recorder.init();
      return recorder.stop();
    case 'CLEAR_RECORDING_ERROR':
      await recorder.clearError();
      return recorder.snapshot;
    default:
      return null;
  }
}

function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (isExtensionPage(sender)) {
    // Events from the offscreen recording document (a trusted extension page, payload still validated).
    const recEvent = validateOffscreenEvent(message, chrome.runtime.id);
    if (recEvent) {
      void recorder.init().then(() => (recEvent.type === 'REC_FILE' ? recorder.onFile(recEvent) : recorder.onError(recEvent.error)));
      return false;
    }
    const req = validateUiRequest(message);
    if (!req) return false; // UI events broadcast by the worker itself are ignored here.
    (async () => {
      try {
        sendResponse({ ok: true, data: await handleUiRequest(req) });
      } catch (error) {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    })();
    return true;
  }
  if (sender.tab) {
    const event = validateContentEvent(message);
    if (event) void orchestrator.handleContentEvent(event, sender).catch((e) => console.error('content event', e));
  }
  return false;
});

// ----------------------------------------------------------------------------- tabs lifecycle
chrome.tabs.onRemoved.addListener((tabId) => {
  void orchestrator.invalidate(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // A new document (navigation or reload) invalidates the cached scan of this tab.
  if (changeInfo.status === 'loading') {
    void orchestrator.store.get(tabId).then((state) => {
      if (state && state.status !== 'starting') void orchestrator.invalidate(tabId);
    });
  }
});

// ----------------------------------------------------------------------------- downloads
chrome.downloads.onChanged.addListener((delta) => {
  void downloads.onChanged(delta);
  if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') void recorder.init().then(() => recorder.onDownloadEnded(delta.id));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === DOWNLOAD_ALARM) {
    void downloads.reconcile();
  } else if (alarm.name.startsWith('scan-timeout:')) {
    const tabId = Number(alarm.name.split(':')[1]);
    if (Number.isInteger(tabId)) void orchestrator.finish(tabId, 'stopped');
  }
});

// ----------------------------------------------------------------------------- context menus
const MENU = { scan: 'be-scan', download: 'be-download', gallery: 'be-gallery', best: 'be-best' } as const;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU.scan, title: chrome.i18n.getMessage('menuScan'), contexts: ['page', 'frame'] });
    chrome.contextMenus.create({ id: MENU.download, title: chrome.i18n.getMessage('menuDownloadImage'), contexts: ['image'] });
    chrome.contextMenus.create({ id: MENU.best, title: chrome.i18n.getMessage('menuBestResolution'), contexts: ['image'] });
    chrome.contextMenus.create({ id: MENU.gallery, title: chrome.i18n.getMessage('menuOpenGallery'), contexts: ['page', 'frame', 'image'] });
  });
});

async function downloadSingleImage(tabId: number | undefined, srcUrl: string, pageUrl: string): Promise<void> {
  const url = resolveUrl(srcUrl, pageUrl || 'about:blank');
  if (!url || url.startsWith('blob:')) {
    await flashBadge(tabId, '!', '#c92a2a');
    return;
  }
  const settings = await loadSettings();
  const resource = createResource({ url, source: 'DOM', discoveredFrom: 'context-menu' }, { pageUrl, pageTitle: '', frameUrl: pageUrl, frameId: 0, frameType: 'main' }, 0);
  const [plan] = planDownloads([resource], { fileNameTemplate: settings.fileNameTemplate, folderTemplate: settings.folderTemplate, pageUrl, pageTitle: '' });
  try {
    await downloads.enqueue(tabId ?? -1, [plan!]);
    await flashBadge(tabId, 'OK', '#2b8a3e');
  } catch {
    await flashBadge(tabId, '!', '#c92a2a');
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const tabId = tab?.id;
  void (async () => {
    switch (info.menuItemId) {
      case MENU.scan:
        if (tabId === undefined) return;
        await orchestrator.startScan(tabId, 'quick');
        await openGallery(tabId);
        break;
      case MENU.download:
        if (info.srcUrl) await downloadSingleImage(tabId, info.srcUrl, info.pageUrl ?? '');
        break;
      case MENU.best:
        if (tabId === undefined) return;
        await orchestrator.startScan(tabId, 'quick');
        await openGallery(tabId, info.srcUrl);
        break;
      case MENU.gallery:
        if (tabId === undefined) return;
        if (!(await orchestrator.store.get(tabId))) await orchestrator.startScan(tabId, 'quick');
        await openGallery(tabId);
        break;
      default:
        break;
    }
  })().catch(() => void flashBadge(tabId, '!', '#c92a2a'));
});

// ----------------------------------------------------------------------------- keyboard commands
chrome.commands.onCommand.addListener((command, tab) => {
  const tabId = tab?.id;
  if (tabId === undefined) return;
  void (async () => {
    if (command === 'quick-scan' || command === 'deep-scan') {
      const state = await orchestrator.startScan(tabId, command === 'deep-scan' ? 'deep' : 'quick');
      if (state.status === 'error') await flashBadge(tabId, '!', '#c92a2a');
    } else if (command === 'open-gallery') {
      if (!(await orchestrator.store.get(tabId))) await orchestrator.startScan(tabId, 'quick');
      await openGallery(tabId);
    }
  })();
});

// ----------------------------------------------------------------------------- start-up cleanup
async function startupCleanup(): Promise<void> {
  // Never leave a debugger attached after a worker restart.
  await detachLeftoverDebuggers(orchestrator.activeTabIds()).catch(() => undefined);
  // Drop states of tabs that no longer exist.
  for (const tabId of await orchestrator.store.storedTabIds()) {
    try {
      await chrome.tabs.get(tabId);
    } catch {
      await orchestrator.store.delete(tabId);
    }
  }
  // Scans interrupted by a worker restart cannot resume (content scripts lost their channel).
  for (const tabId of await orchestrator.store.storedTabIds()) {
    const state = await orchestrator.store.get(tabId);
    if (state && state.startedAt < BOOT_TIME && ['starting', 'scanning', 'analyzing', 'paused'].includes(state.status) && !orchestrator.activeTabIds().has(tabId)) {
      state.status = 'stopped';
      state.limitations = [...new Set([...state.limitations, 'limitWorkerRestarted'])];
      orchestrator.store.touch(tabId);
    }
  }
  await recorder.init();
  const queue = await downloads.init();
  if (queue.status === 'running') await downloads.reconcile();
}

void startupCleanup();

