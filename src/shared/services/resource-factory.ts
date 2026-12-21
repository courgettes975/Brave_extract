// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type {
  AnalysisUpdate,
  DimensionConfidence,
  FrameType,
  ImageResource,
  Orientation,
  RawDiscovery,
} from '../models/image-resource';
import {
  dataUrlMime,
  isBlobUrl,
  isDataUrl,
  normalizeUrl,
  urlExtension,
  urlFileName,
  urlSizeHint,
  variantKey,
} from '../utils/url-utils';
import { extensionForFormat, formatFromMime, isMoreReliableMime, resolveFormat } from '../utils/mime-utils';
import { detectTracking } from './tracking-detector';

export interface FrameContext {
  pageUrl: string;
  pageTitle: string;
  frameUrl: string;
  frameId: number;
  frameType: FrameType;
}

const CONFIDENCE_RANK: Record<DimensionConfidence, number> = { confirmed: 3, declared: 2, estimated: 1, unknown: 0 };

export function computeOrientation(width: number | null, height: number | null, squareTolerance = 0.01): Orientation {
  if (!width || !height) return 'unknown';
  const ratio = width / height;
  if (Math.abs(ratio - 1) <= squareTolerance) return 'square';
  return ratio > 1 ? 'landscape' : 'portrait';
}

/** Ids are sequential per scan (unique, short, stable for the lifetime of the scan). */
export function resourceId(order: number): string {
  return `r${order.toString(36)}`;
}

