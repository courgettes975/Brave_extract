// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { sleep } from '../shared/utils/concurrency-utils';

export interface AutoScrollOptions {
  stepPx: number;
  delayMs: number;
  maxDurationMs: number;
  maxSteps: number;
  restorePosition: boolean;
}

export interface AutoScrollResult {
  steps: number;
  reachedEnd: boolean;
  reason: 'end' | 'max-steps' | 'max-duration' | 'cancelled';
  restored: boolean;
}

/**
 * Progressive scroll to trigger lazy loading (spec §16). Disabled by default.
 * Stops at the end of the page, after maxSteps or maxDuration (protects against infinite scroll),
 * or when the signal is aborted; then returns to the initial position if requested.
 */
export async function autoScroll(win: Window, o: AutoScrollOptions, signal: AbortSignal, onStep?: (step: number) => void): Promise<AutoScrollResult> {
  const doc = win.document;
  const scroller = doc.scrollingElement ?? doc.documentElement;
  const startX = win.scrollX;
  const startY = win.scrollY;
  const started = Date.now();
  let steps = 0;
  let reason: AutoScrollResult['reason'];
  let atEndCount = 0;
  try {
    while (true) {
      if (signal.aborted) {
        reason = 'cancelled';
        break;
      }
      if (steps >= o.maxSteps) {
        reason = 'max-steps';
        break;
      }
      if (Date.now() - started >= o.maxDurationMs) {
        reason = 'max-duration';
        break;
      }
      const before = win.scrollY;
      win.scrollTo({ top: before + o.stepPx, left: startX, behavior: 'instant' as ScrollBehavior });
      steps++;
      onStep?.(steps);
      try {
        await sleep(o.delayMs, signal);
      } catch {
        reason = 'cancelled';
        break;
      }
      const bottom = win.scrollY + win.innerHeight >= scroller.scrollHeight - 2;
      const stuck = win.scrollY <= before;
      // Two consecutive checks at the end: lets one more lazy batch extend the page.
      atEndCount = bottom || stuck ? atEndCount + 1 : 0;
      if (atEndCount >= 2) {
        reason = 'end';
        break;
      }
    }
  } finally {
    if (o.restorePosition) win.scrollTo({ top: startY, left: startX, behavior: 'instant' as ScrollBehavior });
  }
  return { steps, reachedEnd: reason === 'end', reason, restored: o.restorePosition };
}
