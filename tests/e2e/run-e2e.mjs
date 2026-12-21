// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// End-to-end test: loads the built extension (dist-e2e) in Playwright's Chromium and drives the
// real gallery UI against the local test page. Run with: npm run test:e2e
//
// Honest limitation: automated browsers cannot click the toolbar icon, so the activeTab grant
// is replaced by a localhost-only host permission in the E2E build (see scripts/build.mjs --e2e).
import { chromium } from 'playwright';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServers } from '../../scripts/serve-test-pages.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const extensionPath = join(root, 'dist-e2e');
const headless = !process.argv.includes('--headed');
const results = [];
let failures = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function waitFor(fn, timeoutMs = 20000, stepMs = 200) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    last = await fn().catch((e) => { last = e; return undefined; });
    if (last) return last;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return last;
}

// Extension id derived from the public key written by the E2E build (a-p alphabet of the SHA-256 prefix).
const e2eManifest = JSON.parse(await readFile(join(extensionPath, 'manifest.json'), 'utf8'));
const expectedId = [...createHash('sha256').update(Buffer.from(e2eManifest.key, 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const servers = await startServers(8090);
const userDataDir = await mkdtemp(join(tmpdir(), 'brave-extract-e2e-'));
const downloadDir = join(userDataDir, 'downloads');
await mkdir(join(userDataDir, 'Default'), { recursive: true });
await mkdir(downloadDir, { recursive: true });
await writeFile(join(userDataDir, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: downloadDir, prompt_for_download: false } }));

const context = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless,
  acceptDownloads: true,
  // Playwright passes --disable-extensions by default; it must be removed to load an unpacked extension.
  // --mute-audio is removed too: a muted tab captures silence, which would make the recording test meaningless.
  ignoreDefaultArgs: ['--disable-extensions', '--mute-audio'],
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, '--lang=fr', '--autoplay-policy=no-user-gesture-required', `--allowlisted-extension-id=${expectedId}`],
  locale: 'fr-FR',
});

