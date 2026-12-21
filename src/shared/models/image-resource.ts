// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * Data model shared by every component (content script, service worker, UI).
 * Everything here must stay JSON-serialisable: it travels through
 * chrome.runtime messaging and chrome.storage.session.
 */

/** Where a resource was discovered. Several sources can apply to one URL. */
export const DISCOVERY_SOURCES = [
  'DOM',
  'SRCSET',
  'PICTURE',
  'LAZY',
  'CSS',
  'META',
  'JSON-LD',
  'PERFORMANCE',
  'NETWORK',
  'DEVTOOLS',
  'INLINE SVG',
  'DATA URL',
  'BLOB',
  'CANVAS',
  'MUTATION',
] as const;
export type DiscoverySource = (typeof DISCOVERY_SOURCES)[number];

export type ResourceKind =
  | 'raster'
  | 'svg-external'
  | 'svg-inline'
  | 'svg-symbol'
  | 'svg-sprite'
  | 'canvas';

/**
 * How reliable the width/height are.
 * - confirmed: measured on the decoded image (naturalWidth/naturalHeight) or the SVG intrinsic size.
 * - declared: announced by the page (og:image:width, HTML width attribute of an SVG…).
 * - estimated: derived from a hint (srcset "1920w" descriptor, density "2x"…).
 * - unknown: no information.
 */
export type DimensionConfidence = 'confirmed' | 'declared' | 'estimated' | 'unknown';

export type Orientation = 'landscape' | 'portrait' | 'square' | 'unknown';

export type Accessibility = 'accessible' | 'inaccessible' | 'unknown';

export type FrameType = 'main' | 'same-origin' | 'cross-origin';

export type ImageFormat =
  | 'jpeg'
  | 'png'
  | 'webp'
  | 'avif'
  | 'gif'
  | 'svg'
  | 'bmp'
  | 'ico'
  | 'tiff'
  | 'apng'
  | 'jxl'
  | 'heic'
  | 'other'
  | 'unknown';

/** How the MIME type / format was determined (most reliable first). */
export type MimeSource = 'content' | 'network' | 'data-url' | 'element' | 'metadata' | 'extension' | 'unknown';

/**
 * A single discovery report emitted by a scanner, before merging.
 * Scanners never invent URLs: `url` is always a URL that the page itself references.
 */
export interface RawDiscovery {
  url: string;
  source: DiscoverySource;
  /** Short human description of the originating element, e.g. `img#hero.banner`. */
  discoveredFrom: string;
  kind?: ResourceKind;
  /** srcset / image-set descriptor such as "1920w" or "2x". */
  descriptor?: string;
  /** Width announced by a "w" descriptor (estimate only). */
  descriptorWidth?: number;
  /** Density announced by an "x" descriptor. */
  descriptorDensity?: number;
  /** Dimensions declared by the page (metadata, attributes). */
  declaredWidth?: number;
  declaredHeight?: number;
  /** Dimensions measured on a decoded element (naturalWidth/naturalHeight). */
  confirmedWidth?: number;
  confirmedHeight?: number;
  displayedWidth?: number;
  displayedHeight?: number;
  mimeType?: string;
  mimeSource?: MimeSource;
  visible?: boolean;
  loaded?: boolean;
  /** Bytes known without downloading (Resource Timing / CDP). */
  fileSize?: number;
  /** Group hint shared by every candidate of one <img srcset>/<picture>. */
  elementGroup?: string;
  alt?: string;
  isCurrentSrc?: boolean;
}

/** Update produced by the dimension / content analysis stage. */
export interface AnalysisUpdate {
  url: string;
  width?: number | null;
  height?: number | null;
  confidence?: DimensionConfidence;
  accessible?: Accessibility;
  previewable?: boolean;
  mimeType?: string;
  mimeSource?: MimeSource;
  fileSize?: number;
  contentHash?: string;
  perceptualHash?: string;
  animated?: boolean;
  transparent?: boolean;
  /** Data URL replacement for blob: resources that could be read. */
  resolvedDataUrl?: string;
  error?: string | null;
}

/** Merged, deduplicated (exact URL) resource stored in the scan state. */
export interface ImageResource {
  id: string;
  url: string;
  normalizedUrl: string;
  /** Key used to group probable CDN variants (comparison only, never used to download). */
  variantKey: string;
  sources: DiscoverySource[];
  /** First source, kept for the spec's single `source` field. */
  source: DiscoverySource;
  discoveredFrom: string[];
  pageUrl: string;
  pageTitle: string;
  frameUrl: string;
  frameId: number;
  frameType: FrameType;
  fileName: string;
  extension: string;
  mimeType: string;
  mimeSource: MimeSource;
  format: ImageFormat;
  kind: ResourceKind;
  width: number | null;
  height: number | null;
  dimensionConfidence: DimensionConfidence;
  declaredWidth: number | null;
  declaredHeight: number | null;
  estimatedWidth: number | null;
  displayedWidth: number | null;
  displayedHeight: number | null;
  descriptors: string[];
  aspectRatio: number | null;
  orientation: Orientation;
  pixels: number | null;
  visible: boolean;
  loaded: boolean;
  accessible: Accessibility;
  previewable: boolean;
  fileSize: number | null;
  contentHash: string | null;
  perceptualHash: string | null;
  animated: boolean | null;
  transparent: boolean | null;
  isProbablyTracking: boolean;
  trackingReasons: string[];
  isFavicon: boolean;
  isDataUrl: boolean;
  isBlob: boolean;
  /** data: URL copy of a blob: resource, when the page allowed reading it (preview + download). */
  resolvedUrl: string | null;
  elementGroups: string[];
  alt: string;
  order: number;
  analyzed: boolean;
  error: string | null;
}

/** A group of probable variants of the same picture (deduplication levels 2 and 3). */
export interface VariantGroup {
  key: string;
  memberIds: string[];
  /** Id of the best resource, or null when it cannot be determined honestly. */
  bestId: string | null;
  /** True when several members share the best resolution. */
  tie: boolean;
  reason: 'exact' | 'normalized' | 'cdn-params' | 'srcset' | 'content-hash' | 'single';
}
