// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

import { describe, expect, it } from 'vitest';
import { AviWriter, floatToPcm16 } from '../../src/shared/utils/avi-writer';
import { WavWriter } from '../../src/shared/utils/wav-writer';

const text = (b: Uint8Array, o: number, n = 4): string => String.fromCharCode(...b.subarray(o, o + n));
const u32 = (b: Uint8Array, o: number): number => new DataView(b.buffer, b.byteOffset).getUint32(o, true);
const u16 = (b: Uint8Array, o: number): number => new DataView(b.buffer, b.byteOffset).getUint16(o, true);

interface Chunk {
  id: string;
  size: number;
  offset: number; // of the chunk header
  list?: string;
}

/** Reads RIFF children (not recursive into data chunks) of the region [start, end). */
function children(b: Uint8Array, start: number, end: number): Chunk[] {
  const out: Chunk[] = [];
  let p = start;
  while (p + 8 <= end) {
    const id = text(b, p);
    const size = u32(b, p + 4);
    out.push({ id, size, offset: p, list: id === 'LIST' ? text(b, p + 8) : undefined });
    p += 8 + size + (size % 2);
  }
  expect(p).toBe(end); // chunks tile the region exactly: sizes and padding are right
  return out;
}

const jpeg = (n: number): Uint8Array<ArrayBuffer> => new Uint8Array(n).fill(0xd8);

describe('AviWriter', () => {
  async function build(opts: { frames: number[]; audioBlocks?: number }) {
    const w = new AviWriter({ video: { width: 640, height: 360, fps: 15 }, audio: { sampleRate: 48000, channels: 2 } });
    for (let i = 0; i < opts.frames.length; i++) {
      w.addVideoFrame(jpeg(opts.frames[i]!));
      if (opts.audioBlocks) w.addAudio(new Int16Array(opts.audioBlocks * 2).fill(i + 1));
    }
    const blob = w.finish();
    return { w, blob, bytes: new Uint8Array(await blob.arrayBuffer()) };
  }

  it('writes a well-formed RIFF/AVI file: sizes, headers, interleaved chunks and index', async () => {
    const { blob, bytes } = await build({ frames: [1001, 1000, 1500], audioBlocks: 3200 });
    expect(blob.type).toBe('video/x-msvideo');
    expect(text(bytes, 0)).toBe('RIFF');
    expect(u32(bytes, 4)).toBe(bytes.length - 8);
    expect(text(bytes, 8)).toBe('AVI ');

    const top = children(bytes, 12, bytes.length);
    expect(top.map((c) => c.list ?? c.id)).toEqual(['hdrl', 'movi', 'idx1']);
    const [hdrl, movi, idx1] = top as [Chunk, Chunk, Chunk];

    // hdrl: avih + two stream lists
    const hdrlKids = children(bytes, hdrl.offset + 12, hdrl.offset + 8 + hdrl.size);
    expect(hdrlKids.map((c) => c.list ?? c.id)).toEqual(['avih', 'strl', 'strl']);
    const avih = hdrlKids[0]!.offset + 8;
    expect(u32(bytes, avih)).toBe(Math.round(1_000_000 / 15)); // microseconds per frame
    expect(u32(bytes, avih + 12) & 0x10).toBe(0x10); // has index
    expect(u32(bytes, avih + 16)).toBe(3); // total frames
    expect(u32(bytes, avih + 20)).toBe(0);
    expect(u32(bytes, avih + 24)).toBe(2); // streams
    expect(u32(bytes, avih + 32)).toBe(640);
    expect(u32(bytes, avih + 36)).toBe(360);

    const video = children(bytes, hdrlKids[1]!.offset + 12, hdrlKids[1]!.offset + 8 + hdrlKids[1]!.size);
    expect(video.map((c) => c.id)).toEqual(['strh', 'strf']);
    const vh = video[0]!.offset + 8;
    expect(text(bytes, vh)).toBe('vids');
    expect(text(bytes, vh + 4)).toBe('MJPG');
    expect(u32(bytes, vh + 20)).toBe(1); // scale
    expect(u32(bytes, vh + 24)).toBe(15); // rate = fps
    expect(u32(bytes, vh + 32)).toBe(3); // length in frames
    const vf = video[1]!.offset + 8;
    expect(u32(bytes, vf)).toBe(40);
    expect(u32(bytes, vf + 4)).toBe(640);
    expect(u32(bytes, vf + 8)).toBe(360);
    expect(text(bytes, vf + 16)).toBe('MJPG');

    const audio = children(bytes, hdrlKids[2]!.offset + 12, hdrlKids[2]!.offset + 8 + hdrlKids[2]!.size);
    const ah = audio[0]!.offset + 8;
    expect(text(bytes, ah)).toBe('auds');
    expect(u32(bytes, ah + 20)).toBe(4); // scale = block align
    expect(u32(bytes, ah + 24)).toBe(48000 * 4); // rate = byte rate
    expect(u32(bytes, ah + 32)).toBe(3 * 3200); // length in samples
    const af = audio[1]!.offset + 8;
    expect(u16(bytes, af)).toBe(1); // PCM
    expect(u16(bytes, af + 2)).toBe(2);
    expect(u32(bytes, af + 4)).toBe(48000);
    expect(u16(bytes, af + 14)).toBe(16);

    // movi: alternating video/audio chunks, odd-sized JPEG padded to even
    const kids = children(bytes, movi.offset + 12, movi.offset + 8 + movi.size);
    expect(kids.map((c) => c.id)).toEqual(['00dc', '01wb', '00dc', '01wb', '00dc', '01wb']);
    expect(kids.filter((c) => c.id === '00dc').map((c) => c.size)).toEqual([1001, 1000, 1500]);
    expect(kids.filter((c) => c.id === '01wb').every((c) => c.size === 3200 * 4)).toBe(true);

    // idx1: one 16-byte entry per chunk, offsets relative to the 'movi' fourcc
    expect(idx1.size).toBe(kids.length * 16);
    const moviFourcc = movi.offset + 8;
    kids.forEach((k, i) => {
      const e = idx1.offset + 8 + i * 16;
      expect(text(bytes, e)).toBe(k.id);
      expect(u32(bytes, e + 8)).toBe(k.offset - moviFourcc);
      expect(u32(bytes, e + 12)).toBe(k.size);
    });
  });

  it('keeps the JPEG bytes untouched', async () => {
    const w = new AviWriter({ video: { width: 2, height: 2, fps: 10 } });
    w.addVideoFrame(new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]));
    const bytes = new Uint8Array(await w.finish().arrayBuffer());
    const at = bytes.findIndex((_, i) => text(bytes, i) === '00dc');
    expect([...bytes.subarray(at + 8, at + 15)]).toEqual([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
    expect(bytes[at + 15]).toBe(0); // pad byte for the odd size
  });

  it('supports a video without audio', async () => {
    const w = new AviWriter({ video: { width: 320, height: 240, fps: 15 } });
    w.addVideoFrame(jpeg(100));
    const bytes = new Uint8Array(await w.finish().arrayBuffer());
    const top = children(bytes, 12, bytes.length);
    const hdrl = top[0]!;
    expect(children(bytes, hdrl.offset + 12, hdrl.offset + 8 + hdrl.size).map((c) => c.list ?? c.id)).toEqual(['avih', 'strl']);
  });

  it('refuses invalid use', () => {
    expect(() => new AviWriter({})).toThrow();
    expect(() => new AviWriter({ video: { width: 0, height: 10, fps: 15 } })).toThrow();
    const w = new AviWriter({ video: { width: 10, height: 10, fps: 15 } });
    expect(() => w.addAudio(new Int16Array(4))).toThrow();
    expect(() => w.addVideoFrame(new Uint8Array(0))).toThrow();
    expect(() => w.finish()).toThrow(); // no data
    w.addVideoFrame(jpeg(10));
    w.finish();
    expect(() => w.addVideoFrame(jpeg(10))).toThrow();
  });
});

