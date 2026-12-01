import type { StateField, StateValue } from '@tavern/shared';
import { Field } from '../Field';
import { Input, Select, Switch, TagInput } from '../ui';

export function StateValueInput({ field, value, label, onChange }: {
  field: StateField; value: StateValue; label: string; onChange: (value: StateValue) => void;
}) {
  if (field.type === 'boolean') return <Switch label={label} checked={value === true} onChange={onChange} />;
  return <Field label={label}>{(id) => {
    if (field.type === 'enum') return <Select id={id} label={label} value={String(value)} onChange={onChange}
      options={field.options.map((option) => ({ value: option, label: option }))} />;
    if (field.type === 'list') return <TagInput id={id} label={label} value={Array.isArray(value) ? value : []} onChange={onChange} />;
    if (field.type === 'number') return <Input id={id} type="number" step="any" inputMode="decimal" value={value === '' ? '' : Number(value)}
      onChange={(event) => onChange(event.target.value === '' ? '' : event.target.valueAsNumber)} />;
    return <Input id={id} value={String(value)} onChange={(event) => onChange(event.target.value)} />;
  }}</Field>;
}
