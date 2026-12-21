// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageResource, VariantGroup } from '../models/image-resource';
import { formatBucket } from './filtering-service';
import { hasKnownDimensions } from './resource-factory';

export interface ScanStatistics {
  detected: number;
  unique: number;
  variantGroups: number;
  filtered: number;
  selected: number;
  unknownDimensions: number;
  inaccessible: number;
  probableTracking: number;
  maxResolution: { width: number; height: number } | null;
  formats: Record<string, number>;
  sources: Record<string, number>;
  frames: number;
}

/** Every number is computed from the actual scan results — nothing is estimated here. */
export function computeStatistics(
  resources: ImageResource[],
  groups: VariantGroup[],
  filteredCount: number,
  selectedCount: number,
): ScanStatistics {
  const formats: Record<string, number> = {};
  const sources: Record<string, number> = {};
  let max: { width: number; height: number; pixels: number } | null = null;
  let unknown = 0;
  let inaccessible = 0;
  let tracking = 0;
  const frames = new Set<number>();
  for (const r of resources) {
    const bucket = formatBucket(r.format);
    formats[bucket] = (formats[bucket] ?? 0) + 1;
    for (const s of r.sources) sources[s] = (sources[s] ?? 0) + 1;
    if (!hasKnownDimensions(r)) unknown++;
    else if (r.pixels && (!max || r.pixels > max.pixels)) max = { width: r.width!, height: r.height!, pixels: r.pixels };
    if (r.accessible === 'inaccessible') inaccessible++;
    if (r.isProbablyTracking) tracking++;
    frames.add(r.frameId);
  }
  return {
    detected: resources.length,
    unique: groups.length,
    variantGroups: groups.filter((g) => g.memberIds.length > 1).length,
    filtered: filteredCount,
    selected: selectedCount,
    unknownDimensions: unknown,
    inaccessible,
    probableTracking: tracking,
    maxResolution: max ? { width: max.width, height: max.height } : null,
    formats,
    sources,
    frames: frames.size,
  };
}
