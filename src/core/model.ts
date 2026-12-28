export type Ratio = '9:16' | '16:9' | '1:1' | '3:4' | '4:3';
export const RATIOS: Record<Ratio, [number, number]> = {
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1:1': [1080, 1080],
  '3:4': [1080, 1440],
  '4:3': [1440, 1080],
};

export const uid = () =>
  (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2);

export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const MIN = 0.1;

export interface Asset {
  id: string;
  name: string;
  kind: 'video' | 'image' | 'audio';
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  size: number;
  type: string;
  created: number;
  thumb?: string;
  wave?: number[];
}

export interface TextStyle {
  font: string;
  size: number;
  color: string;
  bold: boolean;
  outline: boolean;
  outlineColor: string;
  background: boolean;
  backgroundColor: string;
  highlight: string;
  animation: 'none' | 'fade' | 'pop' | 'typewriter' | 'karaoke' | 'slide';
}

export interface Keyframe {
  t: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
}

export type FilterName = 'none' | 'cinema' | 'warm' | 'cool' | 'film' | 'mono' | 'vivid' | 'sunset' | 'forest';
export type Transition = 'none' | 'fade' | 'black' | 'white' | 'slide' | 'zoom' | 'wipe';

export interface Visual {
  x: number;
  y: number;
  scale: number;
  opacity: number;
  rotation: number;
  flip: boolean;
  crop: number;
  fill: boolean;
  filter: FilterName;
  brightness: number;
  contrast: number;
  saturation: number;
  warmth: number;
  keyframes: Keyframe[];
}

export interface Clip extends Visual {
  id: string;
  assetId: string;
  in: number;
  out: number;
  speed: number;
  freeze: boolean;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  transition: Transition;
  transitionDuration: number;
}

export interface Overlay extends Visual {
  id: string;
  kind: 'text' | 'image' | 'video' | 'mosaic';
  assetId?: string;
  start: number;
  end: number;
  in: number;
  text: string;
  style: TextStyle;
  volume: number;
}

export interface AudioItem {
  id: string;
  assetId: string;
  start: number;
  in: number;
  out: number;
  speed: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  track: number;
  voice: boolean;
}

export interface Subtitle {
  id: string;
  start: number;
  end: number;
  text: string;
  translation: string;
}

export interface Project {
  version: 1;
  id: string;
  name: string;
  created: number;
  updated: number;
  ratio: Ratio;
  bgMode: 'blur' | 'color';
  blur: number;
  bgColor: string;
  assets: string[];
  clips: Clip[];
  overlays: Overlay[];
  audios: AudioItem[];
  subtitles: Subtitle[];
  subStyle: TextStyle;
  transStyle: TextStyle;
  bilingual: boolean;
  subY: number;
  ducking: boolean;
  cover?: string;
  customCover?: boolean;
  locks?: TrackLocks;
}

export interface TrackLocks {
  video?: boolean;
  overlay?: boolean;
  text?: boolean;
  subtitle?: boolean;
  audio?: Record<string, boolean>;
}

export type TrackId = 'video' | 'overlay' | 'text' | 'subtitle' | `audio:${number}`;

export function trackLocked(p: Project, track: TrackId): boolean {
  const locks = p.locks;
  if (!locks) return false;
  if (track.startsWith('audio:')) return !!locks.audio?.[track.slice(6)];
  return !!locks[track as 'video' | 'overlay' | 'text' | 'subtitle'];
}

export function selectionTrack(p: Project, s: Selection): TrackId | null {
  if (s.kind === 'clip') return 'video';
  if (s.kind === 'subtitle') return 'subtitle';
  if (s.kind === 'audio') {
    const a = p.audios.find(x => x.id === s.id);
    return a ? `audio:${a.track}` : null;
  }
  const o = p.overlays.find(x => x.id === s.id);
  if (!o) return null;
  return o.kind === 'text' ? 'text' : 'overlay';
}

