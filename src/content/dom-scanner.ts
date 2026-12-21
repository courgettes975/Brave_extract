// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { RawDiscovery } from '../shared/models/image-resource';
import { parseSrcset } from '../shared/utils/srcset-utils';
import { looksLikeImageUrl, resolveUrl } from '../shared/utils/url-utils';
import { cleanMime } from '../shared/utils/mime-utils';
import { describeElement, displayedSize, isRendered, positiveInt, walkElements, type ScanContext } from './scan-context';

/** Well known lazy-loading attributes (spec §6). Values are validated before use. */
export const LAZY_ATTRIBUTES = [
  'data-src', 'data-lazy-src', 'data-original', 'data-image', 'data-url', 'data-background', 'data-bg',
  'data-full', 'data-full-src', 'data-hires', 'data-large', 'data-zoom-image', 'data-lazy', 'data-echo',
  'data-original-src', 'data-highres', 'data-img', 'data-image-src', 'data-bg-src', 'data-src-retina',
] as const;
export const LAZY_SRCSET_ATTRIBUTES = ['data-srcset', 'data-lazy-srcset', 'data-original-srcset'] as const;

export interface DomScanOptions {
  /** Inspect every data-* attribute (deep scan) instead of the known list only. */
  genericDataAttributes: boolean;
  detectInlineSvg: boolean;
  detectCanvas: boolean;
  includeIcons: boolean;
  parseNoscript: boolean;
}

type Base = Omit<RawDiscovery, 'url'>;

function elementInfo(el: Element): Pick<Base, 'visible' | 'displayedWidth' | 'displayedHeight'> {
  const size = displayedSize(el);
  const info: Pick<Base, 'visible' | 'displayedWidth' | 'displayedHeight'> = { visible: isRendered(el) };
  if (size) {
    info.displayedWidth = size.width;
    info.displayedHeight = size.height;
  }
  return info;
}

function emitSrcset(ctx: ScanContext, value: string | null, base: Base, source: RawDiscovery['source']): void {
  for (const c of parseSrcset(value)) {
    const d: Base = { ...base, source, descriptor: c.descriptor || '1x' };
    if (c.width) d.descriptorWidth = c.width;
    if (c.density) d.descriptorDensity = c.density;
    ctx.emit(c.url, d);
  }
}

