// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { RawDiscovery } from '../shared/models/image-resource';
import { cleanMime, isImageMime } from '../shared/utils/mime-utils';

/**
 * Optional "advanced network" sources (spec §13). Both are OFF by default and need optional
 * permissions granted by the user at the moment they enable them:
 *  - webRequest (+ host permission): observes image responses during a deep scan. Read-only, no banner.
 *  - debugger (Chrome DevTools Protocol): lists resources already loaded (Page.getResourceTree) and
 *    observes Network responses. Chrome shows a "is debugging this browser" banner while attached.
 *    The extension detaches at the end of the scan, on stop, on tab close, on error and on
 *    worker restart.
 */

export type NetworkSink = (tabId: number, frameId: number, items: RawDiscovery[]) => void;

const DEBUGGER_KEY = 'debuggerTabs';
const CDP_VERSION = '1.3';

export async function hasPermission(permissions: string[], origins: string[] = []): Promise<boolean> {
  try {
    return await chrome.permissions.contains({ permissions: permissions as chrome.runtime.ManifestPermission[], origins });
  } catch {
    return false;
  }
}

// --------------------------------------------------------------------------- webRequest
type WebRequestListener = (details: chrome.webRequest.OnCompletedDetails) => void;
const webRequestListeners = new Map<number, WebRequestListener>();

export function startWebRequestCapture(tabId: number, sink: NetworkSink, includeIcons: boolean): boolean {
  if (!chrome.webRequest?.onCompleted) return false;
  stopWebRequestCapture(tabId);
  const listener: WebRequestListener = (details) => {
    if (details.tabId !== tabId || details.statusCode >= 400 || !/^https?:/i.test(details.url)) return;
    const headers = details.responseHeaders ?? [];
    const type = cleanMime(headers.find((h) => h.name.toLowerCase() === 'content-type')?.value);
    if (type && !isImageMime(type)) return;
    if (!includeIcons && /icon/.test(type)) return;
    const item: RawDiscovery = { url: details.url, source: 'NETWORK', discoveredFrom: `network:${details.type}`, loaded: true, visible: false };
    if (type) {
      item.mimeType = type;
      item.mimeSource = 'network';
    }
    const length = Number(headers.find((h) => h.name.toLowerCase() === 'content-length')?.value ?? '');
    const encoding = headers.find((h) => h.name.toLowerCase() === 'content-encoding')?.value;
    if (Number.isFinite(length) && length > 0 && !encoding) item.fileSize = length;
    sink(tabId, details.frameId, [item]);
  };
  try {
    chrome.webRequest.onCompleted.addListener(listener, { urls: ['<all_urls>'], types: ['image'], tabId }, ['responseHeaders']);
    webRequestListeners.set(tabId, listener);
    return true;
  } catch {
    return false;
  }
}

export function stopWebRequestCapture(tabId: number): void {
  const listener = webRequestListeners.get(tabId);
  if (listener && chrome.webRequest?.onCompleted) chrome.webRequest.onCompleted.removeListener(listener);
  webRequestListeners.delete(tabId);
}

// --------------------------------------------------------------------------- debugger / CDP
interface CdpFrameTree {
  frame: { id: string; url: string };
  resources?: { url: string; type: string; mimeType: string; contentSize?: number; failed?: boolean }[];
  childFrames?: CdpFrameTree[];
}

const debuggerSinks = new Map<number, { sink: NetworkSink; includeIcons: boolean }>();
let eventListenerInstalled = false;

async function rememberAttached(tabId: number, attached: boolean): Promise<void> {
  const stored = await chrome.storage.session.get(DEBUGGER_KEY);
  const set = new Set<number>((stored[DEBUGGER_KEY] as number[] | undefined) ?? []);
  if (attached) set.add(tabId);
  else set.delete(tabId);
  await chrome.storage.session.set({ [DEBUGGER_KEY]: [...set] });
}

