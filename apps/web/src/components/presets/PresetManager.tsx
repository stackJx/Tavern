import { Copy, Ellipsis, Plus, Save, SlidersHorizontal, Sparkles, Star, Trash2, Upload } from 'lucide-react';
import { PRESET_TEMPLATES } from '@tavern/shared';
import type { Preset, PresetTemplate, PromptBlock } from '@tavern/shared';
import { useState } from 'react';
import { toast } from 'sonner';
import { presetsApi } from '../../api/presets';
import { useAction } from '../../lib/actions';
import { modelOptions } from '../../lib/model-display';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, Collapsible, ConfirmDialog, Dialog, DropdownMenu, EmptyState, Input, Select, Skeleton, Textarea } from '../ui';
import type { Confirm } from '../ui';
import { BlockListEditor } from './BlockListEditor';
import { SamplerForm } from './SamplerForm';

const builtin: Partial<Record<PromptBlock['identifier'], [string, string]>> = {
  main: ['Roleplay instructions', '主提示词'],
  lore_top: ['Lorebook · Top', '世界书 · 顶部'],
  persona: ['User persona', '用户人设'],
  lore_before_char: ['Lorebook · Before character', '世界书 · 角色前'],
  char_description: ['Character description', '角色描述'],
  char_personality: ['Character personality', '角色性格'],
  char_scenario: ['Scenario', '场景设定'],
  char_system: ['Character instructions', '角色系统指令'],
  lore_after_char: ['Lorebook · After character', '世界书 · 角色后'],
  chat_memory: ['Chat memory', '剧情记忆'],
  mes_example: ['Example dialogue', '示例对话'],
  chat_history: ['Chat history', '聊天历史'],
  lore_bottom: ['Lorebook · Bottom', '世界书 · 底部'],
  post_history: ['Post-history instructions', '后置指令'],
};
const base = '以 {{char}} 的身份与 {{user}} 展开角色扮演。保持人物设定一致，把用户的行动和台词留给用户决定。';
const prose = [
  { name: '细腻小说', text: '用准确的感官细节和有节制的动作描写写出人物的情绪。让对话与环境自然交错，保留余味。' },
  { name: '轻松日常', text: '用口语化的短句和轻松自然的对话。留心生活里的小细节，避免用力制造冲突。' },
  { name: '强剧情推进', text: '每一轮推进一个有后果的变化。通过行动、线索和选择制造张力，在用户可以接手的地方停下。' },
  { name: '沉浸第一人称', text: '使用 {{char}} 的第一人称，以「我」叙述所见、所想和所做。只写这个角色能够感知的事。' },
];

function localized(block: PromptBlock) {
  const names = builtin[block.identifier];
  return names && names[0] === block.name ? { ...block, name: names[1] } : block;
}

function SimpleInstructions({ blocks, onChange }: { blocks: PromptBlock[]; onChange: (blocks: PromptBlock[]) => void }) {
  function content(identifier: 'main' | 'post_history') {
    return blocks.find((block) => block.identifier === identifier)?.content ?? '';
  }
  function setContent(identifier: 'main' | 'post_history', content: string) {
    const index = blocks.findIndex((block) => block.identifier === identifier);
    if (index !== -1) {
      onChange(blocks.map((block, i) => i === index ? { ...block, content, enabled: Boolean(content.trim()) || block.enabled } : block));
    } else if (content.trim()) {
      const id = blocks.some((block) => block.id === identifier) ? identifier + '-simple' : identifier;
      const item = { id, identifier, name: builtin[identifier]![1], role: 'system' as const, content, enabled: true };
      onChange(identifier === 'main' ? [item, ...blocks] : [...blocks, item]);
    }
  }
  return <section className="panel simple-preset-card stack">
    <div className="panel-title"><h2>对话指令</h2><p>写下希望角色如何说话和推进故事。</p></div>
    <div className="toolbar">{prose.map(({ name, text }) => <Button className="prose-chip" key={name} size="sm" variant="secondary"
      aria-pressed={content('main') === base + '\n\n' + text} onClick={() => setContent('main', base + '\n\n' + text)}>{name}</Button>)}</div>
    <Textarea aria-label="对话指令" rows={7} value={content('main')} placeholder="让角色自然接住用户的话，保留人物自己的语气。"
      onChange={(event) => setContent('main', event.target.value)} className="instruction-input" />
    <Collapsible label="后置强调指令（可选）"><Textarea aria-label="后置强调指令" value={content('post_history')} rows={3}
      onChange={(event) => setContent('post_history', event.target.value)} placeholder="例如，叙述结束时留一个可继续的动作。" /></Collapsible>
  </section>;
}

