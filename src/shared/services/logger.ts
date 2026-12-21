// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { LogLevel } from '../models/extension-settings';
import { redactUrl } from '../utils/url-utils';

export interface LogEntry {
  time: number;
  level: LogLevel;
  /** i18n key or short code, e.g. "logCorsBlocked". */
  code: string;
  message: string;
  url?: string;
  context?: string;
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
export const MAX_LOG_ENTRIES = 1500;

export function shouldLog(level: LogLevel, threshold: LogLevel): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[threshold];
}

/** Redacts everything that could contain secrets before an entry is stored. */
export function sanitizeEntry(entry: LogEntry): LogEntry {
  const clean: LogEntry = {
    time: Number.isFinite(entry.time) ? entry.time : Date.now(),
    level: (['debug', 'info', 'warn', 'error'] as const).includes(entry.level) ? entry.level : 'info',
    code: String(entry.code ?? '').slice(0, 80),
    message: String(entry.message ?? '')
      .replace(/https?:\/\/[^\s"'<>]+/g, (u) => redactUrl(u))
      .replace(/(bearer|token|cookie|authorization)[=:\s]+\S+/gi, '$1=REDACTED')
      .slice(0, 1000),
  };
  if (entry.url) clean.url = redactUrl(String(entry.url)).slice(0, 2000);
  if (entry.context) clean.context = String(entry.context).slice(0, 200);
  return clean;
}

export function appendLog(log: LogEntry[], entries: LogEntry[], threshold: LogLevel): LogEntry[] {
  const kept = entries.filter((e) => shouldLog(e.level, threshold)).map(sanitizeEntry);
  const merged = log.concat(kept);
  return merged.length > MAX_LOG_ENTRIES ? merged.slice(merged.length - MAX_LOG_ENTRIES) : merged;
}

export interface DiagnosticInfo {
  extensionVersion: string;
  userAgent: string;
  pageOrigin: string;
  settings: Record<string, unknown>;
  stats: Record<string, unknown>;
  permissions: Record<string, boolean>;
  log: LogEntry[];
}

/** Diagnostic export: no cookies, no tokens, page reduced to its origin, URLs redacted. */
export function buildDiagnostic(info: DiagnosticInfo): string {
  return JSON.stringify(
    {
      generator: 'Brave_extract diagnostic',
      generatedAt: new Date().toISOString(),
      ...info,
      log: info.log.map(sanitizeEntry).map((e) => ({ ...e, time: new Date(e.time).toISOString() })),
    },
    null,
    2,
  );
}
