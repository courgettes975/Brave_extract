// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/** File naming helpers for chrome.downloads (relative paths inside the Downloads folder). */

// Control characters are forbidden in file names on every platform.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const RESERVED_WINDOWS = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
export const MAX_COMPONENT_LENGTH = 120;
export const MAX_PATH_LENGTH = 220;

/**
 * Makes a single path component safe on Windows, macOS and Linux. Keeps Unicode letters.
 * Never returns an empty string.
 */
export function sanitizeFileName(input: string, fallback = 'image', maxLength = MAX_COMPONENT_LENGTH): string {
  let name = (input ?? '').normalize('NFC').replace(FORBIDDEN_CHARS, '_');
  // Bidi controls and other invisible formatting chars can disguise extensions.
  name = name.replace(/[‎‏‪-‮⁦-⁩]/g, '');
  name = name.replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  name = name.replace(/_{2,}/g, '_');
  if (!name || /^_+$/.test(name)) name = fallback;
  if (RESERVED_WINDOWS.test(name)) name = `_${name}`;
  return truncateKeepingExtension(name, maxLength);
}

/** Truncates by code points, keeping a trailing ".ext" intact. */
export function truncateKeepingExtension(name: string, maxLength: number): string {
  const chars = [...name];
  if (chars.length <= maxLength) return name;
  const match = /\.([a-z0-9]{1,5})$/i.exec(name);
  if (!match) return chars.slice(0, maxLength).join('').trim();
  const ext = match[0];
  const base = [...name.slice(0, -ext.length)];
  return base.slice(0, Math.max(1, maxLength - ext.length)).join('').trim() + ext;
}

/** Sanitises every segment of a relative folder path; drops "." and "..". */
export function sanitizeFolderPath(path: string): string {
  return path
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .map((segment) => sanitizeFileName(segment, 'dossier', 80))
    .join('/');
}

/** Removes the extension from a file name. */
export function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{1,5}$/i, '');
}

export interface TemplateContext {
  index: number;
  indexWidth: number;
  domain: string;
  pageTitle: string;
  originalName: string;
  width: number | null;
  height: number | null;
  format: string;
  extension: string;
  date: Date;
  source: string;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

export function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatTime(d: Date): string {
  return `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

const VARIABLE = /\{(index|domain|pageTitle|originalName|width|height|format|extension|date|time|source)\}/g;

/** Expands {variables}. Unknown dimensions become "unknown" so the name stays honest. */
export function applyTemplate(template: string, ctx: TemplateContext): string {
  return template.replace(VARIABLE, (_m, key: string) => {
    switch (key) {
      case 'index': return pad(ctx.index, ctx.indexWidth);
      case 'domain': return ctx.domain || 'site';
      case 'pageTitle': return ctx.pageTitle || 'page';
      case 'originalName': return ctx.originalName || 'image';
      case 'width': return ctx.width ? String(ctx.width) : 'unknown';
      case 'height': return ctx.height ? String(ctx.height) : 'unknown';
      case 'format': return ctx.format || 'img';
      case 'extension': return ctx.extension || 'img';
      case 'date': return formatDate(ctx.date);
      case 'time': return formatTime(ctx.date);
      case 'source': return ctx.source || 'source';
      default: return '';
    }
  });
}

/**
 * Builds a full relative path: folder template + file template, sanitised, with the right extension.
 */
export function buildDownloadPath(fileTemplate: string, folderTemplate: string, ctx: TemplateContext): string {
  const folder = sanitizeFolderPath(applyTemplate(folderTemplate, ctx));
  let file = applyTemplate(fileTemplate || '{originalName}.{extension}', ctx);
  // The template might not end with an extension; enforce the detected one.
  const expectedExt = ctx.extension || 'img';
  if (!new RegExp(`\\.${expectedExt}$`, 'i').test(file)) {
    file = `${stripExtension(file)}.${expectedExt}`;
  }
  const maxFile = Math.max(20, Math.min(MAX_COMPONENT_LENGTH, MAX_PATH_LENGTH - folder.length - 1));
  file = sanitizeFileName(file, `image.${expectedExt}`, maxFile);
  return folder ? `${folder}/${file}` : file;
}

/**
 * Resolves name collisions inside one batch: photo.jpg, photo (2).jpg, photo (3).jpg …
 * Comparison is case-insensitive (Windows/macOS file systems).
 */
export function resolveCollision(path: string, used: Set<string>): string {
  let candidate = path;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const m = /^(.*?)(\.[a-z0-9]{1,5})?$/i.exec(path)!;
    candidate = `${m[1]} (${n})${m[2] ?? ''}`;
    n++;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Human readable size, French style ("2,8 Mo"). */
export function formatBytes(bytes: number | null | undefined, locale = 'fr'): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  const units = locale.startsWith('fr') ? ['o', 'Ko', 'Mo', 'Go'] : ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${units[unit]}`;
}