/** <img>: src, currentSrc, srcset (all candidates kept), lazy attributes. */
export function scanImg(img: HTMLImageElement, ctx: ScanContext): void {
  const group = ctx.groupFor(img);
  const from = describeElement(img);
  const info = elementInfo(img);
  const alt = img.getAttribute('alt') ?? undefined;
  const common: Base = { source: 'DOM', discoveredFrom: from, elementGroup: group, ...info };
  if (alt) common.alt = alt;
  const current = img.currentSrc || '';
  const loaded = img.complete && img.naturalWidth > 0;
  const declaredW = positiveInt(img.getAttribute('width'));
  const declaredH = positiveInt(img.getAttribute('height'));
  const src = img.getAttribute('src');
  const inPicture = img.parentElement?.tagName === 'PICTURE';

  // currentSrc is what the browser actually chose: its natural size is a confirmed measurement.
  if (current) {
    const d: Base = { ...common, source: inPicture ? 'PICTURE' : img.srcset ? 'SRCSET' : 'DOM', isCurrentSrc: true, loaded };
    if (loaded) {
      d.confirmedWidth = img.naturalWidth;
      d.confirmedHeight = img.naturalHeight;
    }
    ctx.emit(current, d);
  }
  if (src) {
    const d: Base = { ...common, source: 'DOM' };
    const resolved = resolveUrl(src, ctx.baseUrl);
    if (resolved && resolved === current && loaded) {
      d.confirmedWidth = img.naturalWidth;
      d.confirmedHeight = img.naturalHeight;
      d.loaded = true;
    }
    // width/height attributes describe layout, not the file: only kept as "declared" for SVG files.
    if (declaredW && declaredH && /\.svg($|[?#])/i.test(src)) {
      d.declaredWidth = declaredW;
      d.declaredHeight = declaredH;
    }
    ctx.emit(src, d);
  }
  emitSrcset(ctx, img.getAttribute('srcset'), common, inPicture ? 'PICTURE' : 'SRCSET');
  scanLazyAttributes(img, ctx, common);
}

/** <picture><source srcset type media>: every variant is kept and grouped with the <img>. */
export function scanPicture(picture: Element, ctx: ScanContext): void {
  const img = picture.querySelector('img');
  const group = ctx.groupFor(img ?? picture);
  const info = elementInfo(img ?? picture);
  picture.querySelectorAll('source').forEach((source) => {
    const type = cleanMime(source.getAttribute('type'));
    const media = source.getAttribute('media');
    const base: Base = {
      source: 'PICTURE',
      discoveredFrom: `picture>source${type ? `[type=${type}]` : ''}${media ? `[media=${media.slice(0, 40)}]` : ''}`,
      elementGroup: group,
      ...info,
      visible: false,
    };
    if (type.startsWith('image/')) {
      base.mimeType = type;
      base.mimeSource = 'element';
    }
    emitSrcset(ctx, source.getAttribute('srcset'), base, 'PICTURE');
    for (const attr of LAZY_SRCSET_ATTRIBUTES) emitSrcset(ctx, source.getAttribute(attr), { ...base, source: 'LAZY' }, 'LAZY');
  });
}

/** Lazy-loading attributes: known list + (deep scan) generic data-* detection with validation. */
export function scanLazyAttributes(el: Element, ctx: ScanContext, base?: Base, generic = false): void {
  const common: Base = base ? { ...base } : { source: 'LAZY', discoveredFrom: describeElement(el), ...elementInfo(el) };
  if (!base && el.tagName === 'IMG') common.elementGroup = ctx.groupFor(el);
  for (const attr of LAZY_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value && looksLikeImageUrl(value)) ctx.emit(value, { ...common, source: 'LAZY', discoveredFrom: `${common.discoveredFrom}[${attr}]`, visible: false });
  }
  for (const attr of LAZY_SRCSET_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value) emitSrcset(ctx, value, { ...common, discoveredFrom: `${common.discoveredFrom}[${attr}]`, visible: false }, 'LAZY');
  }
  if (!generic) return;
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (!name.startsWith('data-') || (LAZY_ATTRIBUTES as readonly string[]).includes(name) || (LAZY_SRCSET_ATTRIBUTES as readonly string[]).includes(name)) continue;
    const value = attr.value.trim();
    if (!value || value.length > 4000) continue;
    if (/srcset/.test(name)) {
      emitSrcset(ctx, value, { ...common, discoveredFrom: `${common.discoveredFrom}[${name}]`, visible: false }, 'LAZY');
    } else if (looksLikeImageUrl(value)) {
      ctx.emit(value, { ...common, source: 'LAZY', discoveredFrom: `${common.discoveredFrom}[${name}]`, visible: false });
    }
  }
}

function svgSize(svg: SVGSVGElement): { width?: number; height?: number } {
  const w = positiveInt(svg.getAttribute('width'));
  const h = positiveInt(svg.getAttribute('height'));
  const out: { width?: number; height?: number } = {};
  const attrW = svg.getAttribute('width') ?? '';
  const attrH = svg.getAttribute('height') ?? '';
  // Percentages / em are not intrinsic sizes.
  if (w && h && !/[%a-df-z]/i.test(attrW.replace(/px$/i, '')) && !/[%a-df-z]/i.test(attrH.replace(/px$/i, ''))) {
    out.width = w;
    out.height = h;
    return out;
  }
  const vb = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2]! > 0 && vb[3]! > 0) {
    out.width = Math.round(vb[2]!);
    out.height = Math.round(vb[3]!);
  }
  return out;
}

