// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageFormat, ImageResource, VariantGroup } from '../models/image-resource';
import type { FilterState, RatioPreset } from '../models/extension-settings';
import { hasKnownDimensions } from './resource-factory';

export interface FilterOptions {
  ratioTolerance: number;
  smallIconMaxSize: number;
}

export const RATIO_VALUES: Record<Exclude<RatioPreset, 'all' | 'custom'>, number> = {
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  '3:2': 3 / 2,
  '1:1': 1,
  '9:16': 9 / 16,
};

/** Relative comparison of ratios: |a-b| / b <= tolerance. */
export function ratioMatches(actual: number | null, target: number, tolerance: number): boolean {
  if (!actual || !target) return false;
  return Math.abs(actual - target) / target <= tolerance;
}

/** Formats grouped for the UI: "jpeg" covers JPG and JPEG; "other" covers everything else known. */
export function formatBucket(format: ImageFormat): ImageFormat {
  if (format === 'apng') return 'png';
  if (['tiff', 'jxl', 'heic', 'other', 'unknown'].includes(format)) return 'other';
  return format;
}

/**
 * Dimension filter: an image passes only when BOTH minimums are satisfied.
 * When a minimum is set and the dimension is unknown, the image does not pass
 * (we cannot claim it is large enough).
 */
export function passesDimensions(r: ImageResource, minWidth: number, minHeight: number): boolean {
  if (minWidth <= 0 && minHeight <= 0) return true;
  if (r.width === null || r.height === null) return false;
  if (r.dimensionConfidence === 'estimated' || r.dimensionConfidence === 'unknown') return false;
  return r.width >= minWidth && r.height >= minHeight;
}

export function matchesSearch(r: ImageResource, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [r.fileName, r.url.startsWith('data:') ? 'data:' : r.url, r.extension, r.format, r.mimeType, r.alt, ...r.sources]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every((term) => haystack.includes(term));
}

export function passesFilters(r: ImageResource, f: FilterState, o: FilterOptions): boolean {
  if (!passesDimensions(r, f.minWidth, f.minHeight)) return false;
  if (f.formats.length > 0 && !f.formats.includes(formatBucket(r.format))) return false;
  if (f.orientation !== 'all' && r.orientation !== f.orientation) return false;
  if (f.ratio !== 'all') {
    const target = f.ratio === 'custom' ? f.customRatio : RATIO_VALUES[f.ratio];
    if (target && !ratioMatches(r.aspectRatio, target, o.ratioTolerance)) return false;
  }
  if (f.hideSmallIcons && r.width !== null && r.height !== null && hasKnownDimensions(r)
    && r.width <= o.smallIconMaxSize && r.height <= o.smallIconMaxSize) return false;
  if (f.hideFavicons && r.isFavicon) return false;
  if (f.hideTracking && r.isProbablyTracking) return false;
  if (f.onlyVisible && !r.visible) return false;
  if (f.onlyAccessible && r.accessible !== 'accessible') return false;
  if (f.onlyKnownDimensions && !hasKnownDimensions(r)) return false;
  if (f.hideDataUrls && r.isDataUrl) return false;
  if (f.hideSvg && r.format === 'svg') return false;
  if (f.hideAnimatedGif && r.format === 'gif' && r.animated === true) return false;
  if (f.hideTransparent && r.transparent === true) return false;
  if (f.sources.length > 0 && !r.sources.some((s) => f.sources.includes(s))) return false;
  return matchesSearch(r, f.search);
}

/**
 * Applies all filters, then the group-level rules:
 *  - hideDuplicates: one representative per group of true duplicates (normalized URL / same content);
 *  - bestQualityOnly: only the best member of each variant group; groups whose best cannot be
 *    determined honestly keep all their members.
 */
export function applyFilters(
  resources: ImageResource[],
  groups: VariantGroup[],
  f: FilterState,
  o: FilterOptions,
): ImageResource[] {
  const byId = new Map(resources.map((r) => [r.id, r]));
  const hidden = new Set<string>();
  for (const g of groups) {
    if (g.memberIds.length < 2) continue;
    if (f.bestQualityOnly && g.bestId) {
      g.memberIds.forEach((id) => id !== g.bestId && hidden.add(id));
    } else if (f.hideDuplicates && (g.reason === 'normalized' || g.reason === 'exact' || g.reason === 'content-hash')) {
      const keep = g.bestId ?? g.memberIds[0]!;
      g.memberIds.forEach((id) => id !== keep && hidden.add(id));
    }
  }
  return resources.filter((r) => !hidden.has(r.id) && byId.has(r.id) && passesFilters(r, f, o));
}

export type SortKey =
  | 'order' | 'width-asc' | 'width-desc' | 'height-asc' | 'height-desc' | 'pixels-asc' | 'pixels-desc'
  | 'name-asc' | 'name-desc' | 'format' | 'ratio' | 'source' | 'url' | 'size-asc' | 'size-desc';

export const SORT_KEYS: SortKey[] = [
  'order', 'width-asc', 'width-desc', 'height-asc', 'height-desc', 'pixels-asc', 'pixels-desc',
  'name-asc', 'name-desc', 'format', 'ratio', 'source', 'url', 'size-asc', 'size-desc',
];

/** Unknown values always go last, whatever the direction. */
function numeric(a: number | null, b: number | null, dir: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * dir;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortResources(list: ImageResource[], key: SortKey): ImageResource[] {
  const out = [...list];
  const cmp: Record<SortKey, (a: ImageResource, b: ImageResource) => number> = {
    order: (a, b) => a.order - b.order,
    'width-asc': (a, b) => numeric(a.width, b.width, 1),
    'width-desc': (a, b) => numeric(a.width, b.width, -1),
    'height-asc': (a, b) => numeric(a.height, b.height, 1),
    'height-desc': (a, b) => numeric(a.height, b.height, -1),
    'pixels-asc': (a, b) => numeric(a.pixels, b.pixels, 1),
    'pixels-desc': (a, b) => numeric(a.pixels, b.pixels, -1),
    'name-asc': (a, b) => collator.compare(a.fileName || a.url, b.fileName || b.url),
    'name-desc': (a, b) => collator.compare(b.fileName || b.url, a.fileName || a.url),
    format: (a, b) => collator.compare(a.format, b.format),
    ratio: (a, b) => numeric(a.aspectRatio, b.aspectRatio, 1),
    source: (a, b) => collator.compare(a.source, b.source),
    url: (a, b) => collator.compare(a.url, b.url),
    'size-asc': (a, b) => numeric(a.fileSize, b.fileSize, 1),
    'size-desc': (a, b) => numeric(a.fileSize, b.fileSize, -1),
  };
  const compare = cmp[key] ?? cmp.order;
  return out.sort((a, b) => compare(a, b) || a.order - b.order);
}

/** Ids of the best member of every group (used by "select best only"). */
export function bestIds(groups: VariantGroup[]): string[] {
  return groups.filter((g) => g.bestId).map((g) => g.bestId!);
}
