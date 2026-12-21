// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import {
  DEFAULT_FILTERS, FILTERABLE_FORMATS, HEIGHT_PRESETS, RESOLUTION_PRESETS, WIDTH_PRESETS,
  type ExtensionSettings, type FilterState, type RatioPreset,
} from '../shared/models/extension-settings';
import { DISCOVERY_SOURCES, type ImageResource } from '../shared/models/image-resource';
import { sendToBackground, type DownloadQueueState, type ScanState } from '../shared/messages';
import { exportResources, type ExportFormat, type ExportScope } from '../shared/services/export-service';
import { bestIds, SORT_KEYS, type SortKey } from '../shared/services/filtering-service';
import { buildDiagnostic } from '../shared/services/logger';
import { loadSettings, saveSettings } from '../shared/services/storage-service';
import { formatDate, formatTime } from '../shared/utils/file-utils';
import { formatNumber, localizeDocument, t } from '../shared/utils/i18n';
import { hostnameOf } from '../shared/utils/url-utils';
import {
  $, $$, accessibilityLabel, applyTheme, BROKEN_IMAGE, confidenceLabel, copyText, dimensionsLabel, displayName,
  errorLabel, formatLabel, h, infoText, megapixels, previewUrl, ratioLabel, saveTextFile, sizeLabel, toast,
} from '../ui/common';
import { ScanClient } from '../ui/scan-client';
import { buildViewModel, type ViewModel } from '../ui/view-model';

const CHUNK = 120;
let settings: ExtensionSettings;
let client: ScanClient;
let view: ViewModel | null = null;
let sort: SortKey = 'order';
let renderedCount = CHUNK;
let focusUrl: string | null = null;
const cards = new Map<string, { el: HTMLLIElement; signature: string }>();

// ----------------------------------------------------------------------------- helpers
function filters(): FilterState {
  return client.state?.filters ?? settings.defaultFilters;
}

function isRunning(state: ScanState | null): boolean {
  return !!state && ['starting', 'scanning', 'analyzing', 'paused'].includes(state.status);
}

async function setFilters(patch: Partial<FilterState>): Promise<void> {
  renderedCount = CHUNK;
  await client.setFilters({ ...filters(), ...patch });
  render();
}

function selectedInOrder(): string[] {
  if (!view) return [];
  const order = view.filtered.filter((r) => view!.selected.has(r.id)).map((r) => r.id);
  const shown = new Set(order);
  return [...order, ...[...view.selected].filter((id) => !shown.has(id))];
}

async function download(ids: string[]): Promise<void> {
  if (!ids.length) {
    toast(t('errNothingToDownload'), 'error');
    return;
  }
  try {
    const n = await client.download(ids);
    toast(t('downloadQueued', n), 'success');
    await client.refreshDownloads();
  } catch (error) {
    toast(t(error instanceof Error ? error.message : 'errUnknown'), 'error');
  }
}

function setError(code: string | null): void {
  const box = $('#error');
  box.classList.toggle('hidden', !code);
  box.textContent = code ? t(code) : '';
  $('#permission-help').classList.toggle('hidden', code !== 'errNoPermission');
}

