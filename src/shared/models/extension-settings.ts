// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import type { ImageFormat, Orientation } from './image-resource';

export type RatioPreset = 'all' | '16:9' | '4:3' | '3:2' | '1:1' | '9:16' | 'custom';
export type ThemePreference = 'system' | 'light' | 'dark';
export type DuplicateStrategy = 'show-all' | 'hide-exact' | 'group-variants';
export type ViewMode = 'grid' | 'list';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export const FILTERABLE_FORMATS: readonly ImageFormat[] = [
  'jpeg', 'png', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico', 'other',
] as const;

/** Filters applied in the UI. Shared between popup and gallery through the scan state. */
export interface FilterState {
  minWidth: number;
  minHeight: number;
  formats: ImageFormat[];
  orientation: Orientation | 'all';
  ratio: RatioPreset;
  customRatio: number | null;
  search: string;
  hideDuplicates: boolean;
  hideSmallIcons: boolean;
  hideFavicons: boolean;
  hideTracking: boolean;
  onlyVisible: boolean;
  onlyAccessible: boolean;
  onlyKnownDimensions: boolean;
  bestQualityOnly: boolean;
  hideDataUrls: boolean;
  hideSvg: boolean;
  hideAnimatedGif: boolean;
  hideTransparent: boolean;
  sources: string[];
}

export interface ExtensionSettings {
  // Filters used to initialise every new scan.
  defaultFilters: FilterState;
  // Detection
  detectCss: boolean;
  scanPseudoElements: boolean;
  scanStylesheets: boolean;
  detectMetadata: boolean;
  detectJsonLd: boolean;
  useResourceTiming: boolean;
  detectInlineSvg: boolean;
  detectCanvas: boolean;
  /** Opt-in: observe image requests with chrome.webRequest (optional permission). */
  useWebRequest: boolean;
  /** Opt-in: chrome.debugger / CDP Network (optional permission, shows Chrome banner). */
  useDebugger: boolean;
  includeIcons: boolean;
  scanIframes: boolean;
  /** Start a quick scan as soon as the popup opens. */
  autoScanOnOpen: boolean;
  // Deep scan
  autoScroll: boolean;
  scrollDelayMs: number;
  scrollStepPx: number;
  scrollMaxDurationMs: number;
  scrollMaxSteps: number;
  scrollRestorePosition: boolean;
  observerDurationMs: number;
  maxMutationRecords: number;
  // Analysis
  maxConcurrentAnalyses: number;
  analysisTimeoutMs: number;
  contentComparison: boolean;
  maxInlinePayloadBytes: number;
  ratioTolerance: number;
  squareTolerance: number;
  smallIconMaxSize: number;
  duplicateStrategy: DuplicateStrategy;
  // Downloads
  maxConcurrentDownloads: number;
  fileNameTemplate: string;
  folderTemplate: string;
  maxDownloadRetries: number;
  // UI
  theme: ThemePreference;
  viewMode: ViewMode;
  expertMode: boolean;
  logLevel: LogLevel;
}

export const DEFAULT_FILTERS: FilterState = {
  minWidth: 0,
  minHeight: 0,
  formats: [...FILTERABLE_FORMATS],
  orientation: 'all',
  ratio: 'all',
  customRatio: null,
  search: '',
  hideDuplicates: true,
  hideSmallIcons: false,
  hideFavicons: true,
  hideTracking: true,
  onlyVisible: false,
  onlyAccessible: false,
  onlyKnownDimensions: false,
  bestQualityOnly: false,
  hideDataUrls: false,
  hideSvg: false,
  hideAnimatedGif: false,
  hideTransparent: false,
  sources: [],
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  defaultFilters: DEFAULT_FILTERS,
  detectCss: true,
  scanPseudoElements: true,
  scanStylesheets: true,
  detectMetadata: true,
  detectJsonLd: true,
  useResourceTiming: true,
  detectInlineSvg: true,
  detectCanvas: false,
  useWebRequest: false,
  useDebugger: false,
  includeIcons: false,
  scanIframes: true,
  autoScanOnOpen: true,
  autoScroll: false,
  scrollDelayMs: 600,
  scrollStepPx: 800,
  scrollMaxDurationMs: 30000,
  scrollMaxSteps: 60,
  scrollRestorePosition: true,
  observerDurationMs: 8000,
  maxMutationRecords: 20000,
  maxConcurrentAnalyses: 6,
  analysisTimeoutMs: 15000,
  contentComparison: false,
  maxInlinePayloadBytes: 1_000_000,
  ratioTolerance: 0.03,
  squareTolerance: 0.01,
  smallIconMaxSize: 64,
  duplicateStrategy: 'group-variants',
  maxConcurrentDownloads: 4,
  fileNameTemplate: '{index}_{originalName}_{width}x{height}.{extension}',
  folderTemplate: 'Images/{domain}/{date}',
  maxDownloadRetries: 2,
  theme: 'system',
  viewMode: 'grid',
  expertMode: false,
  logLevel: 'info',
};

