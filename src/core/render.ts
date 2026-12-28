import {
  clipAt, clipDuration, clamp, RATIOS, sourceTime, starts, transformAt,
  type Asset, type Clip, type Overlay, type Project, type TextStyle, type Visual,
} from './model';
import { canvasOf, dims, type Drawable } from './media';
import { applyColor } from './color';

export interface FrameRequest {
  key: string;
  assetId: string;
  time: number;
}

export interface Bounds {
  kind: 'clip' | 'overlay' | 'subtitle';
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type FrameProvider = (req: FrameRequest) => Drawable | null | undefined;

function transitionInfo(p: Project, t: number) {
  const st = starts(p);
  for (let i = 1; i < p.clips.length; i++) {
    const b = p.clips[i];
    if (b.transition === 'none') continue;
    const a = p.clips[i - 1];
    const d = Math.min(b.transitionDuration, clipDuration(a), clipDuration(b));
    if (d <= 0) continue;
    const cut = st[i];
    if (t >= cut - d / 2 && t < cut + d / 2) {
      return { i, a, b, aStart: st[i - 1], bStart: cut, progress: (t - (cut - d / 2)) / d, d };
    }
  }
  return null;
}

export function requiredFrames(p: Project, t: number, assets: Record<string, Asset>): FrameRequest[] {
  const req: FrameRequest[] = [];
  const addClip = (c: Clip, start: number) => {
    const a = assets[c.assetId];
    if (!a) return;
    const local = clamp(t - start, 0, clipDuration(c));
    req.push({ key: c.id, assetId: c.assetId, time: sourceTime(c, local, a) });
  };
  const tr = transitionInfo(p, t);
  if (tr) {
    addClip(tr.a, tr.aStart);
    addClip(tr.b, tr.bStart);
  } else {
    const loc = clipAt(p, t);
    if (loc) addClip(loc.clip, loc.start);
  }
  for (const o of p.overlays) {
    if ((o.kind === 'image' || o.kind === 'video') && o.assetId && t >= o.start && t < o.end) {
      const a = assets[o.assetId];
      if (!a) continue;
      const time = o.kind === 'video' ? clamp(o.in + t - o.start, 0, Math.max(0, a.duration - 0.001)) : 0;
      req.push({ key: o.id, assetId: o.assetId, time });
    }
  }
  return req;
}

const pool: HTMLCanvasElement[] = [];
function scratch(index: number, w: number, h: number) {
  let c = pool[index];
  if (!c) {
    c = pool[index] = canvasOf(w, h);
    if (index === 3) c.getContext('2d', { willReadFrequently: true });
  }
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, w, h);
  return { c, ctx };
}

function drawCover(ctx: CanvasRenderingContext2D, src: Drawable, w: number, h: number) {
  const [sw, sh] = dims(src);
  if (!sw || !sh) return;
  const f = Math.max(w / sw, h / sh);
  ctx.drawImage(src, (w - sw * f) / 2, (h - sh * f) / 2, sw * f, sh * f);
}

function drawBackground(ctx: CanvasRenderingContext2D, p: Project, src: Drawable | null | undefined, w: number, h: number) {
  ctx.fillStyle = p.bgColor;
  ctx.fillRect(0, 0, w, h);
  if (p.bgMode !== 'blur' || !src) return;
  const [sw, sh] = dims(src);
  if (!sw || !sh) return;
  if (p.blur <= 0) {
    drawCover(ctx, src, w, h);
    return;
  }
  const smallW = Math.max(8, Math.round(90 - p.blur * 0.72));
  const smallH = Math.max(8, Math.round(smallW * h / w));
  const a = scratch(3, smallW, smallH);
  a.ctx.imageSmoothingEnabled = true;
  a.ctx.imageSmoothingQuality = 'high';
  drawCover(a.ctx, src, smallW, smallH);

  // Separable box blur on a small canvas keeps the background consistent across browsers.
  const img = a.ctx.getImageData(0, 0, smallW, smallH);
  const radius = Math.max(1, Math.round(1 + p.blur / 35));
  blurData(img.data, smallW, smallH, radius);
  a.ctx.putImageData(img, 0, 0);

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(a.c, 0, 0, w, h);
  ctx.restore();
}

function blurData(data: Uint8ClampedArray, w: number, h: number, r: number) {
  const tmp = new Uint8ClampedArray(data.length);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let rr = 0, gg = 0, bb = 0, n = 0;
        for (let k = -r; k <= r; k++) {
          const xx = clamp(x + k, 0, w - 1);
          const i = (y * w + xx) * 4;
          rr += data[i]; gg += data[i + 1]; bb += data[i + 2]; n++;
        }
        const o = (y * w + x) * 4;
        tmp[o] = rr / n; tmp[o + 1] = gg / n; tmp[o + 2] = bb / n; tmp[o + 3] = 255;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let rr = 0, gg = 0, bb = 0, n = 0;
        for (let k = -r; k <= r; k++) {
          const yy = clamp(y + k, 0, h - 1);
          const i = (yy * w + x) * 4;
          rr += tmp[i]; gg += tmp[i + 1]; bb += tmp[i + 2]; n++;
        }
        const o = (y * w + x) * 4;
        data[o] = rr / n; data[o + 1] = gg / n; data[o + 2] = bb / n; data[o + 3] = 255;
      }
    }
  }
}

