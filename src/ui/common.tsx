import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { EditorStore } from './store';

export function Sheet({ title, children, onClose, tall = false }: {
  title: string; children: ReactNode; onClose: () => void; tall?: boolean;
}) {
  return (
    <div className="sheet-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <section className={`sheet ${tall ? 'tall' : ''}`} role="dialog" aria-label={title}>
        <div className="sheet-grip" />
        <header className="sheet-header">
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="关闭" onClick={onClose}><X size={20} /></button>
        </header>
        <div className="sheet-body">{children}</div>
      </section>
    </div>
  );
}

export function Panel({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <section className="edit-panel">
      <header className="panel-header">
        <span>{title}</span>
        <button className="done-btn" onClick={onClose}>完成</button>
      </header>
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function Slider({ store, label, value, min, max, step = 1, onChange, format }: {
  store: EditorStore;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) {
  const [local, setLocal] = useState(value);
  const active = useRef(false);
  useEffect(() => { if (!active.current) setLocal(value); }, [value]);

  const start = () => {
    if (!active.current) {
      active.current = true;
      store.begin();
    }
  };
  const finish = () => {
    if (active.current) {
      active.current = false;
      store.end();
    }
  };
  return (
    <label className="slider-row">
      <span className="slider-label">{label}</span>
      <input
        type="range" min={min} max={max} step={step} value={Number.isFinite(local) ? local : min}
        onPointerDown={start}
        onPointerUp={finish}
        onPointerCancel={finish}
        onBlur={finish}
        onKeyDown={start}
        onKeyUp={finish}
        onChange={e => {
          const v = Number(e.target.value);
          setLocal(v);
          onChange(v);
        }}
      />
      <span className="slider-value">{format ? format(local) : String(Math.round(local * 100) / 100)}</span>
    </label>
  );
}

export function Choices<T extends string | number>({ value, options, onChange }: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="choices">
      {options.map(o => (
        <button key={String(o.value)} className={`choice ${o.value === value ? 'active' : ''}`} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ label, checked, onChange, hint }: {
  label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string;
}) {
  return (
    <label className="toggle-row">
      <span>{label}{hint && <small>{hint}</small>}</span>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <i className="toggle" />
    </label>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="field"><div className="field-label">{label}</div>{children}</div>;
}

export function Progress({ value, text }: { value: number; text: string }) {
  return (
    <div className="progress-block">
      <div className="progress-text"><span>{text}</span><b>{Math.round(value * 100)}%</b></div>
      <div className="progress"><div style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} /></div>
    </div>
  );
}

export const pct = (v: number) => `${Math.round(v * 100)}%`;
export const sec = (v: number) => `${v.toFixed(1)}s`;

export function errorText(e: any) {
  if (e?.name === 'QuotaExceededError') return '手机存储空间不足，请清理空间后重试';
  return e?.message || String(e);
}
