// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * Content script entry point. Injected on demand with chrome.scripting (never declared statically),
 * into every frame the extension is allowed to access. Runs in the isolated world: it reads the
 * DOM but never executes page scripts and is not visible to them.
 */
import type { ContentCommand, ContentEvent } from '../shared/messages';
import { sanitizeSettings } from '../shared/models/extension-settings';
import { browserImageLoader } from './dimension-analyzer';
import { ScanRunner } from './scan-runner';

declare global {
  interface Window {
    __braveExtractLoaded?: boolean;
  }
}

let current: ScanRunner | null = null;

function send(event: ContentEvent): void {
  try {
    chrome.runtime.sendMessage(event).catch(() => {
      /* service worker restarting or no listener: the SW persists what it already received */
    });
  } catch {
    // Extension reloaded / context invalidated: stop working silently.
    current?.stop();
  }
}

function isCommand(msg: unknown): msg is ContentCommand {
  return typeof msg === 'object' && msg !== null && typeof (msg as { type?: unknown }).type === 'string' && (msg as { type: string }).type.startsWith('CS_');
}

function handle(msg: ContentCommand): unknown {
  switch (msg.type) {
    case 'CS_PING':
      return { ok: true, url: location.href, top: window.top === window };
    case 'CS_RUN_SCAN': {
      current?.stop();
      const config = { ...msg.config, settings: sanitizeSettings(msg.config.settings) };
      const runner = new ScanRunner(config, {
        win: window,
        doc: document,
        send,
        loadImage: browserImageLoader,
        fetch: (input, init) => fetch(input, init),
        pageOrigin: location.origin,
      });
      current = runner;
      void runner.run().finally(() => {
        if (current === runner) current = null;
      });
      return { ok: true };
    }
    case 'CS_STOP':
      if (current && current.scanId === msg.scanId) current.stop();
      return { ok: true };
    case 'CS_PAUSE':
      if (current && current.scanId === msg.scanId) current.pause();
      return { ok: true };
    case 'CS_RESUME':
      if (current && current.scanId === msg.scanId) current.resume();
      return { ok: true };
    case 'CS_ANALYZE_URLS': {
      const settings = sanitizeSettings(msg.settings);
      const runner = new ScanRunner({ scanId: msg.scanId, mode: 'quick', settings: { ...settings, contentComparison: true } }, {
        win: window,
        doc: document,
        send,
        loadImage: browserImageLoader,
        fetch: (input, init) => fetch(input, init),
        pageOrigin: location.origin,
      });
      // Only URLs this frame knows about are fetched (a frame cannot read another frame's blobs).
      const urls = msg.urls.filter((u) => typeof u === 'string' && /^(https?:|data:image\/)/i.test(u)).slice(0, 5000);
      void runner.analyzeContentOf(urls).finally(() => send({ type: 'CS_SCAN_DONE', scanId: msg.scanId, limitations: [] }));
      return { ok: true };
    }
    default:
      return { ok: false };
  }
}

if (!window.__braveExtractLoaded) {
  window.__braveExtractLoaded = true;
  chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    // Only our own extension may command this script.
    if (sender.id !== chrome.runtime.id || !isCommand(msg)) return false;
    try {
      sendResponse(handle(msg));
    } catch (error) {
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return false;
  });
  // Stop cleanly when the page goes away (bfcache / navigation).
  window.addEventListener('pagehide', () => current?.stop());
}