// ----------------------------------------------------------------------------- static controls
function buildControls(): void {
  const sortSelect = $('#sort') as HTMLSelectElement;
  for (const key of SORT_KEYS) sortSelect.append(h('option', { value: key, text: t(`sort_${key}`) }));

  $('#width-presets').append(...WIDTH_PRESETS.map((w) => h('option', { value: String(w) })));
  $('#height-presets').append(...HEIGHT_PRESETS.map((v) => h('option', { value: String(v) })));

  const formats = $('#formats');
  for (const f of FILTERABLE_FORMATS) {
    const input = h('input', { type: 'checkbox', value: f, 'data-format': f });
    input.addEventListener('change', () => {
      const selected = $$<HTMLInputElement>('[data-format]').filter((i) => i.checked).map((i) => i.value) as FilterState['formats'];
      void setFilters({ formats: selected });
    });
    formats.append(h('label', {}, input, t(`format_${f}`)));
  }

  const orientation = $('#orientation');
  for (const o of ['all', 'landscape', 'portrait', 'square'] as const) {
    const input = h('input', { type: 'radio', name: 'orientation', value: o });
    input.addEventListener('change', () => void setFilters({ orientation: o }));
    orientation.append(h('label', {}, input, t(`orientation_${o}`)));
  }

  const ratio = $('#ratio');
  const customLabel = ratio.querySelector('.custom-ratio')!;
  for (const r of ['all', '16:9', '4:3', '3:2', '1:1', '9:16', 'custom'] as RatioPreset[]) {
    const input = h('input', { type: 'radio', name: 'ratio', value: r });
    input.addEventListener('change', () => void setFilters({ ratio: r }));
    ratio.insertBefore(h('label', {}, input, r === 'all' ? t('ratioAll') : r === 'custom' ? t('ratioCustom') : r), customLabel);
  }
  ($('#custom-ratio') as HTMLInputElement).addEventListener('change', (e) => {
    const value = (e.target as HTMLInputElement).value.trim();
    const m = /^(\d+(?:\.\d+)?)\s*[:/x]\s*(\d+(?:\.\d+)?)$/.exec(value);
    const n = m ? Number(m[1]) / Number(m[2]) : Number(value.replace(',', '.'));
    if (Number.isFinite(n) && n > 0) void setFilters({ ratio: 'custom', customRatio: n });
    else toast(t('errInvalidRatio'), 'error');
  });

  const others = $('#others');
  const toggles: (keyof FilterState)[] = ['hideDuplicates', 'hideSmallIcons', 'hideFavicons', 'hideTracking', 'onlyVisible', 'onlyAccessible',
    'onlyKnownDimensions', 'hideDataUrls', 'hideSvg', 'hideAnimatedGif', 'hideTransparent'];
  for (const key of toggles) {
    const input = h('input', { type: 'checkbox', 'data-toggle': key });
    input.addEventListener('change', () => void setFilters({ [key]: input.checked } as Partial<FilterState>));
    const label = h('label', { title: key === 'hideTracking' ? t('trackingHelp') : key === 'hideAnimatedGif' || key === 'hideTransparent' ? t('needsContentHelp') : undefined }, input, t(`filter_${key}`));
    others.append(label);
  }

  const sources = $('#sources');
  for (const s of DISCOVERY_SOURCES) {
    const input = h('input', { type: 'checkbox', value: s, 'data-source': s });
    input.addEventListener('change', () => void setFilters({ sources: $$<HTMLInputElement>('[data-source]').filter((i) => i.checked).map((i) => i.value) }));
    sources.append(h('label', {}, input, s));
  }

  const minW = $('#min-width') as HTMLInputElement;
  const minH = $('#min-height') as HTMLInputElement;
  const applyDims = () => void setFilters({ minWidth: Math.max(0, Number(minW.value) || 0), minHeight: Math.max(0, Number(minH.value) || 0) });
  minW.addEventListener('change', applyDims);
  minH.addEventListener('change', applyDims);

  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const value = (e.target as HTMLInputElement).value;
    searchTimer = setTimeout(() => void setFilters({ search: value }), 200);
  });
  sortSelect.addEventListener('change', () => {
    sort = sortSelect.value as SortKey;
    renderedCount = CHUNK;
    render();
  });
  $('#best-only').addEventListener('change', (e) => void setFilters({ bestQualityOnly: (e.target as HTMLInputElement).checked }));
  $('#btn-reset-filters').addEventListener('click', () => void setFilters({ ...DEFAULT_FILTERS, ...settings.defaultFilters }));
  ($('#thumb-size') as HTMLInputElement).addEventListener('input', (e) => document.body.style.setProperty('--thumb', `${(e.target as HTMLInputElement).value}px`));
}

function presetChips(container: HTMLElement, presets: readonly (typeof RESOLUTION_PRESETS)[number][]): void {
  container.replaceChildren();
  const f = filters();
  for (const p of presets) {
    const chip = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(f.minWidth === p.width && f.minHeight === p.height), text: t(p.labelKey), title: p.width ? `${p.width} × ${p.height} minimum` : undefined });
    chip.addEventListener('click', () => void setFilters({ minWidth: p.width, minHeight: p.height }));
    container.append(chip);
  }
}

function syncControls(): void {
  const f = filters();
  presetChips($('#presets'), RESOLUTION_PRESETS.slice(0, 5));
  presetChips($('#presets-all'), RESOLUTION_PRESETS);
  ($('#best-only') as HTMLInputElement).checked = f.bestQualityOnly;
  ($('#min-width') as HTMLInputElement).value = String(f.minWidth);
  ($('#min-height') as HTMLInputElement).value = String(f.minHeight);
  $$<HTMLInputElement>('[data-format]').forEach((i) => (i.checked = f.formats.includes(i.value as FilterState['formats'][number])));
  $$<HTMLInputElement>('input[name="orientation"]').forEach((i) => (i.checked = i.value === f.orientation));
  $$<HTMLInputElement>('input[name="ratio"]').forEach((i) => (i.checked = i.value === f.ratio));
  $$<HTMLInputElement>('[data-toggle]').forEach((i) => (i.checked = Boolean(f[i.dataset.toggle as keyof FilterState])));
  $$<HTMLInputElement>('[data-source]').forEach((i) => (i.checked = f.sources.includes(i.value)));
  const search = $('#search') as HTMLInputElement;
  if (document.activeElement !== search) search.value = f.search;
}

