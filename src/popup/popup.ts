// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { RESOLUTION_PRESETS, type ExtensionSettings, type FilterState } from '../shared/models/extension-settings';
import type { DownloadQueueState, ScanState } from '../shared/messages';
import { sendToBackground } from '../shared/messages';
import { loadSettings } from '../shared/services/storage-service';
import { localizeDocument, t } from '../shared/utils/i18n';
import { $, applyTheme, BROKEN_IMAGE, dimensionsLabel, displayName, getActiveTab, h, previewUrl, toast } from '../ui/common';
import { ScanClient } from '../ui/scan-client';
import { buildViewModel, type ViewModel } from '../ui/view-model';
import { initMediaPanel } from './popup-media';

const MINI_GRID_LIMIT = 48;
let settings: ExtensionSettings;
let client: ScanClient | null = null;
let view: ViewModel | null = null;

function filters(): FilterState {
  return client?.state?.filters ?? settings.defaultFilters;
}

function setError(code: string | null): void {
  const box = $('#error');
  const help = $('#permission-help');
  box.classList.toggle('hidden', !code);
  box.textContent = code ? t(code) : '';
  help.classList.toggle('hidden', code !== 'errNoPermission');
}

function isRunning(state: ScanState | null): boolean {
  return !!state && ['starting', 'scanning', 'analyzing', 'paused'].includes(state.status);
}

function renderPresets(): void {
  const container = $('#presets');
  container.replaceChildren();
  const f = filters();
  for (const p of RESOLUTION_PRESETS.slice(0, 5)) {
    const active = f.minWidth === p.width && f.minHeight === p.height;
    const chip = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(active), text: t(p.labelKey) });
    chip.addEventListener('click', () => void updateFilters({ ...filters(), minWidth: p.width, minHeight: p.height }));
    container.append(chip);
  }
}

async function updateFilters(next: FilterState): Promise<void> {
  if (!client) return;
  await client.setFilters(next);
  render();
}

function renderStatus(state: ScanState | null): void {
  const status = $('#status');
  const bar = $('#scan-progress');
  if (!state) {
    status.textContent = '';
    bar.classList.add('hidden');
    return;
  }
  const p = state.progress;
  const percent = p.toAnalyze ? Math.round((p.analyzed / p.toAnalyze) * 100) : 0;
  status.textContent = isRunning(state) ? `${t(`phase_${p.phase}`)} ${p.toAnalyze ? `${p.analyzed}/${p.toAnalyze}` : ''}` : t(`status_${state.status}`);
  bar.classList.toggle('hidden', !isRunning(state));
  bar.setAttribute('aria-valuenow', String(percent));
  (bar.firstElementChild as HTMLElement).style.width = `${percent}%`;
  $('#btn-stop').classList.toggle('hidden', !isRunning(state));
  $('#btn-rescan').classList.toggle('hidden', isRunning(state) || state.status === 'idle');
  $('#btn-scan').classList.toggle('hidden', isRunning(state) || (state.status !== 'error' && state.resources.length > 0));
  setError(state.status === 'error' ? state.errorCode : null);
}

function renderGrid(v: ViewModel): void {
  const list = $('#mini-grid');
  list.replaceChildren();
  for (const r of v.filtered.slice(0, MINI_GRID_LIMIT)) {
    const src = previewUrl(r);
    const img = h('img', { class: 'thumb', alt: '', loading: 'lazy', decoding: 'async', src: src ?? BROKEN_IMAGE });
    img.addEventListener('error', () => {
      img.src = BROKEN_IMAGE;
    }, { once: true });
    img.addEventListener('load', () => {
      if (src && r.dimensionConfidence !== 'confirmed' && r.format !== 'svg' && img.naturalWidth > 0 && img.src === src) {
        client?.reportMeasurement({ url: r.url, width: img.naturalWidth, height: img.naturalHeight, confidence: 'confirmed', accessible: 'accessible', previewable: true });
      }
    }, { once: true });
    const selected = v.selected.has(r.id);
    const button = h('button', { type: 'button', 'aria-pressed': String(selected), title: `${displayName(r)} — ${dimensionsLabel(r)}`, 'aria-label': `${displayName(r)}, ${dimensionsLabel(r)}` },
      img, h('span', { class: 'dims', text: dimensionsLabel(r) }));
    button.addEventListener('click', () => void client?.select([r.id], selected ? 'remove' : 'add'));
    list.append(h('li', {}, button));
  }
  const more = $('#more');
  const rest = v.filtered.length - MINI_GRID_LIMIT;
  more.classList.toggle('hidden', rest <= 0);
  more.textContent = rest > 0 ? t('moreInGallery', rest) : '';
}

