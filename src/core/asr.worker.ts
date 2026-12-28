import { env, pipeline } from '@huggingface/transformers';

let recognizer: any = null;
let currentKey = '';

const post = (m: any) => (self as any).postMessage(m);

const LANGUAGES: Record<string, string> = {
  zh: 'chinese',
  en: 'english',
  ja: 'japanese',
  ko: 'korean',
};

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  try {
    const key = `${msg.model}|${msg.mirror}`;
    if (!recognizer || currentKey !== key) {
      if (recognizer) {
        try { await recognizer.dispose(); } catch { /* ignore */ }
        recognizer = null;
      }
      env.allowLocalModels = false;
      env.useBrowserCache = true;
      env.remoteHost = msg.mirror ? 'https://hf-mirror.com/' : 'https://huggingface.co/';
      const onnx: any = env.backends.onnx;
      if (onnx?.wasm) {
        onnx.wasm.numThreads = 1;
        onnx.wasm.proxy = false;
        onnx.wasm.wasmPaths = {
          mjs: new URL(`${msg.base}ort/ort-wasm-simd-threaded.asyncify.mjs`, self.location.origin).href,
          wasm: new URL(`${msg.base}ort/ort-wasm-simd-threaded.asyncify.wasm`, self.location.origin).href,
        };
      }
      const files = new Map<string, { loaded: number; total: number }>();
      recognizer = await (pipeline as any)('automatic-speech-recognition', `Xenova/whisper-${msg.model}`, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: (p: any) => {
          if (p.status === 'progress' && p.file) {
            files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
            let loaded = 0, total = 0;
            for (const f of files.values()) { loaded += f.loaded; total += f.total; }
            post({ type: 'progress', stage: 'download', progress: total ? loaded / total : 0 });
          }
        },
      });
      currentKey = key;
    }
    if (msg.type === 'load') {
      post({ type: 'done', chunks: [] });
      return;
    }

    const audio: Float32Array = msg.audio;
    const rate = 16000;
    const chunks: { start: number; end: number; text: string }[] = [];
    let offset = 0;
    while (offset < audio.length) {
      let end = Math.min(audio.length, offset + rate * 25);
      if (end < audio.length) {
        // Cut at the quietest point near the end of the window.
        let best = end;
        let bestEnergy = Infinity;
        for (let s = end - rate * 5; s < end; s += rate / 5) {
          let energy = 0;
          for (let j = s; j < Math.min(audio.length, s + rate / 5); j += 4) energy += audio[j] * audio[j];
          if (energy < bestEnergy) {
            bestEnergy = energy;
            best = s + Math.floor(rate / 10);
          }
        }
        end = best;
      }
      const part = audio.slice(offset, end);
      let energy = 0;
      for (let i = 0; i < part.length; i += 8) energy += part[i] * part[i];
      const rms = Math.sqrt(energy / Math.max(1, part.length / 8));
      if (rms > 0.002) {
        const options: any = { task: 'transcribe', return_timestamps: true };
        if (LANGUAGES[msg.language]) options.language = LANGUAGES[msg.language];
        const result: any = await recognizer(part, options);
        const base = offset / rate;
        const limit = end / rate;
        if (result.chunks?.length) {
          for (const c of result.chunks) {
            const text = String(c.text || '').trim();
            if (!text) continue;
            const start = base + Number(c.timestamp?.[0] || 0);
            const stop = c.timestamp?.[1] == null ? limit : Math.min(limit, base + Number(c.timestamp[1]));
            chunks.push({ start, end: Math.max(start + 0.1, stop), text });
          }
        } else if (String(result.text || '').trim()) {
          chunks.push({ start: base, end: limit, text: String(result.text).trim() });
        }
      }
      offset = end;
      post({ type: 'progress', stage: 'recognize', progress: offset / audio.length });
    }
    post({ type: 'done', chunks });
  } catch (err: any) {
    post({ type: 'error', message: err?.message || String(err) });
  }
};
