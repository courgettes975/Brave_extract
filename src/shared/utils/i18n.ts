// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * Thin wrapper around chrome.i18n. Messages use {0}, {1}… placeholders that we substitute
 * ourselves (keeps messages.json simple and avoids `$` escaping rules).
 */

type Substitution = string | number;

/** chrome.i18n only accepts [A-Za-z0-9_] in message names: dynamic keys such as "sort_width-asc" are mapped. */
export function messageName(key: string): string {
  return key.replace(/[^A-Za-z0-9_]/g, '_');
}

export function t(key: string, ...subs: Substitution[]): string {
  let message: string;
  try {
    message = typeof chrome !== 'undefined' && chrome.i18n ? chrome.i18n.getMessage(messageName(key)) : '';
  } catch {
    message = '';
  }
  if (!message) message = key;
  return subs.reduce<string>((acc, sub, i) => acc.split(`{${i}}`).join(String(sub)), message);
}

export function uiLocale(): string {
  try {
    return (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.()) || 'fr';
  } catch {
    return 'fr';
  }
}

export function formatNumber(value: number, maxDigits = 2): string {
  return value.toLocaleString(uiLocale(), { maximumFractionDigits: maxDigits });
}

/**
 * Translates static markup: data-i18n (textContent), data-i18n-title, data-i18n-aria-label,
 * data-i18n-placeholder.
 */
export function localizeDocument(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n!);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle!);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel!));
  });
  root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder!);
  });
  if (typeof document !== 'undefined' && root === document) {
    document.documentElement.lang = uiLocale().split('-')[0] ?? 'fr';
  }
}
