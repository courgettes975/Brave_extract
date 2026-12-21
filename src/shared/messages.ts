// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { AnalysisUpdate, ImageResource, RawDiscovery } from './models/image-resource';
import type { ExtensionSettings, FilterState } from './models/extension-settings';
import type { LogEntry } from './services/logger';
import { isValidDataUrl, MAX_URL_LENGTH } from './utils/url-utils';
import { DISCOVERY_SOURCES } from './models/image-resource';

export type ScanMode = 'quick' | 'deep';
export type ScanStatus = 'idle' | 'starting' | 'scanning' | 'analyzing' | 'paused' | 'completed' | 'stopped' | 'error';
export type ScanPhase = 'inject' | 'discover' | 'observe' | 'scroll' | 'network' | 'analyze' | 'content' | 'done';

export interface FrameProgress {
  frameId: number;
  url: string;
  status: 'running' | 'done' | 'error';
}

export interface ScanProgress {
  phase: ScanPhase;
  analyzed: number;
  toAnalyze: number;
  frames: FrameProgress[];
}

export interface ScanState {
  tabId: number;
  scanId: string;
  mode: ScanMode;
  status: ScanStatus;
  startedAt: number;
  finishedAt: number | null;
  pageUrl: string;
  pageTitle: string;
  resources: ImageResource[];
  selected: string[];
  filters: FilterState;
  progress: ScanProgress;
  log: LogEntry[];
  /** i18n key of a blocking error (e.g. restricted page). */
  errorCode: string | null;
  /** i18n keys describing honest limitations met during the scan. */
  limitations: string[];
  network: { webRequest: boolean; debugger: boolean };
  /** Monotonic revision, lets UIs skip identical refreshes. */
  revision: number;
}

export type DownloadItemStatus = 'queued' | 'active' | 'complete' | 'failed' | 'cancelled';

export interface DownloadItemState {
  key: string;
  tabId: number;
  resourceId: string;
  url: string;
  filename: string;
  frameId: number;
  status: DownloadItemStatus;
  downloadId: number | null;
  attempts: number;
  error: string | null;
  bytesReceived: number;
  totalBytes: number;
}

export interface DownloadQueueState {
  status: 'idle' | 'running' | 'paused' | 'completed' | 'cancelled';
  items: DownloadItemState[];
  startedAt: number | null;
  revision: number;
}

// ---------------------------------------------------------------------------
// UI (popup / gallery / options) → service worker
// ---------------------------------------------------------------------------
export type UiRequest =
  | { type: 'START_QUICK_SCAN'; tabId: number }
  | { type: 'START_DEEP_SCAN'; tabId: number }
  | { type: 'STOP_SCAN'; tabId: number }
  | { type: 'PAUSE_SCAN'; tabId: number }
  | { type: 'RESUME_SCAN'; tabId: number }
  | { type: 'GET_STATE'; tabId: number; sinceRevision?: number }
  | { type: 'CLEAR_STATE'; tabId: number }
  | { type: 'UPDATE_FILTERS'; tabId: number; filters: FilterState }
  | { type: 'UPDATE_SELECTION'; tabId: number; ids: string[]; mode: 'set' | 'add' | 'remove' }
  | { type: 'START_DOWNLOAD'; tabId: number; ids: string[] }
  | { type: 'PAUSE_DOWNLOADS' }
  | { type: 'RESUME_DOWNLOADS' }
  | { type: 'CANCEL_DOWNLOADS' }
  | { type: 'RETRY_FAILED_DOWNLOADS' }
  | { type: 'CLEAR_DOWNLOADS' }
  | { type: 'GET_DOWNLOAD_STATE' }
  | { type: 'ANALYZE_CONTENT'; tabId: number }
  | { type: 'OPEN_GALLERY'; tabId: number; focusUrl?: string }
  | { type: 'REPORT_MEASUREMENTS'; tabId: number; updates: AnalysisUpdate[] }
  | { type: 'SETTINGS_CHANGED' }
  | { type: 'SCAN_MEDIA'; tabId: number }
  | { type: 'DOWNLOAD_MEDIA'; tabId: number; urls: string[] }
  | { type: 'GET_RECORDING_STATE' }
  | { type: 'START_RECORDING'; tabId: number; mode: 'video' | 'audio' }
  | { type: 'STOP_RECORDING' }
  | { type: 'CLEAR_RECORDING_ERROR' };