export function selectionLocked(p: Project, s: Selection | null): boolean {
  if (!s) return false;
  const track = selectionTrack(p, s);
  return !!track && trackLocked(p, track);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Returns a message when an edit would change a locked track. */
export function editBlocked(before: Project, after: Project): string | null {
  if (trackLocked(before, 'video') && !same(before.clips, after.clips)) return '视频轨道已锁定';
  if (trackLocked(before, 'subtitle') && !same(before.subtitles, after.subtitles)) return '字幕轨道已锁定';
  const overlays = (p: Project, text: boolean) => p.overlays.filter(o => (o.kind === 'text') === text);
  if (trackLocked(before, 'overlay') && !same(overlays(before, false), overlays(after, false))) return '贴图轨道已锁定';
  if (trackLocked(before, 'text') && !same(overlays(before, true), overlays(after, true))) return '文字轨道已锁定';
  const tracks = new Set([...before.audios, ...after.audios].map(a => a.track));
  for (const track of tracks) {
    if (!trackLocked(before, `audio:${track}`)) continue;
    const pick = (p: Project) => p.audios.filter(a => a.track === track);
    if (!same(pick(before), pick(after))) return `音频轨道 ${track + 1} 已锁定`;
  }
  return null;
}

export function clearTrack(p: Project, track: TrackId) {
  if (track === 'video') p.clips = [];
  else if (track === 'overlay') p.overlays = p.overlays.filter(o => o.kind === 'text');
  else if (track === 'text') p.overlays = p.overlays.filter(o => o.kind !== 'text');
  else if (track === 'subtitle') p.subtitles = [];
  else {
    const n = Number(track.slice(6));
    p.audios = p.audios.filter(a => a.track !== n);
  }
}

export const defaultStyle = (over: Partial<TextStyle> = {}): TextStyle => ({
  font: 'PingFang SC',
  size: 72,
  color: '#FFFFFF',
  bold: true,
  outline: true,
  outlineColor: '#000000',
  background: false,
  backgroundColor: '#000000',
  highlight: '#E8C58A',
  animation: 'none',
  ...over,
});

export const defaultVisual = (): Visual => ({
  x: 0.5,
  y: 0.5,
  scale: 1,
  opacity: 1,
  rotation: 0,
  flip: false,
  crop: 0,
  fill: false,
  filter: 'none',
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0,
  keyframes: [],
});

export function newProject(name?: string): Project {
  const now = Date.now();
  const d = new Date();
  return {
    version: 1,
    id: uid(),
    name: name || `未命名作品 ${d.getMonth() + 1}月${d.getDate()}日`,
    created: now,
    updated: now,
    ratio: '9:16',
    bgMode: 'blur',
    blur: 50,
    bgColor: '#000000',
    assets: [],
    clips: [],
    overlays: [],
    audios: [],
    subtitles: [],
    subStyle: defaultStyle({ size: 58 }),
    transStyle: defaultStyle({ size: 42, color: '#F1D7A8', bold: false }),
    bilingual: false,
    subY: 0.84,
    ducking: false,
  };
}

export const clipDuration = (c: Clip) =>
  c.freeze ? Math.max(MIN, c.out - c.in) : Math.max(0, (c.out - c.in) / c.speed);

export const audioDuration = (a: AudioItem) => Math.max(0, (a.out - a.in) / a.speed);

export function duration(p: Project): number {
  return p.clips.reduce((s, c) => s + clipDuration(c), 0);
}

export function starts(p: Project): number[] {
  let t = 0;
  return p.clips.map(c => {
    const s = t;
    t += clipDuration(c);
    return s;
  });
}

export function clipAt(p: Project, t: number): { clip: Clip; index: number; start: number } | null {
  if (!p.clips.length) return null;
  let s = 0;
  for (let i = 0; i < p.clips.length; i++) {
    const d = clipDuration(p.clips[i]);
    if (t < s + d || i === p.clips.length - 1) return { clip: p.clips[i], index: i, start: s };
    s += d;
  }
  return null;
}

export function sourceTime(c: Clip, local: number, asset?: Asset): number {
  if (c.freeze || asset?.kind === 'image') return c.in;
  return clamp(c.in + local * c.speed, c.in, Math.max(c.in, c.out - 0.001));
}

export function makeClip(a: Asset): Clip {
  return {
    ...defaultVisual(),
    id: uid(),
    assetId: a.id,
    in: 0,
    out: a.kind === 'image' ? 3 : a.duration,
    speed: 1,
    freeze: false,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    transition: 'none',
    transitionDuration: 0.6,
  };
}

export function freeTrack(audios: AudioItem[], start: number, end: number, preferred?: number, exclude?: string): number {
  const free = (track: number) =>
    !audios.some(a => a.id !== exclude && a.track === track && a.start < end - 0.001 && a.start + audioDuration(a) > start + 0.001);
  if (preferred !== undefined && free(preferred)) return preferred;
  for (let i = 0; ; i++) if (free(i)) return i;
}

export function makeAudio(p: Project, a: Asset, start: number): AudioItem {
  const item: AudioItem = {
    id: uid(),
    assetId: a.id,
    start: Math.max(0, start),
    in: 0,
    out: a.duration,
    speed: 1,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    track: 0,
    voice: false,
  };
  item.track = freeTrack(p.audios, item.start, item.start + audioDuration(item));
  return item;
}

export function makeOverlay(p: Project, kind: Overlay['kind'], t: number, a?: Asset): Overlay {
  const total = duration(p);
  const start = total > 0 ? clamp(t, 0, Math.max(0, total - MIN)) : 0;
  let len = 3;
  if (kind === 'video' && a) len = a.duration;
  if (kind === 'image') len = Math.max(3, total - start);
  if (total > start) len = Math.min(len, Math.max(MIN, total - start));
  const v = defaultVisual();
  if (kind === 'text') v.y = 0.4;
  if (kind === 'image' || kind === 'video') v.scale = 0.35;
  if (kind === 'mosaic') v.scale = 0.3;
  return {
    ...v,
    id: uid(),
    kind,
    assetId: a?.id,
    start,
    end: start + len,
    in: 0,
    text: kind === 'text' ? '输入文字' : '',
    style: defaultStyle(),
    volume: 0,
  };
}

export function envelope(local: number, dur: number, fadeIn: number, fadeOut: number): number {
  let g = 1;
  if (fadeIn > 0 && local < fadeIn) g = Math.min(g, Math.max(0, local / fadeIn));
  if (fadeOut > 0 && local > dur - fadeOut) g = Math.min(g, Math.max(0, (dur - local) / fadeOut));
  return g;
}

export function transformAt(v: Visual, local: number): { x: number; y: number; scale: number; opacity: number } {
  const k = v.keyframes;
  if (!k.length) return { x: v.x, y: v.y, scale: v.scale, opacity: v.opacity };
  if (local <= k[0].t) return k[0];
  if (local >= k[k.length - 1].t) return k[k.length - 1];
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i], b = k[i + 1];
    if (local >= a.t && local <= b.t) {
      const f = (local - a.t) / Math.max(0.0001, b.t - a.t);
      const e = f * f * (3 - 2 * f);
      return {
        x: a.x + (b.x - a.x) * e,
        y: a.y + (b.y - a.y) * e,
        scale: a.scale + (b.scale - a.scale) * e,
        opacity: a.opacity + (b.opacity - a.opacity) * e,
      };
    }
  }
  return v;
}

