import {
  ALL_FORMATS, AudioBufferSink, BlobSource, CanvasSink, Input,
  type InputAudioTrack, type InputVideoTrack,
} from 'mediabunny';
import { getBlob, putAsset, updateAsset } from './db';
import { uid, type Asset } from './model';

export type Drawable = HTMLCanvasElement | OffscreenCanvas | HTMLImageElement | ImageBitmap | HTMLVideoElement;

interface Loaded {
  blob: Blob;
  url: string;
  image?: HTMLImageElement;
}

const loaded = new Map<string, Loaded>();
const loading = new Map<string, Promise<Loaded>>();

export async function loadMedia(id: string, kind?: Asset['kind']): Promise<Loaded> {
  const hit = loaded.get(id);
  if (hit) return hit;
  const pending = loading.get(id);
  if (pending) return pending;
  const p = (async () => {
    const blob = await getBlob(id);
    if (!blob) throw new Error('找不到素材，素材可能已被删除');
    const url = URL.createObjectURL(blob);
    const item: Loaded = { blob, url };
    if (kind === 'image' || (!kind && blob.type.startsWith('image/'))) {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      item.image = img;
    }
    loaded.set(id, item);
    return item;
  })();
  loading.set(id, p);
  try {
    return await p;
  } finally {
    loading.delete(id);
  }
}

export const getLoaded = (id: string) => loaded.get(id);

export function releaseMedia() {
  for (const m of loaded.values()) URL.revokeObjectURL(m.url);
  loaded.clear();
}

export class Reader {
  input: Input;
  video: InputVideoTrack | null = null;
  audio: InputAudioTrack | null = null;
  private sinks = new Map<string, CanvasSink>();
  private audioSink: AudioBufferSink | null = null;
  offset = 0;

  constructor(blob: Blob) {
    this.input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob, { maxCacheSize: 4 * 1024 * 1024 }) });
  }

  async init() {
    this.video = await this.input.getPrimaryVideoTrack();
    this.audio = await this.input.getPrimaryAudioTrack();
    try {
      // Match HTML media playback, whose timeline starts at zero.
      // Audio priming packets may have slightly negative timestamps.
      const first = await this.input.getFirstTimestamp();
      this.offset = Number.isFinite(first) && first > 0 ? first : 0;
    } catch {
      this.offset = 0;
    }
    return this;
  }

  canvasSink(maxSide = 1920): CanvasSink | null {
    if (!this.video) return null;
    const key = String(maxSide);
    let s = this.sinks.get(key);
    if (!s) {
      const w = this.video.displayWidth;
      const h = this.video.displayHeight;
      const f = Math.min(1, maxSide / Math.max(w, h));
      s = new CanvasSink(this.video, {
        width: Math.max(2, Math.round(w * f)),
        height: Math.max(2, Math.round(h * f)),
        fit: 'fill',
        poolSize: 2,
      });
      this.sinks.set(key, s);
    }
    return s;
  }

  audioBuffers(): AudioBufferSink | null {
    if (!this.audio) return null;
    if (!this.audioSink) this.audioSink = new AudioBufferSink(this.audio);
    return this.audioSink;
  }

  dispose() {
    this.input.dispose();
    this.sinks.clear();
  }
}

export function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function dims(d: Drawable): [number, number] {
  if (d instanceof HTMLVideoElement) return [d.videoWidth, d.videoHeight];
  if (d instanceof HTMLImageElement) return [d.naturalWidth, d.naturalHeight];
  return [d.width, d.height];
}

export const toBlob = (c: HTMLCanvasElement, type = 'image/png', quality = 0.92) =>
  new Promise<Blob>((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error('图片生成失败')), type, quality));

function thumbnail(d: Drawable): string {
  const [w, h] = dims(d);
  const f = 240 / Math.max(w, h, 1);
  const c = canvasOf(w * f, h * f);
  c.getContext('2d')!.drawImage(d, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.72);
}

function detectKind(file: File | Blob, name: string): Asset['kind'] | null {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'gif', 'bmp'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'm4v', 'webm', 'mkv'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'caf'].includes(ext)) return 'audio';
  return null;
}