// ---------------------------------------------------------------------------
// Service worker → UI (broadcast, fire and forget)
// ---------------------------------------------------------------------------
export type UiEvent =
  | { type: 'SCAN_PROGRESS'; tabId: number; status: ScanStatus; progress: ScanProgress; count: number; revision: number }
  | { type: 'SCAN_COMPLETED'; tabId: number; count: number; revision: number }
  | { type: 'SCAN_ERROR'; tabId: number; errorCode: string }
  | { type: 'DOWNLOAD_PROGRESS'; state: DownloadQueueState }
  | { type: 'DOWNLOAD_COMPLETED'; state: DownloadQueueState }
  | { type: 'DOWNLOAD_ERROR'; key: string; error: string };

// ---------------------------------------------------------------------------
// Service worker → content script
// ---------------------------------------------------------------------------
export interface ContentScanConfig {
  scanId: string;
  mode: ScanMode;
  settings: ExtensionSettings;
}

export type ContentCommand =
  | { type: 'CS_RUN_SCAN'; config: ContentScanConfig }
  | { type: 'CS_STOP'; scanId: string }
  | { type: 'CS_PAUSE'; scanId: string }
  | { type: 'CS_RESUME'; scanId: string }
  | { type: 'CS_ANALYZE_URLS'; scanId: string; urls: string[]; settings: ExtensionSettings }
  | { type: 'CS_PING' };

// ---------------------------------------------------------------------------
// Content script → service worker
// ---------------------------------------------------------------------------
export type ContentEvent =
  | { type: 'IMAGE_DISCOVERED'; scanId: string; pageUrl: string; pageTitle: string; frameUrl: string; items: RawDiscovery[] }
  | { type: 'IMAGE_ANALYZED'; scanId: string; updates: AnalysisUpdate[] }
  | { type: 'CS_SCAN_PROGRESS'; scanId: string; phase: ScanPhase; analyzed: number; toAnalyze: number }
  | { type: 'CS_SCAN_DONE'; scanId: string; limitations: string[] }
  | { type: 'CS_SCAN_ERROR'; scanId: string; message: string }
  | { type: 'CS_LOG'; scanId: string; entries: LogEntry[] };

export const UI_REQUEST_TYPES = new Set<UiRequest['type']>([
  'START_QUICK_SCAN', 'START_DEEP_SCAN', 'STOP_SCAN', 'PAUSE_SCAN', 'RESUME_SCAN', 'GET_STATE', 'CLEAR_STATE',
  'UPDATE_FILTERS', 'UPDATE_SELECTION', 'START_DOWNLOAD', 'PAUSE_DOWNLOADS', 'RESUME_DOWNLOADS', 'CANCEL_DOWNLOADS',
  'RETRY_FAILED_DOWNLOADS', 'CLEAR_DOWNLOADS', 'GET_DOWNLOAD_STATE', 'ANALYZE_CONTENT', 'OPEN_GALLERY', 'REPORT_MEASUREMENTS',
  'SETTINGS_CHANGED', 'SCAN_MEDIA', 'DOWNLOAD_MEDIA', 'GET_RECORDING_STATE', 'START_RECORDING', 'STOP_RECORDING', 'CLEAR_RECORDING_ERROR',
]);

export const CONTENT_EVENT_TYPES = new Set<ContentEvent['type']>([
  'IMAGE_DISCOVERED', 'IMAGE_ANALYZED', 'CS_SCAN_PROGRESS', 'CS_SCAN_DONE', 'CS_SCAN_ERROR', 'CS_LOG',
]);

// ---------------------------------------------------------------------------
// Validation. Data coming from a web page context is never trusted.
// ---------------------------------------------------------------------------
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const isTabId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isIdList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 100000 && v.every((x) => typeof x === 'string' && x.length < 64);

