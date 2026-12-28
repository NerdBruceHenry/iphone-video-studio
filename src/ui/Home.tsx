import { useEffect, useRef, useState } from 'react';
import {
  ArchiveRestore, Copy, Download, Film, MoreHorizontal, Plus, Settings,
  ShieldCheck, Trash2, Clapperboard, Smartphone, Pencil,
} from 'lucide-react';
import { createBackup, restoreBackup, safeName, shareBlob } from '../core/backup';
import { clearExportFiles, deleteProject, listProjects, requestPersistence, saveProject } from '../core/db';
import { downloadModel, clearModels, MODELS, type ModelSize } from '../core/asr';
import { duration, fmt, fmtBytes, newProject, uid, type Project, type Ratio } from '../core/model';
import { Choices, errorText, Progress, Sheet } from './common';

export function Home({ onOpen, toast }: { onOpen: (p: Project) => void; toast: (s: string) => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [menu, setMenu] = useState<Project | null>(null);
  const [settings, setSettings] = useState(false);
  const [creating, setCreating] = useState(false);
  const restoreRef = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    try {
      setProjects(await listProjects());
    } catch (e) {
      toast(errorText(e));
    } finally {
      setLoaded(true);
    }
  };
  useEffect(() => { void refresh(); }, []);

  const create = async (ratio: Ratio, template?: string) => {
    const p = newProject(template ? `${template} ${new Date().getMonth() + 1}.${new Date().getDate()}` : undefined);
    p.ratio = ratio;
    if (template === '双语口播') {
      p.bilingual = true;
      p.subStyle.animation = 'karaoke';
    } else if (template === '旅行短片') {
      p.subStyle.animation = 'fade';
    } else if (template === '电影片段') {
      p.bgMode = 'color';
      p.subStyle.font = 'Songti SC';
    }
    try {
      await saveProject(p);
      void requestPersistence();
      setCreating(false);
      onOpen(p);
    } catch (e) {
      toast(errorText(e));
    }
  };

  const standalone = typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone);

  return <div className="home">
    <header className="home-top">
      <div className="brand"><span className="brand-mark"><Clapperboard size={19} strokeWidth={1.5} /></span><span>LUMIÈRE</span></div>
      <button className="icon-btn round" aria-label="设置与存储" onClick={() => setSettings(true)}><Settings size={20} /></button>
    </header>

    <section className="hero">
      <div className="eyebrow">PRIVATE FILM STUDIO</div>
      <h1>让每一段旅程，<br /><em>成为一部作品。</em></h1>
      <p>随时剪辑，离线可用。你的素材只留在这台 iPhone 上。</p>
      <button className="hero-btn" onClick={() => setCreating(true)}><Plus size={20} />开始新作品</button>
      <div className="hero-lines" aria-hidden="true"><i /><i /><i /></div>
    </section>

    {!standalone && <div className="install-tip"><Smartphone size={18} /><span>在 Safari 中点击“分享”，选择<strong>添加到主屏幕</strong>，即可全屏使用。</span></div>}

    <section className="home-section">
      <div className="section-head"><h2>创作模板</h2><span>TEMPLATES</span></div>
      <div className="templates">
        <button className="template t1" onClick={() => create('9:16', '旅行短片')}><span>01</span><b>旅行短片</b><small>竖屏 9:16</small></button>
        <button className="template t2" onClick={() => create('9:16', '双语口播')}><span>02</span><b>双语口播</b><small>动态双语字幕</small></button>
        <button className="template t3" onClick={() => create('16:9', '电影片段')}><span>03</span><b>电影片段</b><small>横屏 16:9</small></button>
      </div>
    </section>

    <section className="home-section">
      <div className="section-head">
        <h2>我的作品 <small>{projects.length}</small></h2>
        <button className="text-btn" onClick={() => restoreRef.current?.click()}><ArchiveRestore size={15} />恢复备份</button>
      </div>
      {loaded && !projects.length && <div className="no-projects">
        <Film size={30} strokeWidth={1.2} />
        <b>还没有作品</b>
        <span>从相册导入视频或照片，开始第一次剪辑。</span>
      </div>}
      <div className="project-grid">
        {projects.map(p => (
          <article className="project-card" key={p.id}>
            <button className="project-cover" onClick={() => onOpen(p)} aria-label={`打开 ${p.name}`}>
              {p.cover ? <img src={p.cover} alt="" /> : <Film size={28} strokeWidth={1.2} />}
              <span className="project-duration">{fmt(duration(p))}</span>
              <span className="project-ratio">{p.ratio}</span>
            </button>
            <div className="project-info">
              <button onClick={() => onOpen(p)}>
                <b>{p.name}</b>
                <small>{new Date(p.updated).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>
              </button>
              <button className="icon-btn" aria-label={`管理 ${p.name}`} onClick={() => setMenu(p)}><MoreHorizontal size={19} /></button>
            </div>
          </article>
        ))}
      </div>
    </section>

    <footer className="home-footer"><ShieldCheck size={14} />本地保存 · 识别和翻译需你手动开始</footer>

    <input ref={restoreRef} type="file" hidden onChange={async e => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (!f) return;
      try {
        const p = await restoreBackup(f);
        await refresh();
        toast(`已恢复作品：${p.name}`);
      } catch (err) {
        toast(errorText(err));
      }
    }} />

    {creating && <Sheet title="开始新作品" onClose={() => setCreating(false)}>
      <p className="hint">选择画面比例，之后也可以随时修改。</p>
      <div className="ratio-grid">
        {([
          ['9:16', '竖屏短视频'], ['16:9', '横屏影片'], ['1:1', '方形画面'],
          ['3:4', '社交图文'], ['4:3', '经典画幅'],
        ] as [Ratio, string][]).map(([r, label]) => {
          const [w, h] = r.split(':').map(Number);
          return <button key={r} className="ratio-card" onClick={() => create(r)}>
            <i style={{ width: w >= h ? 42 : 42 * w / h, height: h >= w ? 42 : 42 * h / w }} />
            <b>{r}</b><span>{label}</span>
          </button>;
        })}
      </div>
    </Sheet>}

    {menu && <Sheet title={menu.name} onClose={() => setMenu(null)}>
      <button className="btn wide" onClick={async () => {
        const name = window.prompt('作品名称', menu.name);
        if (name?.trim()) {
          await saveProject({ ...menu, name: name.trim(), updated: Date.now() });
          setMenu(null); await refresh();
        }
      }}><Pencil size={17} />重命名</button>
      <button className="btn wide" onClick={async () => {
        await saveProject({ ...structuredClone(menu), id: uid(), name: `${menu.name} 副本`, created: Date.now(), updated: Date.now() });
        setMenu(null); await refresh();
      }}><Copy size={17} />创建副本</button>
      <button className="btn wide" onClick={async () => {
        try {
          const blob = await createBackup(menu);
          await shareBlob(blob, `${safeName(menu.name)}.ivs`, 'application/octet-stream');
        } catch (e) { toast(errorText(e)); }
      }}><Download size={17} />备份项目到“文件”</button>
      <button className="btn wide danger" onClick={async () => {
        if (!window.confirm(`确定删除“${menu.name}”吗？删除后无法恢复。`)) return;
        await deleteProject(menu.id);
        setMenu(null);
        await refresh();
      }}><Trash2 size={17} />删除作品</button>
    </Sheet>}

    {settings && <SettingsSheet onClose={() => setSettings(false)} toast={toast} />}
  </div>;
}