async function decodeImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // The decoded image remains usable after revocation in modern browsers.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function importFile(file: Blob, name: string, created?: number): Promise<Asset> {
  const kind = detectKind(file, name);
  if (!kind) throw new Error(`不支持的文件格式：${name}`);
  const asset: Asset = {
    id: uid(),
    name,
    kind,
    duration: 0,
    width: 0,
    height: 0,
    hasAudio: false,
    size: file.size,
    type: file.type,
    created: created ?? (file instanceof File ? file.lastModified : Date.now()),
  };
  let blob: Blob = file;

  if (kind === 'image') {
    let img: HTMLImageElement;
    try {
      img = await decodeImage(file);
    } catch {
      throw new Error(`无法读取图片：${name}`);
    }
    let w = img.naturalWidth, h = img.naturalHeight;
    const max = 2560;
    if (Math.max(w, h) > max || /heic|heif/i.test(file.type + name)) {
      const f = Math.min(1, max / Math.max(w, h));
      w = Math.round(w * f);
      h = Math.round(h * f);
      const c = canvasOf(w, h);
      c.getContext('2d')!.drawImage(img, 0, 0, w, h);
      const transparent = /png|webp|gif/i.test(file.type);
      blob = await toBlob(c, transparent ? 'image/png' : 'image/jpeg', 0.92);
      c.width = c.height = 1;
    }
    asset.width = w;
    asset.height = h;
    asset.duration = 0;
    asset.thumb = thumbnail(img);
  } else {
    const r = new Reader(file);
    try {
      await r.init();
      if (!(await r.input.canRead())) throw new Error(`无法读取文件：${name}`);
      const dur = await r.input.computeDuration();
      asset.duration = Math.max(0, dur - r.offset);
      if (!asset.duration) throw new Error(`无法读取媒体时长：${name}`);

      if (kind === 'video') {
        if (!r.video) throw new Error(`文件中没有视频画面：${name}`);
        if (!(await r.video.canDecode())) throw new Error(`此设备无法解码视频：${name}`);
        asset.width = r.video.displayWidth;
        asset.height = r.video.displayHeight;
        const sink = r.canvasSink(320);
        const frame = await sink?.getCanvas(r.offset + Math.min(0.3, asset.duration / 2));
        if (frame) asset.thumb = thumbnail(frame.canvas);
      }
      if (r.audio && await r.audio.canDecode()) asset.hasAudio = true;
      if (kind === 'audio' && !asset.hasAudio) throw new Error(`此设备无法解码音频：${name}`);
      if (asset.hasAudio) {
        try {
          asset.wave = await makeWave(r, asset.duration);
        } catch {
          asset.wave = undefined;
        }
      }
    } finally {
      r.dispose();
    }
  }
  asset.size = blob.size;
  asset.type = blob.type;
  await putAsset(asset, blob);
  return asset;
}

async function makeWave(r: Reader, dur: number): Promise<number[]> {
  const sink = r.audioBuffers();
  if (!sink) return [];
  const n = Math.max(16, Math.min(160, Math.ceil(dur * 4)));
  const out = new Array<number>(n).fill(0);
  const sample = (buf: AudioBuffer) => {
    const d = buf.getChannelData(0);
    let peak = 0;
    const step = Math.max(1, Math.floor(d.length / 200));
    for (let i = 0; i < d.length; i += step) peak = Math.max(peak, Math.abs(d[i]));
    return peak;
  };
  if (dur <= 90) {
    for await (const b of sink.buffers()) {
      const i = Math.min(n - 1, Math.max(0, Math.floor(((b.timestamp - r.offset) / dur) * n)));
      out[i] = Math.max(out[i], sample(b.buffer));
    }
  } else {
    // Sample long recordings sparsely to keep importing fast.
    for (let i = 0; i < n; i += 2) {
      const b = await sink.getBuffer(r.offset + (i / n) * dur);
      if (b) {
        out[i] = sample(b.buffer);
        if (i + 1 < n) out[i + 1] = out[i];
      }
    }
  }
  const max = Math.max(0.01, ...out);
  return out.map(v => Math.round((v / max) * 100) / 100);
}

export async function saveGeneratedImage(c: HTMLCanvasElement, name: string): Promise<Asset> {
  const blob = await toBlob(c, 'image/jpeg', 0.94);
  return importFile(blob, name);
}

export { updateAsset };
