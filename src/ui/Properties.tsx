import { useState } from 'react';
import { Diamond, FlipHorizontal2, RotateCw, Trash2 } from 'lucide-react';
import {
  audioDuration, clamp, clipDuration, duration, freeTrack, itemRange, MIN, RATIOS,
  setTransform, transformAt, uid,
  type AudioItem, type Clip, type Overlay, type Project, type Ratio, type Selection,
  type Subtitle, type TextStyle, type Transition, type Visual,
} from '../core/model';
import { FILTERS } from '../core/color';
import { Choices, Field, pct, sec, Slider, Toggle } from './common';
import { useEditor, type EditorStore } from './store';

export function editVisual(p: Project, s: Selection): Clip | Overlay | undefined {
  if (s.kind === 'clip') return p.clips.find(c => c.id === s.id);
  if (s.kind === 'overlay') return p.overlays.find(o => o.id === s.id);
  return undefined;
}

export function localTime(p: Project, s: Selection, t: number) {
  const [a, b] = itemRange(p, s);
  return clamp(t - a, 0, b - a);
}

export function TransformPanel({ store, s }: { store: EditorStore; s: Selection }) {
  useEditor(store);
  const p = store.project;
  const v = editVisual(p, s);
  if (!v) return null;
  const local = localTime(p, s, store.time);
  const tr = transformAt(v, local);
  const [a, b] = itemRange(p, s);
  const change = (fn: (v: Clip | Overlay) => void) => store.update(d => {
    const x = editVisual(d, s);
    if (x) fn(x);
  });
  const set = (patch: Partial<Pick<Visual, 'x' | 'y' | 'scale' | 'opacity'>>) =>
    change(x => setTransform(x, local, patch));
  const currentKey = v.keyframes.find(k => Math.abs(k.t - local) < 0.08);
  const isText = s.kind === 'overlay' && (v as Overlay).kind === 'text';
  const isMosaic = s.kind === 'overlay' && (v as Overlay).kind === 'mosaic';

  return <>
    <Slider store={store} label="缩放" value={tr.scale} min={0.05} max={s.kind === 'clip' ? 4 : 2} step={0.01} onChange={x => set({ scale: x })} format={pct} />
    <Slider store={store} label="水平位置" value={tr.x} min={-0.5} max={1.5} step={0.005} onChange={x => set({ x })} format={pct} />
    <Slider store={store} label="垂直位置" value={tr.y} min={-0.5} max={1.5} step={0.005} onChange={x => set({ y: x })} format={pct} />
    <Slider store={store} label="不透明度" value={tr.opacity} min={0} max={1} step={0.01} onChange={x => set({ opacity: x })} format={pct} />
    {!isMosaic && <div className="button-row">
      <button className="btn" onClick={() => change(x => { x.rotation = (x.rotation + 90) % 360; })}><RotateCw size={16} />旋转 90°</button>
      {!isText && <button className="btn" onClick={() => change(x => { x.flip = !x.flip; })}><FlipHorizontal2 size={16} />镜像</button>}
      <button className="btn" onClick={() => change(x => {
        x.x = 0.5; x.y = isText ? 0.4 : 0.5;
        x.scale = s.kind === 'clip' || isText ? 1 : 0.35;
        x.rotation = 0; x.flip = false; x.crop = 0; x.keyframes = [];
      })}>重置</button>
    </div>}
    {s.kind === 'clip' && <>
      <Slider store={store} label="边缘裁剪" value={v.crop} min={0} max={0.4} step={0.01} onChange={x => change(c => { c.crop = x; })} format={pct} />
      <Choices value={v.fill ? 'fill' : 'fit'} options={[{ value: 'fit', label: '完整显示' }, { value: 'fill', label: '铺满画面' }]}
        onChange={x => change(c => { c.fill = x === 'fill'; })} />
    </>}
    {s.kind === 'overlay' && !isMosaic && <Field label="快速定位">
      <div className="button-row">
        {[
          ['左上', 0, 0], ['右上', 1, 0], ['居中', 0.5, 0.5], ['左下', 0, 1], ['右下', 1, 1],
        ].map(([name, cx, cy]) => (
          <button key={String(name)} className="btn small" onClick={() => {
            const bound = store.engine?.bounds.find(bb => bb.id === s.id);
            const hw = (bound?.w || 0.2) / 2, hh = (bound?.h || 0.1) / 2;
            const x = cx === 0.5 ? 0.5 : cx === 0 ? hw + 0.03 : 1 - hw - 0.03;
            const y = cy === 0.5 ? 0.5 : cy === 0 ? hh + 0.03 : 1 - hh - 0.03;
            set({ x, y });
          }}>{name}</button>
        ))}
      </div>
    </Field>}
    <Field label={`关键帧${v.keyframes.length ? ` · ${v.keyframes.length}` : ''}`}>
      <div className="button-row">
        <button className={`btn ${currentKey ? 'active' : ''}`} onClick={() => change(x => {
          const existing = x.keyframes.findIndex(k => Math.abs(k.t - local) < 0.08);
          if (existing >= 0) {
            const cur = transformAt(x, local);
            x.keyframes.splice(existing, 1);
            if (!x.keyframes.length) Object.assign(x, { x: cur.x, y: cur.y, scale: cur.scale, opacity: cur.opacity });
          } else {
            const cur = transformAt(x, local);
            x.keyframes.push({ t: local, x: cur.x, y: cur.y, scale: cur.scale, opacity: cur.opacity });
            x.keyframes.sort((m, n) => m.t - n.t);
          }
        })}><Diamond size={15} />{currentKey ? '删除当前关键帧' : '添加关键帧'}</button>
        {v.keyframes.map((k, i) => (
          <button key={i} className="btn small" onClick={() => store.seek(Math.min(b - 0.001, a + k.t))}>◇ {k.t.toFixed(1)}s</button>
        ))}
      </div>
      <p className="hint">在不同时间添加关键帧，再调整位置、大小或透明度，即可生成动画。</p>
    </Field>
  </>;
}

