// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageResource, RawDiscovery } from '../src/shared/models/image-resource';
import { applyAnalysis, createResource } from '../src/shared/services/resource-factory';

let order = 0;

/** Builds a realistic resource through the real factory (no hand-made objects). */
export function makeResource(
  url: string,
  opts: Partial<RawDiscovery> & { width?: number; height?: number; confidence?: 'confirmed' | 'declared' | 'estimated'; accessible?: 'accessible' | 'inaccessible' } = {},
): ImageResource {
  const { width, height, confidence, accessible, ...raw } = opts;
  const r = createResource({ url, source: 'DOM', discoveredFrom: 'img', ...raw }, { pageUrl: 'https://example.com/page', pageTitle: 'Page', frameUrl: 'https://example.com/page', frameId: 0, frameType: 'main' }, order++);
  if (width && height) applyAnalysis(r, { url, width, height, confidence: confidence ?? 'confirmed', accessible: accessible ?? 'accessible' });
  else if (accessible) applyAnalysis(r, { url, accessible });
  return r;
}

export function resetOrder(): void {
  order = 0;
}
