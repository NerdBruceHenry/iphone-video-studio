import { encodeWav, monoAudio, type AudioSourceFilter } from './audio';
import { phrasesToSubtitles } from './asr';
import { getSetting, setSetting } from './db';
import { duration, type Asset, type Project, type Subtitle } from './model';

export type SpeechProvider = 'google' | 'azure' | 'local';

export interface SpeechSettings {
  provider: SpeechProvider;
  googleKey: string;
  azureKey: string;
  azureRegion: string;
}

export const defaultSpeech: SpeechSettings = {
  provider: 'google',
  googleKey: '',
  azureKey: '',
  azureRegion: 'eastasia',
};

export const AZURE_REGIONS: { id: string; name: string }[] = [
  { id: 'eastasia', name: '东亚（香港）' },
  { id: 'southeastasia', name: '东南亚' },
  { id: 'japaneast', name: '日本东部' },
  { id: 'koreacentral', name: '韩国中部' },
  { id: 'eastus', name: '美国东部' },
  { id: 'westus2', name: '美国西部' },
  { id: 'westeurope', name: '西欧' },
  { id: 'northeurope', name: '北欧' },
];

const LANG: Record<string, { azure: string; google: string }> = {
  zh: { azure: 'zh-CN', google: 'zh-CN' },
  en: { azure: 'en-US', google: 'en-US' },
  ja: { azure: 'ja-JP', google: 'ja-JP' },
  ko: { azure: 'ko-KR', google: 'ko-KR' },
};

export async function loadSpeechSettings(): Promise<SpeechSettings> {
  const saved = await getSetting<Partial<SpeechSettings>>('speech');
  return { ...defaultSpeech, ...saved };
}

export async function saveSpeechSettings(settings: SpeechSettings) {
  await setSetting('speech', settings);
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
}

async function readError(res: Response) {
  const text = await res.text().catch(() => '');
  try {
    const json = JSON.parse(text);
    return json?.error?.message || json?.message || text || res.statusText;
  } catch {
    return text || res.statusText;
  }
}

function parseOffset(value: string | undefined): number {
  if (!value) return 0;
  const n = Number(String(value).replace(/s$/, ''));
  return Number.isFinite(n) ? n : 0;
}

function groupWords(words: { word: string; start: number; end: number }[]) {
  const chunks: { start: number; end: number; text: string }[] = [];
  let cur: { start: number; end: number; text: string } | null = null;
  for (const w of words) {
    const word = w.word.trim();
    if (!word) continue;
    const cjk = /[\u3040-\u30ff\u4e00-\u9fff]/.test(word);
    const gap = cur ? w.start - cur.end : 0;
    const long = cur ? Array.from(cur.text).length >= (cjk ? 16 : 42) : false;
    if (!cur || gap > 0.55 || long || /[。！？!?]$/.test(cur.text)) {
      cur = { start: w.start, end: Math.max(w.end, w.start + 0.2), text: word };
      chunks.push(cur);
    } else {
      cur.text += cjk || /[\u3040-\u30ff\u4e00-\u9fff]/.test(cur.text) ? word : ` ${word}`;
      cur.end = Math.max(cur.end, w.end);
    }
  }
  return chunks;
}

async function googleTranscribe(wav: Blob, key: string, language: string, span: number, signal: AbortSignal) {
  const bytes = new Uint8Array(await wav.arrayBuffer());
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  const data = btoa(binary);
  const lang = LANG[language]?.google;
  const body = {
    contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data } }] }],
    generationConfig: {
      audioTranscriptionConfig: {
        wordTimestamp: true,
        mode: 'VERBATIM',
        ...(lang ? { languageCodes: [lang] } : {}),
      },
    },
  };

  const call = async (model: string, payload: unknown) => {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) throw new Error(await readError(res));
    return res.json();
  };

  let json: any;
  try {
    json = await call('gemini-3.5-transcribe', body);
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    const message = String(e?.message || e);
    if (!/not found|not supported|NOT_FOUND|is not found/i.test(message)) throw e;
    json = await call('gemini-2.5-flash', {
      contents: [{
        parts: [
          { inlineData: { mimeType: 'audio/wav', data } },
          { text: `请转写这段音频${lang ? `，语言是 ${lang}` : ''}。只返回 JSON 数组，每项包含 start、end（秒）和 text。按句子切分，不要解释。` },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json' },
    });
  }

  const parts = json?.candidates?.[0]?.content?.parts || [];
  const words: { word: string; start: number; end: number }[] = [];
  const texts: string[] = [];
  for (const part of parts) {
    const tx = part.audioTranscription || part.audio_transcription;
    if (Array.isArray(tx?.words)) {
      for (const w of tx.words) {
        words.push({
          word: String(w.word || w.text || ''),
          start: parseOffset(w.startOffset || w.start_offset),
          end: parseOffset(w.endOffset || w.end_offset),
        });
      }
    }
    if (part.text) texts.push(String(part.text));
    if (tx?.text) texts.push(String(tx.text));
  }
  if (words.length) return groupWords(words);

  const raw = texts.join('').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw.replace(/^```json\s*|\s*```$/g, ''));
    if (Array.isArray(parsed)) {
      return parsed.map((x: any) => ({
        start: Number(x.start) || 0,
        end: Number(x.end) || (Number(x.start) || 0) + 1,
        text: String(x.text || '').trim(),
      })).filter((x: { text: string }) => x.text);
    }
  } catch { /* fall through */ }
  return [{ start: 0, end: Math.max(0.4, span), text: raw }];
}

