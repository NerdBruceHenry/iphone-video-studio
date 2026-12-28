import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Captions, Image as ImageIcon, Lock, LockOpen, Mic, Music, Plus, Trash2, Type, Grid3x3, Blend } from 'lucide-react';
import {
  audioDuration, clamp, clearTrack, clipDuration, duration, fmt, freeTrack, MIN, starts,
  trackLocked, type Asset, type Selection, type TrackId,
} from '../core/model';
import { useEditor, type EditorStore } from './store';

export function Timeline({ store, onAdd, onTransition, onEdit }: {
  store: EditorStore;
  onAdd: () => void;
  onTransition: (clipId: string) => void;
  onEdit: (s: Selection) => void;
}) {
  useEditor(store);
  const p = store.project;
  const total = duration(p);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(390);
  const [zoom, setZoom] = useState(48);
  const userScroll = useRef(0);
  const dragging = useRef(false);
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el || dragging.current) return;
    if (performance.now() - userScroll.current < 120) return;
    const target = store.time * zoom;
    if (Math.abs(el.scrollLeft - target) > 0.5) el.scrollLeft = target;
  });

  const onScroll = () => {
    // Only user-initiated scrolling should change the playhead.
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let interacting = false;
    let timer: any;
    const mark = () => { interacting = true; };
    const scroll = () => {
      if (railRef.current) railRef.current.style.transform = `translateY(${-el.scrollTop}px)`;
      if (!interacting || dragging.current) return;
      userScroll.current = performance.now();
      store.engine?.pause();
      store.seek(el.scrollLeft / zoomRef.current);
      clearTimeout(timer);
      timer = setTimeout(() => { interacting = false; }, 180);
    };
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoom(z => clamp(z * (e.deltaY < 0 ? 1.15 : 0.87), 8, 200));
      } else {
        interacting = true;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          el.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      }
    };
    el.addEventListener('touchstart', mark, { passive: true });
    el.addEventListener('scroll', scroll, { passive: true });
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      clearTimeout(timer);
      el.removeEventListener('touchstart', mark);
      el.removeEventListener('scroll', scroll);
      el.removeEventListener('wheel', wheel);
    };
  }, [store]);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Mouse dragging on the ruler or empty area for desktop testing and trackpads.
  const mousePan = useRef<{ x: number; left: number } | null>(null);

  const st = starts(p);
  const contentWidth = Math.max(total * zoom, 1);
  const tickStep = zoom >= 120 ? 0.5 : zoom >= 60 ? 1 : zoom >= 30 ? 2 : zoom >= 15 ? 5 : 10;
  const ticks: number[] = [];
  for (let t = 0; t <= Math.max(total, 1) + 0.001; t += tickStep) ticks.push(t);

  const isSel = (kind: Selection['kind'], id: string) => store.selection?.kind === kind && store.selection.id === id;

  const select = (s: Selection) => {
    if (isSel(s.kind, s.id)) onEdit(s);
    else store.select(s);
  };

  const lockedSel = (s: Selection) => {
    const p = store.project;
    if (s.kind === 'clip') return trackLocked(p, 'video');
    if (s.kind === 'subtitle') return trackLocked(p, 'subtitle');
    if (s.kind === 'audio') {
      const a = p.audios.find(x => x.id === s.id);
      return !!a && trackLocked(p, `audio:${a.track}`);
    }
    const o = p.overlays.find(x => x.id === s.id);
    return !!o && trackLocked(p, o.kind === 'text' ? 'text' : 'overlay');
  };

  const startTrim = (e: React.PointerEvent, s: Selection, edge: 'left' | 'right') => {
    e.stopPropagation();
    e.preventDefault();
    if (lockedSel(s)) { store.toast('该轨道已锁定'); return; }
    store.engine?.pause();
    dragging.current = true;
    store.begin();
    const originX = e.clientX;
    const original = structuredClone(store.project);
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);

    const move = (ev: PointerEvent) => {
      const dt = (ev.clientX - originX) / zoomRef.current;
      store.update(d => {
        if (s.kind === 'clip') {
          const c = d.clips.find(x => x.id === s.id)!;
          const o = original.clips.find(x => x.id === s.id)!;
          const a = store.assets[c.assetId];
          const flexible = a?.kind === 'image' || c.freeze;
          if (flexible) {
            const len = o.out - o.in;
            c.out = c.in + clamp(edge === 'right' ? len + dt : len - dt, MIN, 120);
          } else if (edge === 'left') {
            c.in = clamp(o.in + dt * o.speed, 0, o.out - MIN * o.speed);
          } else {
            c.out = clamp(o.out + dt * o.speed, o.in + MIN * o.speed, a?.duration || o.out);
          }
        } else if (s.kind === 'audio') {
          const c = d.audios.find(x => x.id === s.id)!;
          const o = original.audios.find(x => x.id === s.id)!;
          const a = store.assets[c.assetId];
          if (edge === 'left') {
            const minDelta = Math.max(-o.in / o.speed, -o.start);
            const delta = clamp(dt, minDelta, audioDuration(o) - MIN);
            c.in = o.in + delta * o.speed;
            c.start = o.start + delta;
          } else {
            c.out = clamp(o.out + dt * o.speed, o.in + MIN * o.speed, a?.duration || o.out);
          }
          c.track = freeTrack(d.audios, c.start, c.start + audioDuration(c), o.track, c.id);
        } else {
          const list = s.kind === 'overlay' ? d.overlays : d.subtitles;
          const origList = s.kind === 'overlay' ? original.overlays : original.subtitles;
          const c = list.find(x => x.id === s.id)!;
          const o = origList.find(x => x.id === s.id)!;
          if (edge === 'left') {
            let next = clamp(o.start + dt, 0, o.end - MIN);
            if (s.kind === 'overlay') {
              const ov = d.overlays.find(x => x.id === s.id)!;
              const oo = original.overlays.find(x => x.id === s.id)!;
              if (ov.kind === 'video') {
                next = Math.max(next, oo.start - oo.in);
                ov.in = oo.in + next - oo.start;
              }
            }
            c.start = next;
          } else {
            let max = Math.max(total, o.end);
            if (s.kind === 'overlay') {
              const ov = d.overlays.find(x => x.id === s.id)!;
              if (ov.kind === 'video' && ov.assetId) {
                const a = store.assets[ov.assetId];
                if (a) max = Math.min(max, ov.start + a.duration - ov.in);
              }
            }
            c.end = clamp(o.end + dt, o.start + MIN, Math.max(o.start + MIN, max));
          }
        }
      });
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      dragging.current = false;
      store.end();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  const startMove = (e: React.PointerEvent, s: Selection) => {
    if (e.pointerType === 'touch' && !isSel(s.kind, s.id)) return;
    if (s.kind === 'clip') return;
    if (!isSel(s.kind, s.id)) return;
    if (lockedSel(s)) return;
    const originX = e.clientX;
    const original = structuredClone(store.project);
    let moved = false;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);

    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - originX;
      if (!moved && Math.abs(dx) < 6) return;
      if (!moved) {
        moved = true;
        dragging.current = true;
        store.engine?.pause();
        store.begin();
      }
      const dt = dx / zoomRef.current;
      store.update(d => {
        if (s.kind === 'audio') {
          const a = d.audios.find(x => x.id === s.id)!;
          const o = original.audios.find(x => x.id === s.id)!;
          a.start = snap(Math.max(0, o.start + dt));
          a.track = freeTrack(d.audios, a.start, a.start + audioDuration(a), o.track, a.id);
        } else {
          const list = s.kind === 'overlay' ? d.overlays : d.subtitles;
          const olist = s.kind === 'overlay' ? original.overlays : original.subtitles;
          const c = list.find(x => x.id === s.id)!;
          const o = olist.find(x => x.id === s.id)!;
          const len = o.end - o.start;
          c.start = clamp(snap(o.start + dt), 0, Math.max(0, total - len));
          c.end = c.start + len;
        }
      });
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      if (moved) {
        dragging.current = false;
        store.end();
        suppressClick.current = true;
        setTimeout(() => { suppressClick.current = false; }, 0);
      }
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  const suppressClick = useRef(false);
  const snap = (t: number) => Math.abs(t - store.time) * zoomRef.current < 8 ? store.time : t;

  const clickItem = (s: Selection) => {
    if (suppressClick.current) return;
    select(s);
  };

  const handles = (s: Selection) => isSel(s.kind, s.id) && !lockedSel(s) ? (
    <>
      <span className="trim left" onPointerDown={e => startTrim(e, s, 'left')} onClick={e => e.stopPropagation()} />
      <span className="trim right" onPointerDown={e => startTrim(e, s, 'right')} onClick={e => e.stopPropagation()} />
    </>
  ) : null;

  const audioTracks = Math.max(0, ...p.audios.map(a => a.track + 1));
  const visualOverlays = p.overlays.filter(o => o.kind !== 'text');
  const textOverlays = p.overlays.filter(o => o.kind === 'text');

  // Arrange overlapping overlays into separate rows.
  const rows = <T extends { start: number; end: number }>(items: T[]) => {
    const result: T[][] = [];
    for (const item of [...items].sort((a, b) => a.start - b.start)) {
      const row = result.find(r => r[r.length - 1].end <= item.start + 0.001);
      if (row) row.push(item);
      else result.push([item]);
    }
    return result;
  };

  const overlayRows = rows(visualOverlays);
  const textRows = rows(textOverlays);
  const rail: { key: string; label: string; track: TrackId | null; tall?: boolean }[] = [
    { key: 'video', label: '视频', track: 'video', tall: true },
    ...overlayRows.map((_, i) => ({ key: 'ov' + i, label: i === 0 ? '贴图' : '', track: i === 0 ? 'overlay' as const : null })),
    ...textRows.map((_, i) => ({ key: 'tx' + i, label: i === 0 ? '文字' : '', track: i === 0 ? 'text' as const : null })),
    ...(p.subtitles.length ? [{ key: 'sub', label: '字幕', track: 'subtitle' as const }] : []),
    ...Array.from({ length: audioTracks }, (_, track) => ({ key: 'au' + track, label: `音频${track + 1}`, track: `audio:${track}` as const })),
  ];

  const toggleLock = (track: TrackId) => {
    store.update(d => {
      const locks = { ...(d.locks || {}), audio: { ...(d.locks?.audio || {}) } };
      if (track.startsWith('audio:')) {
        const k = track.slice(6);
        locks.audio![k] = !locks.audio![k];
      } else if (track === 'video' || track === 'overlay' || track === 'text' || track === 'subtitle') {
        locks[track] = !locks[track];
      }
      d.locks = locks;
    });
  };

  const clear = (track: TrackId, label: string) => {
    if (trackLocked(store.project, track)) { store.toast('请先解锁该轨道'); return; }
    if (!window.confirm(`清空${label}上的全部内容？`)) return;
    store.update(d => clearTrack(d, track));
    store.select(null);
  };

  const railRef = useRef<HTMLDivElement>(null);

  return (
    <div className="timeline-wrap">
      <div className="track-rail" aria-hidden={false}>
        <div className="track-rail-inner" ref={railRef}>
          <div className="rail-ruler" />
          {rail.map(row => (
            <div key={row.key} className={`rail-row ${row.tall ? 'tall' : ''} ${row.track && trackLocked(p, row.track) ? 'locked' : ''}`}>
              <span>{row.label}</span>
              {row.track && <>
                <button aria-label={trackLocked(p, row.track) ? `解锁${row.label}` : `锁定${row.label}`}
                  onClick={() => toggleLock(row.track!)}>
                  {trackLocked(p, row.track) ? <Lock size={13} /> : <LockOpen size={13} />}
                </button>
                <button aria-label={`清空${row.label}`} onClick={() => clear(row.track!, row.label || '该轨道')}>
                  <Trash2 size={13} />
                </button>
              </>}
            </div>
          ))}
        </div>
      </div>
      <div className="timeline-main">
      <div
        className="timeline"
        ref={ref}
        onScroll={onScroll}
        onPointerDown={e => {
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom };
          }
          if (e.pointerType === 'mouse' && (e.target as HTMLElement).classList.contains('timeline-content')) {
            mousePan.current = { x: e.clientX, left: ref.current!.scrollLeft };
          }
        }}
        onPointerMove={e => {
          if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pinch.current && pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            const d = Math.hypot(a.x - b.x, a.y - b.y);
            setZoom(clamp(pinch.current.zoom * d / Math.max(1, pinch.current.distance), 8, 200));
          }
          if (mousePan.current && ref.current) {
            const left = mousePan.current.left - (e.clientX - mousePan.current.x);
            store.engine?.pause();
            store.seek(left / zoom);
          }
        }}
        onPointerUp={e => { pointers.current.delete(e.pointerId); pinch.current = null; mousePan.current = null; }}
        onPointerCancel={e => { pointers.current.delete(e.pointerId); pinch.current = null; mousePan.current = null; }}
      >
        <div
          className="timeline-content"
          style={{ width: contentWidth + width, paddingLeft: width / 2, paddingRight: width / 2 }}
          onClick={e => { if (e.target === e.currentTarget) store.select(null); }}
        >
          <div
            className="ruler"
            style={{ width: contentWidth }}
            onPointerDown={e => {
              if (e.pointerType !== 'mouse') return;
              const rect = e.currentTarget.getBoundingClientRect();
              store.engine?.pause();
              store.seek((e.clientX - rect.left) / zoom);
            }}
          >
            {ticks.map(t => <span key={t} style={{ left: t * zoom }}>{fmt(t, tickStep < 1)}</span>)}
          </div>

          <div className="track main-track" style={{ width: contentWidth }}>
            {p.clips.length === 0 && (
              <button className="empty-track" onClick={onAdd}><Plus size={18} /> 添加视频或照片</button>
            )}
            {p.clips.map((c, i) => {
              const a = store.assets[c.assetId];
              const w = clipDuration(c) * zoom;
              const s: Selection = { kind: 'clip', id: c.id };
              return (
                <div
                  key={c.id}
                  className={`tl-item tl-clip ${isSel('clip', c.id) ? 'selected' : ''}`}
                  style={{ left: st[i] * zoom, width: Math.max(4, w) }}
                  onClick={() => clickItem(s)}
                >
                  <div className="filmstrip" style={a?.thumb ? { backgroundImage: `url(${a.thumb})` } : undefined} />
                  <span className="clip-badge">{clipDuration(c).toFixed(1)}s{c.speed !== 1 ? ` · ${c.speed}x` : ''}</span>
                  {c.volume === 0 && a?.hasAudio && <span className="clip-muted">静音</span>}
                  {handles(s)}
                </div>
              );
            })}
            {p.clips.slice(1).map((c, i) => (
              <button
                key={'tr' + c.id}
                className={`transition-btn ${c.transition !== 'none' ? 'active' : ''}`}
                style={{ left: st[i + 1] * zoom }}
                aria-label="设置转场"
                onClick={e => { e.stopPropagation(); onTransition(c.id); }}
              ><Blend size={11} /></button>
            ))}
          </div>

          {rows(visualOverlays).map((row, ri) => (
            <div className="track" key={'v' + ri} style={{ width: contentWidth }}>
              {row.map(o => {
                const s: Selection = { kind: 'overlay', id: o.id };
                return (
                  <div key={o.id} className={`tl-item tl-overlay ${isSel(s.kind, s.id) ? 'selected' : ''}`}
                    style={{ left: o.start * zoom, width: Math.max(8, (o.end - o.start) * zoom) }}
                    onPointerDown={e => startMove(e, s)} onClick={() => clickItem(s)}>
                    {o.kind === 'mosaic' ? <Grid3x3 size={12} /> : <ImageIcon size={12} />}
                    <span>{o.kind === 'mosaic' ? '马赛克' : o.kind === 'video' ? '画中画' : (store.assets[o.assetId || '']?.name || '贴图')}</span>
                    {handles(s)}
                  </div>
                );
              })}
            </div>
          ))}

          {rows(textOverlays).map((row, ri) => (
            <div className="track" key={'t' + ri} style={{ width: contentWidth }}>
              {row.map(o => {
                const s: Selection = { kind: 'overlay', id: o.id };
                return (
                  <div key={o.id} className={`tl-item tl-text ${isSel(s.kind, s.id) ? 'selected' : ''}`}
                    style={{ left: o.start * zoom, width: Math.max(8, (o.end - o.start) * zoom) }}
                    onPointerDown={e => startMove(e, s)} onClick={() => clickItem(s)}>
                    <Type size={12} /><span>{o.text}</span>{handles(s)}
                  </div>
                );
              })}
            </div>
          ))}

          {p.subtitles.length > 0 && (
            <div className="track" style={{ width: contentWidth }}>
              {p.subtitles.map(sub => {
                const s: Selection = { kind: 'subtitle', id: sub.id };
                return (
                  <div key={sub.id} className={`tl-item tl-sub ${isSel(s.kind, s.id) ? 'selected' : ''}`}
                    style={{ left: sub.start * zoom, width: Math.max(8, (sub.end - sub.start) * zoom) }}
                    onPointerDown={e => startMove(e, s)} onClick={() => clickItem(s)}>
                    <Captions size={12} /><span>{sub.text}</span>{handles(s)}
                  </div>
                );
              })}
            </div>
          )}

          {Array.from({ length: audioTracks }, (_, track) => (
            <div className="track" key={'a' + track} style={{ width: contentWidth }}>
              {p.audios.filter(a => a.track === track).map(a => {
                const s: Selection = { kind: 'audio', id: a.id };
                const asset = store.assets[a.assetId];
                return (
                  <div key={a.id} className={`tl-item tl-audio ${isSel(s.kind, s.id) ? 'selected' : ''}`}
                    style={{ left: a.start * zoom, width: Math.max(8, audioDuration(a) * zoom) }}
                    onPointerDown={e => startMove(e, s)} onClick={() => clickItem(s)}>
                    <Wave asset={asset} from={a.in} to={a.out} />
                    <span className="audio-label">{a.voice ? <Mic size={11} /> : <Music size={11} />}{asset?.name}</span>
                    {handles(s)}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="playhead" />
      </div>
      {p.clips.length > 0 && <button className="timeline-add" aria-label="添加素材" onClick={onAdd}><Plus size={21} /></button>}
      <div className="zoom-control">
        <button aria-label="缩小时间轴" onClick={() => setZoom(z => clamp(z / 1.4, 8, 200))}>−</button>
        <button aria-label="放大时间轴" onClick={() => setZoom(z => clamp(z * 1.4, 8, 200))}>+</button>
      </div>
    </div>
  );
}

function Wave({ asset, from, to }: { asset?: Asset; from: number; to: number }) {
  if (!asset?.wave?.length || !asset.duration) return null;
  const wave = asset.wave;
  const a = Math.floor(from / asset.duration * wave.length);
  const b = Math.ceil(to / asset.duration * wave.length);
  const slice = wave.slice(a, Math.max(a + 1, b));
  return (
    <svg className="wave" viewBox={`0 0 ${slice.length} 100`} preserveAspectRatio="none" aria-hidden="true">
      {slice.map((v, i) => <rect key={i} x={i + 0.15} y={50 - Math.max(3, v * 43)} width={0.7} height={Math.max(6, v * 86)} rx={0.2} />)}
    </svg>
  );
}
