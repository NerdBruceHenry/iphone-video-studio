import {
  AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output,
  Quality, StreamTarget, canEncodeAudio, canEncodeVideo, type CanvasSink,
} from 'mediabunny';
import { AudioMixer } from './audio';
import { clearExportFiles, opfsDir } from './db';
import { canvasOf, loadMedia, Reader, type Drawable } from './media';
import { duration, outputSize, uid, type Asset, type Project } from './model';
import { renderFrame, requiredFrames, type FrameRequest } from './render';

export interface ExportOptions {
  shortSide: number;
  fps: number;
  quality: 'low' | 'medium' | 'high';
}

export function videoBitrate(p: Project, o: ExportOptions) {
  const [w, h] = outputSize(p, o.shortSide);
  const base = (w * h) / (1080 * 1920);
  const q = o.quality === 'low' ? 3_500_000 : o.quality === 'high' ? 12_000_000 : 7_000_000;
  return Math.round(Math.max(800_000, q * Math.pow(base, 0.8) * (o.fps > 30 ? 1.4 : 1)));
}

export class ExportReader {
  private readers = new Map<string, Promise<Reader>>();
  private iterators = new Map<string, { sink: CanvasSink; iter: AsyncGenerator<any>; last: number }>();
  private cache = new Map<string, { time: number; canvas: HTMLCanvasElement }>();
  private schedule = new Map<string, number[]>();
  private cursors = new Map<string, number>();

  constructor(private assets: Record<string, Asset>, private maxSide: number) {}

  prepare(p: Project, fps: number, frames: number) {
    for (let i = 0; i < frames; i++) {
      for (const r of requiredFrames(p, i / fps, this.assets)) {
        if (this.assets[r.assetId]?.kind !== 'video') continue;
        let list = this.schedule.get(r.key);
        if (!list) {
          list = [];
          this.schedule.set(r.key, list);
        }
        if (!list.length || Math.abs(list[list.length - 1] - r.time) >= 0.00001) list.push(r.time);
      }
    }
  }

  private reader(id: string) {
    let r = this.readers.get(id);
    if (!r) {
      r = loadMedia(id).then(m => new Reader(m.blob).init());
      this.readers.set(id, r);
    }
    return r;
  }

  async frame(req: FrameRequest): Promise<Drawable | null> {
    const a = this.assets[req.assetId];
    if (!a) return null;
    if (a.kind === 'image') return (await loadMedia(a.id, 'image')).image || null;
    const cached = this.cache.get(req.key);
    if (cached && Math.abs(cached.time - req.time) < 0.00001) return cached.canvas;

    const r = await this.reader(a.id);
    const sink = r.canvasSink(this.maxSide);
    if (!sink) return null;
    const ts = r.offset + req.time;

    let wrapped: { canvas: HTMLCanvasElement | OffscreenCanvas } | null = null;
    const list = this.schedule.get(req.key);
    if (!list) {
      wrapped = await sink.getCanvas(ts);
    } else {
      let cursor = this.cursors.get(req.key) || 0;
      while (cursor < list.length && Math.abs(list[cursor] - req.time) >= 0.00001) cursor++;
      let state = this.iterators.get(req.key);
      if (state && (req.time < state.last || req.time - state.last > 1.5 || cursor >= list.length)) {
        await state.iter.return(undefined);
        this.iterators.delete(req.key);
        state = undefined;
      }
      if (cursor >= list.length) {
        wrapped = await sink.getCanvas(ts);
      } else {
        if (!state) {
          const remaining = list.slice(cursor).map(t => r.offset + t);
          state = { sink, iter: sink.canvasesAtTimestamps(remaining), last: req.time };
          this.iterators.set(req.key, state);
        }
        const result = await state.iter.next();
        state.last = req.time;
        wrapped = result.done ? null : result.value;
        this.cursors.set(req.key, cursor + 1);
      }
    }

    let canvas = cached?.canvas;
    if (!wrapped) return canvas || null;
    if (!canvas) {
      canvas = canvasOf(wrapped.canvas.width, wrapped.canvas.height);
    }
    if (canvas.width !== wrapped.canvas.width || canvas.height !== wrapped.canvas.height) {
      canvas.width = wrapped.canvas.width;
      canvas.height = wrapped.canvas.height;
    }
    canvas.getContext('2d')!.drawImage(wrapped.canvas, 0, 0);
    this.cache.set(req.key, { time: req.time, canvas });
    return canvas;
  }

