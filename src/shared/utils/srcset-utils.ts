// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/** Parsers for srcset (HTML) and url()/image-set() (CSS). Pure functions, no DOM required. */

export interface SrcsetCandidate {
  url: string;
  /** Raw descriptor, e.g. "640w", "2x" or "" when absent (implicit 1x). */
  descriptor: string;
  width?: number;
  density?: number;
  height?: number;
}

const WS = /[\t\n\f\r ]/;

/**
 * Parses a srcset attribute following the HTML "parse a srcset attribute" algorithm
 * (URLs may contain commas, e.g. Cloudinary `w_640,c_fill`).
 */
export function parseSrcset(input: string | null | undefined): SrcsetCandidate[] {
  if (!input) return [];
  const value = input;
  const candidates: SrcsetCandidate[] = [];
  let pos = 0;
  const len = value.length;
  while (pos < len) {
    // Skip whitespace and commas.
    while (pos < len && (WS.test(value[pos]!) || value[pos] === ',')) pos++;
    if (pos >= len) break;
    const urlStart = pos;
    while (pos < len && !WS.test(value[pos]!)) pos++;
    let url = value.slice(urlStart, pos);
    const descriptors: string[] = [];
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      // Tokenize descriptors until a top-level comma.
      let current = '';
      let inParens = false;
      while (pos < len) {
        const c = value[pos]!;
        if (inParens) {
          if (c === ')') inParens = false;
          current += c;
        } else if (WS.test(c)) {
          if (current) {
            descriptors.push(current);
            current = '';
          }
        } else if (c === ',') {
          pos++;
          break;
        } else {
          if (c === '(') inParens = true;
          current += c;
        }
        pos++;
      }
      if (current) descriptors.push(current);
    }
    if (!url) continue;
    const candidate: SrcsetCandidate = { url, descriptor: descriptors.join(' ') };
    let valid = true;
    for (const d of descriptors) {
      const m = /^(\d+(?:\.\d+)?)([wxh])$/i.exec(d);
      if (!m) {
        valid = false;
        continue;
      }
      const n = Number(m[1]);
      const kind = m[2]!.toLowerCase();
      if (kind === 'w' && Number.isInteger(n) && n > 0) candidate.width = n;
      else if (kind === 'x' && n > 0) candidate.density = n;
      else if (kind === 'h' && Number.isInteger(n) && n > 0) candidate.height = n;
      else valid = false;
    }
    // Invalid descriptors: keep the URL (it is real) but drop descriptor information.
    if (!valid) {
      delete candidate.width;
      delete candidate.density;
      delete candidate.height;
    }
    if (candidate.width === undefined && candidate.density === undefined && !candidate.descriptor) candidate.density = 1;
    candidates.push(candidate);
  }
  return candidates;
}

export interface CssUrlMatch {
  url: string;
  /** image-set descriptor: "1x", "2x", "192dpi"… */
  descriptor?: string;
  density?: number;
  type?: string;
  fromImageSet: boolean;
}

/** Decodes CSS escapes (`\26 `, `\"`, `\\`). */
export function unescapeCss(value: string): string {
  return value.replace(/\\([0-9a-fA-F]{1,6}[ \t\n\r\f]?|[\s\S])/g, (_m, esc: string) => {
    const hex = esc.trim();
    if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
      const code = parseInt(hex, 16);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
      return String.fromCodePoint(code);
    }
    if (esc === '\n') return '';
    return esc;
  });
}

/** Reads a quoted CSS string starting at `start` (which must be a quote). */
function readString(value: string, start: number): { text: string; end: number } | null {
  const quote = value[start];
  if (quote !== '"' && quote !== "'") return null;
  let i = start + 1;
  let raw = '';
  while (i < value.length) {
    const c = value[i]!;
    if (c === '\\' && i + 1 < value.length) {
      raw += c + value[i + 1];
      i += 2;
      continue;
    }
    if (c === quote) return { text: unescapeCss(raw), end: i + 1 };
    raw += c;
    i++;
  }
  return null;
}

