// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { RawDiscovery } from '../shared/models/image-resource';
import { extractCssUrls, type CssUrlMatch } from '../shared/utils/srcset-utils';
import { describeElement, displayedSize, isRendered, walkElements, type ScanContext } from './scan-context';

/** CSS properties that can hold images (spec §7). `cursor` only when icons are included. */
export const IMAGE_PROPERTIES = [
  'background-image', 'list-style-image', 'border-image-source', 'mask-image', '-webkit-mask-image', 'content',
] as const;

export interface CssScanOptions {
  computed: boolean;
  pseudoElements: boolean;
  stylesheets: boolean;
  includeCursor: boolean;
  maxElements: number;
}

type Base = Omit<RawDiscovery, 'url'>;

function emitMatches(ctx: ScanContext, matches: CssUrlMatch[], base: Base, baseUrl?: string): void {
  for (const m of matches) {
    const d: Base = { ...base };
    if (m.descriptor) d.descriptor = m.descriptor;
    if (m.density) d.descriptorDensity = m.density;
    if (m.type?.startsWith('image/')) {
      d.mimeType = m.type;
      d.mimeSource = 'element';
    }
    ctx.emit(m.url, d, baseUrl);
  }
}

/** Inline style attributes: one string may hold several url() values. */
export function scanInlineStyle(el: Element, ctx: ScanContext): void {
  const style = el.getAttribute('style');
  if (!style || !/url\(|image-set\(/i.test(style)) return;
  const size = displayedSize(el);
  const base: Base = { source: 'CSS', discoveredFrom: `${describeElement(el)}[style]`, visible: isRendered(el) };
  if (size) {
    base.displayedWidth = size.width;
    base.displayedHeight = size.height;
  }
  emitMatches(ctx, extractCssUrls(style), base);
}

/** Computed styles (and ::before / ::after) of one element. URLs are already absolute there. */
export function scanComputed(el: Element, ctx: ScanContext, o: CssScanOptions): void {
  const view = el.ownerDocument.defaultView;
  if (!view) return;
  const props: string[] = [...IMAGE_PROPERTIES];
  if (o.includeCursor) props.push('cursor');
  const pseudos: (string | null)[] = o.pseudoElements ? [null, '::before', '::after'] : [null];
  for (const pseudo of pseudos) {
    let style: CSSStyleDeclaration;
    try {
      style = view.getComputedStyle(el, pseudo);
    } catch {
      continue;
    }
    for (const prop of props) {
      const value = style.getPropertyValue(prop);
      if (!value || value === 'none' || value === 'normal' || !/url\(|image-set\(/i.test(value)) continue;
      const base: Base = { source: 'CSS', discoveredFrom: `${describeElement(el)}${pseudo ?? ''} {${prop}}`, visible: pseudo ? false : isRendered(el) };
      if (!pseudo) {
        const size = displayedSize(el);
        if (size) {
          base.displayedWidth = size.width;
          base.displayedHeight = size.height;
        }
      }
      emitMatches(ctx, extractCssUrls(value), base);
    }
  }
}

interface RuleLike {
  cssRules?: CSSRuleList;
  styleSheet?: CSSStyleSheet | null;
  style?: CSSStyleDeclaration;
  selectorText?: string;
  cssText?: string;
}

/** Recursively walks rules (media, supports, layer, container, import…). */
function walkRules(rules: CSSRuleList, ctx: ScanContext, baseUrl: string, visited: Set<CSSStyleSheet>, depth: number): void {
  if (depth > 8) return;
  for (const rule of Array.from(rules)) {
    const r = rule as unknown as RuleLike;
    if (r.styleSheet) {
      scanStyleSheet(r.styleSheet, ctx, visited, depth + 1);
      continue;
    }
    if (r.style) {
      const style = r.style;
      for (let i = 0; i < style.length; i++) {
        const prop = style[i]!;
        const value = style.getPropertyValue(prop);
        if (value && /url\(|image-set\(/i.test(value) && !/^(src|font|mask-border)$/i.test(prop)) {
          // @font-face src is not an image; skip it.
          if (/@font-face/i.test(r.cssText ?? '')) continue;
          emitMatches(ctx, extractCssUrls(value), { source: 'CSS', discoveredFrom: `css: ${(r.selectorText ?? '@rule').slice(0, 80)} {${prop}}`, visible: false }, baseUrl);
        }
      }
    }
    if (r.cssRules && r.cssRules.length) walkRules(r.cssRules, ctx, baseUrl, visited, depth + 1);
  }
}

/** Reads a stylesheet. Cross-origin sheets throw SecurityError: logged as a limitation, scan continues. */
export function scanStyleSheet(sheet: CSSStyleSheet, ctx: ScanContext, visited = new Set<CSSStyleSheet>(), depth = 0): void {
  if (visited.has(sheet)) return;
  visited.add(sheet);
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    ctx.limitation('limitCrossOriginStylesheet');
    ctx.log('info', 'logStylesheetBlocked', 'feuille de style cross-origin non lisible (règles de sécurité du navigateur)', undefined, sheet.href ?? undefined);
    return;
  }
  walkRules(rules, ctx, sheet.href ?? ctx.baseUrl, visited, depth);
}

export function scanAllStyleSheets(doc: Document, ctx: ScanContext): void {
  const visited = new Set<CSSStyleSheet>();
  for (const sheet of Array.from(doc.styleSheets)) scanStyleSheet(sheet, ctx, visited);
  const adopted = (doc as Document & { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? [];
  for (const sheet of adopted) scanStyleSheet(sheet, ctx, visited);
}

/** Full CSS pass. */
export async function scanCss(doc: Document, ctx: ScanContext, o: CssScanOptions, yieldFn?: () => Promise<void>): Promise<void> {
  if (o.stylesheets) scanAllStyleSheets(doc, ctx);
  let n = 0;
  for (const el of walkElements(doc, o.maxElements)) {
    scanInlineStyle(el, ctx);
    if (o.computed) scanComputed(el, ctx, o);
    if (el.shadowRoot) {
      const adopted = (el.shadowRoot as ShadowRoot & { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? [];
      adopted.forEach((s) => scanStyleSheet(s, ctx));
      Array.from(el.shadowRoot.styleSheets ?? []).forEach((s) => scanStyleSheet(s, ctx));
    }
    if (++n % 300 === 0 && yieldFn) await yieldFn();
  }
  if (n >= o.maxElements) {
    ctx.limitation('limitCssElementCap');
    ctx.log('info', 'logCssCap', `analyse des styles calculés limitée aux ${o.maxElements} premiers éléments (scan rapide)`);
  }
}