export function setTransform(v: Visual, local: number, patch: Partial<Omit<Keyframe, 't'>>) {
  if (!v.keyframes.length) {
    Object.assign(v, patch);
    return;
  }
  const cur = transformAt(v, local);
  const next: Keyframe = { t: Math.max(0, local), x: cur.x, y: cur.y, scale: cur.scale, opacity: cur.opacity, ...patch };
  const existing = v.keyframes.find(k => Math.abs(k.t - local) < 0.08);
  if (existing) Object.assign(existing, patch);
  else {
    v.keyframes.push(next);
    v.keyframes.sort((a, b) => a.t - b.t);
  }
}

export type SelKind = 'clip' | 'audio' | 'overlay' | 'subtitle';
export interface Selection {
  kind: SelKind;
  id: string;
}

export function findItem(p: Project, s: Selection | null): Clip | AudioItem | Overlay | Subtitle | undefined {
  if (!s) return undefined;
  const list: (Clip | AudioItem | Overlay | Subtitle)[] =
    s.kind === 'clip' ? p.clips : s.kind === 'audio' ? p.audios : s.kind === 'overlay' ? p.overlays : p.subtitles;
  return list.find(x => x.id === s.id);
}

export function itemRange(p: Project, s: Selection): [number, number] {
  const it = findItem(p, s);
  if (!it) return [0, 0];
  if (s.kind === 'clip') {
    const i = p.clips.findIndex(c => c.id === s.id);
    const st = starts(p)[i];
    return [st, st + clipDuration(it as Clip)];
  }
  if (s.kind === 'audio') {
    const a = it as AudioItem;
    return [a.start, a.start + audioDuration(a)];
  }
  const o = it as Overlay | Subtitle;
  return [o.start, o.end];
}

