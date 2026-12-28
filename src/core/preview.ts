import { AudioMixer } from './audio';
import { getLoaded, loadMedia, type Drawable } from './media';
import { clamp, duration, outputSize, type Asset, type Project } from './model';
import { renderFrame, requiredFrames, type Bounds } from './render';

interface MediaNode {
  el: HTMLVideoElement;
  assetId: string;
  lastUsed: number;
}

const CHUNK = 1.2;
const LOOKAHEAD = 3.6;

export class PreviewEngine {
  project: Project;
  assets: Record<string, Asset> = {};
  time = 0;
  playing = false;
  bounds: Bounds[] = [];
  private videos = new Map<string, MediaNode>();
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private mixer: AudioMixer | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private raf = 0;
  private last = 0;
  private disposed = false;
  private canvas: HTMLCanvasElement | null = null;
  private audioGen = 0;
  private clock: 'idle' | 'wall' | 'audio' | 'starting' = 'idle';
  private audioOrigin = 0;
  private ctxOrigin = 0;
  private scheduledUntil = 0;
  private audioSig = '';
  private pumping = false;
  onTime: (t: number) => void = () => {};
  onPlaying: (p: boolean) => void = () => {};
  onFrame: () => void = () => {};

  constructor(project: Project) {
    this.project = project;
    this.raf = requestAnimationFrame(this.loop);
  }

  attach(canvas: HTMLCanvasElement | null) {
    this.canvas = canvas;
    this.draw();
  }

