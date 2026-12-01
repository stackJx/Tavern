import { PROVIDER_TEMPLATES } from '@tavern/shared/provider-templates';
import { ArrowUpRight, Bot, Cable, CircleDot, Cloud, Server, Sparkles, Waves } from 'lucide-react';

export type Template = (typeof PROVIDER_TEMPLATES)[number];
const icons = [Bot, Waves, CircleDot, Cloud, Sparkles, Cable, Server];

export function TemplatePicker({ onPick }: { onPick: (template: Template) => void }) {
  return <div className="template-grid" aria-label="模型接入快捷模板">
    {PROVIDER_TEMPLATES.map((template, index) => {
      const Icon = icons[index];
      return <button key={template.name} className="template-card" onClick={() => onPick(template)}>
        <span className="template-icon"><Icon size={18} aria-hidden="true" /></span>
        <span><strong>{template.name}</strong><small>{new URL(template.base_url).hostname}</small></span>
        <ArrowUpRight size={14} className="template-arrow" aria-hidden="true" />
      </button>;
    })}
  </div>;
}