export function splitItem(p: Project, s: Selection, t: number, assets: Record<string, Asset>): Selection | null {
  const it = findItem(p, s);
  if (!it) return null;
  const [a, b] = itemRange(p, s);
  if (t - a < MIN || b - t < MIN) return null;
  const local = t - a;
  if (s.kind === 'clip') {
    const c = it as Clip;
    const r = structuredClone(c);
    r.id = uid();
    const isImage = assets[c.assetId]?.kind === 'image';
    const cut = c.in + local * (c.freeze || isImage ? 1 : c.speed);
    if (c.freeze || isImage) {
      c.out = c.in + local;
      if (isImage) {
        r.in = 0;
        r.out = b - t;
      } else {
        r.out = r.in + (b - t);
      }
    } else {
      c.out = cut;
      r.in = cut;
    }
    c.fadeOut = 0;
    r.fadeIn = 0;
    r.transition = 'none';
    if (c.keyframes.length) {
      const mid = transformAt(c, local);
      const mk = (time: number): Keyframe => ({ t: time, x: mid.x, y: mid.y, scale: mid.scale, opacity: mid.opacity });
      const original = c.keyframes;
      c.keyframes = [...original.filter(k => k.t < local), mk(local)];
      r.keyframes = [mk(0), ...original.filter(k => k.t > local).map(k => ({ ...k, t: k.t - local }))];
    }
    p.clips.splice(p.clips.indexOf(c) + 1, 0, r);
    return { kind: 'clip', id: r.id };
  }
  if (s.kind === 'audio') {
    const c = it as AudioItem;
    const r = structuredClone(c);
    r.id = uid();
    c.out = c.in + local * c.speed;
    r.in = c.out;
    r.start = t;
    c.fadeOut = 0;
    r.fadeIn = 0;
    p.audios.push(r);
    return { kind: 'audio', id: r.id };
  }
  if (s.kind === 'overlay') {
    const c = it as Overlay;
    const r = structuredClone(c);
    r.id = uid();
    c.end = t;
    r.start = t;
    if (c.kind === 'video') r.in += local;
    if (c.keyframes.length) {
      const mid = transformAt(c, local);
      const mk = (time: number): Keyframe => ({ t: time, x: mid.x, y: mid.y, scale: mid.scale, opacity: mid.opacity });
      const original = c.keyframes;
      c.keyframes = [...original.filter(k => k.t < local), mk(local)];
      r.keyframes = [mk(0), ...original.filter(k => k.t > local).map(k => ({ ...k, t: k.t - local }))];
    }
    p.overlays.push(r);
    return { kind: 'overlay', id: r.id };
  }
  const c = it as Subtitle;
  const r = structuredClone(c);
  r.id = uid();
  const chars = Array.from(c.text);
  const n = Math.round(chars.length * local / (b - a));
  c.text = chars.slice(0, n).join('');
  r.text = chars.slice(n).join('');
  c.end = t;
  r.start = t;
  p.subtitles.splice(p.subtitles.indexOf(c) + 1, 0, r);
  return { kind: 'subtitle', id: r.id };
}