export function ColorPanel({ store, s }: { store: EditorStore; s: Selection }) {
  useEditor(store);
  const v = editVisual(store.project, s);
  if (!v) return null;
  const change = (fn: (v: Clip | Overlay) => void) => store.update(d => {
    const x = editVisual(d, s);
    if (x) fn(x);
  });
  const asset = v && 'assetId' in v && v.assetId ? store.assets[v.assetId] : undefined;
  return <>
    <div className="filter-list">
      {FILTERS.map(f => (
        <button key={f.id} className={`filter-card ${v.filter === f.id ? 'active' : ''}`} onClick={() => change(x => { x.filter = f.id; })}>
          <span style={{
            backgroundImage: asset?.thumb ? `url(${asset.thumb})` : 'linear-gradient(135deg,#b89b72,#425b60)',
            filter: f.css,
          }} />
          {f.name}
        </button>
      ))}
    </div>
    <Slider store={store} label="亮度" value={v.brightness} min={-1} max={1} step={0.01} onChange={x => change(c => { c.brightness = x; })} format={pct} />
    <Slider store={store} label="对比度" value={v.contrast} min={-1} max={1} step={0.01} onChange={x => change(c => { c.contrast = x; })} format={pct} />
    <Slider store={store} label="饱和度" value={v.saturation} min={-1} max={1} step={0.01} onChange={x => change(c => { c.saturation = x; })} format={pct} />
    <Slider store={store} label="色温" value={v.warmth} min={-1} max={1} step={0.01} onChange={x => change(c => { c.warmth = x; })} format={pct} />
    {s.kind === 'clip' && <button className="btn wide" onClick={() => {
      store.update(d => {
        for (const c of d.clips) {
          c.filter = v.filter; c.brightness = v.brightness; c.contrast = v.contrast;
          c.saturation = v.saturation; c.warmth = v.warmth;
        }
      });
      store.toast('已应用到全部主轨道片段');
    }}>应用到全部片段</button>}
  </>;
}