/** Serialises an inline SVG into a standalone document (data URL). */
export function serializeSvg(svg: SVGSVGElement, ctx: ScanContext): string | null {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  // <use href="#id"> must embed the referenced symbols to be standalone.
  const doc = svg.ownerDocument;
  const defs: Element[] = [];
  clone.querySelectorAll('use').forEach((use) => {
    const ref = use.getAttribute('href') ?? use.getAttribute('xlink:href') ?? '';
    if (ref.startsWith('#')) {
      const target = doc.getElementById(ref.slice(1));
      if (target && !clone.querySelector(`#${CSS_escape(ref.slice(1))}`)) defs.push(target.cloneNode(true) as Element);
    }
  });
  if (defs.length) {
    const defsEl = doc.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.forEach((d) => defsEl.appendChild(d));
    clone.insertBefore(defsEl, clone.firstChild);
  }
  if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  if (clone.innerHTML.includes('xlink:') && !clone.getAttribute('xmlns:xlink')) clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  const markup = new XMLSerializer().serializeToString(clone);
  if (markup.length > ctx.maxInlinePayloadBytes) {
    ctx.log('warn', 'logInlineSvgTooLarge', `SVG inline trop volumineux (${markup.length} octets)`, describeElement(svg));
    return null;
  }
  const bytes = new TextEncoder().encode(markup);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

function CSS_escape(id: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

/** Inline <svg>: distinguishes standalone SVG, sprite sheets (only <symbol>) and symbol uses. */
export function scanInlineSvg(svg: SVGSVGElement, ctx: ScanContext): void {
  if (svg.parentElement?.closest('svg')) return; // nested svg is part of its parent
  const hasSymbols = svg.querySelector('symbol') !== null;
  const drawable = svg.querySelector('path, rect, circle, ellipse, line, polyline, polygon, text, image, g, use');
  const onlyUse = !!svg.querySelector('use') && svg.querySelectorAll('*').length <= 3;
  let kind: RawDiscovery['kind'] = 'svg-inline';
  if (hasSymbols && !isRendered(svg)) kind = 'svg-sprite';
  else if (onlyUse) kind = 'svg-symbol';
  else if (!drawable) return;
  const url = serializeSvg(svg, ctx);
  if (!url) return;
  const size = svgSize(svg);
  const base: Base = { source: 'INLINE SVG', kind, discoveredFrom: describeElement(svg), mimeType: 'image/svg+xml', mimeSource: 'element', ...elementInfo(svg) };
  if (size.width && size.height) {
    base.declaredWidth = size.width;
    base.declaredHeight = size.height;
  }
  ctx.emit(url, base);
  // <image href> inside inline SVG can point to raster files.
  svg.querySelectorAll('image').forEach((image) => {
    const href = image.getAttribute('href') ?? image.getAttribute('xlink:href');
    if (href) ctx.emit(href, { source: 'DOM', discoveredFrom: 'svg>image', ...elementInfo(image) });
  });
}

/** Canvas export (opt-in). Tainted canvases throw SecurityError: reported, never bypassed. */
export function scanCanvas(canvas: HTMLCanvasElement, ctx: ScanContext): void {
  if (canvas.width < 2 || canvas.height < 2) return;
  try {
    const url = canvas.toDataURL('image/png');
    if (!url.startsWith('data:image/png')) return;
    if (url.length > ctx.maxInlinePayloadBytes * 1.4) {
      ctx.log('warn', 'logCanvasTooLarge', `canvas ${canvas.width}×${canvas.height} trop volumineux pour l'export`, describeElement(canvas));
      return;
    }
    ctx.emit(url, {
      source: 'CANVAS',
      kind: 'canvas',
      discoveredFrom: describeElement(canvas),
      confirmedWidth: canvas.width,
      confirmedHeight: canvas.height,
      mimeType: 'image/png',
      mimeSource: 'content',
      ...elementInfo(canvas),
    });
  } catch {
    ctx.limitation('limitTaintedCanvas');
    ctx.log('info', 'logTaintedCanvas', 'canvas contaminé par une ressource cross-origin : export impossible', describeElement(canvas));
  }
}

/** Lazy libraries often keep the real <img> inside <noscript>. Parsed inertly (no script runs). */
export function scanNoscript(el: Element, ctx: ScanContext): void {
  const html = el.textContent ?? '';
  if (!/<img|srcset/i.test(html) || html.length > 50000) return;
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('img').forEach((img) => {
    const base: Base = { source: 'LAZY', discoveredFrom: 'noscript>img', visible: false };
    const src = img.getAttribute('src');
    if (src) ctx.emit(src, base);
    emitSrcset(ctx, img.getAttribute('srcset'), base, 'LAZY');
  });
}

/** Scans one element (used by the full scan and by the MutationObserver for new nodes). */
export function scanElement(el: Element, ctx: ScanContext, o: DomScanOptions): void {
  const tag = el.tagName.toUpperCase();
  switch (tag) {
    case 'IMG':
      scanImg(el as HTMLImageElement, ctx);
      return;
    case 'PICTURE':
      scanPicture(el, ctx);
      return;
    case 'INPUT':
      if ((el as HTMLInputElement).type === 'image') ctx.emit(el.getAttribute('src'), { source: 'DOM', discoveredFrom: describeElement(el), ...elementInfo(el) });
      break;
    case 'VIDEO': {
      const poster = el.getAttribute('poster');
      if (poster) ctx.emit(poster, { source: 'DOM', discoveredFrom: 'video[poster]', ...elementInfo(el) });
      break;
    }
    case 'OBJECT':
    case 'EMBED': {
      const value = el.getAttribute(tag === 'OBJECT' ? 'data' : 'src');
      const type = cleanMime(el.getAttribute('type'));
      if (value && (type.startsWith('image/') || /\.(svg|png|jpe?g|gif|webp|avif)($|[?#])/i.test(value))) {
        const d: Base = { source: 'DOM', kind: type === 'image/svg+xml' || /\.svg/i.test(value) ? 'svg-external' : 'raster', discoveredFrom: describeElement(el), ...elementInfo(el) };
        if (type.startsWith('image/')) {
          d.mimeType = type;
          d.mimeSource = 'element';
        }
        ctx.emit(value, d);
      }
      break;
    }
    case 'LINK': {
      const rel = (el.getAttribute('rel') ?? '').toLowerCase();
      const as = (el.getAttribute('as') ?? '').toLowerCase();
      const href = el.getAttribute('href');
      if (/\bicon\b|apple-touch-icon|mask-icon/.test(rel)) {
        const sizes = /^(\d+)x(\d+)$/i.exec(el.getAttribute('sizes') ?? '');
        const d: Base = { source: 'META', discoveredFrom: `link[rel=${rel}]`, visible: false };
        if (sizes) {
          d.declaredWidth = Number(sizes[1]);
          d.declaredHeight = Number(sizes[2]);
        }
        ctx.emit(href, d);
      } else if (rel === 'preload' && as === 'image') {
        ctx.emit(href, { source: 'DOM', discoveredFrom: 'link[rel=preload][as=image]', visible: false });
        emitSrcset(ctx, el.getAttribute('imagesrcset'), { source: 'SRCSET', discoveredFrom: 'link[rel=preload][imagesrcset]', visible: false }, 'SRCSET');
      } else if (rel === 'image_src') {
        ctx.emit(href, { source: 'META', discoveredFrom: 'link[rel=image_src]', visible: false });
      }
      return;
    }
    case 'SVG':
      if (o.detectInlineSvg && el.namespaceURI === 'http://www.w3.org/2000/svg') scanInlineSvg(el as SVGSVGElement, ctx);
      return;
    case 'CANVAS':
      if (o.detectCanvas) scanCanvas(el as HTMLCanvasElement, ctx);
      return;
    case 'NOSCRIPT':
      if (o.parseNoscript) scanNoscript(el, ctx);
      return;
    case 'IFRAME':
    case 'FRAME':
      // Content of iframes is scanned by the copy of the content script injected into the frame.
      return;
    default:
      break;
  }
  if (el.hasAttributes() && (o.genericDataAttributes || LAZY_ATTRIBUTES.some((a) => el.hasAttribute(a)) || LAZY_SRCSET_ATTRIBUTES.some((a) => el.hasAttribute(a)))) {
    scanLazyAttributes(el, ctx, undefined, o.genericDataAttributes);
  }
}

/** Full DOM pass. Yields periodically so the page stays responsive. */
export async function scanDom(root: Document | Element, ctx: ScanContext, o: DomScanOptions, yieldEvery = 400, yieldFn?: () => Promise<void>): Promise<number> {
  let n = 0;
  for (const el of walkElements(root)) {
    try {
      scanElement(el, ctx, o);
    } catch (error) {
      ctx.log('debug', 'logElementError', String(error), describeElement(el));
    }
    if (++n % yieldEvery === 0 && yieldFn) await yieldFn();
  }
  // Same-origin iframes whose content script could not run are still reachable here; cross-origin are not.
  root.querySelectorAll?.('iframe').forEach((frame) => {
    let accessible: boolean;
    try {
      accessible = (frame as HTMLIFrameElement).contentDocument !== null;
    } catch {
      accessible = false;
    }
    if (!accessible && /^https?:/i.test((frame as HTMLIFrameElement).src)) ctx.limitation('limitCrossOriginIframe');
  });
  return n;
}
