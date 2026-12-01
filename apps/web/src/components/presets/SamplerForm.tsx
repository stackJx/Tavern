import type { SamplerParams } from '@tavern/shared';
import { contextLabel } from '../../lib/model-display';
import { Field } from '../Field';
import { Button, Collapsible, Input, Slider, Switch, TagInput } from '../ui';

const advanced = [
  { name: 'top_p', label: 'Top-P', min: 0, max: 1, step: 0.01 },
  { name: 'top_k', label: 'Top-K', min: 0, max: 200, optional: true },
  { name: 'min_p', label: 'Min-P', min: 0, max: 1, step: 0.01, optional: true },
  { name: 'presence_penalty', label: 'Presence Penalty', min: -2, max: 2, step: 0.01, optional: true },
  { name: 'frequency_penalty', label: 'Frequency Penalty', min: -2, max: 2, step: 0.01, optional: true },
] as const;
const styles = [
  { label: '稳定贴设定', value: 0.6 },
  { label: '均衡自然', value: 0.85 },
  { label: '高创意脑洞', value: 1.1 },
];

export function SamplerForm({ sampler, onChange, modelWindow }: {
  sampler: SamplerParams; onChange: (sampler: SamplerParams) => void; modelWindow?: number;
}) {
  const update = (fields: Partial<SamplerParams>) => onChange({ ...sampler, ...fields });
  const auto = sampler.auto_context_window !== false;
  return <>
    <section className="panel simple-preset-card stack">
      <div className="panel-title"><h2>回复风格</h2></div>
      <div className="style-choices" aria-label="选择回复风格">
        {styles.map(({ label, value }) => <Button key={label} className="style-choice" variant="secondary" aria-pressed={sampler.temperature === value}
          onClick={() => update({ temperature: value })}><strong>{label}</strong><span className="mono">{value}</span></Button>)}
      </div>
      <div className="simple-slider">
        <Slider label="创意度（Temperature）" value={sampler.temperature} min={0} max={2} step={0.01}
          onChange={(temperature) => { if (temperature !== undefined) update({ temperature }); }} />
        <div className="slider-labels"><span>严谨</span><span>脑洞</span></div>
      </div>
      <div className="simple-slider">
        <Slider label="单次回复长度" value={sampler.max_tokens} min={1} max={Math.max(8192, sampler.max_tokens)}
          onChange={(max_tokens) => { if (max_tokens !== undefined) update({ max_tokens }); }} />
        <div className="slider-labels"><span>短</span><span>适中</span><span>长</span></div>
      </div>
      <div className="context-setting">
        <Switch label={`自动跟随所选模型${modelWindow ? ` · ${contextLabel(modelWindow)}` : ''}`} checked={auto}
          onChange={(auto_context_window) => update({ auto_context_window })} />
        {auto && !modelWindow && <p className="muted text-sm">模型没有提供可识别的上限时，使用预设的 {contextLabel(sampler.context_window)}。</p>}
        {!auto && <Field label="手动上下文窗口（Token）">{(id) => <Input id={id} type="number" min={1} step={1} required
          defaultValue={sampler.context_window} onChange={(event) => {
            if (event.target.validity.valid && event.target.value) update({ context_window: Number(event.target.value) });
          }} />}</Field>}
      </div>
    </section>
    <Collapsible label="高级采样参数" className="simple-advanced">
      <div className="stack">
        {advanced.map(({ name, ...params }) => <Slider key={name} {...params} value={sampler[name]}
          max={Math.max(params.max, sampler[name] ?? 0)} onChange={(value) => update({ [name]: value })} />)}
        <Field label="停止序列">{(id) => <TagInput id={id} label="停止序列" value={sampler.stop_sequences} onChange={(stop_sequences) => update({ stop_sequences })} />}</Field>
      </div>
    </Collapsible>
  </>;
}
