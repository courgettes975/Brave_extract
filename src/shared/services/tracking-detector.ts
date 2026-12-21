// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageResource } from '../models/image-resource';

/** Signals of a *probable* tracking pixel. This is a heuristic, never a certainty. */
const TRACKING_URL = /(\/|\.|=|^)(pixel|beacon|track(ing)?|collect|analytics|telemetry|impression|imp\.gif|1x1|spacer|clear\.gif|blank\.gif|utm\.gif|__utm|b\/ss|tr\?|fbevents|doubleclick|adservice|scorecardresearch|quantserve|bat\.bing|googletagmanager|google-analytics|ping\b|hit\?|log\?|event\?)/i;
const TRACKING_HOSTS = /(doubleclick\.net|google-analytics\.com|googletagmanager\.com|facebook\.com\/tr|scorecardresearch\.com|quantserve\.com|bat\.bing\.com|ads\.linkedin\.com|px\.ads|analytics\.|pixel\.|t\.co\/i|stats\.)/i;

export interface TrackingVerdict {
  probable: boolean;
  score: number;
  reasons: string[];
}

export function detectTracking(r: Pick<ImageResource, 'url' | 'width' | 'height' | 'visible' | 'displayedWidth' | 'displayedHeight' | 'dimensionConfidence' | 'sources'>): TrackingVerdict {
  const reasons: string[] = [];
  let score = 0;
  const w = r.width;
  const h = r.height;
  if (w !== null && h !== null && r.dimensionConfidence === 'confirmed') {
    if (w <= 1 && h <= 1) {
      score += 3;
      reasons.push('trackingReason1x1');
    } else if (w <= 3 && h <= 3) {
      score += 2;
      reasons.push('trackingReasonTiny');
    }
  }
  if (r.displayedWidth !== null && r.displayedHeight !== null && r.displayedWidth <= 1 && r.displayedHeight <= 1) {
    score += 1;
    reasons.push('trackingReasonInvisible');
  }
  if (/^https?:/i.test(r.url)) {
    if (TRACKING_HOSTS.test(r.url)) {
      score += 2;
      reasons.push('trackingReasonHost');
    } else if (TRACKING_URL.test(r.url)) {
      score += 1;
      reasons.push('trackingReasonUrl');
    }
  }
  if (!r.visible && r.sources.length === 1 && (r.sources[0] === 'PERFORMANCE' || r.sources[0] === 'NETWORK' || r.sources[0] === 'DEVTOOLS') && w !== null && w <= 3) {
    score += 1;
    reasons.push('trackingReasonNonVisual');
  }
  return { probable: score >= 3, score, reasons };
}
