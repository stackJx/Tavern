import type { ProviderModelInfo } from '@tavern/shared';
import { ModelBadges } from '../../lib/model-display';
import { Select } from '../ui';

export function ModelPicker({ models, value, onChange, label = '选择模型', id }: {
  models: ProviderModelInfo[]; value: string; onChange: (value: string) => void; label?: string; id?: string;
}) {
  const selected = models.find((model) => model.id === value);
  return <div className="model-picker">
    <Select id={id} label={label} value={value} onChange={onChange} searchable={models.length > 5}
      placeholder="选择一个已发现的模型" options={models.map((model) => ({
        value: model.id, label: model.name && model.name.toLowerCase() !== model.id.toLowerCase() ? `${model.name} · ${model.id}` : model.id,
        detail: <ModelBadges model={model} />,
      }))} />
    {selected && <ModelBadges model={selected} />}
  </div>;
}