  setProject(p: Project, assets: Record<string, Asset>) {
    this.project = p;
    this.assets = assets;
    this.time = clamp(this.time, 0, duration(p));
    for (const id of p.assets) {
      const a = assets[id];
      if (a && !getLoaded(id)) {
        loadMedia(id, a.kind).then(() => this.draw()).catch(() => {});
      }
    }
    const sig = this.signature();
    if (this.playing && sig !== this.audioSig) void this.restartAudio();
    else this.sync(false);
    this.draw();
  }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (AC) {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.connect(this.ctx.destination);
      }
    }
    if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {});
    // A silent buffer started inside the tap keeps iOS audio unlocked.
    if (this.ctx && this.master) {
      const silent = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const node = this.ctx.createBufferSource();
      node.buffer = silent;
      node.connect(this.master);
      try { node.start(); } catch { /* ignore */ }
    }
  }

  private node(key: string, assetId: string): MediaNode | null {
    let n = this.videos.get(key);
    if (n && n.assetId !== assetId) {
      this.destroy(n);
      this.videos.delete(key);
      n = undefined;
    }
    if (n) {
      n.lastUsed = performance.now();
      return n;
    }
    const m = getLoaded(assetId);
    if (!m) {
      const a = this.assets[assetId];
      if (a) loadMedia(assetId, a.kind).then(() => { this.sync(false); this.draw(); }).catch(() => {});
      return null;
    }
    const el = document.createElement('video');
    el.preload = 'auto';
    el.muted = true;
    el.defaultMuted = true;
    el.playsInline = true;
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.setAttribute('muted', '');
    el.src = m.url;
    n = { el, assetId, lastUsed: performance.now() };
    this.videos.set(key, n);
    el.addEventListener('loadeddata', () => this.draw());
    el.addEventListener('seeked', () => this.draw());
    return n;
  }

  private destroy(n: MediaNode) {
    n.el.pause();
    n.el.removeAttribute('src');
    n.el.load();
  }

  play() {
    const total = duration(this.project);
    if (total <= 0) return;
    this.unlock();
    if (this.time >= total - 0.02) this.time = 0;
    this.playing = true;
    this.clock = 'starting';
    this.last = performance.now();
    this.onPlaying(true);
    this.sync(true);
    void this.restartAudio();
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.clock = 'idle';
    this.stopAudio();
    for (const n of this.videos.values()) n.el.pause();
    this.onPlaying(false);
    this.onTime(this.time);
    this.draw();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(t: number) {
    this.time = clamp(t, 0, duration(this.project));
    this.last = performance.now();
    if (this.playing) {
      this.clock = 'starting';
      void this.restartAudio();
    }
    this.sync(true);
    this.draw();
    this.onTime(this.time);
  }

  private signature() {
    const p = this.project;
    return JSON.stringify({
      clips: p.clips.map(c => [c.id, c.assetId, c.in, c.out, c.speed, c.freeze, c.volume, c.fadeIn, c.fadeOut]),
      audios: p.audios.map(a => [a.id, a.assetId, a.start, a.in, a.out, a.speed, a.volume, a.fadeIn, a.fadeOut, a.track, a.voice]),
      overlays: p.overlays.filter(o => o.kind === 'video').map(o => [o.id, o.assetId, o.start, o.end, o.in, o.volume]),
      ducking: p.ducking,
      subs: p.ducking ? p.subtitles.map(s => [s.start, s.end]) : [],
    });
  }

  private stopAudio() {
    this.audioGen++;
    this.pumping = false;
    for (const node of this.sources) {
      try { node.stop(); } catch { /* already stopped */ }
      try { node.disconnect(); } catch { /* ignore */ }
    }
    this.sources = [];
    this.mixer?.dispose();
    this.mixer = null;
  }

  private async restartAudio() {
    this.stopAudio();
    const gen = this.audioGen;
    this.audioSig = this.signature();
    if (!this.playing || this.disposed) return;
    const ctx = this.ctx;
    if (!ctx || !this.master) {
      this.clock = 'wall';
      this.last = performance.now();
      return;
    }
    try { await ctx.resume(); } catch { /* ignore */ }
    if (gen !== this.audioGen || !this.playing) return;

    this.mixer = new AudioMixer(this.project, this.assets);
    this.audioOrigin = this.time;
    this.scheduledUntil = this.time;
    if (!this.mixer.hasAudio) {
      this.clock = 'wall';
      this.last = performance.now();
      return;
    }

    const total = duration(this.project);
    const end = Math.min(total, this.time + CHUNK);
    try {
      const buffer = await this.mixer.mix(this.time, Math.max(0.05, end - this.time), ctx.sampleRate, 2);
      if (gen !== this.audioGen || !this.playing || !this.mixer) return;
      this.ctxOrigin = ctx.currentTime + 0.04;
      this.schedule(buffer, this.ctxOrigin);
      this.scheduledUntil = end;
      this.clock = 'audio';
      this.last = performance.now();
      void this.pump(gen);
    } catch {
      if (gen !== this.audioGen || !this.playing) return;
      this.clock = 'wall';
      this.last = performance.now();
    }
  }

  private schedule(buffer: AudioBuffer, when: number) {
    if (!this.ctx || !this.master) return;
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.master);
    const startAt = Math.max(when, this.ctx.currentTime);
    try { node.start(startAt); } catch { return; }
    this.sources.push(node);
    node.onended = () => {
      this.sources = this.sources.filter(s => s !== node);
    };
  }

  private async pump(gen: number) {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.playing && gen === this.audioGen && this.mixer && this.ctx) {
        const total = duration(this.project);
        if (this.scheduledUntil >= total - 0.001) break;
        if (this.scheduledUntil > this.time + LOOKAHEAD) {
          await new Promise(r => setTimeout(r, 80));
          continue;
        }
        const start = this.scheduledUntil;
        const len = Math.min(CHUNK, total - start);
        const buffer = await this.mixer.mix(start, len, this.ctx.sampleRate, 2);
        if (gen !== this.audioGen || !this.playing || !this.ctx) return;
        const when = this.ctxOrigin + (start - this.audioOrigin);
        this.schedule(buffer, when);
        this.scheduledUntil = start + len;
      }
    } catch {
      /* Keep the picture moving even if a later audio chunk fails. */
    } finally {
      if (gen === this.audioGen) this.pumping = false;
    }
  }

  private drive(n: MediaNode, target: number, rate: number, active: boolean, force: boolean) {
    const el = n.el;
    el.muted = true;
    const safeRate = clamp(rate, 0.25, 4);
    if (Math.abs(el.playbackRate - safeRate) > 0.001) el.playbackRate = safeRate;
    if (active && this.playing && this.clock !== 'starting') {
      const drift = Math.abs(el.currentTime - target);
      if (el.readyState >= 1 && (force || (drift > 0.18 && !el.seeking))) {
        try { el.currentTime = target; } catch { /* ignore */ }
      }
      if (el.paused) el.play().catch(() => {});
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - target) > 0.015) {
        if (el.readyState >= 1) {
          if (!el.seeking || force) {
            try { el.currentTime = target; } catch { /* ignore */ }
          } else {
            (el as any)._pendingSeek = target;
          }
        } else if (!(el as any)._waitingMeta) {
          (el as any)._waitingMeta = true;
          el.addEventListener('loadedmetadata', () => {
            (el as any)._waitingMeta = false;
            try { el.currentTime = target; } catch { /* ignore */ }
            this.sync(false);
          }, { once: true });
        }
      }
    }
  }

  private sync(force: boolean) {
    if (this.disposed) return;
    const p = this.project;
    const t = this.time;
    const activeVideo = new Set<string>();

    for (const r of requiredFrames(p, t, this.assets)) {
      const a = this.assets[r.assetId];
      if (!a || a.kind !== 'video') continue;
      activeVideo.add(r.key);
      const n = this.node(r.key, r.assetId);
      if (!n) continue;
      const clip = p.clips.find(c => c.id === r.key);
      let rate = 1;
      let moving = true;
      if (clip) {
        rate = clip.speed;
        if (clip.freeze) moving = false;
        if (r.time <= clip.in && t < this.clipStart(clip.id)) moving = false;
        if (r.time >= clip.out - 0.002) moving = false;
      }
      this.drive(n, r.time, rate, moving, force);
    }

    let s = 0;
    for (let i = 0; i < p.clips.length; i++) {
      const c = p.clips[i];
      const d = c.freeze ? c.out - c.in : (c.out - c.in) / c.speed;
      if (s <= t && t < s + d) {
        const next = p.clips[i + 1];
        if (next && this.assets[next.assetId]?.kind === 'video' && !activeVideo.has(next.id)) {
          const n = this.node(next.id, next.assetId);
          if (n) this.drive(n, next.in, next.speed, false, false);
        }
        break;
      }
      s += d;
    }

    for (const [key, n] of this.videos) {
      if (!activeVideo.has(key) && !n.el.paused) n.el.pause();
    }
    this.cleanup();
  }

  private clipStart(id: string) {
    let s = 0;
    for (const c of this.project.clips) {
      if (c.id === id) return s;
      s += c.freeze ? c.out - c.in : (c.out - c.in) / c.speed;
    }
    return s;
  }

  private cleanup() {
    const now = performance.now();
    if (this.videos.size <= 8) return;
    const old = [...this.videos.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [key, n] of old) {
      if (this.videos.size <= 8) break;
      if (now - n.lastUsed > 1000) {
        this.destroy(n);
        this.videos.delete(key);
      }
    }
  }

  draw() {
    if (!this.canvas || this.disposed) return;
    const [w, h] = outputSize(this.project, 540);
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;

    for (const n of this.videos.values()) {
      const el = n.el as any;
      if (!el.seeking && el._pendingSeek !== undefined) {
        const target = el._pendingSeek;
        el._pendingSeek = undefined;
        if (!this.playing) {
          try { el.currentTime = target; } catch { /* ignore */ }
        }
      }
    }

    this.bounds = renderFrame(this.canvas, this.project, this.time, this.assets, r => {
      const a = this.assets[r.assetId];
      if (!a) return null;
      if (a.kind === 'image') return getLoaded(a.id)?.image || null;
      const n = this.videos.get(r.key);
      if (n && n.el.readyState >= 2) return n.el as Drawable;
      return null;
    });
    this.onFrame();
  }

  private loop = (now: number) => {
    if (this.disposed) return;
    if (this.playing) {
      if (this.clock === 'audio' && this.ctx) {
        this.time = this.audioOrigin + Math.max(0, this.ctx.currentTime - this.ctxOrigin);
      } else if (this.clock === 'wall') {
        const dt = Math.min(0.25, Math.max(0, (now - this.last) / 1000));
        this.last = now;
        this.time += dt;
      }
      const total = duration(this.project);
      if (this.time >= total) {
        this.time = total;
        this.pause();
      } else {
        this.sync(false);
        this.draw();
        this.onTime(this.time);
      }
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  dispose() {
    this.disposed = true;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.stopAudio();
    for (const n of this.videos.values()) this.destroy(n);
    this.videos.clear();
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.master = null;
  }
}
