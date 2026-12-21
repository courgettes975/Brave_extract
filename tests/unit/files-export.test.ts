// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { beforeEach, describe, expect, it } from 'vitest';
import { computeGroups } from '../../src/shared/services/deduplication-service';
import { planDownloads } from '../../src/shared/services/download-planner';
import { CSV_BOM, csvCell, exportResources, toCsv, toRows, toTxt } from '../../src/shared/services/export-service';
import { applyTemplate, buildDownloadPath, formatBytes, resolveCollision, sanitizeFileName, sanitizeFolderPath } from '../../src/shared/utils/file-utils';
import { makeResource, resetOrder } from '../helpers';

beforeEach(() => resetOrder());

describe('file names', () => {
  it('removes forbidden characters and reserved names', () => {
    expect(sanitizeFileName('a<b>c:d"e/f\\g|h?i*j.png')).toBe('a_b_c_d_e_f_g_h_i_j.png');
    expect(sanitizeFileName('CON.png')).toBe('_CON.png');
    expect(sanitizeFileName('  ...hidden. ')).toBe('hidden');
    expect(sanitizeFileName('')).toBe('image');
    expect(sanitizeFileName('a‮gnp.exe')).toBe('agnp.exe');
  });
  it('keeps Unicode and truncates long names keeping the extension', () => {
    expect(sanitizeFileName('été à Montréal 🌄.jpg')).toBe('été à Montréal 🌄.jpg');
    const long = sanitizeFileName(`${'x'.repeat(300)}.webp`);
    expect(long.endsWith('.webp')).toBe(true);
    expect([...long].length).toBeLessThanOrEqual(120);
  });
  it('sanitises folder paths and blocks traversal', () => {
    expect(sanitizeFolderPath('Images/../site:1/./2026-11-26')).toBe('Images/site_1/2026-11-26');
  });
  it('expands every template variable', () => {
    const ctx = { index: 7, indexWidth: 3, domain: 'example.com', pageTitle: 'Titre', originalName: 'photo', width: 1920, height: 1080, format: 'jpeg', extension: 'jpg', date: new Date(2026, 10, 26, 9, 5, 3), source: 'srcset' };
    expect(applyTemplate('{index}_{domain}_{pageTitle}_{originalName}_{width}x{height}_{format}_{date}_{time}_{source}.{extension}', ctx))
      .toBe('007_example.com_Titre_photo_1920x1080_jpeg_2026-11-26_09-05-03_srcset.jpg');
    expect(applyTemplate('{width}x{height}', { ...ctx, width: null, height: null })).toBe('unknownxunknown');
  });
  it('builds a valid path and enforces the detected extension', () => {
    const ctx = { index: 1, indexWidth: 3, domain: 'e.com', pageTitle: 'p', originalName: 'img', width: 10, height: 10, format: 'png', extension: 'png', date: new Date(2026, 0, 2), source: 'dom' };
    expect(buildDownloadPath('{originalName}', 'Images/{domain}/{date}', ctx)).toBe('Images/e.com/2026-01-02/img.png');
  });
  it('resolves collisions case-insensitively', () => {
    const used = new Set<string>();
    expect(resolveCollision('a/photo.jpg', used)).toBe('a/photo.jpg');
    expect(resolveCollision('a/Photo.jpg', used)).toBe('a/Photo (2).jpg');
    expect(resolveCollision('a/photo.jpg', used)).toBe('a/photo (3).jpg');
    expect(resolveCollision('a/noext', used)).toBe('a/noext');
    expect(resolveCollision('a/noext', used)).toBe('a/noext (2)');
  });
  it('formats sizes', () => {
    expect(formatBytes(120 * 1024, 'fr')).toBe('120 Ko');
    expect(formatBytes(2.8 * 1024 * 1024, 'fr')).toBe('2,8 Mo');
    expect(formatBytes(null)).toBe('');
  });
});

