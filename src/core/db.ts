import type { Asset, Project } from './model';
import { usedAssets } from './model';

let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open('iphone-video-studio', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('projects', { keyPath: 'id' });
        d.createObjectStore('assets', { keyPath: 'id' });
        d.createObjectStore('blobs');
        d.createObjectStore('settings');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}

async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const d = await db();
  return new Promise<T>((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let req: IDBRequest<T> | void;
    try {
      req = fn(t);
    } catch (e) {
      reject(e);
      return;
    }
    t.oncomplete = () => resolve(req ? req.result : (undefined as T));
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('本地存储操作已中止，可能是手机空间不足'));
  });
}

export const listProjects = async () =>
  (await tx<Project[]>('projects'.split(','), 'readonly', t => t.objectStore('projects').getAll()))
    .sort((a, b) => b.updated - a.updated);

export const getProject = (id: string) =>
  tx<Project | undefined>(['projects'], 'readonly', t => t.objectStore('projects').get(id));

export const saveProject = (p: Project) =>
  tx(['projects'], 'readwrite', t => { t.objectStore('projects').put(p); });

export const listAssets = () =>
  tx<Asset[]>(['assets'], 'readonly', t => t.objectStore('assets').getAll());

export const getBlob = (id: string) =>
  tx<Blob | undefined>(['blobs'], 'readonly', t => t.objectStore('blobs').get(id));

export const putAsset = (a: Asset, blob: Blob) =>
  tx(['assets', 'blobs'], 'readwrite', t => {
    t.objectStore('assets').put(a);
    t.objectStore('blobs').put(blob, a.id);
  });

export const updateAsset = (a: Asset) =>
  tx(['assets'], 'readwrite', t => { t.objectStore('assets').put(a); });

export const getSetting = <T,>(key: string) =>
  tx<T | undefined>(['settings'], 'readonly', t => t.objectStore('settings').get(key));

export const setSetting = (key: string, value: unknown) =>
  tx(['settings'], 'readwrite', t => { t.objectStore('settings').put(value, key); });

export async function deleteProject(id: string) {
  await tx(['projects'], 'readwrite', t => { t.objectStore('projects').delete(id); });
  await collectGarbage();
}

export async function collectGarbage(): Promise<number> {
  const projects = await listProjects();
  const keep = new Set(projects.flatMap(usedAssets));
  const assets = await listAssets();
  let freed = 0;
  for (const a of assets) {
    if (!keep.has(a.id)) {
      freed += a.size;
      await tx(['assets', 'blobs'], 'readwrite', t => {
        t.objectStore('assets').delete(a.id);
        t.objectStore('blobs').delete(a.id);
      });
    }
  }
  return freed;
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch {
    /* Persistence is optional. */
  }
}

export async function opfsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (!navigator.storage?.getDirectory) return null;
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle('exports', { create: true });
  } catch {
    return null;
  }
}

export async function clearExportFiles() {
  const dir = await opfsDir();
  if (!dir) return;
  try {
    const names: string[] = [];
    for await (const name of (dir as any).keys()) names.push(name);
    for (const n of names) await dir.removeEntry(n);
  } catch {
    /* Ignore files that are still in use. */
  }
}
