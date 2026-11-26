// End-to-end test: loads the built extension (dist-e2e) in Playwright's Chromium and drives the
// real gallery UI against the local test page. Run with: npm run test:e2e
//
// Honest limitation: automated browsers cannot click the toolbar icon, so the activeTab grant
// is replaced by a localhost-only host permission in the E2E build (see scripts/build.mjs --e2e).
import { chromium } from 'playwright';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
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
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, '--lang=fr'],
  locale: 'fr-FR',
});

const errors = [];
try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(sw.url()).host;
  check('extension loaded, service worker running', !!extensionId, extensionId);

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
