// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// Local test server for test-pages/ (manual testing and E2E tests). No dependency.
// Main origin:  http://127.0.0.1:<port>      (default 8080)
// Other origin: http://127.0.0.1:<port + 1>  (cross-origin images and iframe, no CORS headers)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'test-pages');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.json': 'application/json', '.wav': 'audio/wav', '.mp4': 'video/mp4',
};
const CDN = { 640: 'landscape-640x360.png', 1280: 'landscape-1280x720.png', 1920: 'landscape-1920x1080.png', 3840: 'landscape-3840x2160.png' };

async function sendFile(res, file, extraHeaders = {}, type) {
  const path = normalize(join(root, file));
  if (!path.startsWith(root)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': type ?? TYPES[extname(path)] ?? 'application/octet-stream', 'Content-Length': body.length, 'Cache-Control': 'no-cache', ...extraHeaders });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
  }
}

function handler(otherOrigin, isOther) {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = decodeURIComponent(url.pathname);
    if (p === '/cdn/landscape') {
      // Extension-less, CDN-like endpoint: the real file depends on ?w=
      const file = CDN[Number(url.searchParams.get('w'))];
      if (!file) return res.writeHead(404).end();
      return sendFile(res, `images/${file}`, {}, 'image/png');
    }
    if (p === '/endpoint/photo') return sendFile(res, 'images/square-800x800.png', {}, 'image/png');
    if (p === '/slow.png') {
      await new Promise((r) => setTimeout(r, Math.min(Number(url.searchParams.get('delay')) || 3000, 20000)));
      return sendFile(res, 'images/icon-32x32.png');
    }
    if (p === '/error500.png') return res.writeHead(500, { 'Content-Type': 'text/plain' }).end('boom');
    if (p.startsWith('/cors/')) return sendFile(res, p.slice('/cors/'.length), { 'Access-Control-Allow-Origin': '*' });
    if (p === '/' || p === '') {
      if (isOther) return sendFile(res, 'frame.html');
      const html = (await readFile(join(root, 'index.html'), 'utf8')).replaceAll('{{OTHER_ORIGIN}}', otherOrigin);
      return res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-cache' }).end(html);
    }
    return sendFile(res, p.slice(1));
  };
}

export function startServers(port = 8080, host = '127.0.0.1') {
  const other = `http://${host}:${port + 1}`;
  const a = createServer(handler(other, false));
  const b = createServer(handler(other, true));
  return Promise.all([
    new Promise((r) => a.listen(port, host, r)),
    new Promise((r) => b.listen(port + 1, host, r)),
  ]).then(() => ({ main: `http://${host}:${port}`, other, close: () => Promise.all([new Promise((r) => a.close(r)), new Promise((r) => b.close(r))]) }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(process.argv[2]) || 8080;
  const s = await startServers(port);
  console.log(`Test page: ${s.main}/  (cross-origin server: ${s.other})`);
}