export function AudioPanel({ store, s }: { store: EditorStore; s: Selection }) {
  useEditor(store);
  const p = store.project;
  const item = s.kind === 'clip' ? p.clips.find(c => c.id === s.id)
    : s.kind === 'audio' ? p.audios.find(a => a.id === s.id)
    : s.kind === 'overlay' ? p.overlays.find(o => o.id === s.id) : undefined;
  if (!item) return null;
  const [a, b] = itemRange(p, s);
  const len = b - a;
  const change = (fn: (x: Clip | AudioItem | Overlay) => void) => store.update(d => {
    const list: (Clip | AudioItem | Overlay)[] = s.kind === 'clip' ? d.clips : s.kind === 'audio' ? d.audios : d.overlays;
    const x = list.find(y => y.id === s.id);
    if (x) fn(x);
  });
  return <>
    <Slider store={store} label="音量" value={item.volume} min={0} max={2} step={0.01} onChange={v => change(x => { x.volume = v; })} format={pct} />
    {'fadeIn' in item && <>
      <Slider store={store} label="淡入" value={item.fadeIn} min={0} max={Math.min(5, len)} step={0.1} onChange={v => change(x => { (x as Clip).fadeIn = v; })} format={sec} />
      <Slider store={store} label="淡出" value={item.fadeOut} min={0} max={Math.min(5, len)} step={0.1} onChange={v => change(x => { (x as Clip).fadeOut = v; })} format={sec} />
    </>}
    <div className="button-row">
      <button className="btn" onClick={() => change(x => { x.volume = x.volume === 0 ? 1 : 0; })}>{item.volume === 0 ? '恢复声音' : '静音'}</button>
      {s.kind === 'clip' && <button className="btn" onClick={() => {
        const c = item as Clip;
        if (c.freeze) return;
        store.update(d => {
          const audio: AudioItem = {
            id: uid(), assetId: c.assetId, start: a, in: c.in, out: c.out, speed: c.speed,
            volume: c.volume || 1, fadeIn: c.fadeIn, fadeOut: c.fadeOut, track: 0, voice: false,
          };
          audio.track = freeTrack(d.audios, a, a + audioDuration(audio));
          d.audios.push(audio);
          const target = d.clips.find(x => x.id === c.id)!;
          target.volume = 0;
        });
        store.toast('原声已分离到音频轨道');
      }}>分离原声</button>}
    </div>
    {s.kind === 'audio' && <>
      <Field label="音频轨道">
        <Choices
          value={(item as AudioItem).track}
          options={Array.from({ length: Math.max(2, ...p.audios.map(x => x.track + 2)) }, (_, i) => ({ value: i, label: `轨道 ${i + 1}` }))}
          onChange={track => {
            const au = item as AudioItem;
            if (freeTrack(p.audios, au.start, au.start + audioDuration(au), track, au.id) !== track) {
              store.toast('该轨道的这段时间已有音频');
              return;
            }
            change(x => { (x as AudioItem).track = track; });
          }}
        />
      </Field>
      <Toggle label="这是人声配音" checked={(item as AudioItem).voice} onChange={v => change(x => { (x as AudioItem).voice = v; })} />
    </>}
    <Toggle label="说话时自动降低背景音乐" hint="根据字幕和配音自动压低音乐音量" checked={p.ducking}
      onChange={v => store.update(d => { d.ducking = v; })} />
  </>;
}

export function SpeedPanel({ store, s }: { store: EditorStore; s: Selection }) {
  useEditor(store);
  const p = store.project;
  const item = s.kind === 'clip' ? p.clips.find(c => c.id === s.id) : p.audios.find(a => a.id === s.id);
  if (!item) return null;
  const set = (speed: number) => store.update(d => {
    if (s.kind === 'clip') {
      const c = d.clips.find(x => x.id === s.id)!;
      const old = clipDuration(c);
      c.speed = speed;
      const ratio = clipDuration(c) / old;
      c.keyframes = c.keyframes.map(k => ({ ...k, t: k.t * ratio }));
    } else {
      const a = d.audios.find(x => x.id === s.id)!;
      a.speed = speed;
      a.track = freeTrack(d.audios, a.start, a.start + audioDuration(a), a.track, a.id);
    }
  });
  return <>
    <Choices value={item.speed} options={[0.25, 0.5, 1, 1.5, 2, 3, 4].map(v => ({ value: v, label: `${v}x` }))} onChange={set} />
    <Slider store={store} label="播放速度" value={item.speed} min={0.25} max={4} step={0.05} onChange={set} format={v => `${v.toFixed(2)}x`} />
    <p className="hint">当前时长 {(s.kind === 'clip' ? clipDuration(item as Clip) : audioDuration(item as AudioItem)).toFixed(2)} 秒。变速会同时改变声音的音调。</p>
  </>;
}

