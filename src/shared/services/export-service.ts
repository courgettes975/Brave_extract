// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageResource, VariantGroup } from '../models/image-resource';
import { indexGroups } from './deduplication-service';

export type ExportFormat = 'csv' | 'json' | 'txt';
export type ExportScope = 'all' | 'filtered' | 'selected';

export const EXPORT_COLUMNS = [
  'url', 'normalizedUrl', 'fileName', 'width', 'height', 'dimensionConfidence', 'aspectRatio', 'orientation',
  'pixels', 'extension', 'mimeType', 'format', 'sources', 'discoveredFrom', 'pageUrl', 'frameUrl', 'visible',
  'accessible', 'status', 'fileSize', 'variantGroup', 'isBestInGroup', 'probableTracking',
] as const;

export interface ExportRow {
  url: string;
  normalizedUrl: string;
  fileName: string;
  width: number | null;
  height: number | null;
  dimensionConfidence: string;
  aspectRatio: number | null;
  orientation: string;
  pixels: number | null;
  extension: string;
  mimeType: string;
  format: string;
  sources: string[];
  discoveredFrom: string[];
  pageUrl: string;
  frameUrl: string;
  visible: boolean;
  accessible: string;
  status: string;
  fileSize: number | null;
  variantGroup: string;
  isBestInGroup: boolean;
  probableTracking: boolean;
}

/** Data URLs are summarised so that exports stay readable. */
function exportUrl(url: string): string {
  if (url.startsWith('data:')) {
    const mime = /^data:([^;,]+)/.exec(url)?.[1] ?? 'unknown';
    return `data:${mime} (${url.length} caractères)`;
  }
  return url;
}

export function toRows(resources: ImageResource[], groups: VariantGroup[]): ExportRow[] {
  const index = indexGroups(groups);
  return resources.map((r) => {
    const g = index.get(r.id);
    return {
      url: exportUrl(r.url),
      normalizedUrl: r.isDataUrl ? '' : r.normalizedUrl,
      fileName: r.fileName,
      width: r.width,
      height: r.height,
      dimensionConfidence: r.dimensionConfidence,
      aspectRatio: r.aspectRatio === null ? null : Math.round(r.aspectRatio * 10000) / 10000,
      orientation: r.orientation,
      pixels: r.pixels,
      extension: r.extension,
      mimeType: r.mimeType,
      format: r.format,
      sources: r.sources,
      discoveredFrom: r.discoveredFrom,
      pageUrl: r.pageUrl,
      frameUrl: r.frameUrl,
      visible: r.visible,
      accessible: r.accessible,
      status: r.error ? `error: ${r.error}` : r.analyzed ? 'analyzed' : 'pending',
      fileSize: r.fileSize,
      variantGroup: g && g.memberIds.length > 1 ? g.key : '',
      isBestInGroup: !!g && g.bestId === r.id,
      probableTracking: r.isProbablyTracking,
    };
  });
}

/** RFC 4180 escaping; also neutralises spreadsheet formula injection (=, +, -, @). */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = Array.isArray(value) ? value.join(' | ') : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r;]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export const CSV_BOM = String.fromCharCode(0xfeff);

export function toCsv(rows: ExportRow[]): string {
  const header = EXPORT_COLUMNS.join(',');
  const lines = rows.map((row) => EXPORT_COLUMNS.map((c) => csvCell(row[c])).join(','));
  // BOM so that Excel opens UTF-8 correctly.
  return `${CSV_BOM}${[header, ...lines].join('\r\n')}\r\n`;
}

export function toJson(rows: ExportRow[], meta: Record<string, unknown> = {}): string {
  return JSON.stringify({ generator: 'Brave_extract', exportedAt: new Date().toISOString(), ...meta, count: rows.length, images: rows }, null, 2);
}

/** One URL per line (data URLs are skipped: they are not usable as plain URLs). */
export function toTxt(resources: ImageResource[]): string {
  return resources.filter((r) => !r.isDataUrl).map((r) => r.url).join('\n') + '\n';
}

export function exportResources(format: ExportFormat, resources: ImageResource[], groups: VariantGroup[], meta: Record<string, unknown> = {}): { content: string; mime: string; extension: string } {
  switch (format) {
    case 'csv': return { content: toCsv(toRows(resources, groups)), mime: 'text/csv;charset=utf-8', extension: 'csv' };
    case 'json': return { content: toJson(toRows(resources, groups), meta), mime: 'application/json;charset=utf-8', extension: 'json' };
    case 'txt': return { content: toTxt(resources), mime: 'text/plain;charset=utf-8', extension: 'txt' };
    default: throw new Error(`unsupported export format: ${String(format)}`);
  }
}
