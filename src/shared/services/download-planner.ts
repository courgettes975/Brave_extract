// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageResource } from '../models/image-resource';
import { buildDownloadPath, resolveCollision, sanitizeFileName, stripExtension } from '../utils/file-utils';
import { hostnameOf } from '../utils/url-utils';

export interface PlannedDownload {
  resourceId: string;
  url: string;
  filename: string;
  frameId: number;
}

export interface PlanOptions {
  fileNameTemplate: string;
  folderTemplate: string;
  pageUrl: string;
  pageTitle: string;
  date?: Date;
}

function originalBaseName(r: ImageResource): string {
  if (r.fileName && !r.isDataUrl) return stripExtension(r.fileName);
  if (r.alt) return r.alt;
  switch (r.kind) {
    case 'svg-inline': return 'inline-svg';
    case 'canvas': return 'canvas-export';
    default: return r.isDataUrl ? 'data-image' : r.isBlob ? 'blob-image' : 'image';
  }
}

/** Builds file names for a batch. Pure function: easy to test, no chrome.* calls. */
export function planDownloads(resources: ImageResource[], o: PlanOptions): PlannedDownload[] {
  const date = o.date ?? new Date();
  const used = new Set<string>();
  const width = String(resources.length).length < 3 ? 3 : String(resources.length).length;
  const domain = sanitizeFileName(hostnameOf(o.pageUrl) || 'site', 'site', 60);
  const pageTitle = sanitizeFileName(o.pageTitle || 'page', 'page', 60);
  return resources.map((r, i) => {
    const extension = r.kind === 'canvas' ? 'png' : r.extension || 'img';
    const path = buildDownloadPath(o.fileNameTemplate, o.folderTemplate, {
      index: i + 1,
      indexWidth: width,
      domain,
      pageTitle,
      originalName: sanitizeFileName(originalBaseName(r), 'image', 80),
      width: r.dimensionConfidence === 'confirmed' || r.dimensionConfidence === 'declared' ? r.width : null,
      height: r.dimensionConfidence === 'confirmed' || r.dimensionConfidence === 'declared' ? r.height : null,
      format: r.format === 'unknown' ? 'img' : r.format,
      extension,
      date,
      source: r.source.toLowerCase().replace(/\s+/g, '-'),
    });
    return {
      resourceId: r.id,
      // blob: URLs belong to the page: the readable data: copy is downloaded instead.
      url: r.isBlob && r.resolvedUrl ? r.resolvedUrl : r.url,
      filename: resolveCollision(path, used),
      frameId: r.frameId,
    };
  });
}
