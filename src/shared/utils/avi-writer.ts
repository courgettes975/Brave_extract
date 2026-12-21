// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/**
 * Minimal AVI (RIFF) muxer, no dependency. Video is Motion-JPEG (one JPEG per frame), audio is 16-bit
 * PCM. Every browser can produce JPEG frames (canvas) and PCM samples (Web Audio), so this is how the
 * extension gets a real .avi file: MediaRecorder cannot write AVI.
 *
 * Layout: RIFF 'AVI ' { LIST hdrl { avih, LIST strl (video), LIST strl (audio) }, LIST movi { chunks }, idx1 }.
 * Chunk data stays in Blob parts (the browser may keep them on disk); only the small headers are built here.
 */

export interface AviVideoFormat {
  width: number;
  height: number;
  fps: number;
}
export interface AviAudioFormat {
  sampleRate: number;
  channels: number;
}
export interface AviOptions {
  video?: AviVideoFormat;
  audio?: AviAudioFormat;
}

interface IndexEntry {
  id: string;
  offset: number;
  size: number;
}

const AVIF_HASINDEX = 0x10;
const AVIIF_KEYFRAME = 0x10;

type Bin = Uint8Array<ArrayBuffer>;

function fourcc(text: string): Bin {
  return new Uint8Array(Array.from(text, (c) => c.charCodeAt(0)));
}

/** Little-endian binary builder for the small header structures. */
class Bytes {
  private readonly parts: number[] = [];
  u8(...v: number[]): this {
    this.parts.push(...v);
    return this;
  }
  u16(v: number): this {
    return this.u8(v & 0xff, (v >>> 8) & 0xff);
  }
  u32(v: number): this {
    return this.u8(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  }
  cc(text: string): this {
    return this.u8(...fourcc(text));
  }
  bytes(data: Uint8Array): this {
    for (const b of data) this.parts.push(b);
    return this;
  }
  get length(): number {
    return this.parts.length;
  }
  done(): Bin {
    return new Uint8Array(this.parts);
  }
}

/** A RIFF chunk: id, size, payload, pad byte when the size is odd. */
function chunk(id: string, payload: Uint8Array): Bin {
  const b = new Bytes().cc(id).u32(payload.length).bytes(payload);
  if (payload.length % 2 === 1) b.u8(0);
  return b.done();
}

/** A RIFF LIST: 'LIST', size, list type, children. */
function list(type: string, children: Uint8Array[]): Bin {
  const body = new Bytes().cc(type);
  for (const c of children) body.bytes(c);
  return chunk('LIST', body.done());
}

export class AviWriter {
  private readonly parts: BlobPart[] = [];
  private readonly index: IndexEntry[] = [];
  /** Bytes written inside 'movi' after the 'movi' fourcc. */
  private moviBytes = 0;
  private frames = 0;
  private audioBytes = 0;
  private maxVideoChunk = 0;
  private finished = false;

  constructor(private readonly options: AviOptions) {
    if (!options.video && !options.audio) throw new Error('AVI needs a video or an audio stream');
    if (options.video && (options.video.width < 2 || options.video.height < 2 || options.video.fps < 1)) throw new Error('invalid video format');
    if (options.audio && (options.audio.sampleRate < 1 || options.audio.channels < 1)) throw new Error('invalid audio format');
  }

  get frameCount(): number {
    return this.frames;
  }
  get audioByteCount(): number {
    return this.audioBytes;
  }
  /** Approximate size of the media written so far (header excluded). */
  get dataSize(): number {
    return this.moviBytes;
  }

  private videoId(): string {
    return '00dc';
  }
  private audioId(): string {
    return this.options.video ? '01wb' : '00wb';
  }

  private addChunk(id: string, data: Blob | Bin, size: number): void {
    if (this.finished) throw new Error('AVI already finished');
    const head = new Bytes().cc(id).u32(size).done();
    this.index.push({ id, offset: 4 + this.moviBytes, size });
    this.parts.push(head, data);
    let written = 8 + size;
    if (size % 2 === 1) {
      this.parts.push(new Uint8Array(1));
      written += 1;
    }
    this.moviBytes += written;
  }

  /** One JPEG image = one video frame. */
  addVideoFrame(jpeg: Blob | Bin): void {
    if (!this.options.video) throw new Error('no video stream');
    const size = jpeg instanceof Blob ? jpeg.size : jpeg.byteLength;
    if (size === 0) throw new Error('empty frame');
    this.addChunk(this.videoId(), jpeg, size);
    this.frames++;
    this.maxVideoChunk = Math.max(this.maxVideoChunk, size);
  }

