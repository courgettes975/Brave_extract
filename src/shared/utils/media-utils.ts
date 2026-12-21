// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * Pure helpers for audio/video support: classification of raw page data, file names and
 * MediaRecorder format selection. No DOM and no chrome.* access, so everything is unit-testable.
 */
import { sanitizeFileName, formatDate, formatTime, stripExtension } from './file-utils';

export type MediaKind = 'video' | 'audio';
/**
 * How the media reaches the player:
 *  - direct: one file at a normal URL, can be downloaded as is;
 *  - blob:   MediaSource / blob: URL (YouTube, most streaming sites), no file to download;
 *  - hls/dash: playlist of small segments, no single file.
 */
export type MediaDelivery = 'direct' | 'blob' | 'hls' | 'dash';
export type MediaSource = 'element' | 'source-tag' | 'link' | 'meta' | 'timing';

/** What the in-page scanner collects, deliberately dumb: all decisions are made here. */
export interface RawMedia {
  url: string;
  source: MediaSource;
  /** Tag name for element/source-tag ("video" | "audio"), initiatorType for timing entries. */
  hint?: string;
  mimeType?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  title?: string;
}

export interface MediaItem {
  id: string;
  url: string;
  kind: MediaKind;
  delivery: MediaDelivery;
  source: MediaSource;
  mimeType: string | null;
  extension: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  title: string;
  /** True when the file can be fetched with chrome.downloads. */
  downloadable: boolean;
}

const VIDEO_EXT = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogv', 'avi', 'wmv', 'flv', '3gp', 'mpg', 'mpeg'];
const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'weba', 'wma', 'aif', 'aiff'];
const EXT_RE = new RegExp(`\\.(${[...VIDEO_EXT, ...AUDIO_EXT].join('|')})$`, 'i');
const SEGMENT_EXT = /\.(m4s|ts|cmfv|cmfa|cmft|aacp|vtt|srt)$/i;
/** Adaptive-streaming chunk URLs (YouTube "videoplayback", numbered segments…): partial data, never listed. */
const SEGMENT_PATH = /(\/videoplayback\b|[/_-]seg(?:ment)?[-_]?\d+|[/_-]chunk[-_]?\d+|[?&](?:range|rn|sq)=\d)/i;

export const MAX_MEDIA_ITEMS = 300;
const MAX_MEDIA_URL = 4000;
const SOURCES = new Set<string>(['element', 'source-tag', 'link', 'meta', 'timing']);

/** Rebuilds a RawMedia from untrusted page data, keeping only known, well-typed fields. */
export function sanitizeRawMedia(input: unknown): RawMedia | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  if (typeof o.url !== 'string' || o.url.length === 0 || o.url.length > MAX_MEDIA_URL || !/^(https?:|blob:)/i.test(o.url)) return null;
  if (typeof o.source !== 'string' || !SOURCES.has(o.source)) return null;
  const out: RawMedia = { url: o.url, source: o.source as MediaSource };
  if (typeof o.hint === 'string') out.hint = o.hint.slice(0, 30).toLowerCase();
  if (typeof o.mimeType === 'string' && /^(audio|video)\/[a-z0-9.+-]+/i.test(o.mimeType)) out.mimeType = o.mimeType.slice(0, 100);
  const pos = (v: unknown, max: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : undefined);
  const d = pos(o.durationSec, 1e7);
  if (d !== undefined) out.durationSec = d;
  const w = pos(o.width, 20000);
  const h = pos(o.height, 20000);
  if (w !== undefined && h !== undefined) {
    out.width = w;
    out.height = h;
  }
  if (typeof o.title === 'string' && o.title.trim()) out.title = o.title.slice(0, 200);
  return out;
}

function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split(/[?#]/)[0] ?? '';
  }
}

export function extensionOfUrl(url: string): string {
  const m = /\.([a-z0-9]{2,5})$/i.exec(pathnameOf(url));
  return m ? m[1]!.toLowerCase() : '';
}

export function kindFromExtension(ext: string): MediaKind | null {
  const e = ext.toLowerCase();
  if (VIDEO_EXT.includes(e)) return 'video';
  if (AUDIO_EXT.includes(e)) return 'audio';
  return null;
}