const errors = [];
try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(sw.url()).host;
  check('extension loaded, service worker running', extensionId === expectedId, extensionId);

  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  check('manifest_version 3', manifest.manifest_version === 3);

  // ---- Test page
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`page: ${e.message}`));
  await page.goto(`${servers.main}/`, { waitUntil: 'load' });
  await page.waitForTimeout(500);
  const tabId = await sw.evaluate(async (main) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(main))?.id, servers.main);
  check('test page tab found', Number.isInteger(tabId), `tabId=${tabId}`);

  // ---- Gallery: quick scan through the real UI
  const gallery = await context.newPage();
  gallery.on('pageerror', (e) => errors.push(`gallery: ${e.message}`));
  // "Failed to load resource" = previews of the test page's intentionally broken images (404/500).
  gallery.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(`gallery console: ${m.text()}`); });
  await gallery.goto(`chrome-extension://${extensionId}/gallery/gallery.html?tabId=${tabId}`);
  check('gallery UI localised in French', (await gallery.textContent('#btn-scan'))?.trim() === 'Scanner la page');
  await gallery.click('#btn-scan');
  const completed = await waitFor(async () => {
    const s = await gallery.textContent('#status');
    return s?.includes('Scan terminé') ? s : undefined;
  }, 30000);
  check('quick scan completes', typeof completed === 'string', completed);
  await gallery.waitForTimeout(800);

  const state = await sw.evaluate(async (id) => (await chrome.storage.session.get(`scan:${id}`))[`scan:${id}`], tabId);
  const res = state?.resources ?? [];
  const find = (frag) => res.filter((r) => r.url.includes(frag));
  check('images detected', res.length >= 30, `${res.length} resources`);
  const l1280 = find('/images/landscape-1280x720.png').find((r) => !r.url.includes('?'));
  check('real dimensions measured (naturalWidth)', l1280?.width === 1280 && l1280?.height === 720 && l1280?.dimensionConfidence === 'confirmed', `${l1280?.width}x${l1280?.height} ${l1280?.dimensionConfidence}`);
  const s3840 = find('landscape-3840x2160.png')[0];
  check('srcset 3840w candidate confirmed', s3840?.width === 3840 && s3840?.height === 2160, `${s3840?.width}x${s3840?.height}`);
  check('picture <source> detected', res.some((r) => r.sources.includes('PICTURE')));
  check('lazy data-src detected', find('lazy-2048x1365.png')[0]?.sources.includes('LAZY'));
  check('CSS background detected', find('background-2560x1440.png')[0]?.sources.includes('CSS'));
  const pseudo = find('pseudo-before-300x200.png')[0];
  check('pseudo-element ::before image detected', !!pseudo?.sources.includes('CSS'), pseudo?.discoveredFrom?.join(' ; '));
  check('image-set 2x detected', !!find('background-2x.png')[0]);
  const og = find('og-image-1200x630.png')[0];
  check('Open Graph image with declared + confirmed size', og?.declaredWidth === 1200 && og?.width === 1200 && og?.dimensionConfidence === 'confirmed');
  check('JSON-LD image detected', !!find('jsonld-1600x900.png')[0]?.sources.includes('JSON-LD'));
  check('Resource Timing source present', res.some((r) => r.sources.includes('PERFORMANCE')));
  const perfSized = res.find((r) => r.sources.includes('PERFORMANCE') && r.fileSize > 0);
  check('file size known from Resource Timing (same origin)', !!perfSized, perfSized ? `${perfSized.fileSize} B` : '');
  const svg = find('logo-480x240.svg')[0];
  check('external SVG intrinsic size', svg?.width === 480 && svg?.height === 240, `${svg?.width}x${svg?.height} ${svg?.dimensionConfidence}`);
  check('inline SVG exported as data URL', res.some((r) => r.kind === 'svg-inline' && r.url.startsWith('data:image/svg+xml')));
  check('data URL image detected (8x8)', res.some((r) => r.isDataUrl && r.width === 8 && r.height === 8));
  const blob = res.find((r) => r.isBlob);
  check('blob URL read inside page and copied as data URL', !!blob?.resolvedUrl?.startsWith('data:image/png'), blob ? `${blob.width}x${blob.height}` : 'no blob');
  const gif = find('animated-200x100.gif')[0];
  check('generated GIF decodes in Chromium', gif?.width === 200 && gif?.height === 100);
  const webp = find('tiny-1x1.webp')[0];
  check('WebP decodes in Chromium', webp?.width === 1 && webp?.height === 1);
  const missing = find('does-not-exist.png')[0];
  check('HTTP 404 reported as inaccessible', missing?.accessible === 'inaccessible' && missing?.error === 'errHttp:404', missing?.error);
  const cross = res.find((r) => r.url.startsWith(servers.other));
  check('cross-origin image measured without CORS', cross?.width === 800, `${cross?.width}`);
  const cdnBest = find('/cdn/landscape?w=3840')[0];
  check('extension-less CDN endpoint measured', cdnBest?.width === 3840);
  check('same-origin iframe scanned', res.some((r) => r.frameType === 'same-origin'), `frames: ${[...new Set(res.map((r) => r.frameType))].join(',')}`);
  check('cross-origin stylesheet limitation reported', state.limitations.includes('limitCrossOriginStylesheet'), state.limitations.join(','));
  check('no javascript: or invalid URL kept', !res.some((r) => r.url.startsWith('javascript:') || r.url.includes('[invalid')));

  // ---- Filters in the UI
  const detected = Number((await gallery.textContent('#count-detected'))?.replace(/\D/g, ''));
  await gallery.click('#presets button:nth-child(3)'); // >= 1920 x 1080
  await gallery.waitForTimeout(500);
  const filtered = Number((await gallery.textContent('#count-filtered'))?.replace(/\D/g, ''));
  const cardDims = await gallery.$$eval('#grid .card .dims', (els) => els.map((e) => e.textContent));
  const allBig = cardDims.every((d) => {
    const m = /(\d+) × (\d+)/.exec(d ?? '');
    return m && Number(m[1]) >= 1920 && Number(m[2]) >= 1080;
  });
  check('preset >= 1920x1080 filters the grid', filtered > 0 && filtered < detected && allBig, `${detected} -> ${filtered}`);
  await gallery.check('#best-only');
  await gallery.waitForTimeout(500);
  const bestCount = Number((await gallery.textContent('#count-filtered'))?.replace(/\D/g, ''));
  check('best quality only reduces variants', bestCount > 0 && bestCount < filtered, `${filtered} -> ${bestCount}`);

  // Screenshots for the README (real UI, real scan results).
  const shots = join(root, 'docs', 'screenshots');
  await mkdir(shots, { recursive: true });
  await gallery.setViewportSize({ width: 1280, height: 900 });
  await gallery.screenshot({ path: join(shots, 'gallery-fhd-best.png') });

  // ---- Selection + batch download
  await gallery.click('#sel-filtered');
  await gallery.waitForTimeout(300);
  const selected = Number((await gallery.textContent('#count-selected'))?.replace(/\D/g, ''));
  check('select filtered', selected === bestCount, `${selected}`);
  await gallery.click('#dl-selection');
  const dlDone = await waitFor(async () => {
    const items = await sw.evaluate(async () => (await chrome.downloads.search({})).map((d) => ({ state: d.state, filename: d.filename, error: d.error })));
    return items.length >= selected && items.every((i) => i.state !== 'in_progress') ? items : undefined;
  }, 60000, 500);
  const completeItems = (dlDone ?? []).filter((d) => d.state === 'complete');
  check('batch download completes', completeItems.length === selected, `${completeItems.length}/${selected}${(dlDone ?? []).filter((d) => d.error).map((d) => ` ${d.error}`).join('')}`);
  // Playwright intercepts downloads and stores them under random names: the name requested from
  // chrome.downloads is checked in the queue state instead of on disk.
  const queue = await sw.evaluate(async () => (await chrome.storage.session.get('downloads')).downloads);
  const names = (queue?.items ?? []).map((i) => i.filename);
  check('requested file names follow the template', names.length === selected && names.every((n) => /^Images\/127\.0\.0\.1\/\d{4}-\d{2}-\d{2}\/\d{3}_.+_\d+x\d+\.(png|jpg|svg|gif|webp)$/.test(n)), names[0] ?? '');
  const sizes = await sw.evaluate(async () => (await chrome.downloads.search({ state: 'complete' })).map((d) => d.fileSize || d.bytesReceived));
  check('downloaded files are not empty', sizes.length > 0 && sizes.every((s) => s > 0), sizes.join(','));
  const progressText = await gallery.textContent('#dl-text');
  check('download progress displayed', /Téléchargement : \d+ \/ \d+/.test(progressText ?? ''), progressText);

  // ---- Export CSV through the UI
  await gallery.click('#export-panel summary');
  const [csvDownload] = await Promise.all([gallery.waitForEvent('download', { timeout: 10000 }), gallery.click('[data-export="csv"]')]);
  const csvPath = await csvDownload.path();
  const { readFile } = await import('node:fs/promises');
  const csv = csvPath ? await readFile(csvPath, 'utf8') : '';
  check('CSV export produced', csv.split('\r\n')[0]?.includes('url,normalizedUrl,fileName,width,height'), `${csv.split('\r\n').length - 2} rows`);

  // ---- Deep scan: MutationObserver catches the image added 1.5 s after load (fresh page)
  await page.reload({ waitUntil: 'load' });
  await gallery.reload();
  await gallery.click('#btn-deep');
  const deepDone = await waitFor(async () => ((await gallery.textContent('#status'))?.includes('Scan terminé') ? true : undefined), 40000, 300);
  check('deep scan completes', deepDone === true);
  const deep = await sw.evaluate(async (id) => (await chrome.storage.session.get(`scan:${id}`))[`scan:${id}`], tabId);
  const dyn = deep?.resources.find((r) => r.url.includes('dynamic-1024x768.png'));
  check('image added dynamically found by deep scan', dyn?.width === 1024, dyn ? `${dyn.width}x${dyn.height}` : 'missing');
  check('generic data-* attribute found by deep scan', deep?.resources.some((r) => r.discoveredFrom.some((d) => d.includes('data-custom-hires-image'))));

  // ---- Stop button
  await gallery.click('#btn-deep');
  await gallery.waitForTimeout(400);
  await gallery.click('#btn-stop');
  const stopped = await waitFor(async () => ((await gallery.textContent('#status'))?.includes('arrêté') ? true : undefined), 10000);
  check('scan can be stopped from the UI', stopped === true, await gallery.textContent('#status'));

  await gallery.screenshot({ path: join(root, 'docs', 'screenshots', 'gallery-deep-scan.png'), fullPage: false });

  // ---- Cache invalidated on reload
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(500);
  const afterReload = await sw.evaluate(async (id) => (await chrome.storage.session.get(`scan:${id}`))[`scan:${id}`] ?? null, tabId);
  check('scan cache invalidated when the page reloads', afterReload === null);

  // ---- Restricted page message (popup opened as a tab scans itself: chrome-extension:// page)
  const popup = await context.newPage();
  popup.on('pageerror', (e) => errors.push(`popup: ${e.message}`));
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  const errText = await waitFor(async () => {
    const t = await popup.textContent('#error');
    return t && t.trim() ? t : undefined;
  }, 10000);
  check('restricted page explained to the user', typeof errText === 'string' && errText.includes("Chrome n'autorise pas"), errText);
  await popup.setViewportSize({ width: 404, height: 600 });
  await popup.screenshot({ path: join(root, 'docs', 'screenshots', 'popup-restricted-page.png') });

  // ---- Options page
  const options = await context.newPage();
  options.on('pageerror', (e) => errors.push(`options: ${e.message}`));
  await options.goto(`chrome-extension://${extensionId}/options/options.html`);
  await options.fill('[data-key="maxConcurrentDownloads"]', '5');
  await options.click('button[type="submit"]');
  await options.waitForTimeout(300);
  const saved = await sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings?.maxConcurrentDownloads);
  check('options saved to chrome.storage', saved === 5, String(saved));
  check('template preview rendered', /Images\/exemple\.com\/\d{4}-\d{2}-\d{2}\/001_paysage_3840x2160\.jpg/.test((await options.textContent('#template-preview')) ?? ''));


  // ---- Audio and video: detection, direct download, tab recording
  const mediaPage = await context.newPage();
  mediaPage.on('pageerror', (e) => errors.push(`media page: ${e.message}`));
  await mediaPage.goto(`${servers.main}/media.html`, { waitUntil: 'load' });
  await mediaPage.waitForTimeout(1000);
  const playing = await mediaPage.evaluate(async () => {
    const a = document.getElementById('direct');
    await a.play().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 500));
    return { paused: a.paused, time: a.currentTime, muted: a.muted, volume: a.volume };
  });
  check('test audio is really playing before recording', playing.paused === false && playing.time > 0, JSON.stringify(playing));
  const mediaTabId = await sw.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.includes('/media.html'))?.id);
  const send = (msg) => options.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const scanReply = await send({ type: 'SCAN_MEDIA', tabId: mediaTabId });
  const mediaItems = scanReply?.data?.items ?? [];
  const toneDirect = mediaItems.find((i) => i.url.endsWith('/media/tone-2s.wav') && i.source === 'element');
  check('media scan succeeds', scanReply?.ok === true, scanReply?.error ?? `${mediaItems.length} items`);
  check('direct <audio> file detected and downloadable', toneDirect?.kind === 'audio' && toneDirect?.downloadable === true && toneDirect?.title === 'Tonalité directe', JSON.stringify(toneDirect));
  const streamItem = mediaItems.find((i) => i.url.startsWith('blob:'));
  check('blob: player stream flagged as not downloadable', streamItem?.delivery === 'blob' && streamItem?.downloadable === false, JSON.stringify(streamItem));
  check('download link to a media file detected', mediaItems.some((i) => i.url.includes('tone-2s.wav?download=1') && i.source === 'link'));
  check('Open Graph video detected', mediaItems.some((i) => i.source === 'meta' && i.url.endsWith('/media/promo.mp4')));
  check('non-media link ignored', !mediaItems.some((i) => i.url.includes('page-sans-media')));

  const dlReply = await send({ type: 'DOWNLOAD_MEDIA', tabId: mediaTabId, urls: [toneDirect?.url, streamItem?.url] });
  check('only the downloadable media is sent to download', dlReply?.ok === true && dlReply.data.started === 1, JSON.stringify(dlReply));
  const mediaDl = await waitFor(async () => {
    const list = await sw.evaluate(async () => (await chrome.downloads.search({})).filter((d) => d.url.includes('tone-2s.wav') && !d.url.includes('download=1')).map((d) => ({ state: d.state, size: d.fileSize || d.bytesReceived, mime: d.mime })));
    return list.length && list.every((d) => d.state !== 'in_progress') ? list : undefined;
  }, 20000, 300);
  check('media file downloaded (32 044 bytes, audio/wav)', mediaDl?.[0]?.state === 'complete' && mediaDl[0].size === 32044, JSON.stringify(mediaDl));
  const refused = await send({ type: 'DOWNLOAD_MEDIA', tabId: mediaTabId, urls: ['https://evil.test/x.mp4'] });
  check('URL not found by the scan is refused', refused?.ok === false && refused.error === 'errNothingToDownload', JSON.stringify(refused));

  let lastRecordingId = -1;
  await mkdir(join(root, 'test-results'), { recursive: true });
  for (const mode of ['audio', 'video']) {
    await mediaPage.bringToFront();
    const format = mode === 'audio' ? { ext: 'wav', mime: 'audio/wav' } : { ext: 'avi', mime: 'video/x-msvideo' };
    // The worker broadcasts REC_FILE to every extension page: catch the blob here to inspect the real bytes.
    await options.evaluate(() => {
      window.__rec = new Promise((resolve) => {
        chrome.runtime.onMessage.addListener((m) => {
          if (m?.type !== 'REC_FILE') return;
          fetch(m.url).then((r) => r.arrayBuffer()).then((buf) => {
            const u = new Uint8Array(buf);
            let bin = '';
            for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
            resolve(btoa(bin));
          });
        });
      });
    });
    const started = await send({ type: 'START_RECORDING', tabId: mediaTabId, mode });
    check(`tab recording starts (${mode})`, started?.ok === true && started.data.status === 'recording', started?.ok ? started.data.mimeType : started?.error);
    if (!started?.ok) continue;
    const second = await send({ type: 'START_RECORDING', tabId: mediaTabId, mode });
    check(`second recording refused while one runs (${mode})`, second?.ok === false && second.error === 'errRecordBusy', second?.error);
    await mediaPage.waitForTimeout(2500);
    const stopped = await send({ type: 'STOP_RECORDING' });
    check(`stop request accepted (${mode})`, stopped?.ok === true && stopped.data.status === 'saving', JSON.stringify(stopped?.data?.status));
    const finished = await waitFor(async () => {
      const r = await send({ type: 'GET_RECORDING_STATE' });
      return r?.data?.status === 'idle' && (r.data.lastFile || r.data.errorCode) ? r.data : undefined;
    }, 30000, 300);
    check(`recording saved (${mode})`, !!finished?.lastFile && !finished.errorCode, finished?.errorCode ?? finished?.lastFile);
    check(`recording path follows the template (${mode})`, /^Brave_extract\/medias\/enregistrements\/127\.0\.0\.1 .+ \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.(avi|wav)$/.test(finished?.lastFile ?? '') && finished.lastFile.endsWith(`.${format.ext}`), finished?.lastFile);
    const rec = await waitFor(async () => {
      const list = await sw.evaluate(async () => (await chrome.downloads.search({ orderBy: ['-startTime'] })).filter((d) => d.url.startsWith('blob:chrome-extension')).map((d) => ({ id: d.id, state: d.state, size: d.fileSize || d.bytesReceived, mime: d.mime })));
      const last = list[0];
      return last && last.id !== lastRecordingId && last.state !== 'in_progress' ? last : undefined;
    }, 20000, 300);
    lastRecordingId = rec?.id ?? lastRecordingId;
    check(`recorded file has the right type and real content (${mode}: ${format.ext})`, rec?.state === 'complete' && rec.size > 100000 && rec.mime === format.mime, JSON.stringify(rec));
    const b64 = await options.evaluate(() => window.__rec);
    const bytes = Buffer.from(b64 ?? '', 'base64');
    const file = join(root, 'test-results', `recording-${mode}.${format.ext}`);
    await writeFile(file, bytes);
    const tag = (o, n = 4) => bytes.subarray(o, o + n).toString('latin1');
    if (mode === 'audio') {
      const rate = bytes.readUInt32LE(24);
      const dataBytes = bytes.readUInt32LE(40);
      const seconds = dataBytes / (rate * 4);
      check('WAV header valid, stereo 16-bit PCM', tag(0) === 'RIFF' && tag(8) === 'WAVE' && bytes.readUInt16LE(20) === 1 && bytes.readUInt16LE(22) === 2 && bytes.readUInt16LE(34) === 16 && bytes.readUInt32LE(4) === bytes.length - 8 && dataBytes === bytes.length - 44, `${rate} Hz`);
      check('WAV duration matches the 2.5 s recording', seconds > 1.8 && seconds < 5, `${seconds.toFixed(2)} s`);
      // The tone is a 440 Hz sine: a real capture has a large peak amplitude, silence has none.
      let peak = 0;
      for (let i = 44; i + 1 < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
      check('WAV contains the audible tone (not silence)', peak > 3000, `peak ${peak}`);
    } else {
      const frames = bytes.readUInt32LE(12 + 8 + 12 + 4 * 4);
      check('AVI header valid (RIFF/AVI, MJPG video + PCM audio, index)', tag(0) === 'RIFF' && tag(8) === 'AVI ' && bytes.readUInt32LE(4) === bytes.length - 8 && tag(12) === 'LIST' && tag(20) === 'hdrl' && bytes.includes('MJPG') && bytes.includes('idx1') && bytes.includes('01wb'));
      check('AVI frame count matches ~15 fps over 2.5 s', frames >= 25 && frames <= 90, `${frames} frames`);
      check('AVI frames are JPEG images', bytes.includes(Buffer.from([0xff, 0xd8, 0xff])) && bytes.includes(Buffer.from([0xff, 0xd9])));
    }
    await mediaPage.waitForTimeout(500);
    const offscreenGone = await sw.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length === 0);
    check(`offscreen document closed after the download (${mode})`, offscreenGone);
  }
  // ---- Popup "Sons et vidéos" panel: every detected media can be selected
  const mediaPopup = await context.newPage();
  mediaPopup.on('pageerror', (e) => errors.push(`media popup: ${e.message}`));
  // The popup normally targets the active tab; as a plain tab it would target itself, so point it at the media page.
  await mediaPopup.addInitScript((tab) => { chrome.tabs.query = async () => [tab]; }, { id: mediaTabId, url: `${servers.main}/media.html`, active: true });
  await mediaPopup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  await mediaPopup.click('#tab-media');
  const rows = await waitFor(async () => ((await mediaPopup.locator('#media-list input[type=checkbox]').count()) >= 4 ? true : undefined), 15000, 200);
  check('popup lists the detected media', rows === true, await mediaPopup.textContent('#media-summary'));
  const disabledBoxes = await mediaPopup.locator('#media-list input[type=checkbox]:disabled').count();
  check('every detected media is selectable (no disabled checkbox)', disabledBoxes === 0, `${disabledBoxes} disabled`);
  await mediaPopup.locator('#media-list label', { hasText: 'Tonalité directe' }).click();
  check('clicking a media row selects it and enables download', (await mediaPopup.locator('#media-list input:checked').count()) === 1 && !(await mediaPopup.locator('#btn-media-download').isDisabled()));
  await mediaPopup.click('#btn-media-all');
  const allChecked = (await mediaPopup.locator('#media-list input:checked').count()) === (await mediaPopup.locator('#media-list input[type=checkbox]').count());
  check('"Tout sélectionner" selects every media, streams included', allChecked);
  await mediaPopup.click('#btn-media-download');
  const toastText = await waitFor(async () => { const t = await mediaPopup.textContent('#toast').catch(() => ''); return t && t.includes('envoyé') ? t : undefined; }, 10000, 200);
  check('download sends the direct files and reports the streams to record', typeof toastText === 'string' && /fichier\(s\) envoyé\(s\)/.test(toastText) && /flux à enregistrer/.test(toastText), toastText);
  // Streams only: nothing to download, the user is pointed to the recorder.
  await mediaPopup.click('#btn-media-scan');
  await mediaPopup.waitForTimeout(800);
  await mediaPopup.locator('#media-list li', { hasText: 'Flux du lecteur' }).locator('label').click();
  await mediaPopup.click('#btn-media-download');
  const streamToast = await waitFor(async () => { const t = await mediaPopup.textContent('#toast').catch(() => ''); return t && t.includes('flux de lecteur') ? t : undefined; }, 5000, 200);
  check('a stream-only selection explains that tab recording is needed', typeof streamToast === 'string', streamToast);
  await mediaPopup.setViewportSize({ width: 404, height: 700 });
  await mediaPopup.screenshot({ path: join(root, 'docs', 'screenshots', 'popup-media.png') });

  const restricted = await send({ type: 'START_RECORDING', tabId: (await sw.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.startsWith('chrome-extension://'))?.id)), mode: 'audio' });
  check('recording an extension page is refused', restricted?.ok === false && restricted.error === 'errRecordRestricted', restricted?.error);

  check('no uncaught errors in extension pages', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (error) {
  check('e2e run without exception', false, error instanceof Error ? error.stack : String(error));
} finally {
  await context.close().catch(() => undefined);
  await servers.close();
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}

console.log(`\n${results.length - failures}/${results.length} checks passed`);
process.exit(failures ? 1 : 0);
