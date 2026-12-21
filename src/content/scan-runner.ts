// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { AnalysisUpdate, RawDiscovery } from '../shared/models/image-resource';
import type { ContentEvent, ContentScanConfig, ScanPhase } from '../shared/messages';
import { sleep, TaskPool, throttle, yieldToMain } from '../shared/utils/concurrency-utils';
import { analyzeContent, analyzeUrl, type AnalyzerDeps, type AnalyzerOptions } from './dimension-analyzer';
import { autoScroll } from './auto-scroller';
import { scanCss, scanComputed, scanInlineStyle } from './css-scanner';
import { scanDom, scanElement, type DomScanOptions } from './dom-scanner';
import { scanJsonLd, scanMetaTags } from './metadata-scanner';
import { ControlledMutationObserver } from './mutation-observer';
import { observePerformance, scanPerformance } from './resource-scanner';
import { ScanContext } from './scan-context';

export interface RunnerDeps extends AnalyzerDeps {
  win: Window;
  doc: Document;
  send: (event: ContentEvent) => void;
}

const FLUSH_MS = 120;
const FLUSH_SIZE = 250;

/**
 * Runs one scan inside one frame: discovery → (deep: observation, scroll, rescan) → analysis
 * → (optional) content comparison. Streams results to the service worker in batches.
 */
