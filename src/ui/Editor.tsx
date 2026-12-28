import { useEffect, useRef, useState } from 'react';
import {
  Trash2,
  ArrowLeft, ArrowRight, AudioLines, Captions, ChevronLeft, ChevronRight, Copy,
  Crop, Film, Grid3x3, ImagePlus, Maximize, Mic, Music, Palette, Pause, Play,
  Redo2, Scissors, SlidersHorizontal, Snowflake, Sticker, Type, Undo2, Volume2,
  Gauge, Blend, WandSparkles, FolderOpen, MoreHorizontal, Minimize,
} from 'lucide-react';
import { monoAudio } from '../core/audio';
import { releaseMedia, saveGeneratedImage } from '../core/media';
import { renderStill } from '../core/exporter';
import {
  audioDuration, clamp, clipAt, clipDuration, cutRange, duration, fmt, freeTrack,
  itemRange, makeOverlay, RATIOS, removeItem, setTransform, splitItem, starts,
  transformAt, uid, type AudioItem, type Clip, type Overlay, type Project, type Selection,
} from '../core/model';
import { PreviewEngine } from '../core/preview';
import { Choices, errorText, Panel, Progress, Sheet, Toggle } from './common';
import { ExportSheet } from './ExportSheet';
import { importInto, MediaPanel, RecorderSheet } from './MediaPanels';
import {
  AudioPanel, CanvasPanel, ColorPanel, editVisual, localTime, SpeedPanel,
  TextPanel, TimeFields, TransformPanel, TransitionPanel,
} from './Properties';
import { useEditor, type EditorStore } from './store';
import { SubtitlePanel } from './Subtitles';
import { Timeline } from './Timeline';

type PanelName =
  | 'media' | 'transform' | 'color' | 'audio' | 'speed' | 'transition'
  | 'canvas' | 'text' | 'subtitles' | 'timing' | 'smart' | null;

type ImportMode = 'main' | 'audio' | 'overlay' | 'library';