/** Resolution presets shown as quick buttons. */
export const RESOLUTION_PRESETS = [
  { id: 'all', labelKey: 'presetAll', width: 0, height: 0 },
  { id: 'hd', labelKey: 'presetHd', width: 1280, height: 720 },
  { id: 'fhd', labelKey: 'presetFhd', width: 1920, height: 1080 },
  { id: 'h720', labelKey: 'presetH720', width: 0, height: 720 },
  { id: 'h1080', labelKey: 'presetH1080', width: 0, height: 1080 },
  { id: 'uhd8k', labelKey: 'presetUhd8k', width: 7680, height: 4320 },
] as const;

export const WIDTH_PRESETS = [0, 320, 640, 800, 1024, 1280, 1920, 2560, 3840] as const;
export const HEIGHT_PRESETS = [0, 240, 480, 600, 720, 1080, 1440, 2160] as const;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampFloat(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function str(value: unknown, fallback: string, maxLength = 300): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.slice(0, maxLength) : fallback;
}

const ALL_FORMATS: readonly ImageFormat[] = [
  'jpeg', 'png', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico', 'tiff', 'apng', 'jxl', 'heic', 'other', 'unknown',
];

/** Validates any (possibly corrupted or older) object into a complete FilterState. */
export function sanitizeFilters(input: unknown, base: FilterState = DEFAULT_FILTERS): FilterState {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const formats = Array.isArray(raw.formats)
    ? raw.formats.filter((f): f is ImageFormat => typeof f === 'string' && (ALL_FORMATS as readonly string[]).includes(f))
    : base.formats;
  const sources = Array.isArray(raw.sources) ? raw.sources.filter((s): s is string => typeof s === 'string').slice(0, 30) : base.sources;
  return {
    minWidth: clampInt(raw.minWidth, 0, 100000, base.minWidth),
    minHeight: clampInt(raw.minHeight, 0, 100000, base.minHeight),
    formats,
    orientation: oneOf(raw.orientation, ['all', 'landscape', 'portrait', 'square', 'unknown'] as const, base.orientation),
    ratio: oneOf(raw.ratio, ['all', '16:9', '4:3', '3:2', '1:1', '9:16', 'custom'] as const, base.ratio),
    customRatio: raw.customRatio === null ? null : (typeof raw.customRatio === 'number' && raw.customRatio > 0 && raw.customRatio < 100 ? raw.customRatio : base.customRatio),
    search: typeof raw.search === 'string' ? raw.search.slice(0, 200) : base.search,
    hideDuplicates: bool(raw.hideDuplicates, base.hideDuplicates),
    hideSmallIcons: bool(raw.hideSmallIcons, base.hideSmallIcons),
    hideFavicons: bool(raw.hideFavicons, base.hideFavicons),
    hideTracking: bool(raw.hideTracking, base.hideTracking),
    onlyVisible: bool(raw.onlyVisible, base.onlyVisible),
    onlyAccessible: bool(raw.onlyAccessible, base.onlyAccessible),
    onlyKnownDimensions: bool(raw.onlyKnownDimensions, base.onlyKnownDimensions),
    bestQualityOnly: bool(raw.bestQualityOnly, base.bestQualityOnly),
    hideDataUrls: bool(raw.hideDataUrls, base.hideDataUrls),
    hideSvg: bool(raw.hideSvg, base.hideSvg),
    hideAnimatedGif: bool(raw.hideAnimatedGif, base.hideAnimatedGif),
    hideTransparent: bool(raw.hideTransparent, base.hideTransparent),
    sources,
  };
}