// ----------------------------------------------------------------------------- cards
function badges(r: ImageResource, v: ViewModel): HTMLElement {
  const group = v.groupOf.get(r.id);
  const box = h('div', { class: 'badges' });
  box.append(h('span', { class: 'badge format', text: formatLabel(r) }));
  box.append(h('span', { class: 'badge', text: r.source, title: r.sources.join(', ') }));
  if (group && group.memberIds.length > 1) {
    box.append(h('span', { class: `badge ${group.bestId === r.id ? 'ok' : ''}`, text: group.bestId === r.id ? t('badgeBest') : t('badgeVariant'), title: t('variantsCount', group.memberIds.length) }));
  }
  if (r.dimensionConfidence === 'unknown') box.append(h('span', { class: 'badge warn', text: t('badgeUnknownDims') }));
  else if (r.dimensionConfidence === 'estimated') box.append(h('span', { class: 'badge warn', text: t('badgeEstimated') }));
  if (r.accessible === 'inaccessible') box.append(h('span', { class: 'badge danger', text: t('badgeInaccessible') }));
  if (r.isProbablyTracking) box.append(h('span', { class: 'badge warn', text: t('badgeTracking'), title: t('trackingHelp') }));
  if (r.kind === 'canvas') box.append(h('span', { class: 'badge', text: t('badgeCanvas'), title: t('canvasHelp') }));
  if (r.frameType !== 'main') box.append(h('span', { class: 'badge', text: t('badgeIframe'), title: r.frameUrl }));
  return box;
}

function signature(r: ImageResource, v: ViewModel): string {
  const g = v.groupOf.get(r.id);
  return [r.width, r.height, r.dimensionConfidence, r.format, r.accessible, r.previewable, r.sources.length, r.fileSize, r.resolvedUrl ? 1 : 0, v.selected.has(r.id), g?.bestId, g?.memberIds.length, r.isProbablyTracking].join('|');
}

function buildCard(r: ImageResource, v: ViewModel): HTMLLIElement {
  const selected = v.selected.has(r.id);
  const src = previewUrl(r);
  const img = h('img', { class: 'thumb', alt: r.alt || displayName(r), loading: 'lazy', decoding: 'async', src: src ?? BROKEN_IMAGE, referrerpolicy: 'no-referrer-when-downgrade' });
  const preview = h('button', { class: 'preview loading', type: 'button', 'aria-label': t('openDetailsFor', displayName(r)) }, img, badges(r, v));
  img.addEventListener('load', () => {
    preview.classList.remove('loading');
    // The decoded preview IS the original file: its natural size is a real measurement.
    if (src && img.src === src && img.naturalWidth > 0 && r.dimensionConfidence !== 'confirmed' && r.format !== 'svg') {
      client.reportMeasurement({ url: r.url, width: img.naturalWidth, height: img.naturalHeight, confidence: 'confirmed', accessible: 'accessible', previewable: true });
    }
  }, { once: true });
  img.addEventListener('error', () => {
    preview.classList.remove('loading');
    img.src = BROKEN_IMAGE;
    img.title = t('previewUnavailable');
  }, { once: true });
  preview.addEventListener('click', () => openDetails(r.id));

  const check = h('input', { type: 'checkbox', class: 'check', 'aria-label': t('selectImage', displayName(r)) });
  check.checked = selected;
  check.addEventListener('change', () => void client.select([r.id], check.checked ? 'add' : 'remove'));

  const sub = [ratioLabel(r), megapixels(r), sizeLabel(r)].filter(Boolean).join(' · ');
  const meta = h('div', { class: 'meta' },
    h('span', { class: 'name', title: displayName(r), text: displayName(r) }),
    h('span', { class: 'dims', text: dimensionsLabel(r), title: confidenceLabel(r) }),
    h('span', { class: 'sub', text: sub || ' ' }),
    h('span', { class: 'sub', text: `${t('infoState')} : ${accessibilityLabel(r)}${r.error ? ` (${errorLabel(r.error)})` : ''}` }),
  );

  const actions = h('div', { class: 'actions' });
  const act = (label: string, fn: () => void, disabled = false) => {
    const b = h('button', { class: 'btn', type: 'button', text: label });
    b.disabled = disabled;
    b.addEventListener('click', fn);
    actions.append(b);
  };
  act(t('actionDownload'), () => void download([r.id]), r.isBlob && !r.resolvedUrl);
  act(t('actionOpen'), () => void chrome.tabs.create({ url: r.isBlob ? r.resolvedUrl ?? r.url : r.url }), r.isDataUrl && r.url.length > 2_000_000);
  act(t('actionCopyUrl'), async () => toast((await copyText(r.url)) ? t('copied') : t('copyFailed')));
  act(t('actionCopyInfo'), async () => toast((await copyText(infoText(r))) ? t('copied') : t('copyFailed')));
  const group = v.groupOf.get(r.id);
  if (group && group.memberIds.length > 1) act(t('actionVariants', group.memberIds.length), () => openDetails(r.id));

  const li = h('li', { class: `card${selected ? ' selected' : ''}`, 'data-id': r.id, tabindex: '0' }, preview, check, meta, actions);
  li.addEventListener('keydown', (e) => {
    if (e.target !== li) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      openDetails(r.id);
    } else if (e.key === ' ') {
      e.preventDefault();
      void client.select([r.id], v.selected.has(r.id) ? 'remove' : 'add');
    }
  });
  return li;
}