/** Reads `url(...)` whose opening parenthesis is at `open`. */
function readUrlFunction(value: string, open: number): { text: string; end: number } | null {
  let i = open + 1;
  while (i < value.length && /\s/.test(value[i]!)) i++;
  if (value[i] === '"' || value[i] === "'") {
    const s = readString(value, i);
    if (!s) return null;
    let j = s.end;
    while (j < value.length && /\s/.test(value[j]!)) j++;
    if (value[j] !== ')') return null;
    return { text: s.text, end: j + 1 };
  }
  let raw = '';
  while (i < value.length) {
    const c = value[i]!;
    if (c === '\\' && i + 1 < value.length) {
      raw += c + value[i + 1];
      i += 2;
      continue;
    }
    if (c === ')') return { text: unescapeCss(raw.trim()), end: i + 1 };
    raw += c;
    i++;
  }
  return null;
}

/** Finds the index of the parenthesis closing the one at `open`, respecting strings. */
function findClosingParen(value: string, open: number): number {
  let depth = 0;
  for (let i = open; i < value.length; i++) {
    const c = value[i]!;
    if (c === '"' || c === "'") {
      const s = readString(value, i);
      if (!s) return -1;
      i = s.end - 1;
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Splits on commas at nesting depth 0. */
function splitTopLevel(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === '"' || c === "'") {
      const s = readString(value, i);
      if (!s) {
        current += value.slice(i);
        break;
      }
      current += value.slice(i, s.end);
      i = s.end - 1;
      continue;
    }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function parseImageSetArgs(args: string): CssUrlMatch[] {
  const results: CssUrlMatch[] = [];
  for (const part of splitTopLevel(args)) {
    const item = part.trim();
    let url: string | null = null;
    let rest = '';
    if (item[0] === '"' || item[0] === "'") {
      const s = readString(item, 0);
      if (s) {
        url = s.text;
        rest = item.slice(s.end);
      }
    } else {
      const m = /^url\(/i.exec(item);
      if (m) {
        const u = readUrlFunction(item, 3);
        if (u) {
          url = u.text;
          rest = item.slice(u.end);
        }
      } else {
        // Nested gradients etc. — may still contain url()
        results.push(...extractCssUrls(item));
        continue;
      }
    }
    if (!url) continue;
    const match: CssUrlMatch = { url, fromImageSet: true };
    const typeMatch = /type\(\s*["']([^"']+)["']\s*\)/i.exec(rest);
    if (typeMatch) match.type = typeMatch[1]!.toLowerCase();
    const res = /(\d+(?:\.\d+)?)(x|dppx|dpi|dpcm)\b/i.exec(rest);
    if (res) {
      match.descriptor = `${res[1]}${res[2]!.toLowerCase()}`;
      const n = Number(res[1]);
      const unit = res[2]!.toLowerCase();
      match.density = unit === 'dpi' ? n / 96 : unit === 'dpcm' ? (n * 2.54) / 96 : n;
    } else {
      match.descriptor = '1x';
      match.density = 1;
    }
    results.push(match);
  }
  return results;
}

/**
 * Extracts every image URL referenced by a CSS value: url(), image-set(), -webkit-image-set().
 * Handles quotes, escapes, several URLs in one property and nested functions.
 */
export function extractCssUrls(value: string | null | undefined): CssUrlMatch[] {
  if (!value || value === 'none') return [];
  const results: CssUrlMatch[] = [];
  const lower = value.toLowerCase();
  let i = 0;
  while (i < value.length) {
    const c = value[i]!;
    if (c === '"' || c === "'") {
      const s = readString(value, i);
      i = s ? s.end : value.length;
      continue;
    }
    if (lower.startsWith('-webkit-image-set(', i) || lower.startsWith('image-set(', i)) {
      const open = value.indexOf('(', i);
      const close = findClosingParen(value, open);
      if (close < 0) break;
      results.push(...parseImageSetArgs(value.slice(open + 1, close)));
      i = close + 1;
      continue;
    }
    if (lower.startsWith('url(', i) && (i === 0 || !/[a-z0-9_-]/i.test(value[i - 1]!))) {
      const u = readUrlFunction(value, i + 3);
      if (!u) break;
      if (u.text) results.push({ url: u.text, fromImageSet: false });
      i = u.end;
      continue;
    }
    i++;
  }
  return results;
}