async function azureTranscribe(wav: Blob, key: string, region: string, language: string, signal: AbortSignal) {
  const form = new FormData();
  form.append('audio', wav, 'audio.wav');
  const locale = LANG[language]?.azure;
  form.append('definition', JSON.stringify(locale ? { locales: [locale] } : { locales: ['zh-CN', 'en-US', 'ja-JP', 'ko-KR'] }));
  const host = region.includes('.') ? region.replace(/^https?:\/\//, '').replace(/\/$/, '') : `${region}.api.cognitive.microsoft.com`;
  const res = await fetch(`https://${host}/speechtotext/transcriptions:transcribe?api-version=2025-10-15`, {
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': key },
    body: form,
    signal,
  });
  if (!res.ok) throw new Error(await readError(res));
  const json = await res.json();
  const phrases = Array.isArray(json?.phrases) ? json.phrases : [];
  return phrases.map((p: any) => ({
    start: (Number(p.offsetMilliseconds) || 0) / 1000,
    end: ((Number(p.offsetMilliseconds) || 0) + (Number(p.durationMilliseconds) || 0)) / 1000,
    text: String(p.text || '').trim(),
  })).filter((p: { text: string }) => p.text);
}

export async function recognizeCloud(
  p: Project, assets: Record<string, Asset>,
  opts: { provider: 'google' | 'azure'; language: string; source: AudioSourceFilter; settings: SpeechSettings },
  onProgress: (f: number, text: string) => void, signal: AbortSignal,
): Promise<Subtitle[]> {
  const total = duration(p);
  if (total > 20 * 60) throw new Error('单次自动识别支持 20 分钟以内的作品');
  if (opts.provider === 'google' && !opts.settings.googleKey.trim()) throw new Error('请先在设置中填写 Google API 密钥');
  if (opts.provider === 'azure' && !opts.settings.azureKey.trim()) throw new Error('请先在设置中填写 Microsoft 语音密钥');

  onProgress(0.02, '正在提取声音');
  const audio = await monoAudio(p, assets, opts.source, f => onProgress(f * 0.25, '正在提取声音'), () => signal.aborted);
  throwIfAborted(signal);

  const chunks: { start: number; end: number; text: string }[] = [];
  if (opts.provider === 'azure') {
    onProgress(0.35, '正在发送到 Microsoft 识别');
    const wav = encodeWav({ data: [audio], sampleRate: 16000 });
    const phrases = await azureTranscribe(wav, opts.settings.azureKey.trim(), opts.settings.azureRegion.trim() || 'eastasia', opts.language, signal);
    chunks.push(...phrases);
  } else {
    const rate = 16000;
    const span = rate * 4 * 60;
    const count = Math.max(1, Math.ceil(audio.length / span));
    for (let i = 0; i < count; i++) {
      throwIfAborted(signal);
      const from = i * span;
      const slice = audio.subarray(from, Math.min(audio.length, from + span));
      onProgress(0.3 + (i / count) * 0.65, `正在用 Google 识别 ${i + 1}/${count}`);
      const wav = encodeWav({ data: [slice], sampleRate: rate });
      const phrases = await googleTranscribe(wav, opts.settings.googleKey.trim(), opts.language, slice.length / rate, signal);
      const offset = from / rate;
      for (const phrase of phrases) {
        chunks.push({ start: phrase.start + offset, end: phrase.end + offset, text: phrase.text });
      }
    }
  }

  if (!chunks.length) throw new Error('没有识别到语音');
  onProgress(1, '识别完成');
  return phrasesToSubtitles(chunks, total);
}
