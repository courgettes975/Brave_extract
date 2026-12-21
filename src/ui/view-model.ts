// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageResource, VariantGroup } from '../shared/models/image-resource';
import type { ExtensionSettings, FilterState } from '../shared/models/extension-settings';
import type { ScanState } from '../shared/messages';
import { computeGroups, indexGroups } from '../shared/services/deduplication-service';
import { applyFilters, sortResources, type SortKey } from '../shared/services/filtering-service';
import { computeStatistics, type ScanStatistics } from '../shared/services/stats-service';

export interface ViewModel {
  resources: ImageResource[];
  byId: Map<string, ImageResource>;
  groups: VariantGroup[];
  groupOf: Map<string, VariantGroup>;
  filtered: ImageResource[];
  selected: Set<string>;
  stats: ScanStatistics;
}

/** Derives everything the UI shows from the raw scan state. Pure and synchronous. */
export function buildViewModel(state: ScanState, settings: ExtensionSettings, filters: FilterState, sort: SortKey): ViewModel {
  const resources = state.resources;
  const groups = computeGroups(resources, {
    useVariantKey: settings.duplicateStrategy === 'group-variants',
    useElementGroups: settings.duplicateStrategy === 'group-variants',
    useContentHash: true,
    perceptualThreshold: settings.contentComparison ? 4 : 0,
  });
  const effective: FilterState = settings.duplicateStrategy === 'show-all' ? { ...filters, hideDuplicates: false } : filters;
  const filtered = sortResources(applyFilters(resources, groups, effective, { ratioTolerance: settings.ratioTolerance, smallIconMaxSize: settings.smallIconMaxSize }), sort);
  const selected = new Set(state.selected);
  return {
    resources,
    byId: new Map(resources.map((r) => [r.id, r])),
    groups,
    groupOf: indexGroups(groups),
    filtered,
    selected,
    stats: computeStatistics(resources, groups, filtered.length, selected.size),
  };
}