/** Validates stored settings and fills missing values with defaults. */
export function sanitizeSettings(input: unknown): ExtensionSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  return {
    defaultFilters: sanitizeFilters(raw.defaultFilters, d.defaultFilters),
    detectCss: bool(raw.detectCss, d.detectCss),
    scanPseudoElements: bool(raw.scanPseudoElements, d.scanPseudoElements),
    scanStylesheets: bool(raw.scanStylesheets, d.scanStylesheets),
    detectMetadata: bool(raw.detectMetadata, d.detectMetadata),
    detectJsonLd: bool(raw.detectJsonLd, d.detectJsonLd),
    useResourceTiming: bool(raw.useResourceTiming, d.useResourceTiming),
    detectInlineSvg: bool(raw.detectInlineSvg, d.detectInlineSvg),
    detectCanvas: bool(raw.detectCanvas, d.detectCanvas),
    useWebRequest: bool(raw.useWebRequest, d.useWebRequest),
    useDebugger: bool(raw.useDebugger, d.useDebugger),
    includeIcons: bool(raw.includeIcons, d.includeIcons),
    scanIframes: bool(raw.scanIframes, d.scanIframes),
    autoScanOnOpen: bool(raw.autoScanOnOpen, d.autoScanOnOpen),
    autoScroll: bool(raw.autoScroll, d.autoScroll),
    scrollDelayMs: clampInt(raw.scrollDelayMs, 100, 10000, d.scrollDelayMs),
    scrollStepPx: clampInt(raw.scrollStepPx, 100, 10000, d.scrollStepPx),
    scrollMaxDurationMs: clampInt(raw.scrollMaxDurationMs, 1000, 300000, d.scrollMaxDurationMs),
    scrollMaxSteps: clampInt(raw.scrollMaxSteps, 1, 1000, d.scrollMaxSteps),
    scrollRestorePosition: bool(raw.scrollRestorePosition, d.scrollRestorePosition),
    observerDurationMs: clampInt(raw.observerDurationMs, 0, 120000, d.observerDurationMs),
    maxMutationRecords: clampInt(raw.maxMutationRecords, 100, 500000, d.maxMutationRecords),
    maxConcurrentAnalyses: clampInt(raw.maxConcurrentAnalyses, 1, 32, d.maxConcurrentAnalyses),
    analysisTimeoutMs: clampInt(raw.analysisTimeoutMs, 1000, 120000, d.analysisTimeoutMs),
    contentComparison: bool(raw.contentComparison, d.contentComparison),
    maxInlinePayloadBytes: clampInt(raw.maxInlinePayloadBytes, 10_000, 5_000_000, d.maxInlinePayloadBytes),
    ratioTolerance: clampFloat(raw.ratioTolerance, 0, 0.5, d.ratioTolerance),
    squareTolerance: clampFloat(raw.squareTolerance, 0, 0.5, d.squareTolerance),
    smallIconMaxSize: clampInt(raw.smallIconMaxSize, 1, 1024, d.smallIconMaxSize),
    duplicateStrategy: oneOf(raw.duplicateStrategy, ['show-all', 'hide-exact', 'group-variants'] as const, d.duplicateStrategy),
    maxConcurrentDownloads: clampInt(raw.maxConcurrentDownloads, 1, 10, d.maxConcurrentDownloads),
    fileNameTemplate: str(raw.fileNameTemplate, d.fileNameTemplate),
    folderTemplate: typeof raw.folderTemplate === 'string' ? raw.folderTemplate.slice(0, 300) : d.folderTemplate,
    maxDownloadRetries: clampInt(raw.maxDownloadRetries, 0, 10, d.maxDownloadRetries),
    theme: oneOf(raw.theme, ['system', 'light', 'dark'] as const, d.theme),
    viewMode: oneOf(raw.viewMode, ['grid', 'list'] as const, d.viewMode),
    expertMode: bool(raw.expertMode, d.expertMode),
    logLevel: oneOf(raw.logLevel, ['debug', 'info', 'warn', 'error'] as const, d.logLevel),
  };
}
