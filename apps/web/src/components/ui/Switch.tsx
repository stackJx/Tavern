import { Switch as Radix } from 'radix-ui';
import { useId } from 'react';

interface Props { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; }
export function Switch({ label, checked, onChange, disabled }: Props) {
  const id = useId();
  return <div className="ui-switch-row">
    <Radix.Root id={id} aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} className="ui-switch">
      <span className="switch-track"><Radix.Thumb className="switch-thumb" /></span>
    </Radix.Root>
    <label htmlFor={id}>{label}</label>
  </div>;
}