  async releaseUnused(active: Set<string>) {
    for (const [key, state] of this.iterators) {
      if (!active.has(key)) {
        this.iterators.delete(key);
        try { await state.iter.return(undefined); } catch { /* already closed */ }
        const c = this.cache.get(key);
        if (c) c.canvas.width = c.canvas.height = 1;
        this.cache.delete(key);
      }
    }
  }

  async dispose() {
    await this.releaseUnused(new Set());
    for (const r of this.readers.values()) {
      try { (await r).dispose(); } catch { /* ignore */ }
    }
    this.readers.clear();
  }
}

async function createTarget(mime: string) {
  const dir = await opfsDir();
  if (dir) {
    const name = `${uid()}.mp4`;
    try {
      const handle = await dir.getFileHandle(name, { create: true });
      if (typeof (handle as any).createWritable === 'function') {
        const writable: FileSystemWritableFileStream = await (handle as any).createWritable();
        const stream = new WritableStream<{ type: 'write'; data: Uint8Array<ArrayBuffer>; position: number }>({
          async write(chunk) {
            await writable.write({ type: 'write', position: chunk.position, data: chunk.data });
          },
          async close() {
            await writable.close();
          },
          async abort() {
            try { await writable.abort(); } catch { /* ignore */ }
          },
        });
        return {
          target: new StreamTarget(stream, { chunked: true, chunkSize: 4 * 1024 * 1024 }),
          async finish() {
            const f = await handle.getFile();
            return new File([f], name, { type: mime });
          },
          async abort() {
            try { await writable.abort(); } catch { /* ignore */ }
            try { await dir.removeEntry(name); } catch { /* ignore */ }
          },
        };
      }
      await dir.removeEntry(name);
    } catch {
      try { await dir.removeEntry(name); } catch { /* ignore */ }
    }
  }
  const target = new BufferTarget();
  return {
    target,
    async finish() {
      if (!target.buffer) throw new Error('导出文件生成失败');
      return new Blob([target.buffer], { type: mime });
    },
    async abort() {},
  };
}

