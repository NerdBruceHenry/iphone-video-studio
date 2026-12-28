import { audioSegments, gainAt, type AudioSegment } from './audio';
import { getLoaded, loadMedia, type Drawable } from './media';
import { clamp, duration, outputSize, type Asset, type Project } from './model';
import { renderFrame, requiredFrames, type Bounds } from './render';

interface MediaNode {
  el: HTMLMediaElement;
  assetId: string;
  gain?: GainNode;
  source?: MediaElementAudioSourceNode;
  lastUsed: number;
}

export class PreviewEngine {
  project: Project;
  assets: Record<string, Asset> = {};
  time = 0;
  playing = false;
  bounds: Bounds[] = [];
  private videos = new Map<string, MediaNode>();
  private sounds = new Map<string, MediaNode>();
  private ctx: AudioContext | null = null;
  private raf = 0;
  private last = 0;
  private disposed = false;
  private canvas: HTMLCanvasElement | null = null;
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
    this.sync(false);
    this.draw();
  }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {});
    for (const n of this.sounds.values()) this.connect(n);
  }

  private connect(n: MediaNode) {
    if (!this.ctx || n.gain) return;
    try {
      const source = this.ctx.createMediaElementSource(n.el);
      const gain = this.ctx.createGain();
      source.connect(gain);
      gain.connect(this.ctx.destination);
      n.source = source;
      n.gain = gain;
    } catch {
      /* Fall back to the media element's own volume. */
    }
  }

  private node(map: Map<string, MediaNode>, key: string, assetId: string, kind: 'video' | 'audio'): MediaNode | null {
    let n = map.get(key);
    if (n && n.assetId !== assetId) {
      this.destroy(n);
      map.delete(key);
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
    const el = document.createElement(kind);
    el.preload = 'auto';
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    if (kind === 'video') {
      el.muted = true;
      (el as HTMLVideoElement).playsInline = true;
    }
    el.src = m.url;
    n = { el, assetId, lastUsed: performance.now() };
    map.set(key, n);
    if (kind === 'audio') this.connect(n);
    el.addEventListener('loadeddata', () => this.draw());
    el.addEventListener('seeked', () => this.draw());
    return n;
  }

  private destroy(n: MediaNode) {
    n.el.pause();
    n.el.removeAttribute('src');
    n.el.load();
    try { n.source?.disconnect(); n.gain?.disconnect(); } catch { /* ignore */ }
  }

  play() {
    const total = duration(this.project);
    if (total <= 0) return;
    this.unlock();
    if (this.time >= total - 0.02) this.time = 0;
    this.playing = true;
    this.last = performance.now();
    this.onPlaying(true);
    this.sync(true);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    for (const n of this.videos.values()) n.el.pause();
    for (const n of this.sounds.values()) n.el.pause();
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
    this.sync(false);
    this.draw();
    this.onTime(this.time);
  }

  private drive(n: MediaNode, target: number, rate: number, active: boolean, force: boolean) {
    const el = n.el;
    const safeRate = clamp(rate, 0.25, 4);
    if (Math.abs(el.playbackRate - safeRate) > 0.001) el.playbackRate = safeRate;
    if (active && this.playing) {
      const drift = Math.abs(el.currentTime - target);
      if (el.readyState >= 1 && (force || (drift > 0.28 && !el.seeking))) {
        try { el.currentTime = target; } catch { /* ignore */ }
      }
      if (el.paused) {
        el.play().catch(() => {});
      }
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - target) > 0.015) {
        if (el.readyState >= 1) {
          // Avoid queuing too many seeks while scrubbing.
          if (!el.seeking || force) {
            try { el.currentTime = target; } catch { /* ignore */ }
          } else {
            (el as any)._pendingSeek = target;
          }
        } else {
          const once = () => {
            try { el.currentTime = target; } catch { /* ignore */ }
          };
          if (!(el as any)._waitingMeta) {
            (el as any)._waitingMeta = true;
            el.addEventListener('loadedmetadata', () => {
              (el as any)._waitingMeta = false;
              once();
              this.sync(false);
            }, { once: true });
          }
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
      const n = this.node(this.videos, r.key, r.assetId, 'video');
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

    // Preload the next clip to reduce pauses between cuts.
    let s = 0;
    for (let i = 0; i < p.clips.length; i++) {
      const c = p.clips[i];
      const d = c.freeze ? c.out - c.in : (c.out - c.in) / c.speed;
      if (s <= t && t < s + d) {
        const next = p.clips[i + 1];
        if (next && this.assets[next.assetId]?.kind === 'video' && !activeVideo.has(next.id)) {
          const n = this.node(this.videos, next.id, next.assetId, 'video');
          if (n) this.drive(n, next.in, next.speed, false, false);
        }
        break;
      }
      s += d;
    }

    for (const [key, n] of this.videos) {
      if (!activeVideo.has(key) && !n.el.paused) n.el.pause();
    }

    const segments = audioSegments(p, this.assets);
    const activeSound = new Set<string>();
    for (const seg of segments) {
      if (t >= seg.start && t < seg.end) {
        activeSound.add(seg.key);
        if (!this.playing) continue;
        this.playSound(seg, t, force);
      }
    }
    for (const [key, n] of this.sounds) {
      if ((!activeSound.has(key) || !this.playing) && !n.el.paused) n.el.pause();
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

  private playSound(seg: AudioSegment, t: number, force: boolean) {
    const n = this.node(this.sounds, seg.key, seg.assetId, 'audio');
    if (!n) return;
    this.connect(n);
    const g = gainAt(this.project, seg, t);
    if (n.gain && this.ctx) n.gain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.015);
    else n.el.volume = clamp(g, 0, 1);
    const target = seg.in + (t - seg.start) * seg.speed;
    this.drive(n, target, seg.speed, true, force);
  }

  private cleanup() {
    const now = performance.now();
    for (const map of [this.videos, this.sounds]) {
      if (map.size <= 8) continue;
      const old = [...map.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
      for (const [key, n] of old) {
        if (map.size <= 8) break;
        if (now - n.lastUsed > 1000) {
          this.destroy(n);
          map.delete(key);
        }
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
      if (n && n.el.readyState >= 2) return n.el as HTMLVideoElement as Drawable;
      return null;
    });
    this.onFrame();
  }

  private loop = (now: number) => {
    if (this.disposed) return;
    if (this.playing) {
      const dt = Math.min(0.25, Math.max(0, (now - this.last) / 1000));
      this.last = now;
      this.time += dt;
      const total = duration(this.project);
      if (this.time >= total) {
        this.time = total;
        this.pause();
      } else {
        this.sync(false);
      }
      this.draw();
      this.onTime(this.time);
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const n of this.videos.values()) this.destroy(n);
    for (const n of this.sounds.values()) this.destroy(n);
    this.videos.clear();
    this.sounds.clear();
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