function installDebuggerListeners(): void {
  if (eventListenerInstalled || !chrome.debugger?.onEvent) return;
  eventListenerInstalled = true;
  chrome.debugger.onEvent.addListener((source, method, params) => {
    const tabId = source.tabId;
    if (tabId === undefined || method !== 'Network.responseReceived') return;
    const target = debuggerSinks.get(tabId);
    if (!target) return;
    const p = params as { type?: string; response?: { url: string; mimeType: string; status: number } } | undefined;
    const response = p?.response;
    if (!response || p?.type !== 'Image' || response.status >= 400 || !/^https?:/i.test(response.url)) return;
    if (!target.includeIcons && /icon/.test(response.mimeType)) return;
    const item: RawDiscovery = { url: response.url, source: 'DEVTOOLS', discoveredFrom: 'cdp:Network.responseReceived', loaded: true, visible: false };
    if (isImageMime(response.mimeType)) {
      item.mimeType = cleanMime(response.mimeType);
      item.mimeSource = 'network';
    }
    target.sink(tabId, 0, [item]);
  });
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId === undefined) return;
    debuggerSinks.delete(source.tabId);
    void rememberAttached(source.tabId, false);
  });
}

function collectTree(tree: CdpFrameTree, includeIcons: boolean, out: RawDiscovery[]): void {
  for (const r of tree.resources ?? []) {
    if (r.type !== 'Image' || r.failed || !/^https?:/i.test(r.url)) continue;
    if (!includeIcons && /icon/.test(r.mimeType)) continue;
    const item: RawDiscovery = { url: r.url, source: 'DEVTOOLS', discoveredFrom: 'cdp:Page.getResourceTree', loaded: true, visible: false };
    if (isImageMime(r.mimeType)) {
      item.mimeType = cleanMime(r.mimeType);
      item.mimeSource = 'network';
    }
    if (r.contentSize && r.contentSize > 0) item.fileSize = r.contentSize;
    out.push(item);
  }
  tree.childFrames?.forEach((child) => collectTree(child, includeIcons, out));
}

/** Attaches the debugger. Throws a user-facing error code when Chrome refuses. */
export async function startDebuggerCapture(tabId: number, sink: NetworkSink, includeIcons: boolean): Promise<void> {
  if (!chrome.debugger) throw new Error('errDebuggerPermission');
  installDebuggerListeners();
  try {
    await chrome.debugger.attach({ tabId }, CDP_VERSION);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(/already attached/i.test(message) ? 'errDebuggerBusy' : 'errDebuggerAttach', { cause: error });
  }
  await rememberAttached(tabId, true);
  debuggerSinks.set(tabId, { sink, includeIcons });
  try {
    await chrome.debugger.sendCommand({ tabId }, 'Page.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Network.enable');
    const result = (await chrome.debugger.sendCommand({ tabId }, 'Page.getResourceTree')) as { frameTree?: CdpFrameTree } | undefined;
    const items: RawDiscovery[] = [];
    if (result?.frameTree) collectTree(result.frameTree, includeIcons, items);
    if (items.length) sink(tabId, 0, items);
  } catch (error) {
    await stopDebuggerCapture(tabId);
    throw new Error(error instanceof Error && error.message.startsWith('err') ? error.message : 'errDebuggerCommand', { cause: error });
  }
}

export async function stopDebuggerCapture(tabId: number): Promise<void> {
  debuggerSinks.delete(tabId);
  if (chrome.debugger) {
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      /* already detached (tab closed, user dismissed the banner…) */
    }
  }
  await rememberAttached(tabId, false).catch(() => undefined);
}

/** Never leave a debugging session behind (called at worker start-up). */
export async function detachLeftoverDebuggers(activeTabs: Set<number>): Promise<void> {
  const stored = await chrome.storage.session.get(DEBUGGER_KEY);
  for (const tabId of (stored[DEBUGGER_KEY] as number[] | undefined) ?? []) {
    if (!activeTabs.has(tabId)) await stopDebuggerCapture(tabId);
  }
}

export function isDebuggerAttached(tabId: number): boolean {
  return debuggerSinks.has(tabId);
}