export async function exportVideo(
  p: Project, assets: Record<string, Asset>, opts: ExportOptions,
  onProgress: (f: number, message: string) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const total = duration(p);
  if (total <= 0) throw new Error('请先添加视频或照片');
  const [w, h] = outputSize(p, opts.shortSide);
  const bitrate = videoBitrate(p, opts);
  const quality = new Quality(bitrate);

  if (typeof VideoEncoder === 'undefined') throw new Error('当前浏览器不支持视频编码，请使用 Safari 打开');
  const supported = await canEncodeVideo('avc', { width: w, height: h, quality, frameRate: opts.fps });
  if (!supported) throw new Error('当前设备不支持此分辨率的导出，请降低分辨率后重试');

  await clearExportFiles();
  const canvas = canvasOf(w, h);
  const mixer = new AudioMixer(p, assets);
  const reader = new ExportReader(assets, Math.min(1920, Math.max(w, h)));
  reader.prepare(p, opts.fps, Math.max(1, Math.ceil(total * opts.fps - 0.0001)));
  const storage = await createTarget('video/mp4');
  let output: Output | null = null;
  let wakeLock: any = null;

  try {
    try { wakeLock = await (navigator as any).wakeLock?.request('screen'); } catch { /* optional */ }
    output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: storage.target,
    });
    const video = new CanvasSource(canvas, {
      codec: 'avc',
      quality,
      keyFrameInterval: 2,
      latencyMode: 'realtime',
      hardwareAcceleration: 'prefer-hardware',
    });
    output.addVideoTrack(video, { frameRate: opts.fps });

    let audio: AudioBufferSource | null = null;
    if (mixer.hasAudio) {
      const aac = await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, quality: new Quality(192000) });
      if (!aac) throw new Error('当前浏览器不支持 AAC 音频编码，请更新 iOS 后重试');
      audio = new AudioBufferSource({ codec: 'aac', quality: new Quality(192000) });
      output.addAudioTrack(audio);
    }
    await output.start();

    const frames = Math.max(1, Math.ceil(total * opts.fps - 0.0001));
    let audioTime = 0;
    for (let i = 0; i < frames; i++) {
      if (signal.aborted) throw new DOMException('已取消', 'AbortError');
      const t = i / opts.fps;
      const reqs = requiredFrames(p, t, assets);
      await reader.releaseUnused(new Set(reqs.map(r => r.key)));
      const map = new Map<string, Drawable | null>();
      for (const r of reqs) map.set(r.key, await reader.frame(r));
      renderFrame(canvas, p, t, assets, r => map.get(r.key));
      await video.add(t, Math.min(1 / opts.fps, total - t));

      if (audio && (audioTime <= t || i === frames - 1)) {
        const target = i === frames - 1 ? total : Math.min(total, Math.floor(t) + 1);
        while (audioTime < target - 0.00001) {
          const len = Math.min(1, target - audioTime);
          const buf = await mixer.mix(audioTime, len, 48000, 2);
          await audio.add(buf);
          audioTime += len;
        }
      }
      if (i % 3 === 0 || i === frames - 1) {
        onProgress((i + 1) / frames * 0.97, '正在渲染视频');
        await new Promise(r => setTimeout(r, 0));
      }
    }
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    onProgress(0.98, '正在生成文件');
    await output.finalize();
    const blob = await storage.finish();
    onProgress(1, '导出完成');
    return blob;
  } catch (e) {
    try {
      if (output && output.state !== 'finalized' && output.state !== 'canceled') await output.cancel();
    } catch { /* ignore */ }
    await storage.finish().catch(() => null).then(() => undefined);
    await storage.abort();
    throw e;
  } finally {
    await reader.dispose();
    mixer.dispose();
    canvas.width = canvas.height = 1;
    try { await wakeLock?.release(); } catch { /* ignore */ }
  }
}

export async function renderStill(p: Project, assets: Record<string, Asset>, t: number, shortSide = 1080) {
  const [w, h] = outputSize(p, shortSide);
  const c = canvasOf(w, h);
  const reader = new ExportReader(assets, Math.max(w, h));
  try {
    const map = new Map<string, Drawable | null>();
    for (const r of requiredFrames(p, t, assets)) map.set(r.key, await reader.frame(r));
    renderFrame(c, p, t, assets, r => map.get(r.key));
    return c;
  } finally {
    await reader.dispose();
  }
}

export async function exportAudio(p: Project, assets: Record<string, Asset>, onProgress: (f: number) => void, signal: AbortSignal) {
  const { encodeWav } = await import('./audio');
  const total = duration(p);
  const rate = 44100;
  const n = Math.ceil(total * rate);
  // Limit memory use for uncompressed audio on mobile devices.
  if (total > 15 * 60) throw new Error('音频导出目前支持 15 分钟以内的作品');
  const left = new Float32Array(n), right = new Float32Array(n);
  const mixer = new AudioMixer(p, assets);
  try {
    for (let s = 0; s < n; s += rate) {
      if (signal.aborted) throw new DOMException('已取消', 'AbortError');
      const len = Math.min(rate, n - s);
      const b = await mixer.mix(s / rate, len / rate, rate, 2);
      left.set(b.getChannelData(0).subarray(0, len), s);
      right.set(b.getChannelData(1).subarray(0, len), s);
      onProgress((s + len) / n);
    }
  } finally {
    mixer.dispose();
  }
  return encodeWav({ data: [left, right], sampleRate: rate });
}
