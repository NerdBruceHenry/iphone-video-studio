import { useEffect, useRef, useState } from 'react';
import { Mic, Music, Plus, Square, Image as ImageIcon, Film } from 'lucide-react';
import { importFile } from '../core/media';
import { duration, fmt, fmtBytes, makeAudio, makeClip, makeOverlay, type Asset } from '../core/model';
import { errorText, Progress, Sheet } from './common';
import { useEditor, type EditorStore } from './store';

export async function importInto(
  store: EditorStore, files: File[], mode: 'main' | 'audio' | 'overlay' | 'library',
  onProgress?: (text: string) => void,
) {
  const imported: Asset[] = [];
  const errors: string[] = [];
  for (let i = 0; i < files.length; i++) {
    onProgress?.(`正在导入 ${i + 1}/${files.length}`);
    try {
      const a = await importFile(files[i], files[i].name);
      store.addAsset(a);
      imported.push(a);
    } catch (e) {
      console.error(e);
      errors.push(errorText(e));
    }
  }
  if (imported.length) {
    const t = store.time;
    let selected: { kind: 'clip' | 'audio' | 'overlay'; id: string } | null = null;
    store.update(d => {
      for (const a of imported) {
        d.assets.push(a.id);
        if (mode === 'library') continue;
        if (mode === 'audio' || a.kind === 'audio') {
          if (duration(d) === 0 && mode !== 'audio') {
            // Keep audio in the library until a main track exists.
          }
          const au = makeAudio(d, a, t);
          d.audios.push(au);
          selected = { kind: 'audio', id: au.id };
        } else if (mode === 'overlay') {
          const o = makeOverlay(d, a.kind === 'video' ? 'video' : 'image', t, a);
          d.overlays.push(o);
          selected = { kind: 'overlay', id: o.id };
        } else {
          d.clips.push(makeClip(a));
        }
      }
    });
    if (selected) store.select(selected);
    await store.flush();
  }
  if (errors.length) store.toast(errors.join('；'));
  return imported;
}

export function MediaPanel({ store, pick }: {
  store: EditorStore;
  pick: (mode: 'main' | 'audio' | 'overlay' | 'library') => void;
}) {
  useEditor(store);
  const p = store.project;
  const assets = p.assets.map(id => store.assets[id]).filter(Boolean);
  const [selected, setSelected] = useState<string | null>(null);

  const add = (a: Asset, overlay = false) => {
    store.update(d => {
      if (a.kind === 'audio') d.audios.push(makeAudio(d, a, store.time));
      else if (overlay) {
        const o = makeOverlay(d, a.kind === 'video' ? 'video' : 'image', store.time, a);
        d.overlays.push(o);
      } else d.clips.push(makeClip(a));
    });
    store.toast('已添加到时间轴');
  };

  return <>
    <button className="btn primary wide" onClick={() => pick('library')}><Plus size={17} />从手机导入素材</button>
    {!assets.length && <p className="empty-note">还没有素材。导入的视频、照片和音频会保存在这里。</p>}
    <div className="media-grid">
      {assets.map(a => (
        <button key={a.id} className={`media-card ${selected === a.id ? 'active' : ''}`} onClick={() => setSelected(selected === a.id ? null : a.id)}>
          <span className="media-thumb">
            {a.thumb ? <img src={a.thumb} alt="" /> : <Music size={25} />}
            <i>{a.kind === 'audio' ? <Music size={11} /> : a.kind === 'image' ? <ImageIcon size={11} /> : <Film size={11} />}</i>
            {a.kind !== 'image' && <em>{fmt(a.duration)}</em>}
          </span>
          <span className="media-name">{a.name}</span>
        </button>
      ))}
    </div>
    {selected && store.assets[selected] && <div className="media-actions">
      <p className="hint">{store.assets[selected].name} · {fmtBytes(store.assets[selected].size)}</p>
      <div className="button-row">
        {store.assets[selected].kind === 'audio'
          ? <button className="btn" onClick={() => add(store.assets[selected])}>添加到播放头</button>
          : <>
            <button className="btn" onClick={() => add(store.assets[selected])}>添加到主轨道</button>
            <button className="btn" onClick={() => add(store.assets[selected], true)}>
              {store.assets[selected].kind === 'video' ? '添加为画中画' : '添加为贴图'}
            </button>
          </>}
      </div>
    </div>}
  </>;
}

export function RecorderSheet({ store, onClose }: { store: EditorStore; onClose: () => void }) {
  const [state, setState] = useState<'idle' | 'recording' | 'saving'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const cancelled = useRef(false);

  useEffect(() => () => {
    cancelled.current = true;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    stream.current?.getTracks().forEach(t => t.stop());
    store.engine?.pause();
  }, [store]);

  useEffect(() => {
    if (state !== 'recording') return;
    const start = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - start) / 1000), 200);
    return () => clearInterval(timer);
  }, [state]);

  const start = async () => {
    try {
      setError('');
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('当前环境无法录音，请通过 HTTPS 使用 Safari 打开');
      }
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = s;
      const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => MediaRecorder.isTypeSupported(t));
      const r = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      const at = store.time;
      r.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      r.onstop = async () => {
        s.getTracks().forEach(t => t.stop());
        store.engine?.pause();
        if (cancelled.current) return;
        setState('saving');
        try {
          const type = r.mimeType || mime || 'audio/mp4';
          const blob = new Blob(chunks, { type });
          const a = await importFile(blob, `配音 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}.${type.includes('webm') ? 'webm' : 'm4a'}`);
          store.addAsset(a);
          let id = '';
          store.update(d => {
            d.assets.push(a.id);
            const au = makeAudio(d, a, at);
            au.voice = true;
            d.audios.push(au);
            id = au.id;
          });
          store.select({ kind: 'audio', id });
          await store.flush();
          onClose();
        } catch (e) {
          setError(errorText(e));
          setState('idle');
        }
      };
      recorder.current = r;
      cancelled.current = false;
      setElapsed(0);
      r.start(250);
      setState('recording');
      store.engine?.play();
    } catch (e: any) {
      setError(e?.name === 'NotAllowedError' ? '没有获得麦克风权限，请在 Safari 设置中允许使用麦克风' : errorText(e));
    }
  };

  return <Sheet title="录制配音" onClose={onClose}>
    <div className="recorder">
      <div className={`record-ring ${state === 'recording' ? 'active' : ''}`}><Mic size={34} /></div>
      <div className="record-time">{fmt(elapsed, true)}</div>
      <p className="hint center">从 {fmt(store.time)} 开始录制，录音时会同步播放视频。建议佩戴耳机，避免录进外放声音。</p>
      {error && <div className="error">{error}</div>}
      {state === 'idle' && <button className="btn primary wide" onClick={start}><Mic size={18} />开始录音</button>}
      {state === 'recording' && <button className="btn wide recording" onClick={() => recorder.current?.stop()}><Square size={17} />停止并保存</button>}
      {state === 'saving' && <Progress value={0.5} text="正在保存录音" />}
    </div>
  </Sheet>;
}