function render(): void {
  const state = client?.state ?? null;
  renderStatus(state);
  renderPresets();
  ($('#best-only') as HTMLInputElement).checked = filters().bestQualityOnly;
  if (!state) return;
  view = buildViewModel(state, settings, filters(), 'pixels-desc');
  $('#count-detected').textContent = String(view.stats.detected);
  $('#count-filtered').textContent = String(view.stats.filtered);
  $('#count-selected').textContent = String(view.stats.selected);
  ($('#btn-download') as HTMLButtonElement).disabled = view.selected.size === 0;
  renderGrid(view);
}

function renderDownloads(d: DownloadQueueState): void {
  const box = $('#download-status');
  const total = d.items.length;
  const done = d.items.filter((i) => i.status === 'complete').length;
  const failed = d.items.filter((i) => i.status === 'failed').length;
  box.classList.toggle('hidden', total === 0 || d.status === 'idle');
  $('#download-text').textContent = t('downloadProgress', done, total) + (failed ? ` · ${t('downloadFailedCount', failed)}` : '');
  $('#download-bar').style.width = `${total ? Math.round(((done + failed) / total) * 100) : 0}%`;
}

async function startScan(mode: 'quick' | 'deep'): Promise<void> {
  if (!client) return;
  setError(null);
  try {
    const state = await client.scan(mode);
    if (state.status === 'error') setError(state.errorCode);
  } catch (error) {
    setError(error instanceof Error ? error.message : 'errUnknown');
  }
}

async function init(): Promise<void> {
  localizeDocument();
  settings = await loadSettings();
  applyTheme(settings.theme);
  const tab = await getActiveTab();
  if (tab?.id === undefined) {
    setError('errNoTab');
    return;
  }
  client = new ScanClient(tab.id);
  client.onChange(() => render());
  client.onDownloads(renderDownloads);
  const tabId = tab.id;

  $('#btn-scan').addEventListener('click', () => void startScan('quick'));
  $('#btn-rescan').addEventListener('click', () => void startScan('quick'));
  $('#btn-deep').addEventListener('click', () => void startScan('deep'));
  $('#btn-stop').addEventListener('click', () => void client?.stop());
  $('#best-only').addEventListener('change', (e) => void updateFilters({ ...filters(), bestQualityOnly: (e.target as HTMLInputElement).checked }));
  $('#btn-select-all').addEventListener('click', () => view && void client?.select(view.filtered.map((r) => r.id), 'set'));
  $('#btn-select-none').addEventListener('click', () => void client?.select([], 'set'));
  $('#btn-download').addEventListener('click', async () => {
    if (!view || !client) return;
    // Download in the filtered display order; the worker computes file names.
    const ids = view.filtered.filter((r) => view!.selected.has(r.id)).map((r) => r.id);
    const hiddenSelected = [...view.selected].filter((id) => !ids.includes(id));
    try {
      const n = await client.download([...ids, ...hiddenSelected]);
      toast(t('downloadQueued', n), 'success');
    } catch (error) {
      toast(t(error instanceof Error ? error.message : 'errUnknown'), 'error');
    }
  });
  $('#btn-gallery').addEventListener('click', async () => {
    await sendToBackground({ type: 'OPEN_GALLERY', tabId });
    window.close();
  });
  $('#btn-options').addEventListener('click', () => void chrome.runtime.openOptionsPage());
  $('#btn-grant').addEventListener('click', async () => {
    // Called directly in the click handler: the user gesture is preserved.
    let origin = '<all_urls>';
    try {
      if (tab.url) origin = `${new URL(tab.url).origin}/*`;
    } catch {
      /* keep <all_urls> */
    }
    const granted = await chrome.permissions.request({ origins: [origin] }).catch(() => false);
    if (granted) void startScan('quick');
  });

  initMediaPanel(tabId, { showError: setError });

  const state = await client.refresh();
  void client.refreshDownloads().catch(() => undefined);
  render();
  const reusable = state && state.status !== 'error' && state.resources.length > 0;
  if (!isRunning(state) && !reusable && settings.autoScanOnOpen) void startScan('quick');
}

void init();