function renderGrid(v: ViewModel): void {
  const grid = $('#grid') as HTMLUListElement;
  grid.classList.toggle('list', settings.viewMode === 'list');
  const visible = v.filtered.slice(0, renderedCount);
  const keep = new Set(visible.map((r) => r.id));
  for (const [id, entry] of cards) {
    if (!keep.has(id)) {
      entry.el.remove();
      cards.delete(id);
    }
  }
  let previous: Element | null = null;
  for (const r of visible) {
    const sig = signature(r, v);
    let entry = cards.get(r.id);
    if (!entry || entry.signature !== sig) {
      const el = buildCard(r, v);
      if (entry) entry.el.replaceWith(el);
      entry = { el, signature: sig };
      cards.set(r.id, entry);
    }
    const expectedNext: Element | null = previous ? previous.nextElementSibling : grid.firstElementChild;
    if (expectedNext !== entry.el) {
      if (previous) previous.after(entry.el);
      else grid.prepend(entry.el);
    }
    previous = entry.el;
  }
  const empty = $('#empty');
  const state = client.state;
  empty.classList.toggle('hidden', v.filtered.length > 0);
  empty.textContent = !state ? t('emptyNoScan') : v.resources.length === 0 ? (isRunning(state) ? t('emptyScanning') : t('emptyNoImages')) : t('emptyFiltered');
}

// ----------------------------------------------------------------------------- details & variants
function row(label: string, value: string): HTMLTableRowElement {
  return h('tr', {}, h('th', { scope: 'row', text: label }), h('td', { text: value || '—' }));
}

