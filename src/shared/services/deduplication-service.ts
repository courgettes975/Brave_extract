// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageResource, VariantGroup } from '../models/image-resource';
import { hasKnownDimensions } from './resource-factory';

/**
 * Deduplication:
 *  - level 1 (identical URL) happens at merge time in the service worker (one resource per URL);
 *  - level 2 (normalized URL) and level 3 (CDN variants, srcset/picture candidates of one element)
 *    are computed here as groups. Optional level 4: identical content hash.
 * URLs are never modified: groups only reference resource ids.
 */

export interface GroupingOptions {
  useVariantKey: boolean;
  useElementGroups: boolean;
  useContentHash: boolean;
  /** Max Hamming distance between perceptual hashes (0 disables perceptual grouping). */
  perceptualThreshold: number;
}

export const DEFAULT_GROUPING: GroupingOptions = {
  useVariantKey: true,
  useElementGroups: true,
  useContentHash: true,
  perceptualThreshold: 0,
};

class UnionFind {
  private parent: number[];
  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
  }
  find(i: number): number {
    let root = i;
    while (this.parent[root] !== root) root = this.parent[root]!;
    while (this.parent[i] !== root) {
      const next = this.parent[i]!;
      this.parent[i] = root;
      i = next;
    }
    return root;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

function hamming(a: string, b: string): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

type Reason = VariantGroup['reason'];
const REASON_PRIORITY: Reason[] = ['srcset', 'cdn-params', 'content-hash', 'normalized', 'exact', 'single'];

/** Builds variant groups. Every resource belongs to exactly one group (possibly alone). */
export function computeGroups(resources: ImageResource[], options: GroupingOptions = DEFAULT_GROUPING): VariantGroup[] {
  const uf = new UnionFind(resources.length);
  const reasons = new Map<number, Set<Reason>>();
  const mark = (i: number, reason: Reason) => {
    const set = reasons.get(i) ?? new Set<Reason>();
    set.add(reason);
    reasons.set(i, set);
  };
  const byKey = (keyOf: (r: ImageResource) => string | string[] | null, reason: Reason) => {
    const first = new Map<string, number>();
    resources.forEach((r, i) => {
      const k = keyOf(r);
      const keys = k === null ? [] : Array.isArray(k) ? k : [k];
      for (const key of keys) {
        if (!key) continue;
        const j = first.get(key);
        if (j === undefined) first.set(key, i);
        else {
          uf.union(i, j);
          mark(i, reason);
          mark(j, reason);
        }
      }
    });
  };
  byKey((r) => r.normalizedUrl, 'normalized');
  if (options.useVariantKey) byKey((r) => (r.isDataUrl || (r.kind !== 'raster' && r.kind !== 'svg-external') ? null : r.variantKey), 'cdn-params');
  if (options.useElementGroups) byKey((r) => r.elementGroups, 'srcset');
  if (options.useContentHash) byKey((r) => r.contentHash, 'content-hash');
  if (options.perceptualThreshold > 0) {
    const hashed = resources.map((r, i) => [i, r.perceptualHash] as const).filter((x): x is readonly [number, string] => !!x[1]);
    for (let a = 0; a < hashed.length; a++) {
      for (let b = a + 1; b < hashed.length; b++) {
        if (hamming(hashed[a]![1], hashed[b]![1]) <= options.perceptualThreshold) {
          uf.union(hashed[a]![0], hashed[b]![0]);
          mark(hashed[a]![0], 'content-hash');
          mark(hashed[b]![0], 'content-hash');
        }
      }
    }
  }

  const buckets = new Map<number, number[]>();
  resources.forEach((_, i) => {
    const root = uf.find(i);
    const list = buckets.get(root) ?? [];
    list.push(i);
    buckets.set(root, list);
  });

  const groups: VariantGroup[] = [];
  for (const indices of buckets.values()) {
    const members = indices.map((i) => resources[i]!);
    let reason: Reason = 'single';
    if (members.length > 1) {
      const allSame = (key: (r: ImageResource) => string | null) => {
        const first = key(members[0]!);
        return first !== null && members.every((m) => key(m) === first);
      };
      // True duplicates first (same content, same normalized URL), then the variant reasons.
      if (allSame((m) => m.contentHash)) reason = 'content-hash';
      else if (allSame((m) => m.normalizedUrl)) reason = 'normalized';
      else {
        const found = new Set<Reason>();
        indices.forEach((i) => reasons.get(i)?.forEach((r) => found.add(r)));
        reason = REASON_PRIORITY.find((r) => found.has(r)) ?? 'normalized';
      }
    }
    const best = pickBest(members);
    groups.push({
      key: members[0]!.id,
      memberIds: members.sort((a, b) => a.order - b.order).map((m) => m.id),
      bestId: best.bestId,
      tie: best.tie,
      reason,
    });
  }
  return groups.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
}

/**
 * Best quality selection rules (spec §29):
 *  - only resources with KNOWN dimensions (confirmed, or declared) compete — never estimates;
 *  - inaccessible resources are excluded;
 *  - highest pixel count wins; ties are reported; the original URL is kept as-is.
 */
export function pickBest(members: ImageResource[]): { bestId: string | null; tie: boolean } {
  const candidates = members.filter((m) => m.accessible !== 'inaccessible' && hasKnownDimensions(m));
  if (candidates.length === 0) return { bestId: null, tie: false };
  // Confirmed dimensions are preferred over declared ones when both exist.
  const confirmed = candidates.filter((c) => c.dimensionConfidence === 'confirmed');
  const pool = confirmed.length ? confirmed : candidates;
  let best = pool[0]!;
  let tie = false;
  for (const c of pool.slice(1)) {
    const diff = (c.pixels ?? 0) - (best.pixels ?? 0);
    if (diff > 0) {
      best = c;
      tie = false;
    } else if (diff === 0) {
      tie = true;
      // Deterministic tie-breaker: known file size (larger), then discovery order.
      if ((c.fileSize ?? 0) > (best.fileSize ?? 0)) best = c;
    }
  }
  return { bestId: best.id, tie };
}

/** Map resource id → group, for fast lookups in the UI. */
export function indexGroups(groups: VariantGroup[]): Map<string, VariantGroup> {
  const map = new Map<string, VariantGroup>();
  for (const g of groups) for (const id of g.memberIds) map.set(id, g);
  return map;
}
