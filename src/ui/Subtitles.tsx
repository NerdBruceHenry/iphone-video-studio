import { useEffect, useRef, useState } from 'react';
import { Download, Languages, Mic, Plus, Scissors, Upload } from 'lucide-react';
import { MODELS, recognize, type ModelSize } from '../core/asr';
import {
  AZURE_REGIONS, defaultSpeech, loadSpeechSettings, recognizeCloud, saveSpeechSettings,
  type SpeechProvider, type SpeechSettings,
} from '../core/cloud-asr';
import type { AudioSourceFilter } from '../core/audio';
import { shareBlob, safeName } from '../core/backup';
import { getSetting, setSetting } from '../core/db';
import { clamp, cutRange, duration, fmt, uid } from '../core/model';
import { defaultTranslation, parseSRT, translateSubtitles, writeSRT, type TranslationSettings } from '../core/subtitles';
import { Choices, errorText, Field, Progress, Slider, Toggle } from './common';
import { DeleteButton, StyleEditor, SubtitleEdit, TimeFields } from './Properties';
import { useEditor, type EditorStore } from './store';

export function SubtitlePanel({ store }: { store: EditorStore }) {
  useEditor(store);
  const p = store.project;
  const [tab, setTab] = useState<'list' | 'auto' | 'style' | 'translate'>(
    p.subtitles.length ? 'list' : 'auto',
  );
  const [model, setModel] = useState<ModelSize>('base');
  const [speech, setSpeech] = useState<SpeechSettings>(defaultSpeech);
  const [speechReady, setSpeechReady] = useState(false);
  const [language, setLanguage] = useState('zh');
  const [source, setSource] = useState<AudioSourceFilter>('all');
  const [mirror, setMirror] = useState(false);
  const [job, setJob] = useState<{ value: number; text: string } | null>(null);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  const [target, setTarget] = useState('en');
  const [settings, setSettings] = useState<TranslationSettings>(defaultTranslation);
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [importBilingual, setImportBilingual] = useState(false);

  useEffect(() => {
    getSetting<TranslationSettings>('translation').then(s => { if (s) setSettings(s); }).catch(() => {});
    loadSpeechSettings().then(s => { setSpeech(s); setSpeechReady(true); }).catch(() => setSpeechReady(true));
    return () => abort.current?.abort();
  }, []);

  useEffect(() => {
    if (speechReady) void saveSpeechSettings(speech);
  }, [speech, speechReady]);

  const run = async (fn: (signal: AbortSignal) => Promise<void>) => {
    if (abort.current) return;
    const c = new AbortController();
    abort.current = c;
    setError('');
    store.engine?.pause();
    try {
      await fn(c.signal);
    } catch (e: any) {
      if (e?.name !== 'AbortError') setError(errorText(e));
    } finally {
      abort.current = null;
      setJob(null);
    }
  };

  const auto = () => run(async signal => {
    if (!p.clips.length) throw new Error('请先添加视频或照片');
    if (p.subtitles.length && !window.confirm('识别结果将替换当前字幕，是否继续？')) return;
    setJob({ value: 0, text: '正在提取声音' });
    await saveSpeechSettings(speech);
    const subs = speech.provider === 'local'
      ? await recognize(structuredClone(p), store.assets, { model, language, source, mirror },
        (value, text) => setJob({ value, text }), signal)
      : await recognizeCloud(structuredClone(p), store.assets, {
        provider: speech.provider, language, source, settings: speech,
      }, (value, text) => setJob({ value, text }), signal);
    store.update(d => { d.subtitles = subs; });
    store.toast(`已生成 ${subs.length} 条字幕`);
    setTab('list');
  });

  const translate = () => run(async signal => {
    const list = p.subtitles.filter(s => s.text.trim());
    if (!list.length) throw new Error('请先添加字幕');
    await setSetting('translation', settings);
    setJob({ value: 0, text: '正在翻译字幕' });
    const results = new Map<string, string>();
    try {
      await translateSubtitles(list, target, settings, (done, id, text) => {
        results.set(id, text);
        setJob({ value: done / list.length, text: `正在翻译 ${done}/${list.length}` });
      }, signal);
    } finally {
      if (results.size) {
        store.update(d => {
          d.bilingual = true;
          for (const s of d.subtitles) if (results.has(s.id)) s.translation = results.get(s.id)!;
        });
      }
    }
    store.toast('翻译完成');
    setTab('list');
  });

  const tracks = [...new Set(p.audios.map(a => a.track))].sort((a, b) => a - b);

  return <>
    <Choices value={tab} onChange={setTab} options={[
      { value: 'auto', label: '自动识别' },
      { value: 'list', label: `字幕 ${p.subtitles.length}` },
      { value: 'translate', label: '双语翻译' },
      { value: 'style', label: '字幕样式' },
    ]} />

    {job && <div className="job">
      <Progress value={job.value} text={job.text} />
      <button className="btn wide" onClick={() => abort.current?.abort()}>取消</button>
    </div>}
    {error && <div className="error">{error}</div>}

    {tab === 'auto' && <>
      <Field label="识别服务">
        <Choices value={speech.provider} onChange={(provider: SpeechProvider) => setSpeech({ ...speech, provider })} options={[
          { value: 'google', label: 'Google' },
          { value: 'azure', label: 'Microsoft' },
          { value: 'local', label: '本机离线' },
        ]} />
      </Field>
      {speech.provider === 'google' && <Field label="Google API 密钥">
        <input className="input" type="password" autoComplete="off" value={speech.googleKey}
          onChange={e => setSpeech({ ...speech, googleKey: e.target.value })} placeholder="来自 Google AI Studio" />
      </Field>}
      {speech.provider === 'azure' && <>
        <Field label="Microsoft 语音密钥">
          <input className="input" type="password" autoComplete="off" value={speech.azureKey}
            onChange={e => setSpeech({ ...speech, azureKey: e.target.value })} />
        </Field>
        <Field label="区域">
          <select value={speech.azureRegion} onChange={e => setSpeech({ ...speech, azureRegion: e.target.value })}>
            {AZURE_REGIONS.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </Field>
      </>}
      {speech.provider === 'local' && <Field label="识别模型">
        <Choices value={model} onChange={setModel} options={MODELS.map(m => ({ value: m.id, label: <><b>{m.name}</b><small>{m.size}</small></> }))} />
      </Field>}
      <div className="two-col">
        <Field label="语言">
          <select value={language} onChange={e => setLanguage(e.target.value)}>
            <option value="zh">中文</option><option value="en">英语</option>
            <option value="ja">日语</option><option value="ko">韩语</option>
            <option value="auto">自动检测</option>
          </select>
        </Field>
        <Field label="声音来源">
          <select value={source} onChange={e => setSource(e.target.value as AudioSourceFilter)}>
            <option value="all">全部声音</option>
            <option value="video">仅视频原声</option>
            {tracks.map(t => <option key={t} value={`track:${t}`}>仅音频轨道 {t + 1}</option>)}
          </select>
        </Field>
      </div>
      {speech.provider === 'local' && <Toggle label="使用镜像下载模型" hint="无法连接默认下载源时开启" checked={mirror} onChange={setMirror} />}
      <p className="hint privacy-note">{speech.provider === 'local'
        ? '本机识别需要先下载模型，语音不会离开这台设备。'
        : '开始识别后，当前作品的声音会发送到你选择的识别服务。视频画面不会上传，密钥只保存在本机。'}</p>
      <button className="btn primary wide" disabled={!!job} onClick={auto}><Mic size={17} />生成自动字幕</button>
      <button className="btn wide" onClick={() => setTab('list')}>手动添加字幕</button>
    </>}

    {tab === 'list' && <>
      {p.subtitles.length > 0 && <button className="btn wide danger" onClick={() => {
        if (window.confirm(`清空全部 ${p.subtitles.length} 条字幕？`)) {
          store.update(d => { d.subtitles = []; });
          store.select(null);
        }
      }}>清空全部字幕</button>}
      <div className="button-row">
        <button className="btn" onClick={() => {
          const total = duration(p);
          if (!total) { store.toast('请先添加视频或照片'); return; }
          const start = clamp(store.time, 0, Math.max(0, total - 0.1));
          const sub = { id: uid(), start, end: Math.min(total, start + 2), text: '新字幕', translation: '' };
          store.update(d => { d.subtitles.push(sub); d.subtitles.sort((a, b) => a.start - b.start); });
          store.select({ kind: 'subtitle', id: sub.id });
        }}><Plus size={16} />添加字幕</button>
        <button className="btn" onClick={() => fileRef.current?.click()}><Upload size={16} />导入 SRT</button>
        <button className="btn" disabled={!p.subtitles.length} onClick={() => {
          const blob = new Blob([writeSRT(p.subtitles, p.bilingual)], { type: 'application/x-subrip' });
          shareBlob(blob, `${safeName(p.name)}.srt`).catch(e => store.toast(errorText(e)));
        }}><Download size={16} />导出 SRT</button>
      </div>
      <input ref={fileRef} type="file" accept=".srt,.vtt,text/plain" hidden onChange={async e => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        const subs = parseSRT(await f.text(), importBilingual);
        if (!subs.length) { store.toast('没有读取到有效字幕'); return; }
        store.update(d => {
          d.subtitles = subs;
          if (importBilingual) d.bilingual = true;
        });
        store.toast(`已导入 ${subs.length} 条字幕`);
      }} />
      <Toggle label="导入时按双语字幕解析" checked={importBilingual} onChange={setImportBilingual} />

      {p.subtitles.map((s, i) => (
        <div key={s.id} className={`subtitle-card ${store.time >= s.start && store.time < s.end ? 'current' : ''}`}>
          <div className="subtitle-head">
            <button className="time-link" onClick={() => { store.seek(s.start); store.select({ kind: 'subtitle', id: s.id }); }}>
              {String(i + 1).padStart(2, '0')}　{fmt(s.start, true)} – {fmt(s.end, true)}
            </button>
            <div>
              <button className="icon-btn" title="删除这句话及对应视频" aria-label="删除这句话及对应视频" onClick={() => {
                if (window.confirm('删除这条字幕，并从视频中剪掉对应的时间段？')) {
                  store.update(d => cutRange(d, s.start, s.end, store.assets));
                  store.select(null);
                }
              }}><Scissors size={16} /></button>
              <DeleteButton onClick={() => store.update(d => { d.subtitles = d.subtitles.filter(x => x.id !== s.id); })} />
            </div>
          </div>
          <SubtitleEdit store={store} sub={s} />
          {store.selection?.kind === 'subtitle' && store.selection.id === s.id &&
            <TimeFields store={store} s={{ kind: 'subtitle', id: s.id }} />}
        </div>
      ))}

      {p.subtitles.length > 0 && <details className="details">
        <summary>批量编辑</summary>
        <div className="two-col">
          <input className="input" placeholder="查找" value={find} onChange={e => setFind(e.target.value)} />
          <input className="input" placeholder="替换为" value={replace} onChange={e => setReplace(e.target.value)} />
        </div>
        <button className="btn wide" disabled={!find} onClick={() => {
          store.update(d => {
            for (const s of d.subtitles) {
              s.text = s.text.split(find).join(replace);
              s.translation = s.translation.split(find).join(replace);
            }
          });
          store.toast('替换完成');
        }}>全部替换</button>
        <div className="button-row">
          {[-0.5, -0.1, 0.1, 0.5].map(delta => (
            <button key={delta} className="btn small" onClick={() => store.update(d => {
              for (const s of d.subtitles) {
                const len = s.end - s.start;
                s.start = clamp(s.start + delta, 0, Math.max(0, duration(d) - 0.1));
                s.end = Math.min(duration(d), s.start + len);
              }
            })}>{delta > 0 ? '+' : ''}{delta}s</button>
          ))}
        </div>
        <button className="btn wide danger" onClick={() => {
          if (window.confirm('清空全部字幕？')) store.update(d => { d.subtitles = []; });
        }}>清空全部字幕</button>
      </details>}
    </>}

    {tab === 'translate' && <>
      <Toggle label="显示双语字幕" checked={p.bilingual} onChange={v => store.update(d => { d.bilingual = v; })} />
      <Field label="翻译成">
        <Choices value={target} onChange={setTarget} options={[
          { value: 'zh', label: '中文' }, { value: 'en', label: '英语' },
          { value: 'ja', label: '日语' }, { value: 'ko', label: '韩语' },
        ]} />
      </Field>
      <Field label="翻译服务">
        <Choices value={settings.provider}
          options={[{ value: 'mymemory', label: 'MyMemory 免费翻译' }, { value: 'custom', label: '自定义 API' }]}
          onChange={v => setSettings({ ...settings, provider: v })} />
      </Field>
      {settings.provider === 'custom' && <>
        <Field label="API 地址（兼容 OpenAI 格式）">
          <input className="input" value={settings.endpoint} onChange={e => setSettings({ ...settings, endpoint: e.target.value })} />
        </Field>
        <Field label="模型">
          <input className="input" value={settings.model} onChange={e => setSettings({ ...settings, model: e.target.value })} />
        </Field>
        <Field label="API 密钥">
          <input className="input" type="password" autoComplete="off" value={settings.apiKey} onChange={e => setSettings({ ...settings, apiKey: e.target.value })} />
        </Field>
      </>}
      <p className="hint privacy-note">点击翻译后，字幕文字会发送到你选择的翻译服务。视频和音频不会上传，密钥只保存在本机。</p>
      <button className="btn primary wide" disabled={!!job || !p.subtitles.length} onClick={translate}>
        <Languages size={17} />开始翻译
      </button>
    </>}

    {tab === 'style' && <SubtitleStyles store={store} />}
  </>;
}

function SubtitleStyles({ store }: { store: EditorStore }) {
  useEditor(store);
  const [which, setWhich] = useState<'subStyle' | 'transStyle'>('subStyle');
  const p = store.project;
  return <>
    <Slider store={store} label="字幕位置" value={p.subY} min={0.1} max={1} step={0.01}
      onChange={v => store.update(d => { d.subY = v; })} format={v => `${Math.round(v * 100)}%`} />
    <Choices value={which} options={[{ value: 'subStyle', label: '原文样式' }, { value: 'transStyle', label: '译文样式' }]} onChange={setWhich} />
    <StyleEditor store={store} style={p[which]} onChange={patch => store.update(d => { Object.assign(d[which], patch); })} />
  </>;
}