function drawVisual(
  ctx: CanvasRenderingContext2D, source: Drawable, v: Visual, local: number,
  w: number, h: number, main: boolean,
): Omit<Bounds, 'kind' | 'id'> {
  const [sw0, sh0] = dims(source);
  const tr = transformAt(v, local);
  if (!sw0 || !sh0) return { x: tr.x, y: tr.y, w: 0, h: 0 };
  const crop = clamp(v.crop, 0, 0.45);
  const sx = sw0 * crop, sy = sh0 * crop;
  const sw = sw0 * (1 - 2 * crop), sh = sh0 * (1 - 2 * crop);
  const rot = ((v.rotation % 360) + 360) % 360;
  const quarter = rot === 90 || rot === 270;
  const ew = quarter ? sh : sw, eh = quarter ? sw : sh;
  let dw: number, dh: number;
  if (main) {
    const f = v.fill ? Math.max(w / ew, h / eh) : Math.min(w / ew, h / eh);
    dw = sw * f * tr.scale;
    dh = sh * f * tr.scale;
  } else {
    dw = w * tr.scale;
    dh = dw * sh / sw;
  }
  const src = applyColor(source, v);
  ctx.save();
  ctx.globalAlpha *= clamp(tr.opacity, 0, 1);
  ctx.translate(tr.x * w, tr.y * h);
  ctx.rotate(v.rotation * Math.PI / 180);
  if (v.flip) ctx.scale(-1, 1);
  ctx.drawImage(src, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
  const angle = v.rotation * Math.PI / 180;
  const bw = Math.abs(dw * Math.cos(angle)) + Math.abs(dh * Math.sin(angle));
  const bh = Math.abs(dw * Math.sin(angle)) + Math.abs(dh * Math.cos(angle));
  return { x: tr.x, y: tr.y, w: bw / w, h: bh / h };
}

function fontString(s: TextStyle, size: number) {
  return `${s.bold ? 700 : 400} ${Math.max(1, size)}px "${s.font}", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`;
}

interface Glyph { ch: string; highlight: boolean; }

function glyphs(text: string): Glyph[] {
  const out: Glyph[] = [];
  let on = false;
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '{' && chars[i + 1] === '{') { on = true; i++; continue; }
    if (chars[i] === '}' && chars[i + 1] === '}') { on = false; i++; continue; }
    out.push({ ch: chars[i], highlight: on });
  }
  return out;
}

function wrap(ctx: CanvasRenderingContext2D, gs: Glyph[], maxWidth: number): Glyph[][] {
  const lines: Glyph[][] = [];
  let line: Glyph[] = [];
  let width = 0;
  for (const g of gs) {
    if (g.ch === '\n') {
      lines.push(line);
      line = [];
      width = 0;
      continue;
    }
    const cw = ctx.measureText(g.ch).width;
    if (line.length && width + cw > maxWidth) {
      // Prefer breaking at a space for Latin text.
      let space = -1;
      for (let i = line.length - 1; i > 0; i--) {
        if (line[i].ch === ' ') { space = i; break; }
      }
      if (space > 0 && /[a-zA-Z0-9]/.test(g.ch)) {
        lines.push(line.slice(0, space));
        line = line.slice(space + 1);
      } else {
        lines.push(line);
        line = [];
      }
      width = line.reduce((s, x) => s + ctx.measureText(x.ch).width, 0);
    }
    line.push(g);
    width += cw;
  }
  lines.push(line);
  return lines;
}

interface TextLayout {
  lines: Glyph[][];
  size: number;
  lineHeight: number;
  width: number;
  height: number;
  total: number;
}

function layoutText(ctx: CanvasRenderingContext2D, text: string, s: TextStyle, scale: number, maxWidth: number): TextLayout {
  const size = Math.max(1, s.size * scale);
  ctx.font = fontString(s, size);
  const gs = glyphs(text);
  const lines = wrap(ctx, gs, maxWidth);
  const lineHeight = size * 1.28;
  const width = Math.max(1, ...lines.map(l => l.reduce((sum, g) => sum + ctx.measureText(g.ch).width, 0)));
  return { lines, size, lineHeight, width, height: lines.length * lineHeight, total: gs.length };
}

