// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageResource } from '../shared/models/image-resource';
import type { ExtensionSettings, ThemePreference } from '../shared/models/extension-settings';
import { formatBytes } from '../shared/utils/file-utils';
import { formatNumber, t, uiLocale } from '../shared/utils/i18n';

export function $(selector: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`missing element ${selector}`);
  return el;
}

export function $$<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T[] {
  return Array.from(root.querySelectorAll<T>(selector));
}

/** Creates an element; text is always set with textContent (page data is never parsed as HTML). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | number | undefined> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function applyTheme(theme: ThemePreference): void {
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
}

export function dimensionsLabel(r: ImageResource): string {
  if (r.width === null || r.height === null || r.dimensionConfidence === 'unknown') {
    return r.estimatedWidth ? t('dimsEstimatedWidth', formatNumber(r.estimatedWidth)) : t('dimsUnknown');
  }
  const base = `${r.width} × ${r.height}`;
  if (r.dimensionConfidence === 'estimated') return `≈ ${base}`;
  if (r.dimensionConfidence === 'declared') return t('dimsDeclared', base);
  return base;
}

export function confidenceLabel(r: ImageResource): string {
  return t(`confidence_${r.dimensionConfidence}`);
}

export function megapixels(r: ImageResource): string {
  if (!r.pixels || r.dimensionConfidence === 'unknown' || r.dimensionConfidence === 'estimated') return '';
  return t('megapixels', formatNumber(r.pixels / 1_000_000, 2));
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

/** "16:9" when the ratio is close to a common one, else the decimal ratio. */
export function ratioLabel(r: ImageResource): string {
  if (!r.width || !r.height) return '';
  const common: [string, number][] = [['16:9', 16 / 9], ['9:16', 9 / 16], ['4:3', 4 / 3], ['3:4', 3 / 4], ['3:2', 1.5], ['2:3', 2 / 3], ['1:1', 1], ['21:9', 21 / 9], ['5:4', 1.25]];
  const ratio = r.width / r.height;
  const match = common.find(([, v]) => Math.abs(ratio - v) / v < 0.01);
  if (match) return match[0];
  const g = gcd(r.width, r.height);
  const a = r.width / g;
  const b = r.height / g;
  return a <= 50 && b <= 50 ? `${a}:${b}` : formatNumber(ratio, 2);
}

export function formatLabel(r: ImageResource): string {
  return r.format === 'unknown' ? t('formatUnknown') : r.format === 'jpeg' ? 'JPEG' : r.format.toUpperCase();
}

export function sizeLabel(r: ImageResource): string {
  return r.fileSize ? formatBytes(r.fileSize, uiLocale()) : '';
}

export function displayName(r: ImageResource): string {
  if (r.fileName) return r.fileName;
  if (r.kind === 'svg-inline') return t('nameInlineSvg');
  if (r.kind === 'canvas') return t('nameCanvas');
  if (r.isDataUrl) return t('nameDataUrl');
  if (r.isBlob) return t('nameBlob');
  try {
    return new URL(r.url).hostname;
  } catch {
    return r.url.slice(0, 40);
  }
}

/** URL used for <img> previews: data copy for blobs, original URL otherwise. */
export function previewUrl(r: ImageResource): string | null {
  if (r.isBlob) return r.resolvedUrl;
  return r.url;
}

export function accessibilityLabel(r: ImageResource): string {
  return t(`access_${r.accessible}`);
}

/** Translates "errHttp:404" style codes. */
export function errorLabel(code: string | null): string {
  if (!code) return '';
  const [key, detail] = code.split(':');
  const msg = t(key!);
  return detail ? `${msg} (${detail})` : msg;
}

export function infoText(r: ImageResource): string {
  return [
    `${t('infoName')}: ${displayName(r)}`,
    `${t('infoDimensions')}: ${dimensionsLabel(r)} (${confidenceLabel(r)})`,
    `${t('infoFormat')}: ${formatLabel(r)}${r.mimeType ? ` (${r.mimeType})` : ''}`,
    r.aspectRatio ? `${t('infoRatio')}: ${ratioLabel(r)}` : '',
    megapixels(r),
    r.fileSize ? `${t('infoSize')}: ${sizeLabel(r)}` : '',
    `${t('infoSources')}: ${r.sources.join(', ')}`,
    `${t('infoUrl')}: ${r.isDataUrl ? t('nameDataUrl') : r.url}`,
    `${t('infoPage')}: ${r.pageUrl}`,
    `${t('infoState')}: ${accessibilityLabel(r)}`,
  ].filter(Boolean).join('\n');
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** Accessible toast (role=status). */
export function toast(message: string, kind: 'info' | 'error' | 'success' = 'info'): void {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite', class: 'toast' });
    document.body.append(el);
  }
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el!.classList.remove('visible'), 3500);
}

/** Triggers a local file save from text (exports). Object URLs are revoked right away. */
export function saveTextFile(content: string, mime: string, fileName: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

export function scanErrorMessage(code: string | null): string {
  return code ? t(code) : '';
}

export function settingsTheme(settings: ExtensionSettings): void {
  applyTheme(settings.theme);
}

/** Placeholder shown when a preview cannot be displayed (CORS, hotlink protection, expired blob…). */
export const BROKEN_IMAGE = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="6" fill="#868e96" opacity=".18"/><path d="M14 34l8-10 6 7 4-5 6 8z" fill="#868e96"/><circle cx="18" cy="17" r="3" fill="#868e96"/><path d="M8 8l32 32" stroke="#c92a2a" stroke-width="3"/></svg>');