export function kindFromMime(mime: string | null | undefined): MediaKind | null {
  const m = (mime ?? '').toLowerCase();
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return null;
}

export function extensionFromMime(mime: string | null | undefined): string {
  const m = (mime ?? '').toLowerCase().split(';')[0]!.trim();
  const table: Record<string, string> = {
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/ogg': 'ogv', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/opus': 'opus',
    'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/webm': 'webm',
  };
  return table[m] ?? '';
}

/** Detects HLS / DASH playlists by extension (those are descriptions of segments, not media). */
export function deliveryFromUrl(url: string): MediaDelivery {
  if (url.startsWith('blob:')) return 'blob';
  const path = pathnameOf(url).toLowerCase();
  if (path.endsWith('.m3u8')) return 'hls';
  if (path.endsWith('.mpd')) return 'dash';
  return 'direct';
}

export function isSegmentUrl(url: string): boolean {
  if (url.startsWith('blob:') || url.startsWith('data:')) return false;
  return SEGMENT_EXT.test(pathnameOf(url)) || SEGMENT_PATH.test(url);
}

function shortHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * Turns raw scanner output into a clean, de-duplicated list. Rules:
 *  - only http(s) and blob: URLs;
 *  - adaptive-streaming segments are dropped;
 *  - timing entries and links count only when the URL really looks like media;
 *  - a media element's own source always counts (kind from the tag);
 *  - blob: media are kept but flagged as not downloadable (the recorder is the way to save them).
 */
export function classifyMedia(raw: readonly RawMedia[]): MediaItem[] {
  const byUrl = new Map<string, MediaItem>();
  for (const r of raw) {
    if (!/^(https?:|blob:)/i.test(r.url)) continue;
    if (isSegmentUrl(r.url)) continue;
    const ext = extensionOfUrl(r.url);
    const delivery = deliveryFromUrl(r.url);
    const hintKind = r.hint === 'video' || r.hint === 'audio' ? r.hint : null;
    const kind = kindFromMime(r.mimeType) ?? kindFromExtension(ext) ?? hintKind;
    const looksLikeMedia = EXT_RE.test(pathnameOf(r.url)) || delivery === 'hls' || delivery === 'dash' || kindFromMime(r.mimeType) !== null;
    const fromPlayer = r.source === 'element' || r.source === 'source-tag';
    if (!fromPlayer && !looksLikeMedia) continue;
    const resolvedKind: MediaKind = kind ?? 'video';
    const existing = byUrl.get(r.url);
    const item: MediaItem = existing ?? {
      id: `m-${shortHash(r.url)}`,
      url: r.url,
      kind: resolvedKind,
      delivery,
      source: r.source,
      mimeType: r.mimeType ? r.mimeType.toLowerCase().split(';')[0]!.trim() : null,
      extension: ext || extensionFromMime(r.mimeType) || (resolvedKind === 'audio' ? 'mp3' : 'mp4'),
      durationSec: null,
      width: null,
      height: null,
      title: '',
      downloadable: delivery === 'direct',
    };
    if (r.durationSec && Number.isFinite(r.durationSec) && r.durationSec > 0) item.durationSec = r.durationSec;
    if (r.width && r.height && r.width > 0 && r.height > 0) {
      item.width = r.width;
      item.height = r.height;
    }
    if (r.title && !item.title) item.title = r.title.slice(0, 200);
    // An element/source-tag sighting is more informative than a bare timing entry.
    if (fromPlayer && item.source !== 'element') item.source = r.source;
    byUrl.set(r.url, item);
    if (byUrl.size >= MAX_MEDIA_ITEMS) break;
  }
  // Direct files first, then the ones that can only be recorded; video before audio.
  const order = (m: MediaItem): number => (m.downloadable ? 0 : 2) + (m.kind === 'video' ? 0 : 1);
  return [...byUrl.values()].sort((a, b) => order(a) - order(b));
}