export function removeItem(p: Project, s: Selection) {
  if (s.kind === 'clip') p.clips = p.clips.filter(x => x.id !== s.id);
  if (s.kind === 'audio') p.audios = p.audios.filter(x => x.id !== s.id);
  if (s.kind === 'overlay') p.overlays = p.overlays.filter(x => x.id !== s.id);
  if (s.kind === 'subtitle') p.subtitles = p.subtitles.filter(x => x.id !== s.id);
}

/** Remove a time range from the whole timeline and close the gap. */
export function cutRange(p: Project, from: number, to: number, assets: Record<string, Asset>) {
  if (to - from < 0.001) return;
  const delta = to - from;

  const splitAt = (t: number) => {
    const loc = clipAt(p, t);
    if (loc) splitItem(p, { kind: 'clip', id: loc.clip.id }, t, assets);
    for (const a of [...p.audios]) {
      if (t > a.start && t < a.start + audioDuration(a)) splitItem(p, { kind: 'audio', id: a.id }, t, assets);
    }
    for (const o of [...p.overlays]) {
      if (t > o.start && t < o.end) splitItem(p, { kind: 'overlay', id: o.id }, t, assets);
    }
    for (const s of [...p.subtitles]) {
      if (t > s.start && t < s.end) {
        const r = { ...s, id: uid(), start: t };
        s.end = t;
        p.subtitles.splice(p.subtitles.indexOf(s) + 1, 0, r);
      }
    }
  };
  splitAt(to);
  splitAt(from);

  const inside = (a: number, b: number) => {
    const m = (a + b) / 2;
    return m >= from && m < to;
  };
  const st = starts(p);
  p.clips = p.clips.filter((c, i) => !inside(st[i], st[i] + clipDuration(c)));
  const map = (t: number) => t <= from ? t : t >= to ? t - delta : from;

  p.audios = p.audios.filter(a => !inside(a.start, a.start + audioDuration(a)));
  for (const a of p.audios) a.start = map(a.start);
  p.overlays = p.overlays.filter(o => !inside(o.start, o.end));
  for (const o of p.overlays) {
    o.start = map(o.start);
    o.end = map(o.end);
  }
  p.overlays = p.overlays.filter(o => o.end - o.start > 0.01);
  p.subtitles = p.subtitles.filter(s => !inside(s.start, s.end));
  for (const s of p.subtitles) {
    s.start = map(s.start);
    s.end = map(s.end);
  }
  p.subtitles = p.subtitles.filter(s => s.end - s.start > 0.01);
}

export function usedAssets(p: Project): string[] {
  const set = new Set(p.assets);
  for (const c of p.clips) set.add(c.assetId);
  for (const a of p.audios) set.add(a.assetId);
  for (const o of p.overlays) if (o.assetId) set.add(o.assetId);
  return [...set];
}

export function fmt(t: number, precise = false): string {
  t = Math.max(0, Number.isFinite(t) ? t : 0);
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const base = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  if (!precise) return base;
  return `${base}.${Math.floor((t % 1) * 10)}`;
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function outputSize(p: Project, shortSide: number): [number, number] {
  const [w, h] = RATIOS[p.ratio] || RATIOS['9:16'];
  const f = shortSide / Math.min(w, h);
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return [even(w * f), even(h * f)];
}
