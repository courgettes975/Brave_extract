// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/** Messages between the service worker and the offscreen recording document. */
import type { RecordingMode } from './utils/media-utils';

export interface OffscreenStart {
  type: 'REC_START';
  target: 'offscreen';
  streamId: string;
  mode: RecordingMode;
  maxMs: number;
}
export interface OffscreenStop {
  type: 'REC_STOP';
  target: 'offscreen';
}
export type OffscreenCommand = OffscreenStart | OffscreenStop;
export type OffscreenReply = { ok: true; mimeType?: string } | { ok: false; error: string };

/** Sent by the offscreen document when a recording is finished (stop, tab closed or time limit). */
export interface RecordingFile {
  type: 'REC_FILE';
  url: string;
  mimeType: string;
  size: number;
  durationMs: number;
  reason: 'stopped' | 'ended' | 'limit';
}
export interface RecordingFailure {
  type: 'REC_ERROR';
  error: string;
}
export type OffscreenEvent = RecordingFile | RecordingFailure;

/** Accepts only well-formed events whose blob URL belongs to this extension. */
export function validateOffscreenEvent(msg: unknown, extensionId: string): OffscreenEvent | null {
  if (typeof msg !== 'object' || msg === null) return null;
  const m = msg as Record<string, unknown>;
  if (m.type === 'REC_ERROR') return typeof m.error === 'string' ? { type: 'REC_ERROR', error: m.error.slice(0, 300) } : null;
  if (m.type !== 'REC_FILE') return null;
  if (typeof m.url !== 'string' || !m.url.startsWith(`blob:chrome-extension://${extensionId}/`)) return null;
  if (typeof m.mimeType !== 'string' || !/^(audio|video)\//.test(m.mimeType)) return null;
  const size = typeof m.size === 'number' && Number.isFinite(m.size) && m.size >= 0 ? m.size : null;
  const durationMs = typeof m.durationMs === 'number' && Number.isFinite(m.durationMs) && m.durationMs >= 0 ? m.durationMs : 0;
  const reason = m.reason === 'stopped' || m.reason === 'ended' || m.reason === 'limit' ? m.reason : null;
  if (size === null || reason === null) return null;
  return { type: 'REC_FILE', url: m.url, mimeType: m.mimeType.slice(0, 100), size, durationMs, reason };
}