/** "1:02:03" or "4:05". Empty when unknown. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export const MEDIA_FOLDER = 'Brave_extract/medias';

function domainOf(pageUrl: string): string {
  try {
    return new URL(pageUrl).hostname.replace(/^www\./, '') || 'site';
  } catch {
    return 'site';
  }
}

/** Relative download path of a direct media file: Brave_extract/medias/<domain>/<name>.<ext>. */
export function mediaDownloadPath(item: Pick<MediaItem, 'url' | 'extension' | 'kind' | 'title'>, pageUrl: string): string {
  let base: string;
  try {
    base = stripExtension(decodeURIComponent(pathnameOf(item.url).split('/').filter(Boolean).pop() ?? ''));
  } catch {
    base = '';
  }
  if (!base || /^[0-9a-f-]{24,}$/i.test(base)) base = item.title || (item.kind === 'audio' ? 'audio' : 'video');
  const ext = item.extension || (item.kind === 'audio' ? 'mp3' : 'mp4');
  const name = sanitizeFileName(`${base}.${ext}`, `${item.kind}.${ext}`);
  return `${MEDIA_FOLDER}/${sanitizeFileName(domainOf(pageUrl), 'site', 60)}/${name}`;
}

export type RecordingMode = 'video' | 'audio';

/** Video is recorded as AVI (Motion-JPEG + PCM), sound only as WAV (PCM): the formats the user asked for. */
export const RECORDING_FORMATS = {
  video: { extension: 'avi', mimeType: 'video/x-msvideo' },
  audio: { extension: 'wav', mimeType: 'audio/wav' },
} as const;

export function recordingExtension(mode: RecordingMode): string {
  return RECORDING_FORMATS[mode].extension;
}

/** Relative path of a finished recording: Brave_extract/medias/enregistrements/<domain>-<title>-<date>-<time>.<ext>. */
export function recordingPath(opts: { pageUrl: string; title: string; mode: RecordingMode; date: Date }): string {
  const ext = recordingExtension(opts.mode);
  const title = opts.title.trim() ? ` ${opts.title.trim()}` : '';
  const raw = `${domainOf(opts.pageUrl)}${title} ${formatDate(opts.date)} ${formatTime(opts.date)}`;
  const file = sanitizeFileName(`${raw}.${ext}`, `recording.${ext}`);
  return `${MEDIA_FOLDER}/enregistrements/${file}`;
}

/**
 * Limits of one recording. AVI (JPEG frames) and WAV (raw PCM) are much bigger than WebM, and the file is
 * assembled in the browser before it is written, hence the shorter video limit (about 0.5 GB).
 */
export const MAX_VIDEO_RECORDING_MS = 10 * 60 * 1000;
export const MAX_AUDIO_RECORDING_MS = 60 * 60 * 1000;
export const AVI_FPS = 15;
export const AVI_MAX_WIDTH = 1280;
export const AVI_JPEG_QUALITY = 0.7;

export function maxRecordingMs(mode: RecordingMode): number {
  return mode === 'video' ? MAX_VIDEO_RECORDING_MS : MAX_AUDIO_RECORDING_MS;
}

export interface RecordingState {
  status: 'idle' | 'starting' | 'recording' | 'saving';
  tabId: number | null;
  mode: RecordingMode;
  startedAt: number | null;
  pageUrl: string;
  pageTitle: string;
  mimeType: string | null;
  /** i18n key of the last problem (shown once, then cleared). */
  errorCode: string | null;
  /** Relative path of the last saved file. */
  lastFile: string | null;
  /** chrome.downloads id of the file being written; the offscreen document is kept until it ends. */
  downloadId: number | null;
}

export const IDLE_RECORDING: RecordingState = {
  status: 'idle', tabId: null, mode: 'video', startedAt: null, pageUrl: '', pageTitle: '', mimeType: null, errorCode: null, lastFile: null, downloadId: null,
};

/** Maps chrome.tabCapture / getUserMedia error text to an i18n key. */
export function mapRecordingError(message: string): string {
  if (/not been invoked|activeTab|permission/i.test(message)) return 'errRecordNotInvoked';
  if (/empty recording/i.test(message)) return 'errRecordEmpty';
  if (/already|active stream|in use/i.test(message)) return 'errRecordBusy';
  if (/cannot capture|chrome:\/\/|restricted|extension/i.test(message)) return 'errRecordRestricted';
  if (/no tab|tab was closed/i.test(message)) return 'errTabClosed';
  return 'errRecordFailed';
}
