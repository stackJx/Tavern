import { characterStateConfigSchema, initialState, stateFieldSchema, stateTemplates } from '@tavern/shared';
import type { CharacterStateConfig, StateField } from '@tavern/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useDeferredValue } from 'react';
import { optionsFrom } from '../../lib/options';
import { Field } from '../Field';
import { Button, Collapsible, Input, Select, Switch, TagInput, Textarea } from '../ui';
import { SandboxHud } from './SandboxHud';
import { StateValueInput } from './StateValueInput';

const modes = { none: '关闭', declarative: '极简原生状态栏', sandbox: '自定义 HTML 沙箱' } as const;
const types = { number: '数值', string: '文本', boolean: '开关', enum: '选项', list: '列表' } as const;
const forms = { number: '数值 / 文本', bar: '进度条', badge: '徽章', hidden: '隐藏' } as const;
const templates = { romance: '恋爱养成', fantasy_rpg: '奇幻 RPG', mystery: '悬疑推理' } as const;
const defaults = { number: 0, string: '', boolean: false, enum: '', list: [] };
const limits = { min: '最小值', max: '最大值', max_delta: '单轮变动上限' } as const;
const sample = '<p><strong>好感度</strong> <span data-tavern-field="affection">0</span></p>\n<button data-tavern-action="询问她今天的心情">询问心情</button>';

function FieldSettings({ field, change, remove }: {
  field: StateField; change: (fields: Partial<StateField>) => void; remove: () => void;
}) {
  return <div className="panel stack state-field">
    <div className="state-field-heading"><strong className="break-text">{field.label || '状态字段'}</strong>
      <Button variant="ghost" size="icon" aria-label={'删除字段 ' + field.label} onClick={remove}><Trash2 /></Button></div>
    <div className="field-grid single-phone">
      <Field label="显示名称">{(id) => <Input id={id} maxLength={40} value={field.label} onChange={(e) => change({ label: e.target.value })} />}</Field>
      <Field label="字段键">{(id) => <Input id={id} className="mono" maxLength={48} value={field.key} onChange={(e) => change({ key: e.target.value })} />}</Field>
      <Field label="类型">{(id) => <Select id={id} label="类型" options={optionsFrom(types)} value={field.type} onChange={(type) => {
        change({ type, default_value: type === 'enum' ? field.options[0] ?? '' : defaults[type],
          display: type !== 'number' && field.display === 'bar' ? 'number' : field.display });
      }} />}</Field>
      <Field label="显示样式">{(id) => <Select id={id} label="显示样式" options={optionsFrom(forms).filter(({ value }) => value !== 'bar' || field.type === 'number')}
        value={field.display} onChange={(display) => change({ display })} />}</Field>
    </div>
    {field.type === 'enum' && <Field label="可选值">{(id) => <TagInput id={id} label="可选值" value={field.options} onChange={(options) => {
      change({ options, default_value: typeof field.default_value === 'string' && options.includes(field.default_value) ? field.default_value : options[0] ?? '' });
    }} />}</Field>}
    <StateValueInput field={field} label="初始值" value={field.default_value} onChange={(default_value) => change({ default_value })} />
    {field.type === 'number' && <div className="field-grid single-phone">
      {(Object.keys(limits) as (keyof typeof limits)[]).map((key) => <Field label={limits[key]} key={key}>{(id) => <Input id={id} type="number" step="any"
        value={field[key] ?? ''} onChange={(event) => change({ [key]: event.target.value === '' ? undefined : event.target.valueAsNumber })} />}</Field>)}
      <Field label="单位">{(id) => <Input id={id} maxLength={12} value={field.unit ?? ''} onChange={(event) => change({ unit: event.target.value })} />}</Field>
    </div>}
    <Field label="字段说明">{(id) => <Input id={id} maxLength={200} value={field.description} onChange={(event) => change({ description: event.target.value })} />}</Field>
  </div>;
}

function SandboxPreview({ config, characterName }: { config: CharacterStateConfig; characterName: string }) {
  const deferred = useDeferredValue(config);
  const parsed = characterStateConfigSchema.safeParse(deferred);
  return <div className="stack">
    <h3>实时预览</h3>
    {deferred.sandbox_html ? <SandboxHud html={deferred.sandbox_html} state={parsed.success ? initialState(parsed.data) : {}}
      delta={{}} characterName={characterName || '角色'} userName="User" /> : <p className="muted text-sm">输入卡片内容以预览。</p>}
  </div>;
}

export function StateConfigTab({ config, characterName, onChange }: {
  config: CharacterStateConfig; characterName: string; onChange: (config: CharacterStateConfig) => void;
}) {
  const patch = (fields: Partial<CharacterStateConfig>) => onChange({ ...config, ...fields });
  return <div className="stack">
    <Field label="状态栏模式">{(id) => <Select id={id} label="状态栏模式" value={config.mode} options={optionsFrom(modes)} onChange={(mode) => patch({ mode })} />}</Field>
    <div className="toolbar state-templates">{optionsFrom(templates).map(({ value, label }) =>
      <Button key={value} onClick={() => patch({ fields: structuredClone(stateTemplates[value].fields), mode: config.mode === 'none' ? 'declarative' : config.mode })}>{label}</Button>)}</div>
    {config.mode !== 'none' && <>
      <div className="field-grid single-phone">
        <Field label="状态栏位置">{(id) => <Select id={id} label="状态栏位置" value={config.hud_position}
          options={[{ value: 'top', label: '聊天顶部' }, { value: 'drawer', label: '会话设置' }]}
          onChange={(hud_position) => patch({ hud_position })} />}</Field>
        <Switch label="隐藏正文中的状态更新块" checked={config.hide_state_block} onChange={(hide_state_block) => patch({ hide_state_block })} />
      </div>
      <Field label="状态更新指令">{(id) => <Textarea id={id} rows={2} value={config.update_instruction}
        onChange={(event) => patch({ update_instruction: event.target.value })} />}</Field>
      <Collapsible label="状态字段" defaultOpen>
        <div className="stack">{config.fields.map((field, index) => <FieldSettings key={index} field={field} change={(values) => patch({
          fields: config.fields.map((item, i) => i === index ? { ...item, ...values } : item),
        })} remove={() => patch({ fields: config.fields.filter((_, i) => i !== index) })} />)}
          <Button disabled={config.fields.length >= 32} onClick={() => {
            let index = 1;
            while (config.fields.some(({ key }) => key === 'field_' + index)) index++;
            patch({ fields: [...config.fields, stateFieldSchema.parse({ key: 'field_' + index, label: '新字段', type: 'string', default_value: '' })] });
          }}><Plus />添加字段</Button>
        </div>
      </Collapsible>
      {config.mode === 'sandbox' && <Collapsible label="沙箱 HTML 与预览">
        <div className="stack">
          <Field label="沙箱 HTML">{(id) => <Textarea id={id} className="mono" rows={7} spellCheck={false} value={config.sandbox_html}
            onChange={(event) => patch({ sandbox_html: event.target.value })} />}</Field>
          {!config.sandbox_html && <Button onClick={() => patch({ sandbox_html: sample })}>插入示例</Button>}
          <SandboxPreview config={config} characterName={characterName} />
        </div>
      </Collapsible>}
    </>}
  </div>;
}