function isFaviconLike(raw: RawDiscovery, url: string): boolean {
  return /(^|\/)(favicon|apple-touch-icon|android-chrome|mstile)[^/]*$/i.test(url.split(/[?#]/)[0] ?? '')
    || /^link\[rel~?=?.*icon/i.test(raw.discoveredFrom);
}

/** Recomputes every derived field. Called after each merge or analysis update. */
export function refreshDerived(r: ImageResource, squareTolerance = 0.01): ImageResource {
  r.pixels = r.width && r.height ? r.width * r.height : null;
  r.aspectRatio = r.width && r.height ? r.width / r.height : null;
  r.orientation = computeOrientation(r.width, r.height, squareTolerance);
  const ext = urlExtension(r.url);
  if (r.mimeType && formatFromMime(r.mimeType) !== 'unknown') {
    r.format = formatFromMime(r.mimeType);
  } else {
    const resolved = resolveFormat({ dataUrlMime: r.isDataUrl ? dataUrlMime(r.url) ?? undefined : undefined, extension: ext });
    r.format = resolved.format;
    if (resolved.mimeSource !== 'unknown') {
      r.mimeType = resolved.mimeType;
      r.mimeSource = resolved.mimeSource;
    }
  }
  if (r.kind === 'svg-inline' || r.kind === 'svg-symbol' || r.kind === 'svg-sprite') r.format = 'svg';
  if (r.kind === 'raster' && r.format === 'svg') r.kind = 'svg-external';
  r.extension = r.format === 'unknown' || r.format === 'other' ? (ext || extensionForFormat(r.format)) : extensionForFormat(r.format);
  const tracking = detectTracking(r);
  r.isProbablyTracking = tracking.probable;
  r.trackingReasons = tracking.reasons;
  return r;
}

export function createResource(raw: RawDiscovery, ctx: FrameContext, order: number, squareTolerance = 0.01): ImageResource {
  const url = raw.url;
  const data = isDataUrl(url);
  const blob = isBlobUrl(url);
  const fileName = urlFileName(url) || (raw.kind === 'svg-inline' ? 'inline-svg.svg' : raw.kind === 'canvas' ? 'canvas.png' : '');
  const r: ImageResource = {
    id: resourceId(order),
    url,
    normalizedUrl: normalizeUrl(url),
    variantKey: variantKey(url),
    sources: [raw.source],
    source: raw.source,
    discoveredFrom: raw.discoveredFrom ? [raw.discoveredFrom] : [],
    pageUrl: ctx.pageUrl,
    pageTitle: ctx.pageTitle,
    frameUrl: ctx.frameUrl,
    frameId: ctx.frameId,
    frameType: ctx.frameType,
    fileName,
    extension: '',
    mimeType: '',
    mimeSource: 'unknown',
    format: 'unknown',
    kind: raw.kind ?? 'raster',
    width: null,
    height: null,
    dimensionConfidence: 'unknown',
    declaredWidth: null,
    declaredHeight: null,
    estimatedWidth: null,
    displayedWidth: null,
    displayedHeight: null,
    descriptors: [],
    aspectRatio: null,
    orientation: 'unknown',
    pixels: null,
    visible: false,
    loaded: false,
    accessible: 'unknown',
    previewable: !blob,
    fileSize: null,
    contentHash: null,
    perceptualHash: null,
    animated: null,
    transparent: null,
    isProbablyTracking: false,
    trackingReasons: [],
    isFavicon: false,
    isDataUrl: data,
    isBlob: blob,
    resolvedUrl: null,
    elementGroups: [],
    alt: '',
    order,
    analyzed: false,
    error: null,
  };
  mergeDiscovery(r, raw, squareTolerance);
  if (data) {
    const mime = dataUrlMime(url);
    if (mime) {
      r.mimeType = mime;
      r.mimeSource = 'data-url';
    }
  }
  return refreshDerived(r, squareTolerance);
}

function setDimensions(r: ImageResource, width: number, height: number | null, confidence: DimensionConfidence): void {
  if (CONFIDENCE_RANK[confidence] < CONFIDENCE_RANK[r.dimensionConfidence]) return;
  if (!(width > 0)) return;
  r.width = Math.round(width);
  r.height = height && height > 0 ? Math.round(height) : r.height && confidence === r.dimensionConfidence ? r.height : null;
  r.dimensionConfidence = confidence;
}

/** Merges another report of the same URL into an existing resource (deduplication level 1). */
export function mergeDiscovery(r: ImageResource, raw: RawDiscovery, squareTolerance = 0.01): ImageResource {
  if (!r.sources.includes(raw.source)) r.sources.push(raw.source);
  if (raw.discoveredFrom && !r.discoveredFrom.includes(raw.discoveredFrom) && r.discoveredFrom.length < 20) {
    r.discoveredFrom.push(raw.discoveredFrom);
  }
  if (raw.kind && r.kind === 'raster' && raw.kind !== 'raster') r.kind = raw.kind;
  if (raw.descriptor && !r.descriptors.includes(raw.descriptor) && r.descriptors.length < 10) r.descriptors.push(raw.descriptor);
  if (raw.elementGroup && !r.elementGroups.includes(raw.elementGroup) && r.elementGroups.length < 20) r.elementGroups.push(raw.elementGroup);
  if (raw.alt && !r.alt) r.alt = raw.alt.slice(0, 300);
  if (raw.visible) r.visible = true;
  if (raw.loaded) r.loaded = true;
  if (raw.displayedWidth && raw.displayedHeight && (!r.displayedWidth || raw.displayedWidth > r.displayedWidth)) {
    r.displayedWidth = Math.round(raw.displayedWidth);
    r.displayedHeight = Math.round(raw.displayedHeight);
  }
  if (raw.fileSize && raw.fileSize > 0) r.fileSize = raw.fileSize;
  if (raw.mimeType && raw.mimeSource && isMoreReliableMime(raw.mimeSource, r.mimeSource)) {
    r.mimeType = raw.mimeType;
    r.mimeSource = raw.mimeSource;
  }
  if (raw.declaredWidth && raw.declaredWidth > 0) {
    r.declaredWidth = Math.round(raw.declaredWidth);
    r.declaredHeight = raw.declaredHeight && raw.declaredHeight > 0 ? Math.round(raw.declaredHeight) : r.declaredHeight;
    setDimensions(r, raw.declaredWidth, raw.declaredHeight ?? null, 'declared');
  }
  if (raw.confirmedWidth && raw.confirmedHeight) {
    setDimensions(r, raw.confirmedWidth, raw.confirmedHeight, 'confirmed');
    r.loaded = true;
    r.accessible = 'accessible';
  }
  if (raw.descriptorWidth && raw.descriptorWidth > 0) {
    r.estimatedWidth = Math.max(r.estimatedWidth ?? 0, raw.descriptorWidth);
    setDimensions(r, raw.descriptorWidth, null, 'estimated');
  } else if (r.dimensionConfidence === 'unknown') {
    const hint = urlSizeHint(r.url);
    if (hint.width) {
      r.estimatedWidth = hint.width;
      setDimensions(r, hint.width, hint.height ?? null, 'estimated');
    }
  }
  if (isFaviconLike(raw, r.url)) r.isFavicon = true;
  return refreshDerived(r, squareTolerance);
}

/** Applies the result of the dimension/content analysis stage. */
export function applyAnalysis(r: ImageResource, u: AnalysisUpdate, squareTolerance = 0.01): ImageResource {
  r.analyzed = true;
  if (u.width && u.width > 0 && u.confidence) {
    setDimensions(r, u.width, u.height ?? null, u.confidence);
  }
  if (u.accessible) r.accessible = u.accessible;
  if (u.previewable !== undefined) r.previewable = u.previewable;
  if (u.mimeType && u.mimeSource && isMoreReliableMime(u.mimeSource, r.mimeSource)) {
    r.mimeType = u.mimeType;
    r.mimeSource = u.mimeSource;
  }
  if (u.fileSize && u.fileSize > 0) r.fileSize = u.fileSize;
  if (u.contentHash) r.contentHash = u.contentHash;
  if (u.perceptualHash) r.perceptualHash = u.perceptualHash;
  if (u.animated !== undefined) r.animated = u.animated;
  if (u.transparent !== undefined) r.transparent = u.transparent;
  if (u.error !== undefined) r.error = u.error;
  if (u.resolvedDataUrl) {
    r.resolvedUrl = u.resolvedDataUrl;
    r.previewable = true;
  }
  if (u.accessible === 'accessible') r.loaded = true;
  return refreshDerived(r, squareTolerance);
}

export function hasKnownDimensions(r: ImageResource): boolean {
  return r.width !== null && r.height !== null && (r.dimensionConfidence === 'confirmed' || r.dimensionConfidence === 'declared');
}