export class ScanRunner {
  readonly controller = new AbortController();
  private readonly ctx: ScanContext;
  private buffer: RawDiscovery[] = [];
  private seenKeys = new Set<string>();
  private knownUrls = new Set<string>();
  private confirmedUrls = new Set<string>();
  private analysisQueued = new Set<string>();
  private analysisBuffer: AnalysisUpdate[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private pool: TaskPool<string>;
  private observer: ControlledMutationObserver | null = null;
  private stopPerf: (() => void) | null = null;
  private phase: ScanPhase = 'discover';
  private finished = false;
  private readonly analyzerOptions: AnalyzerOptions;
  private readonly progress: ReturnType<typeof throttle<[]>>;

  constructor(private readonly config: ContentScanConfig, private readonly deps: RunnerDeps) {
    const s = config.settings;
    this.ctx = new ScanContext(deps.doc, (d) => this.collect(d), s.maxInlinePayloadBytes);
    this.analyzerOptions = {
      timeoutMs: s.analysisTimeoutMs,
      maxBlobBytes: s.maxInlinePayloadBytes,
      contentComparison: s.contentComparison,
      maxContentBytes: 40 * 1024 * 1024,
    };
    this.pool = new TaskPool<string>((url, signal) => this.analyze(url, signal), s.maxConcurrentAnalyses, () => this.progress());
    this.progress = throttle(() => this.sendProgress(), 300);
  }

  get scanId(): string {
    return this.config.scanId;
  }

  pause(): void {
    this.pool.pause();
  }

  resume(): void {
    this.pool.resume();
  }

  stop(): void {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    this.pool.cancel();
    this.observer?.stop('stopped');
    this.stopPerf?.();
  }

  private collect(d: RawDiscovery): void {
    const key = `${d.url}|${d.source}|${d.discoveredFrom}|${d.descriptor ?? ''}`;
    if (this.seenKeys.has(key)) return;
    this.seenKeys.add(key);
    if (d.confirmedWidth && d.confirmedHeight) this.confirmedUrls.add(d.url);
    this.knownUrls.add(d.url);
    this.buffer.push(d);
    if (this.buffer.length >= FLUSH_SIZE) this.flush();
    else if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
  }

  /** Sends pending discoveries and queues the analysis of URLs whose size is not confirmed yet. */
  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.buffer.length) {
      const items = this.buffer.splice(0);
      this.deps.send({
        type: 'IMAGE_DISCOVERED',
        scanId: this.scanId,
        pageUrl: this.deps.win.top === this.deps.win ? this.deps.doc.location.href : '',
        pageTitle: this.deps.win.top === this.deps.win ? this.deps.doc.title : '',
        frameUrl: this.deps.doc.location.href,
        items,
      });
      if (!this.controller.signal.aborted) {
        const toAnalyze: string[] = [];
        for (const item of items) {
          // blob: URLs are always analysed: their content must be copied while the page keeps them alive.
          const needs = !this.confirmedUrls.has(item.url) || this.config.settings.contentComparison || item.url.startsWith('blob:');
          if (needs && !this.analysisQueued.has(item.url)) {
            this.analysisQueued.add(item.url);
            toAnalyze.push(item.url);
          }
        }
        if (toAnalyze.length) this.pool.push(...toAnalyze);
      }
    }
    this.flushAnalysis();
    const logs = this.ctx.drainLogs();
    if (logs.length) this.deps.send({ type: 'CS_LOG', scanId: this.scanId, entries: logs });
  }

  private flushAnalysis(): void {
    if (!this.analysisBuffer.length) return;
    this.deps.send({ type: 'IMAGE_ANALYZED', scanId: this.scanId, updates: this.analysisBuffer.splice(0) });
  }

  private async analyze(url: string, signal: AbortSignal): Promise<void> {
    let update: AnalysisUpdate = { url };
    if (!this.confirmedUrls.has(url) || url.startsWith('blob:')) update = await analyzeUrl(url, this.analyzerOptions, this.deps, signal);
    if (signal.aborted) return;
    if (this.config.settings.contentComparison && !url.startsWith('blob:')) {
      const content = await analyzeContent(url, this.analyzerOptions, this.deps, signal);
      if (content.error === 'errCorsContent') this.ctx.limitation('limitCorsContent');
      // Keep the dimension result; the content error is informative only.
      const { error, ...rest } = content;
      update = { ...update, ...rest, error: update.error ?? (error ? error : null) };
    }
    if (update.error?.startsWith('errHttp') || update.error === 'errLoadFailed') {
      this.ctx.log('info', 'logImageInaccessible', update.error, undefined, url);
    }
    this.analysisBuffer.push(update);
    if (this.analysisBuffer.length >= 50) this.flushAnalysis();
    else if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
  }

  private setPhase(phase: ScanPhase): void {
    this.phase = phase;
    this.sendProgress();
  }

  private sendProgress(): void {
    if (this.finished) return;
    const p = this.pool.progress;
    this.deps.send({ type: 'CS_SCAN_PROGRESS', scanId: this.scanId, phase: this.phase, analyzed: p.done, toAnalyze: p.total });
  }

  private domOptions(deep: boolean): DomScanOptions {
    const s = this.config.settings;
    return { genericDataAttributes: deep, detectInlineSvg: s.detectInlineSvg, detectCanvas: s.detectCanvas, includeIcons: s.includeIcons, parseNoscript: deep };
  }

  private async discover(deep: boolean): Promise<void> {
    const s = this.config.settings;
    const { doc, win } = this.deps;
    if (s.detectMetadata) scanMetaTags(doc, this.ctx);
    if (s.detectJsonLd) scanJsonLd(doc, this.ctx);
    await scanDom(doc, this.ctx, this.domOptions(deep), 400, yieldToMain);
    this.flush();
    if (this.controller.signal.aborted) return;
    if (s.detectCss) {
      await scanCss(doc, this.ctx, {
        computed: true,
        pseudoElements: deep && s.scanPseudoElements,
        stylesheets: s.scanStylesheets,
        includeCursor: s.includeIcons,
        maxElements: deep ? 250000 : 4000,
      }, yieldToMain);
    }
    if (s.useResourceTiming) scanPerformance(win, this.ctx, s.includeIcons);
    this.flush();
  }

  private onMutatedElements(elements: Element[]): void {
    const s = this.config.settings;
    const options = this.domOptions(true);
    for (const el of elements) {
      if (!el.isConnected) continue;
      const before = this.knownUrls.size;
      scanElement(el, this.ctx, options);
      if (s.detectCss) {
        scanInlineStyle(el, this.ctx);
        scanComputed(el, this.ctx, { computed: true, pseudoElements: s.scanPseudoElements, stylesheets: false, includeCursor: s.includeIcons, maxElements: 1 });
      }
      if (this.knownUrls.size > before) this.ctx.log('debug', 'logMutationFound', `${this.knownUrls.size - before} nouvelle(s) ressource(s)`, el.tagName.toLowerCase());
    }
    this.flush();
  }

  private async observeAndScroll(): Promise<void> {
    const s = this.config.settings;
    const signal = this.controller.signal;
    this.observer = new ControlledMutationObserver(this.deps.doc.documentElement, (els) => this.onMutatedElements(els), {
      durationMs: s.observerDurationMs + (s.autoScroll ? s.scrollMaxDurationMs : 0),
      maxRecords: s.maxMutationRecords,
    });
    this.observer.start();
    if (s.useResourceTiming) this.stopPerf = observePerformance(this.deps.win, this.ctx, s.includeIcons);
    this.setPhase('observe');
    if (s.autoScroll && !signal.aborted) {
      this.setPhase('scroll');
      const result = await autoScroll(this.deps.win, {
        stepPx: s.scrollStepPx,
        delayMs: s.scrollDelayMs,
        maxDurationMs: s.scrollMaxDurationMs,
        maxSteps: s.scrollMaxSteps,
        restorePosition: s.scrollRestorePosition,
      }, signal);
      this.ctx.log('info', 'logAutoScroll', `défilement : ${result.steps} étape(s), arrêt : ${result.reason}`);
      if (result.reason === 'max-steps' || result.reason === 'max-duration') this.ctx.limitation('limitScrollCapped');
      // Let the last lazy batch settle.
      await sleep(Math.min(1500, s.observerDurationMs), signal).catch(() => undefined);
      this.observer.stop('duration');
    } else {
      await this.observer.done;
    }
    if (this.observer.stopReason === 'limit') this.ctx.limitation('limitMutationCap');
    this.stopPerf?.();
    this.stopPerf = null;
  }

  async run(): Promise<void> {
    const deep = this.config.mode === 'deep';
    const signal = this.controller.signal;
    try {
      this.setPhase('discover');
      await this.discover(deep);
      if (deep && !signal.aborted) {
        await this.observeAndScroll();
        if (!signal.aborted) {
          // Second pass catches attributes swapped by lazy loaders while we were observing.
          this.setPhase('discover');
          await this.discover(true);
        }
      }
      this.setPhase('analyze');
      this.flush();
      await this.pool.whenIdle();
      this.flush();
    } catch (error) {
      if (!signal.aborted) this.deps.send({ type: 'CS_SCAN_ERROR', scanId: this.scanId, message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.flush();
      this.finished = true;
      this.observer?.stop('stopped');
      this.stopPerf?.();
      this.deps.send({ type: 'CS_SCAN_DONE', scanId: this.scanId, limitations: [...this.ctx.limitations, ...(signal.aborted ? ['limitStoppedByUser'] : [])] });
    }
  }

  /** On-demand content analysis of already known URLs (gallery "compare by content"). */
  async analyzeContentOf(urls: string[]): Promise<void> {
    const pool = new TaskPool<string>(async (url, signal) => {
      const update = await analyzeContent(url, this.analyzerOptions, this.deps, signal);
      if (update.error === 'errCorsContent') this.ctx.limitation('limitCorsContent');
      this.analysisBuffer.push(update);
      if (this.analysisBuffer.length >= 25) this.flushAnalysis();
    }, this.config.settings.maxConcurrentAnalyses);
    pool.push(...urls);
    await pool.whenIdle();
    this.flushAnalysis();
    this.flush();
  }
}
