import { useCallback, useRef, useState } from 'react';
import { collectGarbage, listAssets } from './core/db';
import type { Project } from './core/model';
import { Editor } from './ui/Editor';
import { Home } from './ui/Home';
import { EditorStore } from './ui/store';

export function App() {
  const [store, setStore] = useState<EditorStore | null>(null);
  const [message, setMessage] = useState('');
  const timer = useRef<any>(null);

  const toast = useCallback((s: string) => {
    setMessage(s);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(''), 3200);
  }, []);

  const open = async (p: Project) => {
    try {
      const assets = await listAssets();
      if (!p.locks) p.locks = {};
      const s = new EditorStore(p, assets);
      s.toast = toast;
      setStore(s);
    } catch (e: any) {
      toast(e?.message || String(e));
    }
  };

  const close = async () => {
    setStore(null);
    // Remove assets that are no longer referenced by any saved project.
    setTimeout(() => { void collectGarbage().catch(() => {}); }, 300);
  };

  return <>
    {store ? <Editor key={store.project.id} store={store} onBack={close} /> : <Home onOpen={open} toast={toast} />}
    {message && <div className="toast" role="status">{message}</div>}
  </>;
}