export function Editor({ store, onBack }: { store: EditorStore; onBack: () => void }) {
  useEditor(store);
  const p = store.project;
  const [panel, setPanel] = useState<PanelName>(null);
  const [exporting, setExporting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [addMenu, setAddMenu] = useState(false);
  const [more, setMore] = useState(false);
  const [safe, setSafe] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const importMode = useRef<ImportMode>('main');
  const [stage, setStage] = useState({ w: 390, h: 300 });
  const [, setFrameTick] = useState(0);

  useEffect(() => {
    const engine = new PreviewEngine(store.project);
    store.engine = engine;
    let lastUpdate = 0;
    engine.onTime = t => {
      const now = performance.now();
      if (!engine.playing || now - lastUpdate > 50) {
        lastUpdate = now;
        store.setTime(t);
      }
    };
    engine.onPlaying = playing => { store.playing = playing; store.emit(); };
    engine.time = store.time;
    engine.attach(canvasRef.current);
    engine.setProject(store.project, store.assets);
    const hidden = () => {
      if (document.visibilityState === 'hidden') {
        engine.pause();
        void store.flush();
      }
    };
    document.addEventListener('visibilitychange', hidden);
    const pagehide = () => { void store.flush(); };
    window.addEventListener('pagehide', pagehide);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', pagehide);
      engine.dispose();
      store.engine = null;
      store.playing = false;
      void store.flush().then(() => releaseMedia());
    };
  }, [store]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fullscreen]);

  const total = duration(p);
  const sel = store.selection;
  const [rw, rh] = RATIOS[p.ratio];
  const fit = Math.min((stage.w - 24) / rw, (stage.h - 16) / rh);
  const viewW = Math.max(1, Math.floor(rw * fit));
  const viewH = Math.max(1, Math.floor(rh * fit));

  const pick = (mode: ImportMode) => {
    importMode.current = mode;
    setAddMenu(false);
    const input = fileRef.current;
    if (!input) return;
    input.accept = mode === 'audio' ? 'audio/*,.mp3,.wav,.m4a,.aac' : mode === 'library' ? 'video/*,image/*,audio/*' : 'video/*,image/*';
    input.click();
  };

  const onFiles = async (files: File[]) => {
    if (!files.length) return;
    store.engine?.pause();
    setBusy('正在导入素材');
    try {
      const mode = importMode.current;
      await importInto(store, files, mode, setBusy);
      if (mode === 'overlay' && store.selection) setPanel('transform');
    } finally {
      setBusy(null);
    }
  };

  const currentClipSelection = (): Selection | null => {
    const loc = clipAt(p, Math.min(store.time, Math.max(0, total - 0.001)));
    return loc ? { kind: 'clip', id: loc.clip.id } : null;
  };

  const ensureClip = (): Selection | null => {
    if (sel?.kind === 'clip') return sel;
    const s = currentClipSelection();
    if (s) store.select(s);
    else store.toast('请先添加视频或照片');
    return s;
  };

  const openForClip = (name: PanelName) => {
    const s = ensureClip();
    if (s) setPanel(name);
  };

  const split = () => {
    const s = sel || currentClipSelection();
    if (!s) return;
    const [a, b] = itemRange(p, s);
    if (store.time - a < 0.1 || b - store.time < 0.1) {
      store.toast('请将播放头移到片段内部再分割');
      return;
    }
    let result: Selection | null = null;
    store.update(d => { result = splitItem(d, s, store.time, store.assets); });
    if (result) store.select(result);
  };

  const duplicate = () => {
    if (!sel) return;
    store.update(d => {
      const id = uid();
      if (sel.kind === 'clip') {
        const i = d.clips.findIndex(c => c.id === sel.id);
        d.clips.splice(i + 1, 0, { ...structuredClone(d.clips[i]), id });
      } else if (sel.kind === 'audio') {
        const a = d.audios.find(x => x.id === sel.id)!;
        const copy = { ...structuredClone(a), id };
        copy.start = a.start + audioDuration(a);
        copy.track = freeTrack(d.audios, copy.start, copy.start + audioDuration(copy));
        d.audios.push(copy);
      } else if (sel.kind === 'overlay') {
        const o = d.overlays.find(x => x.id === sel.id)!;
        d.overlays.push({ ...structuredClone(o), id });
      } else {
        const s = d.subtitles.find(x => x.id === sel.id)!;
        const len = s.end - s.start;
        d.subtitles.push({ ...s, id, start: s.end, end: Math.min(Math.max(s.end + 0.1, total), s.end + len) });
      }
      queueMicrotask(() => store.select({ kind: sel.kind, id }));
    });
  };

  const remove = () => {
    if (!sel) return;
    store.update(d => removeItem(d, sel));
    store.select(null);
    setPanel(null);
  };

  const moveClip = (dir: -1 | 1) => {
    if (sel?.kind !== 'clip') return;
    store.update(d => {
      const i = d.clips.findIndex(c => c.id === sel.id);
      const j = i + dir;
      if (j < 0 || j >= d.clips.length) return;
      [d.clips[i], d.clips[j]] = [d.clips[j], d.clips[i]];
    });
  };

  const freeze = async () => {
    const loc = clipAt(p, store.time);
    if (!loc) return;
    store.engine?.pause();
    setBusy('正在生成定格画面');
    try {
      const { Reader, loadMedia, canvasOf, dims } = await import('./../core/media');
      const c = loc.clip;
      const a = store.assets[c.assetId];
      let frame: HTMLCanvasElement;
      if (a.kind === 'image') {
        const m = await loadMedia(a.id, 'image');
        frame = canvasOf(a.width, a.height);
        frame.getContext('2d')!.drawImage(m.image!, 0, 0, a.width, a.height);
      } else {
        const r = await new Reader((await loadMedia(a.id)).blob).init();
        try {
          const { sourceTime } = await import('../core/model');
          const f = await r.canvasSink(1920)!.getCanvas(r.offset + sourceTime(c, store.time - loc.start, a));
          if (!f) throw new Error('无法读取当前画面');
          const [w, h] = dims(f.canvas);
          frame = canvasOf(w, h);
          frame.getContext('2d')!.drawImage(f.canvas, 0, 0);
        } finally {
          r.dispose();
        }
      }
      const img = await saveGeneratedImage(frame, '定格画面.jpg');
      store.addAsset(img);
      const id = uid();
      store.update(d => {
        d.assets.push(img.id);
        const t = store.time;
        const current = clipAt(d, t);
        if (!current) return;
        let index = current.index;
        const end = current.start + clipDuration(current.clip);
        if (t - current.start >= 0.1 && end - t >= 0.1) {
          splitItem(d, { kind: 'clip', id: current.clip.id }, t, store.assets);
          index = current.index + 1;
        } else if (t - current.start >= 0.1) {
          index = current.index + 1;
        }
        const frozen: Clip = {
          ...structuredClone(c), id, assetId: img.id, in: 0, out: 2,
          speed: 1, freeze: false, volume: 0, transition: 'none', keyframes: [],
          fadeIn: 0, fadeOut: 0,
        };
        d.clips.splice(index, 0, frozen);
        // Shift subsequent overlays and audio to preserve synchronization.
        for (const o of d.overlays) {
          if (o.start >= t) { o.start += 2; o.end += 2; }
          else if (o.end > t) o.end += 2;
        }
        for (const au of d.audios) if (au.start >= t) au.start += 2;
        for (const s of d.subtitles) {
          if (s.start >= t) { s.start += 2; s.end += 2; }
        }
      });
      store.select({ kind: 'clip', id });
      store.toast('已插入 2 秒定格画面');
    } catch (e) {
      store.toast(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const addText = () => {
    if (!total) { store.toast('请先添加视频或照片'); return; }
    const o = makeOverlay(p, 'text', store.time);
    store.update(d => { d.overlays.push(o); });
    store.select({ kind: 'overlay', id: o.id });
    setPanel('text');
  };

  const addMosaic = () => {
    if (!total) { store.toast('请先添加视频或照片'); return; }
    const o = makeOverlay(p, 'mosaic', store.time);
    store.update(d => { d.overlays.push(o); });
    store.select({ kind: 'overlay', id: o.id });
    setPanel('transform');
  };

  // Preview gestures: drag, pinch to scale, and snap to center.
  const gesture = useRef<{
    pointers: Map<number, { x: number; y: number }>;
    target: Selection | null;
    origin: { x: number; y: number };
    initial: { x: number; y: number; scale: number };
    distance: number;
    changed: boolean;
  } | null>(null);

  const pointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (gesture.current) {
      gesture.current.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const pts = [...gesture.current.pointers.values()];
      if (pts.length === 2) {
        gesture.current.distance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const t = gesture.current.target;
        if (t && t.kind !== 'subtitle') {
          const v = editVisual(store.project, t);
          if (v) gesture.current.initial = { ...transformAt(v, localTime(store.project, t, store.time)) };
        }
      }
      return;
    }

    const bounds = store.engine?.bounds || [];
    const hit = [...bounds].reverse().find(b =>
      Math.abs(x - b.x) <= b.w / 2 && Math.abs(y - b.y) <= b.h / 2);
    let target: Selection | null = hit ? { kind: hit.kind, id: hit.id } : null;

    // Prefer the currently selected item if the touch is inside it.
    if (sel) {
      const current = bounds.find(b => b.id === sel.id && b.kind === sel.kind);
      if (current && Math.abs(x - current.x) <= current.w / 2 && Math.abs(y - current.y) <= current.h / 2) {
        target = sel;
      }
    }
    if (target) store.select(target);
    let initial = { x: 0.5, y: store.project.subY, scale: 1 };
    if (target && target.kind !== 'subtitle') {
      const v = editVisual(p, target);
      if (v) initial = { ...transformAt(v, localTime(p, target, store.time)) };
    }
    gesture.current = {
      pointers: new Map([[e.pointerId, { x: e.clientX, y: e.clientY }]]),
      target, origin: { x: e.clientX, y: e.clientY }, initial, distance: 0, changed: false,
    };
  };

  const pointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || !g.pointers.has(e.pointerId)) return;
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!g.target) return;
    const dx = (e.clientX - g.origin.x) / viewW;
    const dy = (e.clientY - g.origin.y) / viewH;
    if (!g.changed) {
      if (Math.hypot(e.clientX - g.origin.x, e.clientY - g.origin.y) < 4) return;
      g.changed = true;
      store.engine?.pause();
      store.begin();
    }
    const target = g.target;
    if (target.kind === 'subtitle') {
      store.update(d => { d.subY = clamp(g.initial.y + dy, 0.05, 1); });
      return;
    }
    let x = g.initial.x + dx;
    let y = g.initial.y + dy;
    let scale = g.initial.scale;
    if (g.pointers.size >= 2) {
      const pts = [...g.pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (g.distance > 0) scale = clamp(g.initial.scale * dist / g.distance, 0.05, 4);
      const v = editVisual(store.project, target);
      if (v) {
        const cur = transformAt(v, localTime(store.project, target, store.time));
        x = cur.x; y = cur.y;
      }
    }
    if (Math.abs(x - 0.5) < 0.012) x = 0.5;
    if (Math.abs(y - 0.5) < 0.012) y = 0.5;
    store.update(d => {
      const v = editVisual(d, target);
      if (v) setTransform(v, localTime(d, target, store.time), { x, y, scale });
    });
  };

  const pointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g) return;
    g.pointers.delete(e.pointerId);
    if (g.pointers.size === 0) {
      if (g.changed) store.end();
      gesture.current = null;
    } else {
      // Rebase the remaining pointer to avoid jumps after pinching.
      const remaining = [...g.pointers.values()][0];
      g.origin = { ...remaining };
      g.distance = 0;
      if (g.target && g.target.kind !== 'subtitle') {
        const v = editVisual(store.project, g.target);
        if (v) g.initial = { ...transformAt(v, localTime(store.project, g.target, store.time)) };
      }
    }
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); store.engine?.toggle(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo(); else store.undo();
      }
      if (e.key === 'Delete' || e.key === 'Backspace') remove();
      if (e.key === 'ArrowLeft') store.seek(store.time - 1 / 30);
      if (e.key === 'ArrowRight') store.seek(store.time + 1 / 30);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const selectedBounds = sel ? store.engine?.bounds.find(b => b.id === sel.id && b.kind === sel.kind) : undefined;

  const editSelection = (s: Selection) => {
    if (s.kind === 'subtitle') setPanel('subtitles');
    else if (s.kind === 'audio') setPanel('audio');
    else if (s.kind === 'overlay') {
      const o = p.overlays.find(x => x.id === s.id);
      setPanel(o?.kind === 'text' ? 'text' : 'transform');
    } else setPanel('transform');
  };

  const back = async () => {
    store.engine?.pause();
    try {
      if (store.project.clips.length && !store.project.customCover) {
        const c = await renderStill(store.project, store.assets, Math.min(0.2, duration(store.project) / 2), 240);
        const cover = c.toDataURL('image/jpeg', 0.7);
        if (cover !== store.project.cover) {
          store.project = { ...store.project, cover };
          // Persist the cover without adding an undo step.
          const { saveProject } = await import('../core/db');
          await store.flush();
          await saveProject(store.project);
        }
      }
    } catch (e) {
      console.warn(e);
    }
    await store.flush();
    onBack();
  };

  const selectedClip = sel?.kind === 'clip' ? p.clips.find(c => c.id === sel.id) : undefined;
  const selectedOverlay = sel?.kind === 'overlay' ? p.overlays.find(o => o.id === sel.id) : undefined;

  const tool = (icon: React.ReactNode, label: string, action: () => void, danger = false) => (
    <button className={`tool ${danger ? 'danger' : ''}`} key={label} onClick={action}>{icon}<span>{label}</span></button>
  );

  let panelContent: React.ReactNode = null;
  let panelTitle = '';
  switch (panel) {
    case 'media': panelTitle = '媒体素材'; panelContent = <MediaPanel store={store} pick={pick} />; break;
    case 'transform':
      panelTitle = selectedOverlay?.kind === 'mosaic' ? '马赛克' : '画面调整';
      panelContent = sel && <TransformPanel store={store} s={sel} />; break;
    case 'color': panelTitle = '滤镜与调色'; panelContent = sel && <ColorPanel store={store} s={sel} />; break;
    case 'audio':
      panelTitle = '声音';
      panelContent = sel ? <AudioPanel store={store} s={sel} /> : null; break;
    case 'speed': panelTitle = '变速'; panelContent = sel && <SpeedPanel store={store} s={sel} />; break;
    case 'transition':
      panelTitle = '转场';
      panelContent = selectedClip && <TransitionPanel store={store} id={selectedClip.id} />; break;
    case 'canvas': panelTitle = '画布与背景'; panelContent = <CanvasPanel store={store} />; break;
    case 'text': panelTitle = '文字'; panelContent = selectedOverlay && <TextPanel store={store} id={selectedOverlay.id} />; break;
    case 'subtitles': panelTitle = '字幕'; panelContent = <SubtitlePanel store={store} />; break;
    case 'timing':
      panelTitle = '时间';
      panelContent = sel && <>
        <TimeFields store={store} s={sel} />
        {selectedOverlay && selectedOverlay.kind !== 'video' && <button className="btn wide" onClick={() => store.update(d => {
          const o = d.overlays.find(x => x.id === selectedOverlay.id)!;
          o.start = 0; o.end = duration(d);
        })}>铺满整个视频</button>}
        {selectedOverlay && <LayerControls store={store} overlay={selectedOverlay} />}
      </>; break;
    case 'smart': panelTitle = '智能剪辑'; panelContent = <SmartPanel store={store} />; break;
  }

  return (
    <div className={`editor ${fullscreen ? 'fullscreen' : ''}`}>
      <header className="editor-top">
        <button className="icon-btn" aria-label="返回首页" onClick={back}><ChevronLeft size={23} /></button>
        <div className="editor-title">
          <button onClick={() => {
            const name = window.prompt('作品名称', p.name);
            if (name?.trim()) store.update(d => { d.name = name.trim(); });
          }}>{p.name}</button>
          <small>{store.saving === 'saved' ? '已保存到本机' : store.saving === 'saving' ? '正在保存…' : '保存失败'}</small>
        </div>
        <button className="icon-btn" aria-label="更多" onClick={() => setMore(true)}><MoreHorizontal size={21} /></button>
        <button className="export-btn" onClick={() => { store.engine?.pause(); setExporting(true); }}>导出</button>
      </header>

      <div className="stage" ref={stageRef}>
        <div className="preview-frame" style={{ width: viewW, height: viewH }}
          onPointerDown={pointerDown} onPointerMove={pointerMove}
          onPointerUp={pointerUp} onPointerCancel={pointerUp}
          onWheel={e => {
            if (!sel || sel.kind === 'subtitle' || sel.kind === 'audio') return;
            const s = sel;
            store.update(d => {
              const v = editVisual(d, s);
              if (v) {
                const local = localTime(d, s, store.time);
                setTransform(v, local, { scale: clamp(transformAt(v, local).scale * (e.deltaY < 0 ? 1.05 : 0.95), 0.05, 4) });
              }
            });
          }}>
          <canvas ref={canvasRef} />
          {!p.clips.length && <button className="preview-empty" onPointerDown={e => e.stopPropagation()} onClick={() => pick('main')}>
            <Film size={34} strokeWidth={1.2} /><span>导入视频或照片</span><small>素材仅保存在这台设备上</small>
          </button>}
          {selectedBounds && !store.playing && <div className="selection-box" style={{
            left: `${(selectedBounds.x - selectedBounds.w / 2) * 100}%`,
            top: `${(selectedBounds.y - selectedBounds.h / 2) * 100}%`,
            width: `${selectedBounds.w * 100}%`,
            height: `${selectedBounds.h * 100}%`,
          }} />}
          {safe && <div className="safe-area"><div /></div>}
        </div>
      </div>

      <div className="transport">
        <div className="timecode"><b>{fmt(store.time, true)}</b><span> / {fmt(total, true)}</span></div>
        <div className="transport-center">
          <button className="icon-btn" aria-label="上一帧" onClick={() => store.seek(store.time - 1 / 30)}><ChevronLeft size={18} /></button>
          <button className="play-btn" aria-label={store.playing ? '暂停' : '播放'} onClick={() => store.engine?.toggle()}>
            {store.playing ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
          </button>
          <button className="icon-btn" aria-label="下一帧" onClick={() => store.seek(store.time + 1 / 30)}><ChevronRight size={18} /></button>
        </div>
        <div className="transport-right">
          <button className="icon-btn" aria-label="撤销" disabled={!store.canUndo} onClick={() => store.undo()}><Undo2 size={18} /></button>
          <button className="icon-btn" aria-label="重做" disabled={!store.canRedo} onClick={() => store.redo()}><Redo2 size={18} /></button>
          <button className="icon-btn" aria-label="全屏预览" onClick={() => setFullscreen(f => !f)}>
            {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
        </div>
      </div>

      <div className="editor-bottom">
        {panel && panelContent ? (
          <Panel title={panelTitle} onClose={() => { store.end(); setPanel(null); }}>{panelContent}</Panel>
        ) : (
          <Timeline store={store} onAdd={() => setAddMenu(true)}
            onTransition={id => { store.select({ kind: 'clip', id }); setPanel('transition'); }}
            onEdit={editSelection} />
        )}
      </div>

      <nav className="toolbar">
        {sel ? <>
          <button className="tool deselect" onClick={() => { store.select(null); setPanel(null); }}><ChevronLeft size={20} /><span>返回</span></button>
          {tool(<Scissors size={20} />, '分割', split)}
          {sel.kind === 'clip' && <>
            {tool(<Gauge size={20} />, '变速', () => setPanel('speed'))}
            {tool(<Volume2 size={20} />, '声音', () => setPanel('audio'))}
            {tool(<Crop size={20} />, '画面', () => setPanel('transform'))}
            {tool(<Palette size={20} />, '滤镜', () => setPanel('color'))}
            {p.clips[0]?.id !== sel.id && tool(<Blend size={20} />, '转场', () => setPanel('transition'))}
            {tool(<Snowflake size={20} />, '定格', freeze)}
            {tool(<ArrowLeft size={20} />, '前移', () => moveClip(-1))}
            {tool(<ArrowRight size={20} />, '后移', () => moveClip(1))}
          </>}
          {sel.kind === 'audio' && <>
            {tool(<Volume2 size={20} />, '声音', () => setPanel('audio'))}
            {tool(<Gauge size={20} />, '变速', () => setPanel('speed'))}
          </>}
          {selectedOverlay?.kind === 'text' && tool(<Type size={20} />, '编辑文字', () => setPanel('text'))}
          {selectedOverlay && <>
            {tool(<Crop size={20} />, '调整', () => setPanel('transform'))}
            {(selectedOverlay.kind === 'image' || selectedOverlay.kind === 'video') &&
              tool(<Palette size={20} />, '滤镜', () => setPanel('color'))}
            {selectedOverlay.kind === 'video' && tool(<Volume2 size={20} />, '声音', () => setPanel('audio'))}
          </>}
          {sel.kind === 'subtitle' && tool(<Captions size={20} />, '编辑字幕', () => setPanel('subtitles'))}
          {sel.kind !== 'clip' && tool(<SlidersHorizontal size={20} />, '时间', () => setPanel('timing'))}
          {tool(<Copy size={20} />, '复制', duplicate)}
          {tool(<Trash2 size={20} />, '删除', remove, true)}
        </> : <>
          {tool(<FolderOpen size={20} />, '素材', () => setPanel('media'))}
          {tool(<Scissors size={20} />, '剪辑', () => { const s = ensureClip(); if (s) store.select(s); })}
          {tool(<Music size={20} />, '音乐', () => pick('audio'))}
          {tool(<Mic size={20} />, '配音', () => {
            if (!total) { store.toast('请先添加视频或照片'); return; }
            setRecording(true);
          })}
          {tool(<Type size={20} />, '文字', addText)}
          {tool(<Captions size={20} />, '字幕', () => setPanel('subtitles'))}
          {tool(<Sticker size={20} />, '贴图', () => {
            if (!total) { store.toast('请先添加视频或照片'); return; }
            pick('overlay');
          })}
          {tool(<Palette size={20} />, '滤镜', () => openForClip('color'))}
          {tool(<Crop size={20} />, '画布', () => setPanel('canvas'))}
          {tool(<Grid3x3 size={20} />, '马赛克', addMosaic)}
          {tool(<WandSparkles size={20} />, '智能', () => setPanel('smart'))}
        </>}
      </nav>

      <input ref={fileRef} type="file" multiple hidden onChange={e => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        void onFiles(files);
      }} />

      {addMenu && <Sheet title="添加内容" onClose={() => setAddMenu(false)}>
        <div className="menu-grid">
          <button onClick={() => pick('main')}><Film size={24} /><span>视频或照片</span></button>
          <button onClick={() => pick('audio')}><AudioLines size={24} /><span>音乐与音频</span></button>
          <button onClick={() => { if (!total) { store.toast('请先添加视频或照片'); return; } pick('overlay'); }}><ImagePlus size={24} /><span>贴图与画中画</span></button>
          <button onClick={() => { setAddMenu(false); setPanel('media'); }}><FolderOpen size={24} /><span>已导入素材</span></button>
        </div>
      </Sheet>}

      {more && <Sheet title="更多选项" onClose={() => setMore(false)}>
        <Toggle label="显示安全区域" hint="预览短视频平台界面可能遮挡的区域，不会影响导出" checked={safe} onChange={setSafe} />
        <button className="btn wide" onClick={async () => {
          try {
            const c = await renderStill(p, store.assets, Math.min(store.time, Math.max(0, total - 0.001)), 240);
            store.update(d => { d.cover = c.toDataURL('image/jpeg', 0.75); d.customCover = true; });
            setMore(false);
            store.toast('已将当前画面设为封面');
          } catch (e) { store.toast(errorText(e)); }
        }}>将当前画面设为作品封面</button>
        <button className="btn wide" onClick={() => { setMore(false); setPanel('canvas'); }}>画布与背景</button>
      </Sheet>}

      {exporting && <ExportSheet store={store} onClose={() => setExporting(false)} />}
      {recording && <RecorderSheet store={store} onClose={() => setRecording(false)} />}
      {busy && <div className="busy"><div className="spinner" /><span>{busy}</span></div>}
    </div>
  );
}