/** Draw text centered horizontally; top is the upper edge. */
function paintText(
  ctx: CanvasRenderingContext2D, layout: TextLayout, s: TextStyle,
  cx: number, top: number, local: number, dur: number, opacity: number,
) {
  let alpha = opacity;
  let scale = 1;
  let dy = 0;
  let visible = Infinity;
  const progress = clamp(local / Math.max(0.01, dur), 0, 1);
  if (s.animation === 'fade') {
    alpha *= clamp(Math.min(local / 0.3, (dur - local) / 0.3), 0, 1);
  } else if (s.animation === 'pop') {
    const f = clamp(local / 0.25, 0, 1);
    scale = f < 0.7 ? 0.5 + (f / 0.7) * 0.62 : 1.12 - ((f - 0.7) / 0.3) * 0.12;
  } else if (s.animation === 'slide') {
    const f = clamp(local / 0.3, 0, 1);
    dy = (1 - f) * (1 - f) * layout.size;
    alpha *= f;
  } else if (s.animation === 'typewriter') {
    visible = Math.ceil(layout.total * clamp(local / Math.max(0.1, Math.min(dur * 0.7, layout.total * 0.09)), 0, 1));
  }
  const karaoke = s.animation === 'karaoke' ? Math.floor(layout.total * progress) : -1;

  ctx.save();
  ctx.globalAlpha *= clamp(alpha, 0, 1);
  const cy = top + layout.height / 2;
  ctx.translate(cx, cy + dy);
  ctx.scale(scale, scale);
  ctx.font = fontString(s, layout.size);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';

  if (s.background) {
    const pad = layout.size * 0.28;
    ctx.fillStyle = s.backgroundColor;
    const prev = ctx.globalAlpha;
    ctx.globalAlpha = prev * 0.72;
    const bw = layout.width + pad * 2, bh = layout.height + pad;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(-bw / 2, -bh / 2, bw, bh, pad * 0.6);
    else ctx.rect(-bw / 2, -bh / 2, bw, bh);
    ctx.fill();
    ctx.globalAlpha = prev;
  }

  let index = 0;
  layout.lines.forEach((line, li) => {
    const widths = line.map(g => ctx.measureText(g.ch).width);
    let x = -widths.reduce((a, b) => a + b, 0) / 2;
    const y = -layout.height / 2 + li * layout.lineHeight + layout.lineHeight / 2;
    // Draw all outlines first so they do not cover adjacent glyphs.
    for (let pass = 0; pass < 2; pass++) {
      let xx = x;
      for (let j = 0; j < line.length; j++) {
        const g = line[j];
        const gi = index + j;
        if (gi < visible) {
          if (pass === 0 && s.outline) {
            ctx.strokeStyle = s.outlineColor;
            ctx.lineWidth = Math.max(1, layout.size * 0.13);
            ctx.strokeText(g.ch, xx, y);
          } else if (pass === 1) {
            ctx.fillStyle = g.highlight || (karaoke >= 0 && gi <= karaoke) ? s.highlight : s.color;
            ctx.fillText(g.ch, xx, y);
          }
        }
        xx += widths[j];
      }
    }
    index += line.length + 1;
  });
  ctx.restore();
}

function drawMainClip(
  ctx: CanvasRenderingContext2D, p: Project, c: Clip, local: number,
  frame: Drawable | null | undefined, w: number, h: number,
) {
  drawBackground(ctx, p, frame, w, h);
  if (!frame) return null;
  return drawVisual(ctx, frame, c, local, w, h, true);
}

