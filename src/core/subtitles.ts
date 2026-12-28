import { uid, type Subtitle } from './model';

function timeString(t: number) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
}

export function writeSRT(subs: Subtitle[], bilingual: boolean) {
  return [...subs].sort((a, b) => a.start - b.start).map((s, i) =>
    `${i + 1}\n${timeString(s.start)} --> ${timeString(s.end)}\n${s.text}${bilingual && s.translation.trim() ? '\n' + s.translation : ''}\n`
  ).join('\n');
}

function parseTime(s: string) {
  const m = s.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/);
  if (!m) return NaN;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

export function parseSRT(content: string, bilingual: boolean): Subtitle[] {
  const out: Subtitle[] = [];
  const blocks = content.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').filter(l => l.trim());
    const i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const start = parseTime(a), end = parseTime(b);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const body = lines.slice(i + 1);
    out.push({
      id: uid(), start, end,
      text: bilingual ? (body[0] || '') : body.join('\n'),
      translation: bilingual ? body.slice(1).join('\n') : '',
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

export interface TranslationSettings {
  provider: 'mymemory' | 'custom';
  endpoint: string;
  apiKey: string;
  model: string;
}

export const defaultTranslation: TranslationSettings = {
  provider: 'mymemory',
  endpoint: 'https://api.openai.com/v1/chat/completions',
  apiKey: '',
  model: 'gpt-4o-mini',
};

const LANG: Record<string, string> = { zh: 'zh-CN', en: 'en', ja: 'ja', ko: 'ko' };
const LANG_NAME: Record<string, string> = { zh: '简体中文', en: '英语', ja: '日语', ko: '韩语' };

export async function translateSubtitles(
  subs: Subtitle[], target: string, settings: TranslationSettings,
  onProgress: (done: number, id: string, translation: string) => void,
  signal: AbortSignal,
) {
  if (settings.provider === 'custom') {
    if (!/^https:\/\//i.test(settings.endpoint)) throw new Error('翻译服务地址必须使用 HTTPS');
    for (let i = 0; i < subs.length; i += 20) {
      const batch = subs.slice(i, i + 20);
      const res = await fetch(settings.endpoint, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: settings.model,
          messages: [
            { role: 'system', content: `将用户提供的 JSON 字符串数组逐条翻译成${LANG_NAME[target] || target}。只返回相同长度的 JSON 字符串数组，不要添加解释。` },
            { role: 'user', content: JSON.stringify(batch.map(s => s.text)) },
          ],
        }),
      });
      if (!res.ok) throw new Error(`翻译服务返回错误 ${res.status}`);
      const data = await res.json();
      const content: string = data.choices?.[0]?.message?.content || '';
      const cleaned = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      const arr = JSON.parse(cleaned);
      if (!Array.isArray(arr) || arr.length !== batch.length) throw new Error('翻译服务返回的内容格式不正确');
      batch.forEach((s, j) => onProgress(i + j + 1, s.id, String(arr[j])));
    }
    return;
  }

  for (let i = 0; i < subs.length; i++) {
    const s = subs[i];
    const source = /[\u3040-\u30ff]/.test(s.text) ? 'ja'
      : /[\uac00-\ud7af]/.test(s.text) ? 'ko'
      : /[\u4e00-\u9fff]/.test(s.text) ? 'zh' : 'en';
    const from = source === target ? (target === 'en' ? 'zh' : 'en') : source;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(s.text)}&langpair=${encodeURIComponent(`${LANG[from]}|${LANG[target]}`)}`;
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`翻译服务返回错误 ${res.status}`);
    const data = await res.json();
    if (Number(data.responseStatus) !== 200) throw new Error(data.responseDetails || '翻译失败，请稍后重试');
    const textarea = document.createElement('textarea');
    textarea.innerHTML = String(data.responseData?.translatedText || '');
    onProgress(i + 1, s.id, textarea.value);
  }
}