function openDetails(id: string): void {
  if (!view) return;
  const r = view.byId.get(id);
  if (!r) return;
  const dialog = $('#details') as HTMLDialogElement;
  $('#details-title').textContent = displayName(r);
  const body = $('#details-body');
  const img = h('img', { class: 'thumb', alt: r.alt || displayName(r), src: previewUrl(r) ?? BROKEN_IMAGE });
  img.addEventListener('error', () => (img.src = BROKEN_IMAGE), { once: true });
  const table = h('table', {},
    row(t('infoDimensions'), `${dimensionsLabel(r)} (${confidenceLabel(r)})`),
    row(t('infoDeclared'), r.declaredWidth ? `${r.declaredWidth} × ${r.declaredHeight ?? '?'}` : ''),
    row(t('infoDisplayed'), r.displayedWidth ? `${r.displayedWidth} × ${r.displayedHeight}` : ''),
    row(t('infoDescriptors'), r.descriptors.join(', ')),
    row(t('infoFormat'), `${formatLabel(r)} ${r.mimeType ? `(${r.mimeType}, ${t(`mimeSource_${r.mimeSource}`)})` : ''}`),
    row(t('infoRatio'), ratioLabel(r)),
    row(t('infoOrientation'), t(`orientation_${r.orientation === 'unknown' ? 'unknown' : r.orientation}`)),
    row(t('infoPixels'), megapixels(r)),
    row(t('infoSize'), sizeLabel(r)),
    row(t('infoSources'), r.sources.join(', ')),
    row(t('infoDiscoveredFrom'), r.discoveredFrom.join(' ; ')),
    row(t('infoUrl'), r.isDataUrl ? `${t('nameDataUrl')} (${r.url.length})` : r.url),
    row(t('infoPage'), r.pageUrl),
    row(t('infoFrame'), `${t(`frame_${r.frameType}`)}${r.frameType !== 'main' ? ` — ${r.frameUrl}` : ''}`),
    row(t('infoState'), `${accessibilityLabel(r)}${r.error ? ` — ${errorLabel(r.error)}` : ''}`),
    row(t('infoVisible'), r.visible ? t('yes') : t('no')),
    row(t('infoTracking'), r.isProbablyTracking ? `${t('trackingProbable')} (${r.trackingReasons.map((x) => t(x)).join(', ')})` : t('no')),
    row(t('infoHash'), r.contentHash ? r.contentHash.slice(0, 16) + '…' : ''),
  );
  const children: Node[] = [img, table];
  const group = view.groupOf.get(id);
  if (group && group.memberIds.length > 1) {
    const list = h('ul', {});
    const members = group.memberIds.map((m) => view!.byId.get(m)!).filter(Boolean).sort((a, b) => (b.pixels ?? -1) - (a.pixels ?? -1));
    for (const m of members) {
      const thumb = h('img', { class: 'thumb', alt: '', loading: 'lazy', src: previewUrl(m) ?? BROKEN_IMAGE });
      thumb.addEventListener('error', () => (thumb.src = BROKEN_IMAGE), { once: true });
      const check = h('input', { type: 'checkbox', 'aria-label': t('selectImage', `${dimensionsLabel(m)}`) });
      check.checked = view.selected.has(m.id);
      check.addEventListener('change', () => void client.select([m.id], check.checked ? 'add' : 'remove'));
      const text = [dimensionsLabel(m), sizeLabel(m), formatLabel(m), m.descriptors.join(' ')].filter(Boolean).join(' — ');
      list.append(h('li', { class: group.bestId === m.id ? 'best' : '' }, check, thumb, h('span', { text: `${group.bestId === m.id ? '● ' : '○ '}${text}`, title: m.url })));
    }
    const actions = h('div', { class: 'variant-actions' });
    const selectBest = h('button', { class: 'btn small', type: 'button', text: t('selectBestVariant') });
    selectBest.disabled = !group.bestId;
    selectBest.addEventListener('click', async () => {
      await client.select(group.memberIds, 'remove');
      if (group.bestId) await client.select([group.bestId], 'add');
      openDetails(id);
    });
    const dlAll = h('button', { class: 'btn small', type: 'button', text: t('downloadAllVariants') });
    dlAll.addEventListener('click', () => void download(group.memberIds));
    actions.append(selectBest, dlAll);
    const note = !group.bestId ? h('p', { class: 'muted', text: t('bestUnknown') }) : group.tie ? h('p', { class: 'muted', text: t('bestTie') }) : null;
    children.push(h('section', { class: 'variants' }, h('h3', { text: t('variantsTitle', group.memberIds.length) }), h('p', { class: 'muted', text: t(`groupReason_${group.reason}`) }), list, note, actions));
  }
  body.replaceChildren(...children);
  if (!dialog.open) dialog.showModal();
}

// ----------------------------------------------------------------------------- panels
function renderStats(v: ViewModel): void {
  const s = v.stats;
  const dl = (pairs: [string, string][]) => h('dl', {}, ...pairs.flatMap(([k, val]) => [h('dt', { text: k }), h('dd', { text: val })]));
  const fmt = Object.entries(s.formats).sort((a, b) => b[1] - a[1]).map(([k, n]) => [t(`format_${k}`), String(n)] as [string, string]);
  const src = Object.entries(s.sources).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, String(n)] as [string, string]);
  $('#stats').replaceChildren(
    dl([
      [t('statDetected'), String(s.detected)],
      [t('statUnique'), String(s.unique)],
      [t('statGroups'), String(s.variantGroups)],
      [t('statFiltered'), String(s.filtered)],
      [t('statSelected'), String(s.selected)],
      [t('statUnknown'), String(s.unknownDimensions)],
      [t('statInaccessible'), String(s.inaccessible)],
      [t('statTracking'), String(s.probableTracking)],
      [t('statMax'), s.maxResolution ? `${s.maxResolution.width} × ${s.maxResolution.height}` : '—'],
      [t('statFrames'), String(s.frames)],
    ]),
    h('div', {}, h('strong', { text: t('statFormats') }), dl(fmt)),
    h('div', {}, h('strong', { text: t('statSources') }), dl(src)),
  );
}