export function renderFrame(
  canvas: HTMLCanvasElement, p: Project, t: number,
  assets: Record<string, Asset>, provider: FrameProvider,
): Bounds[] {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width, h = canvas.height;
  const bounds: Bounds[] = [];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = p.bgColor;
  ctx.fillRect(0, 0, w, h);

  const reqs = requiredFrames(p, t, assets);
  const frames = new Map<string, Drawable | null | undefined>();
  for (const r of reqs) frames.set(r.key, provider(r));

  const tr = transitionInfo(p, t);
  const loc = clipAt(p, t);
  if (tr) {
    const f = tr.progress;
    const e = f * f * (3 - 2 * f);
    const A = scratch(0, w, h);
    const B = scratch(1, w, h);
    const ba = drawMainClip(A.ctx, p, tr.a, clamp(t - tr.aStart, 0, clipDuration(tr.a)), frames.get(tr.a.id), w, h);
    const bb = drawMainClip(B.ctx, p, tr.b, clamp(t - tr.bStart, 0, clipDuration(tr.b)), frames.get(tr.b.id), w, h);
    const type = tr.b.transition;
    ctx.save();
    if (type === 'fade') {
      ctx.drawImage(A.c, 0, 0);
      ctx.globalAlpha = e;
      ctx.drawImage(B.c, 0, 0);
    } else if (type === 'black' || type === 'white') {
      ctx.fillStyle = type === 'black' ? '#000' : '#fff';
      ctx.fillRect(0, 0, w, h);
      if (f < 0.5) {
        ctx.globalAlpha = 1 - f * 2;
        ctx.drawImage(A.c, 0, 0);
      } else {
        ctx.globalAlpha = (f - 0.5) * 2;
        ctx.drawImage(B.c, 0, 0);
      }
    } else if (type === 'slide') {
      ctx.drawImage(A.c, -w * e, 0);
      ctx.drawImage(B.c, w * (1 - e), 0);
    } else if (type === 'zoom') {
      ctx.drawImage(A.c, 0, 0);
      const s = 1.35 - 0.35 * e;
      ctx.globalAlpha = e;
      ctx.drawImage(B.c, (w - w * s) / 2, (h - h * s) / 2, w * s, h * s);
    } else if (type === 'wipe') {
      ctx.drawImage(A.c, 0, 0);
      ctx.beginPath();
      ctx.rect(0, 0, w * e, h);
      ctx.clip();
      ctx.drawImage(B.c, 0, 0);
    }
    ctx.restore();
    if (ba) bounds.push({ kind: 'clip', id: tr.a.id, ...ba });
    if (bb) bounds.push({ kind: 'clip', id: tr.b.id, ...bb });
  } else if (loc) {
    const b = drawMainClip(ctx, p, loc.clip, t - loc.start, frames.get(loc.clip.id), w, h);
    if (b) bounds.push({ kind: 'clip', id: loc.clip.id, ...b });
  }

  const refW = RATIOS[p.ratio][0];
  const scale = w / refW;

  const active = p.overlays.filter(o => t >= o.start && t < o.end);
  const drawOverlay = (o: Overlay) => {
    const local = t - o.start;
    if (o.kind === 'text') {
      const trf = transformAt(o, local);
      const layout = layoutText(ctx, o.text, o.style, scale * trf.scale, w * 0.9);
      ctx.save();
      ctx.translate(trf.x * w, trf.y * h);
      ctx.rotate(o.rotation * Math.PI / 180);
      paintText(ctx, layout, o.style, 0, -layout.height / 2, local, o.end - o.start, trf.opacity);
      ctx.restore();
      bounds.push({ kind: 'overlay', id: o.id, x: trf.x, y: trf.y, w: layout.width / w, h: layout.height / h });
    } else if (o.kind === 'mosaic') {
      const trf = transformAt(o, local);
      const mw = Math.max(2, w * trf.scale);
      const mh = mw;
      const x = trf.x * w - mw / 2, y = trf.y * h - mh / 2;
      const cells = 10;
      const m = scratch(4, cells, cells);
      m.ctx.drawImage(canvas, x, y, mw, mh, 0, 0, cells, cells);
      ctx.save();
      ctx.globalAlpha = trf.opacity;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(m.c, 0, 0, cells, cells, x, y, mw, mh);
      ctx.restore();
      bounds.push({ kind: 'overlay', id: o.id, x: trf.x, y: trf.y, w: mw / w, h: mh / h });
    } else {
      const frame = frames.get(o.id);
      if (frame) {
        const b = drawVisual(ctx, frame, o, local, w, h, false);
        bounds.push({ kind: 'overlay', id: o.id, ...b });
      }
    }
  };

  active.filter(o => o.kind === 'mosaic').forEach(drawOverlay);
  active.filter(o => o.kind === 'video' || o.kind === 'image').forEach(drawOverlay);

  const sub = p.subtitles.find(s => t >= s.start && t < s.end);
  if (sub) {
    const parts: { text: string; style: TextStyle }[] = [];
    if (sub.text.trim()) parts.push({ text: sub.text, style: p.subStyle });
    if (p.bilingual && sub.translation.trim()) parts.push({ text: sub.translation, style: p.transStyle });
    const layouts = parts.map(part => ({ ...part, layout: layoutText(ctx, part.text, part.style, scale, w * 0.9) }));
    const gap = 6 * scale;
    const totalH = layouts.reduce((s, l) => s + l.layout.height, 0) + Math.max(0, layouts.length - 1) * gap;
    let top = p.subY * h - totalH;
    const startTop = top;
    for (const l of layouts) {
      paintText(ctx, l.layout, l.style, w / 2, top, t - sub.start, sub.end - sub.start, 1);
      top += l.layout.height + gap;
    }
    if (layouts.length) {
      bounds.push({
        kind: 'subtitle', id: sub.id, x: 0.5, y: (startTop + totalH / 2) / h,
        w: Math.max(...layouts.map(l => l.layout.width)) / w, h: totalH / h,
      });
    }
  }
  active.filter(o => o.kind === 'text').forEach(drawOverlay);
  return bounds;
}