export function validateUiRequest(msg: unknown): UiRequest | null {
  if (!isObject(msg) || typeof msg.type !== 'string' || !UI_REQUEST_TYPES.has(msg.type as UiRequest['type'])) return null;
  const needsTab = !['PAUSE_DOWNLOADS', 'RESUME_DOWNLOADS', 'CANCEL_DOWNLOADS', 'RETRY_FAILED_DOWNLOADS', 'CLEAR_DOWNLOADS', 'GET_DOWNLOAD_STATE', 'SETTINGS_CHANGED', 'GET_RECORDING_STATE', 'STOP_RECORDING', 'CLEAR_RECORDING_ERROR'].includes(msg.type);
  if (needsTab && !isTabId(msg.tabId)) return null;
  if (msg.type === 'UPDATE_SELECTION' && (!isIdList(msg.ids) || !['set', 'add', 'remove'].includes(String(msg.mode)))) return null;
  if (msg.type === 'START_DOWNLOAD' && !isIdList(msg.ids)) return null;
  if (msg.type === 'UPDATE_FILTERS' && !isObject(msg.filters)) return null;
  if (msg.type === 'REPORT_MEASUREMENTS' && (!Array.isArray(msg.updates) || msg.updates.length > 2000)) return null;
  if (msg.type === 'DOWNLOAD_MEDIA' && (!Array.isArray(msg.urls) || msg.urls.length > 300 || !msg.urls.every((u) => typeof u === 'string' && u.length <= 4000))) return null;
  if (msg.type === 'START_RECORDING' && msg.mode !== 'video' && msg.mode !== 'audio') return null;
  if (msg.type === 'OPEN_GALLERY' && msg.focusUrl !== undefined && typeof msg.focusUrl !== 'string') return null;
  return msg as unknown as UiRequest;
}

const SOURCES = new Set<string>(DISCOVERY_SOURCES);
const KINDS = new Set(['raster', 'svg-external', 'svg-inline', 'svg-symbol', 'svg-sprite', 'canvas']);
const MIME_SOURCES = new Set(['content', 'network', 'data-url', 'element', 'metadata', 'extension', 'unknown']);

function finitePositive(v: unknown, max = 1e9): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : undefined;
}

function shortString(v: unknown, max: number): string | undefined {
  return typeof v === 'string' ? v.slice(0, max) : undefined;
}

export function isAcceptableResourceUrl(url: unknown, maxDataUrlLength: number): url is string {
  if (typeof url !== 'string' || url.length === 0) return false;
  if (url.startsWith('data:')) return url.length <= maxDataUrlLength && isValidDataUrl(url);
  if (url.length > MAX_URL_LENGTH) return false;
  return /^(https?:|blob:https?:|blob:null)/i.test(url);
}

/** Rebuilds a RawDiscovery from untrusted input, keeping only known, well-typed fields. */
export function sanitizeDiscovery(input: unknown, maxDataUrlLength: number): RawDiscovery | null {
  if (!isObject(input)) return null;
  if (!isAcceptableResourceUrl(input.url, maxDataUrlLength)) return null;
  if (typeof input.source !== 'string' || !SOURCES.has(input.source)) return null;
  const d: RawDiscovery = {
    url: input.url,
    source: input.source as RawDiscovery['source'],
    discoveredFrom: shortString(input.discoveredFrom, 200) ?? '',
  };
  if (typeof input.kind === 'string' && KINDS.has(input.kind)) d.kind = input.kind as RawDiscovery['kind'];
  const desc = shortString(input.descriptor, 20);
  if (desc) d.descriptor = desc;
  const numbers = ['descriptorWidth', 'descriptorDensity', 'declaredWidth', 'declaredHeight', 'confirmedWidth', 'confirmedHeight', 'displayedWidth', 'displayedHeight', 'fileSize'] as const;
  for (const key of numbers) {
    const value = finitePositive(input[key], key === 'fileSize' ? 1e11 : 1e6);
    if (value !== undefined) d[key] = value;
  }
  const mime = shortString(input.mimeType, 100);
  if (mime && /^image\/[a-z0-9.+-]+$/i.test(mime) && typeof input.mimeSource === 'string' && MIME_SOURCES.has(input.mimeSource)) {
    d.mimeType = mime.toLowerCase();
    d.mimeSource = input.mimeSource as RawDiscovery['mimeSource'];
  }
  if (typeof input.visible === 'boolean') d.visible = input.visible;
  if (typeof input.loaded === 'boolean') d.loaded = input.loaded;
  if (typeof input.isCurrentSrc === 'boolean') d.isCurrentSrc = input.isCurrentSrc;
  const group = shortString(input.elementGroup, 64);
  if (group) d.elementGroup = group;
  const alt = shortString(input.alt, 300);
  if (alt) d.alt = alt;
  return d;
}