function renderLimitations(state: ScanState): void {
  const panel = $('#limits-panel');
  panel.classList.toggle('hidden', state.limitations.length === 0);
  $('#limitations').replaceChildren(...state.limitations.map((code) => h('li', { text: t(code) })));
}

function renderLog(state: ScanState): void {
  if (!document.body.classList.contains('expert')) return;
  const items = state.log.slice(-300).map((e) => h('li', { 'data-level': e.level, text: `${new Date(e.time).toLocaleTimeString()} [${e.level}] ${e.message}${e.url ? ` — ${e.url}` : ''}${e.context ? ` (${e.context})` : ''}` }));
  $('#log').replaceChildren(...items);
  $('#network-state').textContent = t('networkState', state.network.webRequest ? t('yes') : t('no'), state.network.debugger ? t('yes') : t('no'));
}

function renderStatus(state: ScanState | null): void {
  const running = isRunning(state);
  const status = $('#status');
  const bar = $('#scan-progress');
  $('#page-url').textContent = state?.pageUrl ?? '';
  if (state?.pageTitle) document.title = `Brave_extract — ${state.pageTitle}`;
  if (!state) status.textContent = t('emptyNoScan');
  else if (running) {
    const p = state.progress;
    status.textContent = `${t(`phase_${p.phase}`)}${p.toAnalyze ? ` — ${t('analysisCount', p.analyzed, p.toAnalyze)}` : ''}${state.status === 'paused' ? ` (${t('status_paused')})` : ''}`;
  } else status.textContent = `${t(`status_${state.status}`)}${state.finishedAt ? ` — ${t(state.mode === 'deep' ? 'deepScan' : 'quickScan')}` : ''}`;
  const p = state?.progress;
  const percent = p && p.toAnalyze ? Math.round((p.analyzed / p.toAnalyze) * 100) : 0;
  bar.classList.toggle('hidden', !running);
  bar.setAttribute('aria-valuenow', String(percent));
  (bar.firstElementChild as HTMLElement).style.width = `${percent}%`;
  $('#btn-stop').classList.toggle('hidden', !running);
  $('#btn-pause').classList.toggle('hidden', !running || state?.status === 'paused');
  $('#btn-resume').classList.toggle('hidden', state?.status !== 'paused');
  $('#btn-rescan').classList.toggle('hidden', running || !state);
  $('#btn-scan').classList.toggle('hidden', running || (!!state && state.status !== 'error'));
  ($('#btn-deep') as HTMLButtonElement).disabled = running;
  setError(state?.status === 'error' ? state.errorCode : null);
}

function render(): void {
  const state = client.state;
  renderStatus(state);
  syncControls();
  if (!state) {
    $('#grid').replaceChildren();
    cards.clear();
    renderGrid({ resources: [], byId: new Map(), groups: [], groupOf: new Map(), filtered: [], selected: new Set(), stats: { detected: 0, unique: 0, variantGroups: 0, filtered: 0, selected: 0, unknownDimensions: 0, inaccessible: 0, probableTracking: 0, maxResolution: null, formats: {}, sources: {}, frames: 0 } });
    return;
  }
  view = buildViewModel(state, settings, filters(), sort);
  $('#count-detected').textContent = formatNumber(view.stats.detected);
  $('#count-filtered').textContent = formatNumber(view.stats.filtered);
  $('#count-selected').textContent = formatNumber(view.stats.selected);
  ($('#dl-selection') as HTMLButtonElement).disabled = view.selected.size === 0;
  renderGrid(view);
  if ($('#stats-panel').hasAttribute('open')) renderStats(view);
  renderLimitations(state);
  renderLog(state);
  if (focusUrl) {
    const target = view.resources.find((r) => r.url === focusUrl);
    if (target && !isRunning(state)) {
      focusUrl = null;
      openDetails(target.id);
    }
  }
}

function renderDownloads(d: DownloadQueueState): void {
  const panel = $('#downloads-panel');
  const total = d.items.length;
  panel.classList.toggle('hidden', total === 0);
  const done = d.items.filter((i) => i.status === 'complete').length;
  const failed = d.items.filter((i) => i.status === 'failed');
  const cancelled = d.items.filter((i) => i.status === 'cancelled').length;
  const percent = total ? Math.round(((done + failed.length + cancelled) / total) * 100) : 0;
  $('#dl-text').textContent = `${t('downloadProgress', done, total)} — ${percent} %${failed.length ? ` · ${t('downloadFailedCount', failed.length)}` : ''}${cancelled ? ` · ${t('downloadCancelledCount', cancelled)}` : ''}`;
  $('#dl-bar').style.width = `${percent}%`;
  $('#dl-pause').classList.toggle('hidden', d.status !== 'running');
  $('#dl-resume').classList.toggle('hidden', d.status !== 'paused');
  $('#dl-cancel').classList.toggle('hidden', d.status !== 'running' && d.status !== 'paused');
  $('#dl-retry').classList.toggle('hidden', failed.length === 0);
  $('#dl-errors').replaceChildren(...failed.slice(0, 100).map((i) => h('li', { text: `${i.filename} — ${errorLabel(i.error)}`, title: i.url.startsWith('data:') ? '' : i.url })));
}

