/**
 * Offscreen document: owns the MediaStream and the MediaRecorder of a tab recording (a service worker
 * has no DOM and cannot record). The captured audio is routed back to the speakers so the tab does not
 * go silent while recording. Nothing leaves the browser: the file is a blob URL the worker downloads.
 */
import type { OffscreenCommand, OffscreenReply, OffscreenStart, RecordingFile } from '../shared/media-messages';
import { pickRecorderMime } from '../shared/utils/media-utils';

let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let audioContext: AudioContext | null = null;
let chunks: Blob[] = [];
let startedAt = 0;
let mimeType = '';
let limitTimer: ReturnType<typeof setTimeout> | null = null;
let stopReason: RecordingFile['reason'] = 'stopped';

function cleanup(): void {
  if (limitTimer) clearTimeout(limitTimer);
  limitTimer = null;
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  void audioContext?.close().catch(() => undefined);
  audioContext = null;
  recorder = null;
}

function finish(): void {
  const durationMs = Date.now() - startedAt;
  const blob = new Blob(chunks, { type: mimeType });
  chunks = [];
  const reason = stopReason;
  cleanup();
  if (blob.size === 0) {
    void chrome.runtime.sendMessage({ type: 'REC_ERROR', error: 'empty recording' }).catch(() => undefined);
    return;
  }
  const url = URL.createObjectURL(blob);
  const event: RecordingFile = { type: 'REC_FILE', url, mimeType, size: blob.size, durationMs, reason };
  void chrome.runtime.sendMessage(event).catch(() => undefined);
}

function requestStop(reason: RecordingFile['reason']): void {
  if (!recorder || recorder.state === 'inactive') return;
  stopReason = reason;
  recorder.stop();
}

async function start(cmd: OffscreenStart): Promise<OffscreenReply> {
  if (recorder) return { ok: false, error: 'already recording' };
  const mime = pickRecorderMime(cmd.mode, (m) => MediaRecorder.isTypeSupported(m));
  if (!mime) return { ok: false, error: 'no supported recording format' };
  const source = { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: cmd.streamId } };
  const constraints = {
    audio: source,
    video: cmd.mode === 'video' ? { mandatory: { ...source.mandatory, maxFrameRate: 30 } } : false,
  } as unknown as MediaStreamConstraints;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (error) {
    cleanup();
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  // Keep the tab audible: tab capture otherwise mutes the tab for the user.
  if (stream.getAudioTracks().length > 0) {
    audioContext = new AudioContext();
    audioContext.createMediaStreamSource(stream).connect(audioContext.destination);
  }
  mimeType = mime;
  chunks = [];
  stopReason = 'stopped';
  const rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: cmd.audioBitsPerSecond, ...(cmd.mode === 'video' ? { videoBitsPerSecond: cmd.videoBitsPerSecond } : {}) });
  rec.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  rec.onstop = finish;
  rec.onerror = () => {
    stopReason = 'ended';
    if (rec.state !== 'inactive') rec.stop();
  };
  // The tab was closed or navigated away from capture: save what we have.
  stream.getTracks().forEach((track) => track.addEventListener('ended', () => requestStop('ended')));
  recorder = rec;
  startedAt = Date.now();
  rec.start(1000);
  limitTimer = setTimeout(() => requestStop('limit'), cmd.maxMs);
  return { ok: true, mimeType: mime };
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const cmd = message as Partial<OffscreenCommand> | null;
  if (!cmd || cmd.target !== 'offscreen') return false;
  if (cmd.type === 'REC_START') {
    void start(cmd as OffscreenStart).then(sendResponse);
    return true;
  }
  if (cmd.type === 'REC_STOP') {
    if (!recorder) {
      sendResponse({ ok: false, error: 'not recording' } satisfies OffscreenReply);
      return false;
    }
    requestStop('stopped');
    sendResponse({ ok: true } satisfies OffscreenReply);
    return false;
  }
  return false;
});
