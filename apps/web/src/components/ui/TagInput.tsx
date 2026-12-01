import { X } from 'lucide-react';
import { useState } from 'react';
import { Badge } from './Badge';
import { Button } from './Button';
import { Input } from './Input';

export function TagInput({ value, onChange, label, id, maxTags = Infinity, maxLength }: { value: string[]; onChange: (tags: string[]) => void; label: string; id?: string; maxTags?: number; maxLength?: number }) {
  const [draft, setDraft] = useState('');
  function add() {
    const tag = draft.trim();
    if (tag && value.length < maxTags && !value.includes(tag)) onChange([...value, tag]);
    setDraft('');
  }
  return <div className="tag-input">
    {value.map((tag, index) => <Badge key={tag + index} variant="accent" className="tag-chip">
      <span>{tag}</span>
      <Button className="tag-remove" size="icon" variant="ghost" aria-label={`移除 ${tag}`} onClick={() => onChange(value.filter((_, i) => i !== index))}><X /></Button>
    </Badge>)}
    <Input id={id} maxLength={maxLength} aria-label={label} value={draft} placeholder="输入后按 Enter" onChange={(event) => setDraft(event.target.value)}
      onBlur={add} onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); add(); }
        if (event.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1));
      }} />
  </div>;
}