// ----------------------------------------------------------------------------- export & diagnostic
function exportList(format: ExportFormat): void {
  if (!view || !client.state) return;
  const scope = ($('#export-scope') as HTMLSelectElement).value as ExportScope;
  const list = scope === 'all' ? view.resources : scope === 'selected' ? view.resources.filter((r) => view!.selected.has(r.id)) : view.filtered;
  const { content, mime, extension } = exportResources(format, list, view.groups, { pageUrl: client.state.pageUrl, scope, filters: filters() });
  const now = new Date();
  saveTextFile(content, mime, `brave_extract_${hostnameOf(client.state.pageUrl) || 'page'}_${formatDate(now)}_${formatTime(now)}.${extension}`);
  toast(t('exportDone', list.length), 'success');
}

async function exportDiagnostic(): Promise<void> {
  const state = client.state;
  const permissions = await chrome.permissions.getAll();
  let origin: string;
  try {
    origin = state ? new URL(state.pageUrl).origin : '';
  } catch {
    origin = '';
  }
  const content = buildDiagnostic({
    extensionVersion: chrome.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    pageOrigin: origin,
    settings: { ...settings, fileNameTemplate: settings.fileNameTemplate, folderTemplate: settings.folderTemplate },
    stats: view ? { ...view.stats, status: state?.status, mode: state?.mode, limitations: state?.limitations } : {},
    permissions: {
      debugger: permissions.permissions?.includes('debugger') ?? false,
      webRequest: permissions.permissions?.includes('webRequest') ?? false,
      allUrls: permissions.origins?.includes('<all_urls>') ?? false,
    },
    log: state?.log ?? [],
  });
  saveTextFile(content, 'application/json', `brave_extract_diagnostic_${formatDate(new Date())}.json`);
}

