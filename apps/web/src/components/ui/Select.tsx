import { Check, ChevronDown, ChevronUp, Search } from 'lucide-react';
import { Select as Radix } from 'radix-ui';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Input } from './Input';

export type Option<T extends string = string> = { value: T; label: string; detail?: ReactNode; disabled?: boolean };
interface Props<T extends string> {
  label: string; value: T; onChange: (value: T) => void;
  options: readonly Option<T>[]; placeholder?: string; id?: string; disabled?: boolean; searchable?: boolean; className?: string;
}
const empty = '__tavern_empty_value__';
export function Select<T extends string>({ label, value, onChange, options, placeholder = '请选择', id, disabled, searchable = options.length > 7, className }: Props<T>) {
  const [query, setQuery] = useState('');
  const filtered = options.filter((option) => option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const selected = options.find((option) => option.value === value);
  return <Radix.Root value={selected ? value || empty : ''} disabled={disabled} onValueChange={(next) => onChange((next === empty ? '' : next) as T)} onOpenChange={(open) => { if (!open) setQuery(''); }}>
    <Radix.Trigger id={id} aria-label={label} className={cn('ui-input ui-select', className)}>
      <Radix.Value placeholder={placeholder}>{selected?.label}</Radix.Value><Radix.Icon asChild><ChevronDown size={16} /></Radix.Icon>
    </Radix.Trigger>
    <Radix.Portal>
      <Radix.Content className="ui-menu ui-select-menu" position="popper" sideOffset={6} collisionPadding={12}>
        {searchable && <div className="select-search"><Search size={16} /><Input value={query} onChange={(event) => setQuery(event.target.value)}
          aria-label={'搜索' + label} placeholder="筛选选项" onKeyDown={(event) => {
            if (event.key !== 'Escape' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') event.stopPropagation();
          }} /></div>}
        <Radix.ScrollUpButton className="select-scroll"><ChevronUp size={16} /></Radix.ScrollUpButton>
        <Radix.Viewport className="select-viewport">
          {filtered.length ? filtered.map((option) => <Radix.Item value={option.value || empty} key={option.value} disabled={option.disabled} className="ui-menu-item">
            <Radix.ItemText>{option.label}</Radix.ItemText>{option.detail}<Radix.ItemIndicator><Check size={16} /></Radix.ItemIndicator>
          </Radix.Item>) : <p className="px-3 py-2 muted text-sm">没有匹配选项</p>}
        </Radix.Viewport>
        <Radix.ScrollDownButton className="select-scroll"><ChevronDown size={16} /></Radix.ScrollDownButton>
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>;
}