function PresetEditor({ preset, presets, select }: { preset: Preset; presets: Preset[]; select: (id?: string) => void }) {
  const providers = useCatalog((s) => s.providers);
  const refresh = useCatalog.getState().refresh;
  const chat = useChat((state) => state.detail);
  const [draft, setDraft] = useState(() => ({ ...preset, prompt_blocks: preset.prompt_blocks.map(localized) }));
  const [mode, setMode] = useState<'simple' | 'expert'>('simple');
  const [confirm, setConfirm] = useState<Confirm>();
  const { busy, run } = useAction();
  const provider = providers?.find((provider) => provider.id === chat?.provider?.id) ?? chat?.provider ?? providers?.find((provider) => provider.is_default) ?? providers?.[0];
  const model = chat?.model ?? provider?.default_model;
  const modelWindow = modelOptions(provider).find(({ id }) => id === model)?.context_window;
  const save = (makeDefault = false) => void run(async () => {
    const params = draft.sampler_params;
    const saved = await presetsApi.update(preset.id, {
      name: draft.name, description: draft.description, prompt_blocks: draft.prompt_blocks,
      sampler_params: { ...params, top_k: params.top_k ?? null, min_p: params.min_p ?? null,
        presence_penalty: params.presence_penalty ?? null, frequency_penalty: params.frequency_penalty ?? null },
      is_default: makeDefault || preset.is_default,
    });
    setDraft(saved);
    await refresh('presets');
  }, makeDefault ? '已设为默认预设' : '预设已保存');
  const remove = () => setConfirm({
    title: '删除预设？', description: `「${preset.name}」将被永久删除。`, action: async () => {
      await presetsApi.remove(preset.id);
      await refresh('presets');
      select();
      toast.success('预设已删除');
    },
  });
  const duplicate = () => void run(async () => {
    const copied = await presetsApi.duplicate(preset.id);
    await refresh('presets');
    select(copied.id);
  }, '预设已复制');
  const setBlocks = (prompt_blocks: PromptBlock[]) => setDraft((current) => ({ ...current, prompt_blocks }));
  return <>
    <form className="stack simple-preset" onSubmit={(event) => { event.preventDefault(); save(); }}>
      <div className="preset-toolbar">
        <Select label="选择预设" value={preset.id} onChange={select}
          options={presets.map((item) => ({ value: item.id, label: item.name + (item.is_default ? ' · 默认' : '') }))} />
        <div className="toolbar preset-actions">
          <Button type="submit" variant="primary" loading={busy}><Save />保存</Button>
          <div className="toolbar preset-wide-actions">
            <Button disabled={busy} variant="ghost" onClick={duplicate}><Copy />复制</Button>
            {!preset.is_default && <Button variant="ghost" disabled={busy} onClick={() => save(true)}><Star />设为默认</Button>}
            <Button variant="ghost" disabled={busy || presets.length <= 1} onClick={remove}><Trash2 />删除</Button>
          </div>
          <span className="preset-compact-actions"><DropdownMenu trigger={<Button size="icon" variant="ghost" aria-label="更多预设操作"><Ellipsis /></Button>} items={[
            { label: '复制', icon: <Copy size={16} />, select: duplicate, disabled: busy },
            { label: '设为默认', icon: <Star size={16} />, select: () => save(true), disabled: busy || preset.is_default },
            { label: '删除', icon: <Trash2 size={16} />, select: remove, disabled: busy || presets.length <= 1, danger: true },
          ]} /></span>
        </div>
        <div className="mode-control" role="group" aria-label="预设编辑模式">
          <Button variant="ghost" size="sm" aria-pressed={mode === 'simple'} onClick={() => setMode('simple')}>简洁模式</Button>
          <Button variant="ghost" size="sm" aria-pressed={mode === 'expert'} onClick={() => setMode('expert')}>专家编排</Button>
        </div>
      </div>
      {mode === 'simple' ? <>
        <SimpleInstructions blocks={draft.prompt_blocks} onChange={setBlocks} />
        <SamplerForm sampler={draft.sampler_params} modelWindow={modelWindow} onChange={(sampler_params) => setDraft((current) => ({ ...current, sampler_params }))} />
      </> : <BlockListEditor blocks={draft.prompt_blocks} onChange={setBlocks} />}
      <Collapsible label="预设名称与说明"><div className="field-grid single-phone">
        <Field label="预设名称">{(id) => <Input id={id} value={draft.name} required onChange={(event) => setDraft({ ...draft, name: event.target.value })} />}</Field>
        <Field label="说明">{(id) => <Input id={id} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />}</Field>
      </div></Collapsible>
    </form>
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </>;
}

