import { getBlob, listAssets, putAsset, saveProject } from './db';
import { newProject, RATIOS, uid, usedAssets, type Asset, type Project } from './model';

const MAGIC = 'IVSTUDIO';

export async function createBackup(p: Project): Promise<Blob> {
  const all = await listAssets();
  const ids = usedAssets(p);
  const entries: { asset: Asset; size: number }[] = [];
  const blobs: Blob[] = [];
  for (const id of ids) {
    const asset = all.find(a => a.id === id);
    const blob = await getBlob(id);
    if (!asset || !blob) throw new Error('项目中有素材丢失，无法创建完整备份');
    entries.push({ asset, size: blob.size });
    blobs.push(blob);
  }
  const header = new TextEncoder().encode(JSON.stringify({ format: 1, project: p, entries }));
  const prefix = new Uint8Array(12);
  prefix.set(new TextEncoder().encode(MAGIC));
  new DataView(prefix.buffer).setUint32(8, header.length, true);
  return new Blob([prefix, header, ...blobs], { type: 'application/octet-stream' });
}

export async function restoreBackup(file: Blob): Promise<Project> {
  const prefix = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (new TextDecoder().decode(prefix.slice(0, 8)) !== MAGIC) throw new Error('这不是有效的项目备份文件');
  const len = new DataView(prefix.buffer).getUint32(8, true);
  if (len > file.size - 12) throw new Error('备份文件已损坏');
  const header = JSON.parse(await file.slice(12, 12 + len).text());
  const src = header.project as Project;
  if (!src || src.version !== 1 || !Array.isArray(src.clips) || !Array.isArray(header.entries) || !RATIOS[src.ratio]) {
    throw new Error('备份文件格式不受支持');
  }
  let offset = 12 + len;
  const mapping = new Map<string, string>();
  const pending: { asset: Asset; blob: Blob }[] = [];
  for (const entry of header.entries as { asset: Asset; size: number }[]) {
    if (typeof entry.size !== 'number' || entry.size < 0 || offset + entry.size > file.size) {
      throw new Error('备份文件不完整');
    }
    const id = uid();
    mapping.set(entry.asset.id, id);
    pending.push({
      asset: { ...entry.asset, id },
      blob: file.slice(offset, offset + entry.size, entry.asset.type),
    });
    offset += entry.size;
  }
  const p: Project = { ...newProject(), ...structuredClone(src), id: uid(), created: Date.now(), updated: Date.now() };
  const map = (id: string) => {
    const v = mapping.get(id);
    if (!v) throw new Error('备份中缺少素材');
    return v;
  };
  p.assets = usedAssets(src).map(map);
  p.clips = p.clips.map(c => ({ ...c, assetId: map(c.assetId) }));
  p.audios = p.audios.map(a => ({ ...a, assetId: map(a.assetId) }));
  p.overlays = p.overlays.map(o => o.assetId ? { ...o, assetId: map(o.assetId) } : o);

  for (const item of pending) await putAsset(item.asset, item.blob);
  await saveProject(p);
  return p;
}

export function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || '作品';
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function shareBlob(blob: Blob, name: string, type?: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], name, { type: type || blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (e: any) {
      if (e?.name === 'AbortError') return 'cancelled';
      throw e;
    }
  }
  downloadBlob(blob, name);
  return 'downloaded';
}