export const TRANSITIONS: { value: Transition; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'fade', label: '叠化' },
  { value: 'black', label: '闪黑' },
  { value: 'white', label: '闪白' },
  { value: 'slide', label: '滑动' },
  { value: 'zoom', label: '缩放' },
  { value: 'wipe', label: '擦除' },
];

export function TransitionPanel({ store, id }: { store: EditorStore; id: string }) {
  useEditor(store);
  const c = store.project.clips.find(x => x.id === id);
  if (!c) return null;
  return <>
    <Choices value={c.transition} options={TRANSITIONS} onChange={v => store.update(d => { d.clips.find(x => x.id === id)!.transition = v; })} />
    {c.transition !== 'none' && <Slider store={store} label="转场时长" value={c.transitionDuration} min={0.2} max={2} step={0.1}
      onChange={v => store.update(d => { d.clips.find(x => x.id === id)!.transitionDuration = v; })} format={sec} />}
    <button className="btn wide" onClick={() => {
      store.update(d => d.clips.forEach((x, i) => {
        if (i > 0) { x.transition = c.transition; x.transitionDuration = c.transitionDuration; }
      }));
      store.toast('已应用到全部转场');
    }}>应用到全部片段之间</button>
  </>;
}

export function CanvasPanel({ store }: { store: EditorStore }) {
  useEditor(store);
  const p = store.project;
  return <>
    <Field label="画面比例">
      <Choices value={p.ratio} options={(Object.keys(RATIOS) as Ratio[]).map(r => ({ value: r, label: r }))}
        onChange={r => store.update(d => { d.ratio = r; })} />
    </Field>
    <Field label="背景">
      <Choices value={p.bgMode} options={[{ value: 'blur', label: '模糊填充' }, { value: 'color', label: '纯色填充' }]}
        onChange={v => store.update(d => { d.bgMode = v; })} />
    </Field>
    {p.bgMode === 'blur'
      ? <Slider store={store} label="模糊程度" value={p.blur} min={0} max={100} onChange={v => store.update(d => { d.blur = v; })} />
      : <ColorInput label="背景颜色" value={p.bgColor} onChange={v => store.update(d => { d.bgColor = v; })} />}
  </>;
}

export function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <label className="color-input"><span>{label}</span><input type="color" value={value} onChange={e => onChange(e.target.value)} /></label>;
}

const FONTS = [
  { value: 'PingFang SC', label: '苹方' },
  { value: 'Songti SC', label: '宋体' },
  { value: 'Kaiti SC', label: '楷体' },
  { value: 'Hiragino Sans GB', label: '冬青黑体' },
  { value: 'Helvetica Neue', label: 'Helvetica' },
  { value: 'Georgia', label: 'Georgia' },
  { value: 'Courier New', label: '等宽字体' },
];

