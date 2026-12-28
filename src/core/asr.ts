import { monoAudio, type AudioSourceFilter } from './audio';
import { duration, uid, type Asset, type Project, type Subtitle } from './model';

export type ModelSize = 'tiny' | 'base' | 'small';
export const MODELS: { id: ModelSize; name: string; size: string }[] = [
  { id: 'tiny', name: '快速', size: '约 45 MB' },
  { id: 'base', name: '标准', size: '约 80 MB' },
  { id: 'small', name: '精准', size: '约 250 MB' },
];

function runWorker(message: any, onProgress: (f: number, text: string) => void, signal: AbortSignal, transfer: Transferable[] = []) {
  return new Promise<{ start: number; end: number; text: string }[]>((resolve, reject) => {
    const worker = new Worker(new URL('./asr.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => {
      worker.terminate();
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      finish();
      reject(new DOMException('已取消', 'AbortError'));
    };
    signal.addEventListener('abort', abort);
    worker.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') {
        if (m.stage === 'download') onProgress(m.progress * 0.3 + 0.1, `正在准备识别模型 ${Math.round(m.progress * 100)}%`);
        else onProgress(0.4 + m.progress * 0.6, `正在识别语音 ${Math.round(m.progress * 100)}%`);
      } else if (m.type === 'done') {
        finish();
        resolve(m.chunks);
      } else if (m.type === 'error') {
        finish();
        reject(new Error(m.message));
      }
    };
    worker.onerror = e => {
      finish();
      reject(new Error(e.message || '语音识别运行失败，请尝试更小的模型'));
    };
    worker.postMessage({ ...message, base: new URL(import.meta.env.BASE_URL, window.location.href).href }, transfer);
  });
}

export async function downloadModel(model: ModelSize, mirror: boolean, onProgress: (f: number, text: string) => void, signal: AbortSignal) {
  await runWorker({ type: 'load', model, mirror }, onProgress, signal);
}

export async function recognize(
  p: Project, assets: Record<string, Asset>,
  opts: { model: ModelSize; language: string; source: AudioSourceFilter; mirror: boolean },
  onProgress: (f: number, text: string) => void, signal: AbortSignal,
): Promise<Subtitle[]> {
  const total = duration(p);
  if (total > 20 * 60) throw new Error('手机端单次自动识别支持 20 分钟以内的作品');
  const audio = await monoAudio(p, assets, opts.source, f => onProgress(f * 0.1, '正在提取声音'), () => signal.aborted);
  const chunks = await runWorker(
    { type: 'transcribe', model: opts.model, language: opts.language, mirror: opts.mirror, audio },
    onProgress, signal, [audio.buffer],
  );
  return phrasesToSubtitles(chunks, total);
}

export function phrasesToSubtitles(chunks: { start: number; end: number; text: string }[], total: number): Subtitle[] {
  const out: Subtitle[] = [];
  for (const c of chunks) {
    const cjk = /[\u3040-\u30ff\u4e00-\u9fff]/.test(c.text);
    const max = cjk ? 16 : 42;
    const pieces = c.text.match(/[^。！？!?，,；;、]+[。！？!?，,；;、]?/g) || [c.text];
    const split: string[] = [];
    for (const piece of pieces) {
      const chars = Array.from(piece.trim());
      if (!chars.length) continue;
      if (!cjk) {
        let line = '';
        for (const word of piece.trim().split(/\s+/)) {
          if (line && (line + ' ' + word).length > max) {
            split.push(line);
            line = word;
          } else line = line ? line + ' ' + word : word;
        }
        if (line) split.push(line);
      } else {
        for (let i = 0; i < chars.length; i += max) split.push(chars.slice(i, i + max).join(''));
      }
    }
    const weight = split.reduce((s, x) => s + Array.from(x).length, 0) || 1;
    let t = c.start;
    for (const text of split) {
      const len = (c.end - c.start) * Array.from(text).length / weight;
      const clean = text.replace(/[，。、,；;]+$/g, '').trim();
      if (clean && t < total) {
        out.push({ id: uid(), start: t, end: Math.min(total, t + len), text: clean, translation: '' });
      }
      t += len;
    }
  }
  return out;
}

export async function clearModels() {
  if ('caches' in window) await caches.delete('transformers-cache');
}
