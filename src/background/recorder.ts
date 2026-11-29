/**
 * Tab recording controller (service worker side). The MediaRecorder lives in an offscreen document;
 * this class owns the durable state (chrome.storage.session) and the lifecycle:
 *   idle -> starting -> recording -> saving -> idle (file handed to chrome.downloads).
 * All browser APIs are injected so the logic is unit-testable.
 */
import type { OffscreenCommand, OffscreenReply, RecordingFile } from '../shared/media-messages';
import {
  AUDIO_BITS_PER_SECOND, IDLE_RECORDING, MAX_RECORDING_MS, VIDEO_BITS_PER_SECOND, mapRecordingError, recordingPath,
  type RecordingMode, type RecordingState,
} from '../shared/utils/media-utils';

export interface RecorderDeps {
  getTab(tabId: number): Promise<{ url?: string; title?: string }>;
  restrictedReason(url: string | undefined): string | null;
  getStreamId(tabId: number): Promise<string>;
  hasOffscreen(): Promise<boolean>;
  createOffscreen(): Promise<void>;
  closeOffscreen(): Promise<void>;
  sendOffscreen(command: OffscreenCommand): Promise<OffscreenReply | undefined>;
  download(options: { url: string; filename: string }): Promise<number>;
  load(): Promise<RecordingState | null>;
  save(state: RecordingState): Promise<void>;
  badge(tabId: number, text: string): void;
  now(): number;
}

export class RecordingController {
  private state: RecordingState = { ...IDLE_RECORDING };
  /** True while start() runs: the offscreen document may not exist yet, so init() must not reset. */
  private starting = false;

  constructor(private readonly deps: RecorderDeps) {}

  get snapshot(): RecordingState {
    return { ...this.state };
  }

  private async set(patch: Partial<RecordingState>): Promise<void> {
    this.state = { ...this.state, ...patch };
    await this.deps.save(this.state);
  }

  /** Loads the saved state; a recording the offscreen document no longer backs is dropped. */
  async init(): Promise<RecordingState> {
    if (this.starting) return this.snapshot;
    this.state = (await this.deps.load()) ?? { ...IDLE_RECORDING };
    if (['starting', 'recording', 'saving'].includes(this.state.status) && !(await this.deps.hasOffscreen())) {
      const tabId = this.state.tabId;
      await this.set({ ...IDLE_RECORDING, errorCode: 'errRecordLost', lastFile: this.state.lastFile });
      if (tabId !== null) this.deps.badge(tabId, '');
    }
    return this.snapshot;
  }

  async start(tabId: number, mode: RecordingMode): Promise<RecordingState> {
    if (this.state.status !== 'idle') throw new Error('errRecordBusy');
    const tab = await this.deps.getTab(tabId).catch(() => {
      throw new Error('errTabClosed');
    });
    if (this.deps.restrictedReason(tab.url)) throw new Error('errRecordRestricted');
    this.starting = true;
    await this.set({ ...IDLE_RECORDING, status: 'starting', tabId, mode, pageUrl: tab.url ?? '', pageTitle: tab.title ?? '', lastFile: this.state.lastFile });
    try {
      const streamId = await this.deps.getStreamId(tabId);
      if (!(await this.deps.hasOffscreen())) await this.deps.createOffscreen();
      const reply = await this.deps.sendOffscreen({
        type: 'REC_START', target: 'offscreen', streamId, mode, maxMs: MAX_RECORDING_MS,
        videoBitsPerSecond: VIDEO_BITS_PER_SECOND, audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
      });
      if (!reply || !reply.ok) throw new Error(reply && !reply.ok ? reply.error : 'no answer from the recorder');
      await this.set({ status: 'recording', startedAt: this.deps.now(), mimeType: reply.mimeType ?? null });
      this.deps.badge(tabId, 'REC');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = mapRecordingError(message);
      await this.deps.closeOffscreen().catch(() => undefined);
      await this.set({ ...IDLE_RECORDING, errorCode: code, lastFile: this.state.lastFile });
      this.deps.badge(tabId, '');
      throw new Error(code, { cause: error });
    } finally {
      this.starting = false;
    }
    return this.snapshot;
  }

  /** Asks the recorder to finish; the file arrives later through onFile(). */
  async stop(): Promise<RecordingState> {
    if (this.state.status !== 'recording') return this.snapshot;
    await this.set({ status: 'saving' });
    const reply = await this.deps.sendOffscreen({ type: 'REC_STOP', target: 'offscreen' }).catch(() => undefined);
    if (!reply || !reply.ok) await this.fail('errRecordLost');
    return this.snapshot;
  }

  /** The offscreen document finished a recording (user stop, tab closed or time limit). */
  async onFile(file: RecordingFile): Promise<void> {
    if (this.state.status === 'idle') return;
    const { tabId } = this.state;
    if (tabId !== null) this.deps.badge(tabId, '');
    if (file.size === 0) {
      await this.fail('errRecordEmpty');
      return;
    }
    const path = recordingPath({ pageUrl: this.state.pageUrl, title: this.state.pageTitle, mode: this.state.mode, mime: file.mimeType, date: new Date(this.deps.now()) });
    try {
      const downloadId = await this.deps.download({ url: file.url, filename: path });
      await this.set({ ...IDLE_RECORDING, lastFile: path, downloadId, errorCode: file.reason === 'limit' ? 'recordLimitReached' : null });
    } catch {
      await this.fail('errRecordSaveFailed');
    }
  }

  async onError(error: string): Promise<void> {
    if (this.state.status === 'idle') return;
    await this.fail(mapRecordingError(error));
  }

  /** chrome.downloads finished with our file: the offscreen document (and its blob) can go. */
  async onDownloadEnded(downloadId: number): Promise<void> {
    if (this.state.downloadId !== downloadId) return;
    await this.set({ downloadId: null });
    if (this.state.status === 'idle') await this.deps.closeOffscreen().catch(() => undefined);
  }

  async clearError(): Promise<void> {
    if (this.state.errorCode) await this.set({ errorCode: null });
  }

  private async fail(errorCode: string): Promise<void> {
    const { tabId } = this.state;
    if (tabId !== null) this.deps.badge(tabId, '');
    await this.deps.closeOffscreen().catch(() => undefined);
    await this.set({ ...IDLE_RECORDING, errorCode, lastFile: this.state.lastFile });
  }
}
