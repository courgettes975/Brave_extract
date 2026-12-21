// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * Offscreen document: owns the tab MediaStream and builds the recording file (a service worker has no DOM
 * and cannot record). Nothing leaves the browser: the finished file is a blob URL the worker downloads.
 *
 *   video + sound -> AVI  (Motion-JPEG frames from a canvas at a constant frame rate + 16-bit PCM)
 *   sound only    -> WAV  (16-bit PCM)
 *
 * The captured audio is routed back to the speakers so the tab does not go silent while recording.
 */
import type { OffscreenCommand, OffscreenReply, OffscreenStart, RecordingFile } from '../shared/media-messages';
import { AviWriter, floatToPcm16 } from '../shared/utils/avi-writer';
import { AVI_FPS, AVI_JPEG_QUALITY, AVI_MAX_WIDTH, RECORDING_FORMATS, type RecordingMode } from '../shared/utils/media-utils';
import { WavWriter } from '../shared/utils/wav-writer';

const PCM_BLOCK = 4096;

interface Session {
  mode: RecordingMode;
  stream: MediaStream;
  audioContext: AudioContext | null;
  processor: ScriptProcessorNode | null;
  video: HTMLVideoElement | null;
  startedAt: number;
  stopRequested: boolean;
  reason: RecordingFile['reason'];
  limitTimer: ReturnType<typeof setTimeout>;
  /** Resolves when the frame loop has written its last frame. */
  videoDone: Promise<void>;
  audioWriter: WavWriter | null;
  aviWriter: AviWriter | null;
}

let session: Session | null = null;

function evenSize(width: number, height: number): { width: number; height: number } {
  const scale = width > AVI_MAX_WIDTH ? AVI_MAX_WIDTH / width : 1;
  return { width: Math.max(2, Math.floor((width * scale) / 2) * 2), height: Math.max(2, Math.floor((height * scale) / 2) * 2) };
}

function waitForVideo(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no video frame received')), 5000);
    const check = (): void => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        clearTimeout(timer);
        resolve();
      } else {
        setTimeout(check, 50);
      }
    };
    check();
  });
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('JPEG encoding failed'))), 'image/jpeg', AVI_JPEG_QUALITY);
  });
}

async function start(cmd: OffscreenStart): Promise<OffscreenReply> {
  if (session) return { ok: false, error: 'already recording' };
  const source = { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: cmd.streamId } };
  const constraints = {
    audio: source,
    video: cmd.mode === 'video' ? { mandatory: { ...source.mandatory, maxFrameRate: 30 } } : false,
  } as unknown as MediaStreamConstraints;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  let audioContext: AudioContext | null = null;
  let processor: ScriptProcessorNode | null = null;
  let audioWriter: WavWriter | null = null;
  let aviWriter: AviWriter | null = null;
  let video: HTMLVideoElement | null = null;
  let canvasSize = { width: 0, height: 0 };

  try {
    if (cmd.mode === 'video') {
      video = document.createElement('video');
      video.muted = true;
      video.srcObject = new MediaStream(stream.getVideoTracks());
      await video.play();
      await waitForVideo(video);
      canvasSize = evenSize(video.videoWidth, video.videoHeight);
    }
    const hasAudio = stream.getAudioTracks().length > 0;
    if (hasAudio) {
      audioContext = new AudioContext();
      const input = audioContext.createMediaStreamSource(stream);
      // Keep the tab audible: tab capture otherwise mutes it for the user.
      input.connect(audioContext.destination);
      const format = { sampleRate: audioContext.sampleRate, channels: 2 };
      if (cmd.mode === 'audio') audioWriter = new WavWriter(format);
      else aviWriter = new AviWriter({ video: { ...canvasSize, fps: AVI_FPS }, audio: format });
      processor = audioContext.createScriptProcessor(PCM_BLOCK, 2, 2);
      processor.onaudioprocess = (event) => {
        const pcm = floatToPcm16([event.inputBuffer.getChannelData(0), event.inputBuffer.getChannelData(Math.min(1, event.inputBuffer.numberOfChannels - 1))]);
        audioWriter?.addSamples(pcm);
        aviWriter?.addAudio(pcm);
      };
      input.connect(processor);
      processor.connect(audioContext.destination); // required for the callback to run; the output stays silent
    } else if (cmd.mode === 'audio') {
      throw new Error('the tab has no audio to record');
    } else {
      aviWriter = new AviWriter({ video: { ...canvasSize, fps: AVI_FPS } });
    }
  } catch (error) {
    stream.getTracks().forEach((t) => t.stop());
    void audioContext?.close().catch(() => undefined);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  const s: Session = {
    mode: cmd.mode, stream, audioContext, processor, video, startedAt: Date.now(), stopRequested: false, reason: 'stopped',
    limitTimer: setTimeout(() => requestStop('limit'), cmd.maxMs), videoDone: Promise.resolve(), audioWriter, aviWriter,
  };
  session = s;
  stream.getTracks().forEach((track) => track.addEventListener('ended', () => requestStop('ended')));

  if (video && aviWriter) {
    const canvas = document.createElement('canvas');
    canvas.width = canvasSize.width;
    canvas.height = canvasSize.height;
    const ctx = canvas.getContext('2d');
    const writer = aviWriter;
    s.videoDone = (async () => {
      if (!ctx) return;
      const interval = 1000 / AVI_FPS;
      const t0 = performance.now();
      let written = 0;
      while (!s.stopRequested) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const jpeg = await canvasToJpeg(canvas);
        // Constant frame rate: if encoding lagged, repeat the frame so the video keeps the real duration.
        const due = Math.min(AVI_FPS * 2, Math.max(1, Math.round((performance.now() - t0) / interval) - written));
        for (let i = 0; i < due; i++) writer.addVideoFrame(jpeg);
        written += due;
        const wait = t0 + written * interval - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
    })().catch(() => {
      requestStop('ended');
    });
  }
  return { ok: true, mimeType: RECORDING_FORMATS[cmd.mode].mimeType };
}

function requestStop(reason: RecordingFile['reason']): void {
  const s = session;
  if (!s || s.stopRequested) return;
  s.stopRequested = true;
  s.reason = reason;
  void finish(s);
}

async function finish(s: Session): Promise<void> {
  clearTimeout(s.limitTimer);
  await s.videoDone;
  s.processor?.disconnect();
  if (s.processor) s.processor.onaudioprocess = null;
  s.stream.getTracks().forEach((track) => track.stop());
  void s.audioContext?.close().catch(() => undefined);
  s.video?.pause();
  if (s.video) s.video.srcObject = null;
  session = null;
  try {
    const blob = s.mode === 'audio' ? s.audioWriter!.finish() : s.aviWriter!.finish();
    const url = URL.createObjectURL(blob);
    const event: RecordingFile = { type: 'REC_FILE', url, mimeType: RECORDING_FORMATS[s.mode].mimeType, size: blob.size, durationMs: Date.now() - s.startedAt, reason: s.reason };
    void chrome.runtime.sendMessage(event).catch(() => undefined);
  } catch {
    // Nothing was captured (no frame, no sample).
    void chrome.runtime.sendMessage({ type: 'REC_ERROR', error: 'empty recording' }).catch(() => undefined);
  }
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
    if (!session) {
      sendResponse({ ok: false, error: 'not recording' } satisfies OffscreenReply);
      return false;
    }
    requestStop('stopped');
    sendResponse({ ok: true } satisfies OffscreenReply);
    return false;
  }
  return false;
});