function SettingsSheet({ onClose, toast }: { onClose: () => void; toast: (s: string) => void }) {
  const [usage, setUsage] = useState({ usage: 0, quota: 0 });
  const [persisted, setPersisted] = useState(false);
  const [model, setModel] = useState<ModelSize>('base');
  const [mirror, setMirror] = useState(false);
  const [job, setJob] = useState<{ value: number; text: string } | null>(null);
  const abort = useRef<AbortController | null>(null);

  const refresh = async () => {
    try {
      const e = await navigator.storage?.estimate?.();
      setUsage({ usage: e?.usage || 0, quota: e?.quota || 0 });
      setPersisted(!!(await navigator.storage?.persisted?.()));
    } catch { /* ignore */ }
  };
  useEffect(() => {
    void refresh();
    return () => abort.current?.abort();
  }, []);

  return <Sheet title="设置与存储" onClose={onClose} tall>
    <div className="storage-card">
      <span>本应用已使用</span>
      <b>{fmtBytes(usage.usage)}</b>
      <small>浏览器可用配额约 {fmtBytes(usage.quota)}</small>
      <small>{persisted ? '已启用持久化存储' : '建议添加到主屏幕，并定期备份重要作品'}</small>
    </div>

    <h3 className="subheading">出行前准备离线字幕</h3>
    <Choices value={model} onChange={setModel} options={MODELS.map(m => ({ value: m.id, label: <><b>{m.name}</b><small>{m.size}</small></> }))} />
    <label className="check-line"><input type="checkbox" checked={mirror} onChange={e => setMirror(e.target.checked)} />使用镜像下载模型</label>
    {job ? <>
      <Progress value={job.value} text={job.text} />
      <button className="btn wide" onClick={() => abort.current?.abort()}>取消下载</button>
    </> : <button className="btn primary wide" onClick={async () => {
      const c = new AbortController();
      abort.current = c;
      setJob({ value: 0, text: '正在准备下载' });
      try {
        await downloadModel(model, mirror, (value, text) => setJob({ value, text }), c.signal);
        toast('字幕模型已下载，可离线使用');
      } catch (e: any) {
        if (e?.name !== 'AbortError') toast(errorText(e));
      } finally {
        setJob(null);
        abort.current = null;
        void refresh();
      }
    }}><Download size={17} />下载字幕模型</button>}

    <h3 className="subheading">清理空间</h3>
    <button className="btn wide" onClick={async () => {
      await clearExportFiles();
      toast('已清理临时导出文件');
      void refresh();
    }}>清理临时导出文件</button>
    <button className="btn wide" onClick={async () => {
      if (!window.confirm('删除已下载的字幕模型？下次使用自动字幕时需要重新下载。')) return;
      await clearModels();
      toast('已删除字幕模型');
      void refresh();
    }}>删除字幕模型</button>

    <h3 className="subheading">隐私</h3>
    <p className="hint">所有视频、照片、音频和项目都保存在当前设备的浏览器存储中。应用不包含统计或广告。只有在你主动开始云端字幕识别或在线翻译时，才会发送对应的声音或字幕文字。密钥只保存在本机。</p>
    <p className="hint">删除主屏幕上的应用或清除 Safari 网站数据，也会删除本地作品。请通过作品菜单定期备份。</p>
  </Sheet>;
}
