// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

/** WAV (RIFF 'WAVE', 16-bit PCM) writer. Samples stay in Blob parts; only the 44-byte header is built here. */
export interface WavFormat {
  sampleRate: number;
  channels: number;
}

export class WavWriter {
  private readonly parts: BlobPart[] = [];
  private bytes = 0;
  private finished = false;

  constructor(private readonly format: WavFormat) {
    if (format.sampleRate < 1 || format.channels < 1) throw new Error('invalid audio format');
  }

  get dataSize(): number {
    return this.bytes;
  }

  /** Interleaved 16-bit samples. */
  addSamples(samples: Int16Array): void {
    if (this.finished) throw new Error('WAV already finished');
    if (samples.length === 0) return;
    const data = new Uint8Array(samples.length * 2);
    const view = new DataView(data.buffer);
    for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i]!, true);
    this.parts.push(data);
    this.bytes += data.length;
  }

  finish(): Blob {
    if (this.finished) throw new Error('WAV already finished');
    if (this.bytes === 0) throw new Error('WAV has no data');
    this.finished = true;
    const { sampleRate, channels } = this.format;
    const blockAlign = channels * 2;
    const header = new Uint8Array(44);
    const v = new DataView(header.buffer);
    const text = (offset: number, s: string): void => {
      for (let i = 0; i < s.length; i++) header[offset + i] = s.charCodeAt(i);
    };
    text(0, 'RIFF');
    v.setUint32(4, 36 + this.bytes, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, channels, true);
    v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * blockAlign, true);
    v.setUint16(32, blockAlign, true);
    v.setUint16(34, 16, true);
    text(36, 'data');
    v.setUint32(40, this.bytes, true);
    return new Blob([header, ...this.parts], { type: 'audio/wav' });
  }
}