function LayerControls({ store, overlay }: { store: EditorStore; overlay: Overlay }) {
  const move = (dir: number) => store.update(d => {
    const i = d.overlays.findIndex(o => o.id === overlay.id);
    const j = i + dir;
    if (j >= 0 && j < d.overlays.length) [d.overlays[i], d.overlays[j]] = [d.overlays[j], d.overlays[i]];
  });
  return <div className="button-row">
    <button className="btn" onClick={() => move(1)}>上移一层</button>
    <button className="btn" onClick={() => move(-1)}>下移一层</button>
  </div>;
}

function SmartPanel({ store }: { store: EditorStore }) {
  useEditor(store);
  const [threshold, setThreshold] = useState(-38);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const p = store.project;

  const removeSilence = async () => {
    if (!p.clips.length) return;
    setBusy(true);
    store.engine?.pause();
    try {
      const snapshot = structuredClone(store.project);
      const audio = await monoAudio(snapshot, store.assets, 'all', setProgress);
      const rate = 16000, windowSize = 800;
      const limit = Math.pow(10, threshold / 20);
      const ranges: [number, number][] = [];
      let silentStart = -1;
      for (let i = 0; i < audio.length; i += windowSize) {
        let sum = 0;
        const end = Math.min(audio.length, i + windowSize);
        for (let j = i; j < end; j++) sum += audio[j] * audio[j];
        const rms = Math.sqrt(sum / Math.max(1, end - i));
        const t = i / rate;
        if (rms < limit) {
          if (silentStart < 0) silentStart = t;
        } else if (silentStart >= 0) {
          if (t - silentStart >= 0.8) ranges.push([silentStart + 0.15, t - 0.15]);
          silentStart = -1;
        }
      }
      if (silentStart >= 0 && duration(snapshot) - silentStart >= 0.8) {
        ranges.push([silentStart + 0.15, duration(snapshot)]);
      }
      if (!ranges.length) {
        store.toast('没有检测到较长的静音片段');
        return;
      }
      const removed = ranges.reduce((s, [a, b]) => s + b - a, 0);
      if (removed >= duration(snapshot) - 0.1) {
        store.toast('整个作品都接近静音，已保留原内容');
        return;
      }
      store.update(d => {
        for (const [a, b] of ranges.reverse()) cutRange(d, a, b, store.assets);
      });
      store.select(null);
      store.toast(`已删除 ${ranges.length} 段静音，共 ${removed.toFixed(1)} 秒`);
    } catch (e) {
      store.toast(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const travel = () => {
    if (!p.clips.length) { store.toast('请先添加视频或照片'); return; }
    store.update((d: Project) => {
      d.clips.sort((a, b) => (store.assets[a.assetId]?.created || 0) - (store.assets[b.assetId]?.created || 0));
      d.clips.forEach((c, i) => {
        const a = store.assets[c.assetId];
        if (a?.kind === 'image') {
          c.out = c.in + 2.5;
          c.keyframes = [
            { t: 0, x: 0.5, y: 0.5, scale: 1, opacity: 1 },
            { t: 2.5, x: 0.5, y: 0.5, scale: 1.12, opacity: 1 },
          ];
        } else if (clipDuration(c) > 5) {
          c.out = c.in + 5 * c.speed;
        }
        c.transition = i === 0 ? 'none' : 'fade';
        c.transitionDuration = 0.5;
      });
    });
    store.seek(0);
    store.toast('已生成旅行短片，可撤销恢复');
  };

  return <>
    <div className="smart-card">
      <WandSparkles size={22} />
      <div><b>旅行短片</b><p>按拍摄或修改时间排序，每个视频保留最多 5 秒，为照片添加缓慢推进效果，并统一使用叠化转场。</p></div>
    </div>
    <button className="btn primary wide" onClick={travel}>一键生成旅行短片</button>

    <div className="smart-card">
      <AudioLines size={22} />
      <div><b>删除静音</b><p>自动剪掉超过 0.8 秒的安静片段，适合口播视频。背景音乐会一起参与检测。</p></div>
    </div>
    <Choices value={threshold} onChange={setThreshold} options={[
      { value: -45, label: '仅删除极安静' },
      { value: -38, label: '标准' },
      { value: -30, label: '更积极' },
    ]} />
    {busy ? <Progress value={progress} text="正在分析声音" /> :
      <button className="btn wide" onClick={removeSilence}>删除静音片段</button>}
    <p className="hint">也可以在字幕列表中点击剪刀图标，删除某句话对应的视频。</p>
  </>;
}

// Keep unused type references local to the editing model.
export type _Unused = AudioItem;
