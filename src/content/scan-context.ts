// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { RawDiscovery } from '../shared/models/image-resource';
import type { LogEntry } from '../shared/services/logger';
import { resolveUrl } from '../shared/utils/url-utils';

/** Shared helpers handed to every scanner. Keeps scanners pure and testable with jsdom. */
export class ScanContext {
  private readonly groupIds = new WeakMap<Element, string>();
  private groupCounter = 0;
  readonly limitations = new Set<string>();
  readonly logs: LogEntry[] = [];

  constructor(
    readonly doc: Document,
    private readonly emitFn: (d: RawDiscovery) => void,
    readonly maxInlinePayloadBytes: number,
  ) {}

  get baseUrl(): string {
    return this.doc.baseURI || this.doc.location?.href || 'about:blank';
  }

  /** Resolves and emits a discovery; silently ignores invalid URLs. Returns the resolved URL. */
  emit(rawUrl: string | null | undefined, data: Omit<RawDiscovery, 'url'>, base = this.baseUrl): string | null {
    const url = resolveUrl(rawUrl, base);
    if (!url) return null;
    if (url.startsWith('data:') && url.length > this.maxInlinePayloadBytes * 1.4) {
      this.log('warn', 'logDataUrlTooLarge', `data URL > ${this.maxInlinePayloadBytes} octets ignorée`, data.discoveredFrom);
      return null;
    }
    this.emitFn({ ...data, url });
    return url;
  }

  /** One id per element: lets us group every srcset/picture candidate of the same <img>. */
  groupFor(el: Element): string {
    let id = this.groupIds.get(el);
    if (!id) {
      id = `g${(++this.groupCounter).toString(36)}`;
      this.groupIds.set(el, id);
    }
    return id;
  }

  limitation(code: string): void {
    this.limitations.add(code);
  }

  log(level: LogEntry['level'], code: string, message: string, context?: string, url?: string): void {
    if (this.logs.length > 400) return;
    const entry: LogEntry = { time: Date.now(), level, code, message };
    if (context) entry.context = context;
    if (url) entry.url = url;
    this.logs.push(entry);
  }

  drainLogs(): LogEntry[] {
    return this.logs.splice(0);
  }
}

/** Short, human readable description of an element: `img#hero.banner`. */
export function describeElement(el: Element): string {
  let out = el.tagName.toLowerCase();
  if (el.id) out += `#${el.id.slice(0, 40)}`;
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
  if (cls.length) out += `.${cls.join('.')}`.slice(0, 60);
  return out.slice(0, 120);
}

/** Rendered (not necessarily in the viewport): has a box and is not hidden by CSS. */
export function isRendered(el: Element): boolean {
  const anyEl = el as Element & { checkVisibility?: (o?: Record<string, boolean>) => boolean };
  if (typeof anyEl.checkVisibility === 'function') {
    try {
      if (!anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    } catch {
      /* older engines */
    }
  }
  const rect = el.getBoundingClientRect?.();
  return !!rect && rect.width > 0 && rect.height > 0;
}

export function displayedSize(el: Element): { width: number; height: number } | null {
  const rect = el.getBoundingClientRect?.();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  return { width: rect.width, height: rect.height };
}

/** Walks elements including open shadow roots (closed ones are inaccessible by design). */
export function* walkElements(root: Document | ShadowRoot | Element, limit = Number.POSITIVE_INFINITY): Generator<Element> {
  let count = 0;
  const stack: (Document | ShadowRoot | Element)[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    // nodeType checks instead of instanceof: works across realms (iframes, jsdom).
    const children = Array.from((node as ParentNode).children ?? []);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
    if (node.nodeType === 1) {
      const el = node as Element;
      yield el;
      if (++count >= limit) return;
      if (el.shadowRoot) stack.push(el.shadowRoot);
    }
  }
}

export function positiveInt(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}
