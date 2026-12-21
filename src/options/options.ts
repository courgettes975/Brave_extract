// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { DEFAULT_SETTINGS, FILTERABLE_FORMATS, sanitizeSettings, type ExtensionSettings } from '../shared/models/extension-settings';
import { clearAllData, loadSettings, resetSettings, saveSettings } from '../shared/services/storage-service';
import { buildDownloadPath } from '../shared/utils/file-utils';
import { localizeDocument, t } from '../shared/utils/i18n';
import { $, $$, applyTheme, h, toast } from '../ui/common';

let settings: ExtensionSettings;

type Path = string;

function getPath(obj: unknown, path: Path): unknown {
  return path.split('.').reduce<unknown>((acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined), obj);
}

function setPath(obj: Record<string, unknown>, path: Path, value: unknown): void {
  const keys = path.split('.');
  let target = obj;
  for (const key of keys.slice(0, -1)) target = target[key] as Record<string, unknown>;
  target[keys[keys.length - 1]!] = value;
}

function fill(): void {
  $$<HTMLInputElement | HTMLSelectElement>('[data-key]').forEach((el) => {
    const value = getPath(settings, el.dataset.key!);
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = Boolean(value);
    else el.value = String(value ?? '');
  });
  $$<HTMLInputElement>('[data-format]').forEach((el) => (el.checked = settings.defaultFilters.formats.includes(el.value as never)));
  updatePreview();
  void updateHostButton();
}

function read(): ExtensionSettings {
  const draft = structuredClone(settings) as unknown as Record<string, unknown>;
  $$<HTMLInputElement | HTMLSelectElement>('[data-key]').forEach((el) => {
    let value: unknown;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') value = el.checked;
    else if (el instanceof HTMLInputElement && el.type === 'number') value = Number(el.value);
    else value = el.value;
    setPath(draft, el.dataset.key!, value);
  });
  (draft.defaultFilters as Record<string, unknown>).formats = $$<HTMLInputElement>('[data-format]').filter((el) => el.checked).map((el) => el.value);
  return sanitizeSettings(draft);
}

function updatePreview(): void {
  const s = read();
  const path = buildDownloadPath(s.fileNameTemplate, s.folderTemplate, {
    index: 1, indexWidth: 3, domain: 'exemple.com', pageTitle: 'Titre de page', originalName: 'paysage', width: 3840, height: 2160,
    format: 'jpeg', extension: 'jpg', date: new Date(), source: 'srcset',
  });
  $('#template-preview').textContent = path;
}

async function hasHostAccess(): Promise<boolean> {
  return chrome.permissions.contains({ origins: ['<all_urls>'] });
}

async function updateHostButton(): Promise<void> {
  const granted = await hasHostAccess();
  const button = $('#btn-host');
  button.textContent = granted ? t('optRevokeAccess') : t('btnGrantAccess');
  button.dataset.granted = String(granted);
}

/**
 * Optional permissions are requested at the moment the user enables a feature (user gesture),
 * and the feature stays disabled when the user refuses.
 */
function wirePermission(checkboxId: string, permissions: chrome.runtime.ManifestPermission[], origins: string[]): void {
  const box = $(checkboxId) as HTMLInputElement;
  box.addEventListener('change', async () => {
    if (box.checked) {
      const granted = await chrome.permissions.request({ permissions, origins }).catch(() => false);
      if (!granted) {
        box.checked = false;
        toast(t('permissionRefused'), 'error');
      }
    } else {
      await chrome.permissions.remove({ permissions }).catch(() => false);
    }
    void updateHostButton();
  });
}

async function init(): Promise<void> {
  localizeDocument();
  settings = await loadSettings();
  applyTheme(settings.theme);
  const formats = $('#formats');
  for (const f of FILTERABLE_FORMATS) formats.append(h('label', {}, h('input', { type: 'checkbox', value: f, 'data-format': f }), t(`format_${f}`)));
  fill();

  // Settings that need a permission are switched off if the permission was removed meanwhile.
  const perms = await chrome.permissions.getAll();
  if (settings.useDebugger && !perms.permissions?.includes('debugger')) ($('#use-debugger') as HTMLInputElement).checked = false;
  if (settings.useWebRequest && !perms.permissions?.includes('webRequest')) ($('#use-webrequest') as HTMLInputElement).checked = false;

  wirePermission('#use-debugger', ['debugger'], []);
  wirePermission('#use-webrequest', ['webRequest'], ['<all_urls>']);

  $('#btn-host').addEventListener('click', async () => {
    if ($('#btn-host').dataset.granted === 'true') {
      await chrome.permissions.remove({ origins: ['<all_urls>'] }).catch(() => false);
      ($('#use-webrequest') as HTMLInputElement).checked = false;
    } else {
      const granted = await chrome.permissions.request({ origins: ['<all_urls>'] }).catch(() => false);
      if (!granted) toast(t('permissionRefused'), 'error');
    }
    await updateHostButton();
  });

  $('#form').addEventListener('input', () => updatePreview());
  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    settings = read();
    const where = await saveSettings(settings);
    applyTheme(settings.theme);
    $('#saved').textContent = t(where === 'sync' ? 'savedSync' : 'savedLocal');
    setTimeout(() => ($('#saved').textContent = ''), 3000);
  });
  $('#btn-reset').addEventListener('click', async () => {
    if (!confirm(t('confirmReset'))) return;
    await resetSettings();
    settings = structuredClone(DEFAULT_SETTINGS);
    fill();
    applyTheme(settings.theme);
    toast(t('resetDone'));
  });
  $('#btn-clear').addEventListener('click', async () => {
    if (!confirm(t('confirmClear'))) return;
    await clearAllData();
    settings = structuredClone(DEFAULT_SETTINGS);
    fill();
    toast(t('clearDone'));
  });
  $('#btn-shortcuts').addEventListener('click', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
}

void init();
