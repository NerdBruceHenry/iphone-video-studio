import { audioDuration, clipDuration, duration, envelope, starts, type Asset, type Project } from './model';
import { loadMedia, Reader } from './media';

export interface AudioSegment {
  key: string;
  assetId: string;
  start: number;
  end: number;
  in: number;
  speed: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  source: 'video' | 'audio';
  track: number;
  voice: boolean;
}

export function audioSegments(p: Project, assets: Record<string, Asset>): AudioSegment[] {
  const out: AudioSegment[] = [];
  const total = duration(p);
  const st = starts(p);
  p.clips.forEach((c, i) => {
    const a = assets[c.assetId];
    if (!a || a.kind !== 'video' || !a.hasAudio || c.freeze) return;
    out.push({
      key: c.id, assetId: c.assetId, start: st[i], end: st[i] + clipDuration(c),
      in: c.in, speed: c.speed, volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut,
      source: 'video', track: -1, voice: false,
    });
  });
  for (const a of p.audios) {
    if (!assets[a.assetId]?.hasAudio) continue;
    out.push({
      key: a.id, assetId: a.assetId, start: a.start,
      end: Math.min(total, a.start + audioDuration(a)),
      in: a.in, speed: a.speed, volume: a.volume, fadeIn: a.fadeIn, fadeOut: a.fadeOut,
      source: 'audio', track: a.track, voice: a.voice,
    });
  }
  for (const o of p.overlays) {
    if (o.kind !== 'video' || !o.assetId || !assets[o.assetId]?.hasAudio || o.volume <= 0) continue;
    const a = assets[o.assetId];
    out.push({
      key: o.id, assetId: o.assetId, start: o.start,
      end: Math.min(total, o.end, o.start + Math.max(0, a.duration - o.in)),
      in: o.in, speed: 1, volume: o.volume, fadeIn: 0, fadeOut: 0,
      source: 'video', track: -1, voice: false,
    });
  }
  return out.filter(s => s.end > s.start);
}

export function gainAt(p: Project, s: AudioSegment, t: number): number {
  const audio = s.source === 'audio' ? p.audios.find(a => a.id === s.key) : undefined;
  const len = audio ? audioDuration(audio) : s.end - s.start;
  let g = s.volume * envelope(t - s.start, len, s.fadeIn, s.fadeOut);
  if (p.ducking && s.source === 'audio' && !s.voice) {
    let duck = 0;
    for (const sub of p.subtitles) {
      if (t >= sub.start - 0.2 && t <= sub.end + 0.2) {
        const edge = Math.min(t - (sub.start - 0.2), sub.end + 0.2 - t);
        duck = Math.max(duck, Math.min(1, edge / 0.2));
      }
    }
    for (const v of p.audios) {
      if (!v.voice) continue;
      const end = v.start + audioDuration(v);
      if (t >= v.start && t <= end) duck = 1;
    }
    g *= 1 - 0.65 * duck;
  }
  return g;
}

export type AudioSourceFilter = 'all' | 'video' | `track:${number}`;

export class AudioMixer {
  private readers = new Map<string, Promise<Reader>>();
  private segments: AudioSegment[];

  constructor(private p: Project, assets: Record<string, Asset>, filter: AudioSourceFilter = 'all') {
    this.segments = audioSegments(p, assets).filter(s => {
      if (filter === 'all') return true;
      if (filter === 'video') return s.source === 'video';
      return s.source === 'audio' && s.track === Number(filter.slice(6));
    });
  }

  get hasAudio() {
    return this.segments.length > 0;
  }

  private reader(id: string) {
    let r = this.readers.get(id);
    if (!r) {
      r = loadMedia(id).then(m => new Reader(m.blob).init());
      this.readers.set(id, r);
    }
    return r;
  }

