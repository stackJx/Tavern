import { Slider as Radix } from 'radix-ui';
import { useState } from 'react';
import { Input } from './Input';

interface Props { label: string; value?: number; onChange: (value: number | undefined) => void; min: number; max: number; step?: number; optional?: boolean; disabled?: boolean; }
export function Slider({ label, value, onChange, min, max, step = 1, optional, disabled }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const display = draft ?? value ?? '';
  const clamp = (value: number) => Math.min(max, Math.max(min, value));
  return <div className="ui-slider-field">
    <span>{label}</span>
    <Radix.Root className="ui-slider" min={min} max={max} step={step} disabled={disabled}
      value={[clamp(value ?? min)]} onValueChange={([next]) => { setDraft(null); onChange(next); }}>
      <Radix.Track className="slider-track"><Radix.Range className="slider-range" /></Radix.Track>
      <Radix.Thumb className="slider-thumb" aria-label={label + '滑块'} />
    </Radix.Root>
    <Input inputMode={step < 1 ? 'decimal' : 'numeric'} aria-label={label + '数值'} placeholder={optional ? '默认' : undefined}
      value={display} disabled={disabled} onChange={(event) => {
        const text = event.target.value;
        if (text && !/^-?\d*(\.\d*)?$/.test(text)) return;
        setDraft(text);
        const next = Number(text);
        if (text && Number.isFinite(next) && next >= min && next <= max && (step < 1 || Number.isInteger(next))) onChange(next);
        if (!text && optional) onChange(undefined);
      }} onBlur={() => {
        if (!disabled && draft && Number.isFinite(Number(draft))) onChange(step < 1 ? clamp(Number(draft)) : Math.round(clamp(Number(draft))));
        setDraft(null);
      }} />
  </div>;
}