// ----------------------------------------------------------------------------- wiring
function wire(tabId: number): void {
  const scan = async (mode: 'quick' | 'deep') => {
    setError(null);
    cards.clear();
    $('#grid').replaceChildren();
    renderedCount = CHUNK;
    try {
      const state = await client.scan(mode);
      if (state.status === 'error') setError(state.errorCode);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'errUnknown');
    }
  };
  $('#btn-scan').addEventListener('click', () => void scan('quick'));
  $('#btn-rescan').addEventListener('click', () => void scan('quick'));
  $('#btn-deep').addEventListener('click', () => void scan('deep'));
  $('#btn-stop').addEventListener('click', () => void client.stop());
  $('#btn-pause').addEventListener('click', () => void client.pause(true));
  $('#btn-resume').addEventListener('click', () => void client.pause(false));
  $('#btn-options').addEventListener('click', () => void chrome.runtime.openOptionsPage());
  $('#btn-grant').addEventListener('click', async () => {
    const granted = await chrome.permissions.request({ origins: ['<all_urls>'] }).catch(() => false);
    if (granted) void scan('quick');
  });

  const expert = $('#expert') as HTMLInputElement;
  expert.checked = settings.expertMode;
  document.body.classList.toggle('expert', settings.expertMode);
  expert.addEventListener('change', async () => {
    settings.expertMode = expert.checked;
    document.body.classList.toggle('expert', expert.checked);
    await saveSettings(settings);
    render();
  });

  const setViewMode = async (mode: 'grid' | 'list') => {
    settings.viewMode = mode;
    $('#view-grid').setAttribute('aria-pressed', String(mode === 'grid'));
    $('#view-list').setAttribute('aria-pressed', String(mode === 'list'));
    await saveSettings(settings);
    render();
  };
  $('#view-grid').addEventListener('click', () => void setViewMode('grid'));
  $('#view-list').addEventListener('click', () => void setViewMode('list'));
  $('#view-grid').setAttribute('aria-pressed', String(settings.viewMode === 'grid'));
  $('#view-list').setAttribute('aria-pressed', String(settings.viewMode === 'list'));

  $('#sel-all').addEventListener('click', () => view && void client.select(view.resources.map((r) => r.id), 'set'));
  $('#sel-filtered').addEventListener('click', () => view && void client.select(view.filtered.map((r) => r.id), 'set'));
  $('#sel-visible').addEventListener('click', () => view && void client.select(view.filtered.filter((r) => r.visible).map((r) => r.id), 'set'));
  $('#sel-best').addEventListener('click', () => {
    if (!view) return;
    const shown = new Set(view.filtered.map((r) => r.id));
    // Best member of each group that has at least one member in the current filter result.
    const ids = bestIds(view.groups).filter((id) => {
      const g = view!.groupOf.get(id);
      return g?.memberIds.some((m) => shown.has(m));
    });
    void client.select(ids, 'set');
    if (view.groups.some((g) => g.memberIds.length > 1 && !g.bestId)) toast(t('bestUnknownSome'));
  });
  $('#sel-invert').addEventListener('click', () => view && void client.select(view.filtered.filter((r) => !view!.selected.has(r.id)).map((r) => r.id), 'set'));
  $('#sel-none').addEventListener('click', () => void client.select([], 'set'));
  $('#dl-selection').addEventListener('click', () => void download(selectedInOrder()));
  $('#dl-filtered').addEventListener('click', () => view && void download(view.filtered.map((r) => r.id)));
  $('#dl-best').addEventListener('click', () => view && void download(bestIds(view.groups)));

  $('#dl-pause').addEventListener('click', () => void sendToBackground({ type: 'PAUSE_DOWNLOADS' }));
  $('#dl-resume').addEventListener('click', () => void sendToBackground({ type: 'RESUME_DOWNLOADS' }));
  $('#dl-cancel').addEventListener('click', () => void sendToBackground({ type: 'CANCEL_DOWNLOADS' }));
  $('#dl-retry').addEventListener('click', () => void sendToBackground({ type: 'RETRY_FAILED_DOWNLOADS' }));
  $('#dl-clear').addEventListener('click', () => void sendToBackground({ type: 'CLEAR_DOWNLOADS' }));

  $$('[data-export]').forEach((b) => b.addEventListener('click', () => exportList(b.dataset.export as ExportFormat)));
  $('#btn-diagnostic').addEventListener('click', () => void exportDiagnostic());
  $('#btn-content').addEventListener('click', async () => {
    if (!confirm(t('contentCompareConfirm'))) return;
    try {
      await sendToBackground({ type: 'ANALYZE_CONTENT', tabId });
      toast(t('contentCompareStarted'));
    } catch (error) {
      toast(t(error instanceof Error ? error.message : 'errUnknown'), 'error');
    }
  });
  $('#stats-panel').addEventListener('toggle', () => view && renderStats(view));

  // Progressive rendering: more cards are created when the end of the grid becomes visible.
  new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && view && renderedCount < view.filtered.length) {
      renderedCount += CHUNK;
      renderGrid(view);
    }
  }, { rootMargin: '600px' }).observe($('#sentinel'));

  document.addEventListener('keydown', (e) => {
    const grid = $('#grid');
    const inGrid = grid.contains(document.activeElement) || document.activeElement === grid;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && inGrid && view) {
      e.preventDefault();
      void client.select(view.filtered.map((r) => r.id), 'set');
      toast(t('selectedCount', view.filtered.length));
    } else if (e.key === 'Escape') {
      const dialog = $('#details') as HTMLDialogElement;
      if (dialog.open) return; // native dialog handles Escape
      if (isRunning(client.state)) {
        e.preventDefault();
        void client.stop();
        toast(t('scanStopped'));
      } else {
        $$<HTMLDetailsElement>('details[open]').forEach((d) => d.removeAttribute('open'));
      }
    }
  });
}

async function init(): Promise<void> {
  localizeDocument();
  settings = await loadSettings();
  applyTheme(settings.theme);
  const params = new URLSearchParams(location.search);
  const tabId = Number(params.get('tabId'));
  focusUrl = params.get('focus');
  buildControls();
  if (!Number.isInteger(tabId) || tabId < 0) {
    setError('errNoTab');
    return;
  }
  client = new ScanClient(tabId);
  client.onChange(() => render());
  client.onDownloads(renderDownloads);
  wire(tabId);
  chrome.storage.onChanged.addListener((changes, area) => {
    if ((area === 'sync' || area === 'local') && changes.settings) {
      void loadSettings().then((s) => {
        settings = s;
        applyTheme(s.theme);
        render();
      });
    }
  });
  try {
    await chrome.tabs.get(tabId);
  } catch {
    setError('errTabClosed');
  }
  await client.refresh();
  render();
  void client.refreshDownloads().catch(() => undefined);
}

void init();
