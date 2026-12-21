// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { LAZY_ATTRIBUTES, LAZY_SRCSET_ATTRIBUTES } from './dom-scanner';

export const OBSERVED_ATTRIBUTES = ['src', 'srcset', 'style', 'poster', 'data', 'href', ...LAZY_ATTRIBUTES, ...LAZY_SRCSET_ATTRIBUTES];

export interface ObserverOptions {
  durationMs: number;
  maxRecords: number;
  debounceMs?: number;
}

/**
 * Time-limited MutationObserver (spec §15): collects new or modified elements, delivers them in
 * debounced batches, disconnects itself after `durationMs` or `maxRecords` records, or on stop().
 */
export class ControlledMutationObserver {
  private observer: MutationObserver | null = null;
  private pending = new Set<Element>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private records = 0;
  private finished = false;
  private resolveDone: (() => void) | null = null;
  readonly done: Promise<void>;
  stopReason: 'duration' | 'limit' | 'stopped' | null = null;

  constructor(
    private readonly root: Node,
    private readonly onElements: (elements: Element[]) => void,
    private readonly options: ObserverOptions,
  ) {
    this.done = new Promise((resolve) => {
      this.resolveDone = resolve;
    });
  }

  get recordCount(): number {
    return this.records;
  }

  start(): void {
    if (this.observer || this.finished) return;
    const Ctor = (this.root.ownerDocument?.defaultView ?? globalThis).MutationObserver;
    this.observer = new Ctor((mutations) => this.handle(mutations));
    this.observer.observe(this.root, { childList: true, subtree: true, attributes: true, attributeFilter: OBSERVED_ATTRIBUTES });
    if (this.options.durationMs > 0) this.stopTimer = setTimeout(() => this.stop('duration'), this.options.durationMs);
    else this.stop('duration');
  }

  private handle(mutations: MutationRecord[]): void {
    if (this.finished) return;
    for (const m of mutations) {
      this.records++;
      if (m.type === 'attributes' && m.target.nodeType === 1) this.pending.add(m.target as Element);
      m.addedNodes.forEach((node) => {
        if (node.nodeType !== 1) return;
        const el = node as Element;
        this.pending.add(el);
        // Bounded subtree expansion protects against huge insertions.
        const descendants = el.querySelectorAll('img, picture, source, svg, video, [style], [data-src], [data-srcset], [data-bg], [data-background]');
        for (let i = 0; i < descendants.length && i < 2000; i++) this.pending.add(descendants[i]!);
      });
      if (this.records >= this.options.maxRecords) {
        this.stop('limit');
        return;
      }
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), this.options.debounceMs ?? 250);
  }

  private flush(): void {
    this.flushTimer = null;
    if (this.pending.size === 0) return;
    const batch = [...this.pending];
    this.pending.clear();
    try {
      this.onElements(batch);
    } catch {
      /* a failing batch must never break the observer */
    }
  }

  stop(reason: 'duration' | 'limit' | 'stopped' = 'stopped'): void {
    if (this.finished) return;
    this.finished = true;
    this.stopReason = reason;
    this.observer?.disconnect();
    this.observer = null;
    if (this.stopTimer) clearTimeout(this.stopTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flush();
    this.resolveDone?.();
  }
}
