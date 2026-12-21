// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { DEFAULT_SETTINGS, sanitizeSettings, type ExtensionSettings } from '../models/extension-settings';

/**
 * Storage strategy:
 *  - settings (small, user preferences) → chrome.storage.sync (falls back to local on quota errors);
 *  - scan results / download queue (larger, temporary) → chrome.storage.session (cleared when the
 *    browser closes, never written to disk) — handled by the service worker;
 *  - images themselves are NEVER stored.
 */
const SETTINGS_KEY = 'settings';

export async function loadSettings(): Promise<ExtensionSettings> {
  try {
    const synced = await chrome.storage.sync.get(SETTINGS_KEY);
    if (synced[SETTINGS_KEY]) return sanitizeSettings(synced[SETTINGS_KEY]);
    const local = await chrome.storage.local.get(SETTINGS_KEY);
    return sanitizeSettings(local[SETTINGS_KEY] ?? DEFAULT_SETTINGS);
  } catch {
    return sanitizeSettings(DEFAULT_SETTINGS);
  }
}

export async function saveSettings(settings: ExtensionSettings): Promise<'sync' | 'local'> {
  const clean = sanitizeSettings(settings);
  try {
    await chrome.storage.sync.set({ [SETTINGS_KEY]: clean });
    await chrome.storage.local.remove(SETTINGS_KEY);
    return 'sync';
  } catch {
    // QUOTA_BYTES_PER_ITEM exceeded or sync disabled: keep the settings locally.
    await chrome.storage.local.set({ [SETTINGS_KEY]: clean });
    return 'local';
  }
}

export async function resetSettings(): Promise<void> {
  await Promise.allSettled([chrome.storage.sync.remove(SETTINGS_KEY), chrome.storage.local.remove(SETTINGS_KEY)]);
}

/** Removes every trace kept by the extension (settings + session cache). */
export async function clearAllData(): Promise<void> {
  await Promise.allSettled([chrome.storage.sync.clear(), chrome.storage.local.clear(), chrome.storage.session.clear()]);
}