describe('download planning', () => {
  it('plans names for dynamic URLs, URLs without extension, data URLs and collisions', () => {
    const list = [
      makeResource('https://e.com/a/photo.jpg?w=1920', { width: 1920, height: 1080 }),
      makeResource('https://e.com/b/photo.jpg', { width: 640, height: 360 }),
      makeResource('https://e.com/endpoint/photo', { width: 800, height: 800, mimeType: 'image/png', mimeSource: 'network' }),
      makeResource('data:image/png;base64,iVBORw0KGgo=', { width: 8, height: 8 }),
      makeResource('https://e.com/unknown-size.webp'),
    ];
    const plan = planDownloads(list, { fileNameTemplate: '{index}_{originalName}_{width}x{height}.{extension}', folderTemplate: 'Images/{domain}/{date}', pageUrl: 'https://www.e.com/x', pageTitle: 'X', date: new Date(2026, 10, 26) });
    expect(plan.map((p) => p.filename)).toEqual([
      'Images/e.com/2026-11-26/001_photo_1920x1080.jpg',
      'Images/e.com/2026-11-26/002_photo_640x360.jpg',
      'Images/e.com/2026-11-26/003_photo_800x800.png',
      'Images/e.com/2026-11-26/004_data-image_8x8.png',
      'Images/e.com/2026-11-26/005_unknown-size_unknownxunknown.webp',
    ]);
    // Original URL kept for download (signature / size parameters preserved).
    expect(plan[0]!.url).toBe('https://e.com/a/photo.jpg?w=1920');
    const collide = planDownloads(list.slice(0, 2), { fileNameTemplate: '{originalName}.{extension}', folderTemplate: '', pageUrl: 'https://e.com', pageTitle: '' });
    expect(collide.map((p) => p.filename)).toEqual(['photo.jpg', 'photo (2).jpg']);
  });
  it('downloads the readable copy of a blob resource', () => {
    const r = makeResource('blob:https://e.com/1234');
    r.resolvedUrl = 'data:image/png;base64,AAAA';
    expect(planDownloads([r], { fileNameTemplate: '{originalName}.{extension}', folderTemplate: '', pageUrl: 'https://e.com', pageTitle: '' })[0]!.url).toBe('data:image/png;base64,AAAA');
  });
});

describe('exports', () => {
  const list = () => [
    makeResource('https://e.com/a.jpg?w=640', { width: 640, height: 360 }),
    makeResource('https://e.com/a.jpg?w=1920', { width: 1920, height: 1080 }),
    makeResource('data:image/png;base64,iVBORw0KGgo='),
    makeResource('https://e.com/=cmd.png', { alt: '=1+1' }),
  ];
  it('CSV: header, escaping, BOM, formula injection protection', () => {
    const rows = list();
    const csv = toCsv(toRows(rows, computeGroups(rows)));
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines[0]!.split(',')[0]).toBe('url');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toContain('640,360');
    expect(lines[3]).toContain('data:image/png (');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell(['DOM', 'CSS'])).toBe('DOM | CSS');
    expect(csvCell(null)).toBe('');
  });
  it('JSON: valid, complete, with variant group info', () => {
    const rows = list();
    const { content } = exportResources('json', rows, computeGroups(rows), { pageUrl: 'https://e.com' });
    const parsed = JSON.parse(content);
    expect(parsed.count).toBe(4);
    expect(parsed.images[1].isBestInGroup).toBe(true);
    expect(parsed.images[0].variantGroup).toBe(parsed.images[1].variantGroup);
    expect(parsed.images[0].variantGroup).not.toBe('');
  });
  it('TXT: one usable URL per line, data URLs skipped', () => {
    expect(toTxt(list()).trim().split('\n')).toEqual(['https://e.com/a.jpg?w=640', 'https://e.com/a.jpg?w=1920', 'https://e.com/=cmd.png']);
  });
});
