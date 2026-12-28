import { useSyncExternalStore } from 'react';
import { listAssets, saveProject } from '../core/db';
import { duration, editBlocked, type Asset, type Project, type Selection } from '../core/model';
import type { PreviewEngine } from '../core/preview';

export class EditorStore {
  project: Project;
  assets: Record<string, Asset> = {};
  selection: Selection | null = null;
  time = 0;
  playing = false;
  saving: 'saved' | 'saving' | 'error' = 'saved';
  engine: PreviewEngine | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private listeners = new Set<() => void>();
  private version = 0;
  private gesture: string | null = null;
  private saveTimer: any = null;
  private dirty = false;
  private saveChain: Promise<void> = Promise.resolve();
  toast: (message: string) => void = () => {};

  constructor(project: Project, assets: Asset[]) {
    this.project = project;
    for (const a of assets) this.assets[a.id] = a;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  getVersion = () => this.version;

  emit() {
    this.version++;
    for (const l of this.listeners) l();
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  begin() {
    if (this.gesture === null) this.gesture = JSON.stringify(this.project);
  }

  end() {
    if (this.gesture === null) return;
    const before = this.gesture;
    this.gesture = null;
    if (before !== JSON.stringify(this.project)) {
      this.push(before);
      this.changed();
    }
  }

  private push(before: string) {
    this.undoStack.push(before);
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
  }

  update(fn: (p: Project) => void) {
    const before = this.gesture === null ? JSON.stringify(this.project) : null;
    const next = structuredClone(this.project);
    fn(next);
    const blocked = editBlocked(this.project, next);
    if (blocked) {
      this.toast(blocked);
      return;
    }
    this.project = next;
    if (before !== null) this.push(before);
    this.changed();
  }

  private changed() {
    this.project.updated = Date.now();
    this.time = Math.min(this.time, duration(this.project));
    this.engine?.setProject(this.project, this.assets);
    this.dirty = true;
    this.saving = 'saving';
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { void this.flush(); }, 500);
    this.emit();
  }

  undo() {
    this.end();
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(JSON.stringify(this.project));
    this.project = JSON.parse(prev);
    this.fixSelection();
    this.changed();
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify(this.project));
    this.project = JSON.parse(next);
    this.fixSelection();
    this.changed();
  }

  private fixSelection() {
    const s = this.selection;
    if (!s) return;
    const p = this.project;
    const list: { id: string }[] = s.kind === 'clip' ? p.clips : s.kind === 'audio' ? p.audios : s.kind === 'overlay' ? p.overlays : p.subtitles;
    if (!list.some(x => x.id === s.id)) this.selection = null;
  }

  select(s: Selection | null) {
    this.selection = s;
    this.emit();
  }

  setTime(t: number) {
    this.time = t;
    this.emit();
  }

  seek(t: number) {
    if (this.engine) this.engine.seek(t);
    else this.setTime(t);
  }

  addAsset(a: Asset) {
    this.assets = { ...this.assets, [a.id]: a };
  }

  async reloadAssets() {
    const all = await listAssets();
    this.assets = Object.fromEntries(all.map(a => [a.id, a]));
    this.emit();
  }

  flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    if (!this.dirty) return this.saveChain;
    this.dirty = false;
    const snapshot = structuredClone(this.project);
    this.saveChain = this.saveChain.then(async () => {
      try {
        await saveProject(snapshot);
        if (!this.dirty) this.saving = 'saved';
      } catch (e: any) {
        this.dirty = true;
        this.saving = 'error';
        this.toast(`保存失败：${e?.message || '存储空间不足'}`);
      }
      this.emit();
    });
    return this.saveChain;
  }
}

export function useEditor(store: EditorStore) {
  useSyncExternalStore(store.subscribe, store.getVersion);
  return store;
}