  /** Interleaved 16-bit PCM samples (little-endian). A multiple of `channels` samples is expected. */
  addAudio(samples: Int16Array): void {
    if (!this.options.audio) throw new Error('no audio stream');
    if (samples.length === 0) return;
    const bytes: Bin = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i]!, true);
    this.addChunk(this.audioId(), bytes, bytes.length);
    this.audioBytes += bytes.length;
  }

  private header(): Bin {
    const { video, audio } = this.options;
    const streams = (video ? 1 : 0) + (audio ? 1 : 0);
    const fps = video?.fps ?? 15;
    const blockAlign = audio ? audio.channels * 2 : 0;
    const byteRate = audio ? audio.sampleRate * blockAlign : 0;
    const duration = video ? this.frames / fps : audio && byteRate ? this.audioBytes / byteRate : 0;
    const maxBytesPerSec = Math.round((video && duration > 0 ? (this.moviBytes - this.audioBytes) / duration : 0) + byteRate);

    const avih = new Bytes()
      .u32(Math.round(1_000_000 / fps)).u32(maxBytesPerSec).u32(0).u32(AVIF_HASINDEX)
      .u32(this.frames).u32(0).u32(streams).u32(Math.max(this.maxVideoChunk, 4096))
      .u32(video?.width ?? 0).u32(video?.height ?? 0).u32(0).u32(0).u32(0).u32(0)
      .done();

    const children: Bin[] = [chunk('avih', avih)];
    if (video) {
      const strh = new Bytes()
        .cc('vids').cc('MJPG').u32(0).u16(0).u16(0).u32(0)
        .u32(1).u32(video.fps).u32(0).u32(this.frames).u32(Math.max(this.maxVideoChunk, 4096)).u32(0xffffffff).u32(0)
        .u16(0).u16(0).u16(video.width).u16(video.height)
        .done();
      const strf = new Bytes()
        .u32(40).u32(video.width).u32(video.height).u16(1).u16(24).cc('MJPG')
        .u32(video.width * video.height * 3).u32(0).u32(0).u32(0).u32(0)
        .done();
      children.push(list('strl', [chunk('strh', strh), chunk('strf', strf)]));
    }
    if (audio) {
      const strh = new Bytes()
        .cc('auds').u32(0).u32(0).u16(0).u16(0).u32(0)
        .u32(blockAlign).u32(byteRate).u32(0).u32(Math.floor(this.audioBytes / blockAlign)).u32(Math.max(byteRate / 4, 4096)).u32(0xffffffff).u32(blockAlign)
        .u16(0).u16(0).u16(0).u16(0)
        .done();
      const strf = new Bytes().u16(1).u16(audio.channels).u32(audio.sampleRate).u32(byteRate).u16(blockAlign).u16(16).done();
      children.push(list('strl', [chunk('strh', strh), chunk('strf', strf)]));
    }
    return list('hdrl', children);
  }

  /** Builds the final file. The writer cannot be used afterwards. */
  finish(): Blob {
    if (this.finished) throw new Error('AVI already finished');
    if (this.index.length === 0) throw new Error('AVI has no data');
    this.finished = true;
    const hdrl = this.header();
    const idx = new Bytes();
    for (const e of this.index) idx.cc(e.id).u32(AVIIF_KEYFRAME).u32(e.offset).u32(e.size);
    const idx1 = chunk('idx1', idx.done());
    const moviSize = 4 + this.moviBytes;
    const moviHead = new Bytes().cc('LIST').u32(moviSize).cc('movi').done();
    const riffSize = 4 + hdrl.length + moviHead.length + this.moviBytes + idx1.length;
    const riffHead = new Bytes().cc('RIFF').u32(riffSize).cc('AVI ').done();
    return new Blob([riffHead, hdrl, moviHead, ...this.parts, idx1], { type: 'video/x-msvideo' });
  }
}

/** Converts Web Audio float samples (one array per channel) to interleaved 16-bit PCM. */
export function floatToPcm16(channels: readonly Float32Array[]): Int16Array {
  const first = channels[0];
  if (!first) return new Int16Array(0);
  const out = new Int16Array(first.length * channels.length);
  for (let i = 0; i < first.length; i++) {
    for (let c = 0; c < channels.length; c++) {
      const v = Math.max(-1, Math.min(1, channels[c]![i] ?? 0));
      out[i * channels.length + c] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
    }
  }
  return out;
}