describe('WavWriter', () => {
  it('writes a canonical 44-byte header followed by the PCM data', async () => {
    const w = new WavWriter({ sampleRate: 44100, channels: 2 });
    w.addSamples(new Int16Array([1, -1, 300, -300]));
    w.addSamples(new Int16Array([32767, -32768]));
    const blob = w.finish();
    expect(blob.type).toBe('audio/wav');
    const b = new Uint8Array(await blob.arrayBuffer());
    expect(b.length).toBe(44 + 12);
    expect(text(b, 0)).toBe('RIFF');
    expect(u32(b, 4)).toBe(b.length - 8);
    expect(text(b, 8)).toBe('WAVE');
    expect(text(b, 12)).toBe('fmt ');
    expect(u32(b, 16)).toBe(16);
    expect(u16(b, 20)).toBe(1);
    expect(u16(b, 22)).toBe(2);
    expect(u32(b, 24)).toBe(44100);
    expect(u32(b, 28)).toBe(44100 * 4);
    expect(u16(b, 32)).toBe(4);
    expect(u16(b, 34)).toBe(16);
    expect(text(b, 36)).toBe('data');
    expect(u32(b, 40)).toBe(12);
    const view = new DataView(b.buffer);
    expect([0, 1, 2, 3, 4, 5].map((i) => view.getInt16(44 + i * 2, true))).toEqual([1, -1, 300, -300, 32767, -32768]);
  });
  it('refuses empty files and double finish', () => {
    const w = new WavWriter({ sampleRate: 8000, channels: 1 });
    expect(() => w.finish()).toThrow();
    w.addSamples(new Int16Array([5]));
    w.finish();
    expect(() => w.finish()).toThrow();
    expect(() => new WavWriter({ sampleRate: 0, channels: 1 })).toThrow();
  });
});

describe('floatToPcm16', () => {
  it('interleaves channels, clamps and scales', () => {
    const pcm = floatToPcm16([new Float32Array([0, 1, -1, 2]), new Float32Array([0.5, -0.5, -2, 0])]);
    expect([...pcm]).toEqual([0, 16384, 32767, -16384, -32768, -32768, 32767, 0]);
    expect(floatToPcm16([]).length).toBe(0);
  });
});