export function sanitizeAnalysis(input: unknown, maxDataUrlLength: number): AnalysisUpdate | null {
  if (!isObject(input) || !isAcceptableResourceUrl(input.url, maxDataUrlLength)) return null;
  const u: AnalysisUpdate = { url: input.url };
  const w = finitePositive(input.width, 1e6);
  const h = finitePositive(input.height, 1e6);
  if (w) u.width = w;
  if (h) u.height = h;
  if (['confirmed', 'declared', 'estimated', 'unknown'].includes(String(input.confidence))) u.confidence = input.confidence as AnalysisUpdate['confidence'];
  if (['accessible', 'inaccessible', 'unknown'].includes(String(input.accessible))) u.accessible = input.accessible as AnalysisUpdate['accessible'];
  if (typeof input.previewable === 'boolean') u.previewable = input.previewable;
  const mime = shortString(input.mimeType, 100);
  if (mime && /^image\/[a-z0-9.+-]+$/i.test(mime) && typeof input.mimeSource === 'string' && MIME_SOURCES.has(input.mimeSource)) {
    u.mimeType = mime.toLowerCase();
    u.mimeSource = input.mimeSource as AnalysisUpdate['mimeSource'];
  }
  const size = finitePositive(input.fileSize, 1e11);
  if (size) u.fileSize = size;
  const hash = shortString(input.contentHash, 128);
  if (hash && /^[a-f0-9]+$/i.test(hash)) u.contentHash = hash;
  const phash = shortString(input.perceptualHash, 64);
  if (phash && /^[a-f0-9]+$/i.test(phash)) u.perceptualHash = phash;
  if (typeof input.animated === 'boolean') u.animated = input.animated;
  if (typeof input.transparent === 'boolean') u.transparent = input.transparent;
  if (input.error === null) u.error = null;
  else {
    const err = shortString(input.error, 200);
    if (err) u.error = err;
  }
  if (typeof input.resolvedDataUrl === 'string' && input.resolvedDataUrl.length <= maxDataUrlLength && isValidDataUrl(input.resolvedDataUrl)) {
    u.resolvedDataUrl = input.resolvedDataUrl;
  }
  return u;
}

export function validateContentEvent(msg: unknown): ContentEvent | null {
  if (!isObject(msg) || typeof msg.type !== 'string' || !CONTENT_EVENT_TYPES.has(msg.type as ContentEvent['type'])) return null;
  if (typeof msg.scanId !== 'string' || msg.scanId.length > 64) return null;
  switch (msg.type) {
    case 'IMAGE_DISCOVERED':
      if (!Array.isArray(msg.items) || msg.items.length > 5000) return null;
      return msg as unknown as ContentEvent;
    case 'IMAGE_ANALYZED':
      if (!Array.isArray(msg.updates) || msg.updates.length > 5000) return null;
      return msg as unknown as ContentEvent;
    case 'CS_LOG':
      if (!Array.isArray(msg.entries) || msg.entries.length > 500) return null;
      return msg as unknown as ContentEvent;
    default:
      return msg as unknown as ContentEvent;
  }
}

/** Sends a message to the service worker and unwraps `{ ok, data, error }` replies. */
export async function sendToBackground<T = unknown>(request: UiRequest): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(request)) as { ok: boolean; data?: T; error?: string } | undefined;
  if (!reply) throw new Error('errNoResponse');
  if (!reply.ok) throw new Error(reply.error ?? 'errUnknown');
  return reply.data as T;
}
