// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/** "Sons et vidéos" panel of the popup: detected media files + tab recording. */
import { sendToBackground } from '../shared/messages';
import type { MediaScanState } from '../background/media-service';
import { formatDuration, type MediaItem, type RecordingMode, type RecordingState } from '../shared/utils/media-utils';
import { t } from '../shared/utils/i18n';
import { $, h, toast } from '../ui/common';

interface Hooks {
  /** Shows a blocking error (i18n key) in the popup's shared error box, or clears it with null. */
  showError(code: string | null): void;
}

const POLL_MS = 1000;

function errorKey(error: unknown): string {
  return error instanceof Error ? error.message : 'errUnknown';
}

function clock(ms: number): string {
  return formatDuration(Math.max(0, Math.floor(ms / 1000)));
}

export function initMediaPanel(tabId: number, hooks: Hooks): void {
  const selected = new Set<string>();
  let items: MediaItem[] = [];
  let scanned = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  // ---------------------------------------------------------------- tabs
  const tabImages = $('#tab-images');
  const tabMedia = $('#tab-media');
  function showTab(media: boolean): void {
    tabImages.setAttribute('aria-selected', String(!media));
    tabMedia.setAttribute('aria-selected', String(media));
    $('#panel-images').classList.toggle('hidden', media);
    $('#panel-media').classList.toggle('hidden', !media);
    hooks.showError(null);
    if (media) {
      void refreshRecording();
      if (!scanned) void scanMedia();
    }
  }
  tabImages.addEventListener('click', () => showTab(false));
  tabMedia.addEventListener('click', () => showTab(true));

  // ---------------------------------------------------------------- media files
  function describe(item: MediaItem): string {
    const parts = [t(item.kind === 'audio' ? 'mediaKindAudio' : 'mediaKindVideo'), item.extension.toUpperCase()];
    const duration = formatDuration(item.durationSec);
    if (duration) parts.push(duration);
    if (item.width && item.height) parts.push(`${item.width} × ${item.height}`);
    return parts.join(' · ');
  }

  function renderMedia(): void {
    const list = $('#media-list');
    list.replaceChildren();
    for (const item of items) {
      const checkbox = h('input', { type: 'checkbox', 'aria-label': item.title || item.url });
      checkbox.checked = selected.has(item.url);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(item.url);
        else selected.delete(item.url);
        updateDownloadButton();
      });
      const name = item.title || decodeURIComponent(item.url.split(/[?#]/)[0]!.split('/').filter(Boolean).pop() ?? item.url);
      const streamKey = item.delivery === 'blob' ? 'mediaDeliveryBlob' : item.delivery === 'hls' ? 'mediaDeliveryHls' : item.delivery === 'dash' ? 'mediaDeliveryDash' : null;
      list.append(h('li', {}, h('label', { class: 'media-row' }, checkbox,
        h('span', {}, h('span', { class: 'name', text: name, title: item.url }), h('span', { class: 'meta', text: describe(item) }),
          streamKey ? h('span', { class: 'meta stream', text: t(streamKey) }) : null))));
    }
    $('#media-summary').textContent = scanned ? (items.length ? t('mediaFound', items.length) : t('mediaNone')) : '';
    updateDownloadButton();
  }

  function updateDownloadButton(): void {
    ($('#btn-media-download') as HTMLButtonElement).disabled = selected.size === 0;
    ($('#btn-media-all') as HTMLButtonElement).disabled = items.length === 0;
  }

  async function scanMedia(): Promise<void> {
    const button = $('#btn-media-scan') as HTMLButtonElement;
    button.disabled = true;
    $('#media-summary').textContent = t('mediaScanning');
    hooks.showError(null);
    try {
      const state = await sendToBackground<MediaScanState>({ type: 'SCAN_MEDIA', tabId });
      items = state.items;
      selected.clear();
      scanned = true;
      renderMedia();
    } catch (error) {
      scanned = false;
      items = [];
      renderMedia();
      hooks.showError(errorKey(error));
    } finally {
      button.disabled = false;
    }
  }

  $('#btn-media-scan').addEventListener('click', () => void scanMedia());
  $('#btn-media-all').addEventListener('click', () => {
    for (const i of items) selected.add(i.url);
    renderMedia();
  });
  $('#btn-media-download').addEventListener('click', async () => {
    // Streams (blob, HLS, DASH) have no file to fetch: only direct files are sent, and the user is told about the rest.
    const direct = items.filter((i) => selected.has(i.url) && i.downloadable).map((i) => i.url);
    const streams = [...selected].filter((u) => !direct.includes(u)).length;
    if (direct.length === 0) {
      toast(t('mediaStreamOnly'), 'error');
      return;
    }
    try {
      const result = await sendToBackground<{ started: number; failed: number }>({ type: 'DOWNLOAD_MEDIA', tabId, urls: direct });
      toast(t('mediaDownloadQueued', result.started) + (result.failed ? ` · ${t('mediaDownloadFailed', result.failed)}` : '') + (streams ? ` · ${t('mediaStreamsSkipped', streams)}` : ''), result.failed ? 'error' : 'success');
    } catch (error) {
      toast(t(errorKey(error)), 'error');
    }
  });

  // ---------------------------------------------------------------- recording
  function recordingMode(): RecordingMode {
    const checked = document.querySelector<HTMLInputElement>('input[name="rec-mode"]:checked');
    return checked?.value === 'audio' ? 'audio' : 'video';
  }

  function renderRecording(state: RecordingState): void {
    const active = state.status !== 'idle';
    const mine = state.tabId === tabId;
    $('#btn-rec-start').classList.toggle('hidden', active);
    $('#btn-rec-stop').classList.toggle('hidden', state.status !== 'recording');
    document.querySelectorAll<HTMLInputElement>('input[name="rec-mode"]').forEach((r) => {
      r.disabled = active;
    });
    const status = $('#rec-status');
    let text = '';
    if (state.status === 'recording' && state.startedAt) text = t('recordElapsed', clock(Date.now() - state.startedAt)) + (mine ? '' : ' ↗');
    else if (state.status === 'starting') text = t('recordStart');
    else if (state.status === 'saving') text = t('recordSaving');
    else if (state.errorCode) text = t(state.errorCode);
    else if (state.lastFile) text = t('recordSaved', state.lastFile);
    status.textContent = text;
    status.classList.toggle('hidden', !text);
    status.style.color = state.errorCode ? '' : state.status === 'idle' ? 'var(--success)' : '';
    if (state.errorCode && state.errorCode !== 'recordLimitReached') {
      hooks.showError(state.errorCode);
      void sendToBackground({ type: 'CLEAR_RECORDING_ERROR' }).catch(() => undefined);
    }
    // Poll only while something is going on; a closed popup does not stop the recording.
    if (active && !pollTimer) pollTimer = setInterval(() => void refreshRecording(), POLL_MS);
    if (!active && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function refreshRecording(): Promise<void> {
    try {
      renderRecording(await sendToBackground<RecordingState>({ type: 'GET_RECORDING_STATE' }));
    } catch {
      /* worker restarting: next tick */
    }
  }

  $('#btn-rec-start').addEventListener('click', async () => {
    hooks.showError(null);
    try {
      renderRecording(await sendToBackground<RecordingState>({ type: 'START_RECORDING', tabId, mode: recordingMode() }));
    } catch (error) {
      hooks.showError(errorKey(error));
      void refreshRecording();
    }
  });
  $('#btn-rec-stop').addEventListener('click', async () => {
    try {
      renderRecording(await sendToBackground<RecordingState>({ type: 'STOP_RECORDING' }));
    } catch (error) {
      hooks.showError(errorKey(error));
    }
    void refreshRecording();
  });

  // Reflect a recording that is already running when the popup opens.
  void refreshRecording();
}
