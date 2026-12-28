import { useEffect, useRef, useState } from 'react';
import { Check, Download, ImageDown, Share2 } from 'lucide-react';
import { downloadBlob, safeName, shareBlob } from '../core/backup';
import { exportAudio, exportVideo, renderStill, videoBitrate, type ExportOptions } from '../core/exporter';
import { toBlob } from '../core/media';
import { duration, fmt, fmtBytes, outputSize } from '../core/model';
import { Choices, errorText, Field, Progress, Sheet } from './common';
import { useEditor, type EditorStore } from './store';

export function ExportSheet({ store, onClose }: { store: EditorStore; onClose: () => void }) {
  useEditor(store);
  const p = store.project;
  const [opts, setOpts] = useState<ExportOptions>({ shortSide: 1080, fps: 30, quality: 'medium' });
  const [kind, setKind] = useState<'video' | 'audio' | 'cover'>('video');
  const [job, setJob] = useState<{ value: number; text: string } | null>(null);
  const [result, setResult] = useState<{ blob: Blob; url: string; name: string; type: string } | null>(null);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => () => {
    abort.current?.abort();
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);

  const start = async () => {
    const c = new AbortController();
    abort.current = c;
    setError('');
    setResult(null);
    store.engine?.pause();
    setJob({ value: 0, text: '正在准备导出' });
    try {
      const snapshot = structuredClone(store.project);
      let blob: Blob;
      let ext = 'mp4';
      if (kind === 'video') {
        blob = await exportVideo(snapshot, store.assets, opts, (value, text) => setJob({ value, text }), c.signal);
      } else if (kind === 'audio') {
        blob = await exportAudio(snapshot, store.assets, value => setJob({ value, text: '正在导出音频' }), c.signal);
        ext = 'wav';
      } else {
        const canvas = await renderStill(snapshot, store.assets, Math.min(store.time, Math.max(0, duration(snapshot) - 0.001)), opts.shortSide);
        blob = await toBlob(canvas, 'image/jpeg', 0.95);
        ext = 'jpg';
      }
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      setResult({ blob, url, name: `${safeName(p.name)}.${ext}`, type: blob.type });
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        console.error(e);
        setError(errorText(e));
      }
    } finally {
      setJob(null);
      abort.current = null;
    }
  };

  const [w, h] = outputSize(p, opts.shortSide);
  const estimate = videoBitrate(p, opts) * duration(p) / 8;

  return <Sheet title="导出作品" onClose={() => {
    if (job && !window.confirm('导出尚未完成，确定取消吗？')) return;
    onClose();
  }} tall>
    {result ? <div className="export-result">
      <div className="success"><Check size={18} />导出完成</div>
      {result.type.startsWith('video/') && <video src={result.url} controls playsInline className="result-media" />}
      {result.type.startsWith('image/') && <img src={result.url} className="result-media" alt="封面" />}
      {result.type.startsWith('audio/') && <audio src={result.url} controls />}
      <p className="center muted">{result.name} · {fmtBytes(result.blob.size)}</p>
      <button className="btn primary wide" onClick={() => {
        shareBlob(result.blob, result.name, result.type).catch(e => setError(errorText(e)));
      }}><Share2 size={18} />保存到相册 / 分享</button>
      <button className="btn wide" onClick={() => downloadBlob(result.blob, result.name)}><Download size={18} />下载到“文件”</button>
      <button className="btn wide ghost" onClick={() => setResult(null)}>返回导出设置</button>
      {error && <div className="error">{error}</div>}
    </div> : <>
      <Choices value={kind} onChange={v => { if (!job) setKind(v); }} options={[
        { value: 'video', label: '视频 MP4' },
        { value: 'audio', label: '仅音频' },
        { value: 'cover', label: '当前画面' },
      ]} />
      {kind !== 'audio' && <Field label="分辨率">
        <Choices value={opts.shortSide} onChange={v => { if (!job) setOpts({ ...opts, shortSide: v }); }}
          options={[{ value: 720, label: '720P' }, { value: 1080, label: '1080P' }]} />
      </Field>}
      {kind === 'video' && <>
        <Field label="帧率">
          <Choices value={opts.fps} onChange={v => { if (!job) setOpts({ ...opts, fps: v }); }}
            options={[24, 25, 30, 60].map(v => ({ value: v, label: `${v} fps` }))} />
        </Field>
        <Field label="画质">
          <Choices value={opts.quality} onChange={v => { if (!job) setOpts({ ...opts, quality: v }); }}
            options={[{ value: 'low', label: '节省空间' }, { value: 'medium', label: '标准' }, { value: 'high', label: '高清' }]} />
        </Field>
        <Field label="平台预设">
          <div className="button-row">
            <button className="btn small" disabled={!!job} onClick={() => {
              store.update(d => { d.ratio = '9:16'; });
              setOpts({ shortSide: 1080, fps: 30, quality: 'medium' });
            }}>抖音 / 竖屏</button>
            <button className="btn small" disabled={!!job} onClick={() => {
              store.update(d => { d.ratio = '3:4'; });
              setOpts({ shortSide: 1080, fps: 30, quality: 'high' });
            }}>小红书 3:4</button>
            <button className="btn small" disabled={!!job} onClick={() => {
              store.update(d => { d.ratio = '16:9'; });
              setOpts({ shortSide: 1080, fps: 30, quality: 'high' });
            }}>B站 / 横屏</button>
          </div>
        </Field>
      </>}
      <div className="export-summary">
        <div><span>时长</span><b>{fmt(duration(p), true)}</b></div>
        {kind !== 'audio' && <div><span>尺寸</span><b>{w} × {h}</b></div>}
        {kind === 'video' && <div><span>预计大小</span><b>{fmtBytes(estimate)}</b></div>}
      </div>
      <p className="hint">导出过程中请保持应用在前台。所有内容均在本机处理。</p>
      {error && <div className="error">{error}</div>}
      {job ? <>
        <Progress value={job.value} text={job.text} />
        <button className="btn wide" onClick={() => abort.current?.abort()}>取消导出</button>
      </> : <button className="btn primary wide" disabled={!p.clips.length} onClick={start}>
        {kind === 'cover' ? <><ImageDown size={18} />导出当前画面</> : '开始导出'}
      </button>}
    </>}
  </Sheet>;
}