export function StyleEditor({ store, style, onChange }: {
  store: EditorStore; style: TextStyle; onChange: (patch: Partial<TextStyle>) => void;
}) {
  return <>
    <div className="two-col">
      <Field label="字体">
        <select value={style.font} onChange={e => onChange({ font: e.target.value })}>
          {FONTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
      </Field>
      <Field label="动画">
        <select value={style.animation} onChange={e => onChange({ animation: e.target.value as TextStyle['animation'] })}>
          <option value="none">无动画</option>
          <option value="fade">淡入淡出</option>
          <option value="pop">弹出</option>
          <option value="slide">上滑</option>
          <option value="typewriter">打字机</option>
          <option value="karaoke">逐字高亮</option>
        </select>
      </Field>
    </div>
    <Slider store={store} label="字号" value={style.size} min={20} max={200} onChange={v => onChange({ size: v })} />
    <div className="color-grid">
      <ColorInput label="文字" value={style.color} onChange={v => onChange({ color: v })} />
      <ColorInput label="描边" value={style.outlineColor} onChange={v => onChange({ outlineColor: v })} />
      <ColorInput label="高亮" value={style.highlight} onChange={v => onChange({ highlight: v })} />
      <ColorInput label="底色" value={style.backgroundColor} onChange={v => onChange({ backgroundColor: v })} />
    </div>
    <Toggle label="加粗" checked={style.bold} onChange={v => onChange({ bold: v })} />
    <Toggle label="文字描边" checked={style.outline} onChange={v => onChange({ outline: v })} />
    <Toggle label="文字背景" checked={style.background} onChange={v => onChange({ background: v })} />
    <p className="hint">用双层花括号包住文字，例如 {'{{重点}}'}，可以单独高亮这些字。</p>
  </>;
}

export function TimeFields({ store, s }: { store: EditorStore; s: Selection }) {
  useEditor(store);
  const p = store.project;
  const [a, b] = itemRange(p, s);
  const total = duration(p);
  if (s.kind === 'clip') return null;

  const update = (start: number, end: number) => store.update(d => {
    if (s.kind === 'audio') {
      const au = d.audios.find(x => x.id === s.id)!;
      au.start = Math.max(0, start);
      au.track = freeTrack(d.audios, au.start, au.start + audioDuration(au), au.track, au.id);
    } else {
      const list = s.kind === 'overlay' ? d.overlays : d.subtitles;
      const x = list.find(y => y.id === s.id)!;
      x.start = clamp(start, 0, Math.max(0, total - MIN));
      x.end = clamp(end, x.start + MIN, Math.max(x.start + MIN, total));
      if (s.kind === 'overlay') {
        const o = x as Overlay;
        if (o.kind === 'video' && o.assetId) {
          const asset = store.assets[o.assetId];
          if (asset) o.end = Math.min(o.end, o.start + asset.duration - o.in);
        }
      }
    }
  });

  return <div className="two-col">
    <Field label="开始时间（秒）">
      <NumberInput value={a} onCommit={v => update(v, s.kind === 'audio' ? b : Math.max(b, v + MIN))} />
    </Field>
    {s.kind !== 'audio' && <Field label="结束时间（秒）">
      <NumberInput value={b} onCommit={v => update(a, v)} />
    </Field>}
  </div>;
}

export function NumberInput({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  return <input
    className="input" type="number" inputMode="decimal" step="0.1"
    key={value.toFixed(2)}
    defaultValue={value.toFixed(2)}
    onBlur={e => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && Math.abs(v - value) > 0.001) onCommit(v);
    }}
    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
  />;
}

export function TextPanel({ store, id }: { store: EditorStore; id: string }) {
  useEditor(store);
  const [tab, setTab] = useState<'content' | 'style'>('content');
  const o = store.project.overlays.find(x => x.id === id);
  if (!o) return null;
  const change = (fn: (o: Overlay) => void) => store.update(d => {
    const x = d.overlays.find(y => y.id === id);
    if (x) fn(x);
  });
  return <>
    <Choices value={tab} options={[{ value: 'content', label: '内容与时间' }, { value: 'style', label: '文字样式' }]} onChange={setTab} />
    {tab === 'content' ? <>
      <textarea className="input text-area" value={o.text} rows={3}
        onFocus={() => store.begin()} onBlur={() => store.end()}
        onChange={e => change(x => { x.text = e.target.value; })} />
      <TimeFields store={store} s={{ kind: 'overlay', id }} />
      <button className="btn wide" onClick={() => change(x => { x.start = 0; x.end = duration(store.project); })}>铺满整个视频</button>
    </> : <StyleEditor store={store} style={o.style} onChange={patch => change(x => { Object.assign(x.style, patch); })} />}
  </>;
}

export function SubtitleEdit({ store, sub }: { store: EditorStore; sub: Subtitle }) {
  useEditor(store);
  const s = store.project.subtitles.find(x => x.id === sub.id);
  if (!s) return null;
  return <>
    <textarea className="input" rows={2} value={s.text} aria-label="字幕原文"
      onFocus={() => store.begin()} onBlur={() => store.end()}
      onChange={e => store.update(d => { d.subtitles.find(x => x.id === s.id)!.text = e.target.value; })} />
    {store.project.bilingual && <textarea className="input translation" rows={2} value={s.translation} placeholder="输入译文" aria-label="字幕译文"
      onFocus={() => store.begin()} onBlur={() => store.end()}
      onChange={e => store.update(d => { d.subtitles.find(x => x.id === s.id)!.translation = e.target.value; })} />}
  </>;
}

export function DeleteButton({ onClick }: { onClick: () => void }) {
  return <button className="icon-btn danger" aria-label="删除" onClick={onClick}><Trash2 size={17} /></button>;
}