const templateTags: Record<string, readonly string[]> = {
  immersive_beat: ['推荐默认', '2–3 段单拍', 'max 1024'],
  brisk_dialogue: ['快节奏对话', '1–2 段', 'max 512'],
  anti_slop_concise: ['去 AI 味', '硬核白描', 'max 850'],
  literary_slow_burn: ['文学慢热', '3–5 段', 'max 1600'],
  natural_spoken_zh: ['口语对白', '极轻旁白', 'max 640'],
};

export default function PresetManager({ id }: { id: string }) {
  const presets = useCatalog((s) => s.presets);
  const refresh = useCatalog.getState().refresh;
  const navigate = useUI((state) => state.navigate);
  const [creating, setCreating] = useState(false);
  const [pickingTemplate, setPickingTemplate] = useState(false);
  const [name, setName] = useState('');
  const action = useAction();
  const preset = presets?.find((preset) => preset.id === id) ?? presets?.[0];
  const select = (id?: string) => navigate('presets', id);
  const createFromTemplate = (template: PresetTemplate) => void action.run(async () => {
    const created = await presetsApi.create({
      name: template.name,
      description: template.description,
      prompt_blocks: template.prompt_blocks,
      sampler_params: template.sampler_params,
      is_protected: template.is_protected,
      is_default: false,
    });
    await refresh('presets');
    setPickingTemplate(false);
    select(created.id);
  }, '已从模板创建预设');
  return <div className="view-scroll">
    <div className="view-container preset-view">
      <ViewHeading title="提示词预设" actions={<>
        <FileButton accept=".json" disabled={action.busy} onFile={(file) => void action.run(async () => {
          const imported = await presetsApi.create(JSON.parse(await file.text()));
          await refresh('presets');
          select(imported.id);
        }, '预设已导入')}><Upload />导入 JSON</FileButton>
        <Button variant="secondary" disabled={action.busy} onClick={() => setPickingTemplate(true)}><Sparkles />从模板新建</Button>
        <Button onClick={() => { setName(''); setCreating(true); }}><Plus />新建预设</Button>
      </>} />
      {!presets ? <Skeleton lines={6} /> : !preset ? <EmptyState icon={<SlidersHorizontal />} title="还没有预设" action={<Button onClick={() => setCreating(true)}>新建预设</Button>} />
        : <PresetEditor key={preset.id} preset={preset} select={select} presets={presets} />}
    </div>
    <Dialog open={pickingTemplate} onOpenChange={setPickingTemplate} title="从模板新建预设" description="选择内置节奏与文风模板，创建后可继续微调。">
      <div className="preset-template-list">
        {PRESET_TEMPLATES.map((template) => {
          const tags = templateTags[template.id] ?? [`max ${template.sampler_params.max_tokens}`];
          return (
            <button
              key={template.id}
              type="button"
              className="preset-template-card"
              disabled={action.busy}
              onClick={() => createFromTemplate(template)}
            >
              <div className="preset-template-head">
                <strong>{template.name}</strong>
                <div className="preset-template-tags">
                  {tags.map((tag) => <Badge key={tag} variant={tag === '推荐默认' ? 'accent' : 'default'}>{tag}</Badge>)}
                </div>
              </div>
              <p className="preset-template-desc">{template.description}</p>
            </button>
          );
        })}
      </div>
    </Dialog>
    <Dialog open={creating} onOpenChange={setCreating} title="新建预设">
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        void action.run(async () => {
          const created = await presetsApi.create({ name: name.trim() });
          await refresh('presets');
          setCreating(false);
          select(created.id);
        }, '预设已创建');
      }}><Field label="预设名称">{(id) => <Input id={id} required autoFocus value={name} onChange={(event) => setName(event.target.value)} />}</Field>
        <div className="toolbar justify-end"><Button onClick={() => setCreating(false)}>取消</Button><Button variant="primary" type="submit" loading={action.busy}>创建</Button></div>
      </form>
    </Dialog>
  </div>;
}