  async mix(start: number, length: number, sampleRate: number, channels = 2): Promise<AudioBuffer> {
    const n = Math.max(1, Math.round(length * sampleRate));
    const out = new AudioBuffer({ length: n, sampleRate, numberOfChannels: channels });
    const data = Array.from({ length: channels }, (_, c) => out.getChannelData(c));
    const end = start + n / sampleRate;

    for (const s of this.segments) {
      if (s.end <= start || s.start >= end || s.volume <= 0) continue;
      const a = Math.max(start, s.start);
      const b = Math.min(end, s.end);
      const r = await this.reader(s.assetId);
      const sink = r.audioBuffers();
      if (!sink) continue;
      const srcA = r.offset + s.in + (a - s.start) * s.speed;
      const srcB = r.offset + s.in + (b - s.start) * s.speed;

      // Collect a small decoded window for this segment.
      const chunks: { t: number; buffer: AudioBuffer }[] = [];
      for await (const chunk of sink.buffers(Math.max(0, srcA - 0.05), srcB + 0.05)) {
        chunks.push({ t: chunk.timestamp, buffer: chunk.buffer });
      }
      if (!chunks.length) continue;

      const i0 = Math.max(0, Math.ceil((a - start) * sampleRate - 0.0001));
      const i1 = Math.min(n, Math.ceil((b - start) * sampleRate - 0.0001));
      let ci = 0;
      let gain = 0;
      for (let i = i0; i < i1; i++) {
        const t = start + i / sampleRate;
        const src = r.offset + s.in + (t - s.start) * s.speed;
        while (ci + 1 < chunks.length && chunks[ci + 1].t <= src) ci++;
        const ch = chunks[ci];
        const pos = (src - ch.t) * ch.buffer.sampleRate;
        if (pos < 0 || pos >= ch.buffer.length) continue;
        if ((i - i0) % 64 === 0) gain = gainAt(this.p, s, t);
        const j = Math.floor(pos);
        const frac = pos - j;
        for (let c = 0; c < channels; c++) {
          const input = ch.buffer.getChannelData(Math.min(c, ch.buffer.numberOfChannels - 1));
          let v = input[j];
          if (j + 1 < input.length) v += (input[j + 1] - v) * frac;
          if (channels === 1 && ch.buffer.numberOfChannels > 1) {
            v = (v + ch.buffer.getChannelData(1)[j]) / 2;
          }
          data[c][i] += v * gain;
        }
      }
    }
    for (const d of data) {
      for (let i = 0; i < d.length; i++) {
        if (d[i] > 1) d[i] = 1;
        else if (d[i] < -1) d[i] = -1;
      }
    }
    return out;
  }

  dispose() {
    for (const r of this.readers.values()) r.then(x => x.dispose()).catch(() => {});
    this.readers.clear();
  }
}

export async function monoAudio(
  p: Project, assets: Record<string, Asset>, filter: AudioSourceFilter,
  onProgress?: (f: number) => void, cancelled?: () => boolean,
): Promise<Float32Array> {
  const mixer = new AudioMixer(p, assets, filter);
  const rate = 16000;
  const total = duration(p);
  const out = new Float32Array(Math.ceil(total * rate));
  try {
    for (let s = 0; s < out.length; s += rate * 5) {
      if (cancelled?.()) throw new DOMException('已取消', 'AbortError');
      const len = Math.min(rate * 5, out.length - s);
      const b = await mixer.mix(s / rate, len / rate, rate, 1);
      out.set(b.getChannelData(0).subarray(0, len), s);
      onProgress?.((s + len) / out.length);
    }
  } finally {
    mixer.dispose();
  }
  return out;
}

export function encodeWav(chunks: { data: Float32Array[]; sampleRate: number }): Blob {
  const channels = chunks.data.length;
  const n = chunks.data[0].length;
  const buf = new ArrayBuffer(44 + n * channels * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * channels * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, channels, true); v.setUint32(24, chunks.sampleRate, true);
  v.setUint32(28, chunks.sampleRate * channels * 2, true);
  v.setUint16(32, channels * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * channels * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < channels; c++) {
      const x = Math.max(-1, Math.min(1, chunks.data[c][i]));
      v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}
