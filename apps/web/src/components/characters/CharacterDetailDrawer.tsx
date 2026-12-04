import { useArtCompletion } from '../illustrations/use-art-completion';
import { characterStateConfigSchema, characterVoiceConfigSchema } from '@tavern/shared';
import { ArrowUpRight, Download, ImagePlus, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { charactersApi } from '../../api/characters';
import type { CharacterDetail } from '../../api/characters';
import { useAction } from '../../lib/actions';
import { useAccount } from '../../stores/account.store';
import { useCatalog } from '../../stores/catalog.store';
import { useUI } from '../../stores/ui.store';
import { CharacterVoicePanel } from '../tts/CharacterVoicePanel';
import { StateConfigTab } from '../state/StateConfigTab';
import { Avatar } from '../Avatar';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { Badge, Button, Drawer, Input, Skeleton, Tabs, Switch, TagInput, Textarea, buttonClass } from '../ui';
import { CharacterArtTab } from './CharacterArtTab';
import { CharacterDeleteDialog } from './CharacterDeleteDialog';

const ArtGeneratorModal = lazy(() => import('../illustrations/ArtGeneratorModal'));
const AiCreatorModal = lazy(() => import('../ai-assist/AiCreatorModal'));
const VaultManager = lazy(() => import('../vault/VaultManager'));

type Draft = Pick<CharacterDetail, 'name' | 'description' | 'personality' | 'scenario' | 'first_mes' | 'alternate_greetings'
  | 'system_prompt' | 'post_history_instructions' | 'mes_example' | 'tags' | 'bound_lorebook_ids' | 'creator_notes' | 'creator' | 'character_version' | 'state_config' | 'voice_config' | 'is_protected' | 'is_published' | 'hide_reasoning_for_players'>;
const blank: Draft = {
  name: '', description: '', personality: '', scenario: '', first_mes: '', alternate_greetings: [],
  system_prompt: '', post_history_instructions: '', mes_example: '', tags: [], bound_lorebook_ids: [],
  creator_notes: '', creator: '', character_version: '', state_config: characterStateConfigSchema.parse({}),
  is_protected: true, is_published: true, hide_reasoning_for_players: true,
  voice_config: characterVoiceConfigSchema.parse({}),
};
const basicFields = { description: '角色描述', personality: '性格', scenario: '情景' } as const;
const promptFields = {
  first_mes: '默认开场白', system_prompt: '系统提示词', post_history_instructions: '历史后置指令', mes_example: '示例对话',
} as const;

function editableDraft(current?: CharacterDetail): Draft {
  if (!current) return blank;
  return Object.fromEntries(Object.keys(blank).map((key) => [key, current[key as keyof Draft]])) as Draft;
}

function CharacterForm({ current, close, initialTab, onSaved }: {
  current?: CharacterDetail; close: () => void; initialTab: 'basic' | 'state' | 'art'; onSaved?: () => void | Promise<void>;
}) {
  const cloud = useAccount((state) => state.account?.mode === 'cloud');
  const lorebooks = useCatalog((s) => s.lorebooks);
  const refresh = useCatalog.getState().refresh;
  const navigate = useUI((state) => state.navigate);
  const [tab, setTab] = useState<string>(initialTab);
  const [draft, setDraft] = useState(() => editableDraft(current));
  const [avatar, setAvatar] = useState(current?.avatar_path);
  const [artCard, setArtCard] = useState(current);
  const [avatarArt, setAvatarArt] = useState(false);
  const updateArt = (card: CharacterDetail) => { setArtCard(card); setAvatar(card.avatar_path); };
  const [deleting, setDeleting] = useState(false);
  const { busy, run } = useAction();
  const id = current?.id;
  useArtCompletion('character_art',id,async alive=>{
    const card=await charactersApi.get(id!); if(alive()) updateArt(card);
  });
  const update = (parts: Partial<Draft>) => setDraft((before) => ({ ...before, ...parts }));
  const renderFields = (fields: Record<string, string>) => Object.entries(fields).map(([name, label]) => {
    const field = name as keyof typeof basicFields | keyof typeof promptFields;
    return <Field key={field} label={label}>{(inputId) => <Textarea id={inputId} value={draft[field]}
      onChange={(event) => update({ [field]: event.target.value })} />}</Field>;
  });

  const embedded = lorebooks?.find((entry) => entry.id === current?.embedded_lorebook_id);
  return <>
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      if (!draft.name.trim()) { setTab('basic'); toast.error('请输入角色名称'); return; }
      const config = characterStateConfigSchema.safeParse(draft.state_config);
      if (!config.success) {
        setTab('state');
        const issue = config.error.issues[0];
        const index = typeof issue.path[1] === 'number' ? '第 ' + (issue.path[1] + 1) + ' 个状态字段' : '状态设置';
        toast.error(index + '无效 · 请检查字段键、名称和数值范围');
        return;
      }
      void run(async () => {
        if (id) await charactersApi.update(id, draft);
        else await charactersApi.create(draft);
        await refresh('characters', 'lorebooks');
        await onSaved?.();
        close();
      }, id ? '角色已保存' : '角色已创建');
    }}>
      <Tabs label="角色设置" value={tab} onChange={setTab} tabs={[
        { id: 'basic', label: '基本设定', content: <div className="stack">
          <div className="toolbar"><Avatar name={draft.name} path={avatar} className="avatar-preview" />
            {id && <FileButton accept=".png,.jpg,.jpeg,.gif,.webp" disabled={busy} onFile={(file) => void run(async () => {
              const updated = await charactersApi.avatar(id, file);
              updateArt(updated);
              await refresh('characters');
            }, '头像已更新')}><Upload />替换头像</FileButton>}
            {id && <Button onClick={() => setAvatarArt(true)}><ImagePlus />AI 生成头像</Button>}</div>
          <Field label="名称">{(inputId) => <Input id={inputId} value={draft.name} onChange={(event) => update({ name: event.target.value })} />}</Field>
          <Field label="标签">{(inputId) => <TagInput id={inputId} label="角色标签" value={draft.tags} onChange={(tags) => update({ tags })} />}</Field>
          {renderFields(basicFields)}
          <div className="field-grid"><Field label="作者">{(inputId) => <Input id={inputId} value={draft.creator} onChange={(event) => update({ creator: event.target.value })} />}</Field>
            <Field label="角色版本">{(inputId) => <Input id={inputId} value={draft.character_version} onChange={(event) => update({ character_version: event.target.value })} />}</Field></div>
          <Field label="作者备注">{(inputId) => <Textarea id={inputId} value={draft.creator_notes} onChange={(event) => update({ creator_notes: event.target.value })} />}</Field>
        </div> },
        { id: 'prompt', label: '提示词与开场白', content: <div className="stack">
          {renderFields({ first_mes: promptFields.first_mes })}
          <div className="panel stack"><h3>备选开场白</h3>
            {draft.alternate_greetings.map((text, index) => <div className="stack" key={index}>
              <Field label={`备选开场白 ${index + 1}`}>{(inputId) => <Textarea id={inputId} value={text} onChange={(event) => {
                update({ alternate_greetings: draft.alternate_greetings.map((value, i) => i === index ? event.target.value : value) });
              }} />}</Field>
              <Button variant="ghost" onClick={() => update({ alternate_greetings: draft.alternate_greetings.filter((_, i) => i !== index) })}><Trash2 />移除备选开场白 {index + 1}</Button>
            </div>)}
            <Button onClick={() => update({ alternate_greetings: [...draft.alternate_greetings, ''] })}><Plus />添加开场白</Button>
          </div>
          {renderFields({ system_prompt: promptFields.system_prompt, post_history_instructions: promptFields.post_history_instructions, mes_example: promptFields.mes_example })}
        </div> },
        { id: 'lore', label: '关联世界书', content: <div className="stack">
          {embedded && <div className="panel stack">
            <div className="toolbar"><Badge variant="info">内嵌世界书</Badge><strong className="break-text">{embedded.name}</strong></div>
            <Button size="sm" onClick={() => { close(); navigate('lorebooks', embedded.id); }}>编辑世界书<ArrowUpRight /></Button>
          </div>}
          <div className="panel stack"><h3>附加世界书</h3>
            {!lorebooks ? <Skeleton /> : lorebooks.filter((book) => book.id !== current?.embedded_lorebook_id).length
              ? lorebooks.filter((book) => book.id !== current?.embedded_lorebook_id).map((book) => <label className="check-row" key={book.id}>
                <input type="checkbox" checked={draft.bound_lorebook_ids.includes(book.id)} onChange={(event) => update({
                  bound_lorebook_ids: event.target.checked ? [...draft.bound_lorebook_ids, book.id] : draft.bound_lorebook_ids.filter((id) => id !== book.id),
                })} /><span>{book.name}</span>{book.is_global && <Badge>全局</Badge>}</label>)
              : <p className="muted text-sm">暂无可绑定的世界书。</p>}
          </div>
        </div> },
        ...(artCard ? [{ id: 'art', label: '立绘与表情', content: <CharacterArtTab card={artCard} onUpdated={updateArt} /> }] : []),
        { id: 'state', label: '状态栏', content: <StateConfigTab config={draft.state_config} characterName={draft.name}
          onChange={(state_config) => update({ state_config })} /> },
        { id: 'voice', label: '语音', content: <CharacterVoicePanel value={draft.voice_config} change={(voice_config) => update({ voice_config })} /> },
        ...(id ? [{ id: 'vault', label: '长期回忆档案', content: <Suspense fallback={<Skeleton lines={2} />}><VaultManager characterId={id} /></Suspense> }] : []),
        ...(cloud ? [{ id: 'publication', label: '云端发布', content: <section className="panel stack">
          <Switch label="对外发布" checked={draft.is_published} onChange={(is_published) => update({ is_published })} />
          <Switch label="保护设定与世界书" checked={draft.is_protected} onChange={(is_protected) => update({ is_protected })} />
          <Switch label="对玩家隐藏思考链" checked={draft.hide_reasoning_for_players} onChange={(hide_reasoning_for_players) => update({ hide_reasoning_for_players })} />
        </section> }] : []),
        { id: 'export', label: '导出与删除', content: id ? <div className="stack">
          <div className="panel stack"><h3>导出 CCv2 角色卡</h3><div className="toolbar">
            {(['json', 'png'] as const).map((format) => <a className={buttonClass()} key={format} href={charactersApi.exportUrl(id, format)} download>
              <Download size={16} />{format.toUpperCase()}</a>)}
          </div></div>
          <div className="panel stack"><h3>删除角色</h3><p className="muted text-sm">角色的会话和本地头像资源也会被删除。</p>
            <Button variant="danger" disabled={busy} onClick={() => setDeleting(true)}><Trash2 />删除角色</Button>
          </div>
        </div> : <p className="muted">保存角色后即可导出。</p> },
      ]} />
      <div className="toolbar justify-end character-form-actions"><Button onClick={close} disabled={busy}>取消</Button><Button type="submit" variant="primary" loading={busy}>保存角色</Button></div>
    </form>
    {avatarArt && id && <Suspense fallback={null}><ArtGeneratorModal mode="character" id={id} target="avatar"
      onGenerated={updateArt} close={() => setAvatarArt(false)} /></Suspense>}
    {deleting && current && <CharacterDeleteDialog targets={[current]} onClose={() => setDeleting(false)} onDeleted={close} />}
  </>;
}

export function CharacterDetailDrawer({ id, onClose, initialTab = 'basic', onSaved }: {
  id: string; onClose: () => void; initialTab?: 'basic' | 'state' | 'art'; onSaved?: () => void | Promise<void>;
}) {
  const create = id === 'new';
  const [current, setCurrent] = useState<CharacterDetail>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [ai, setAi] = useState(false);
  useEffect(() => {
    if (create) return;
    let live = true;
    setError('');
    void charactersApi.get(id).then((card) => { if (live) setCurrent(card); }).catch((error: unknown) => {
      if (live) setError(error instanceof Error ? error.message : '无法读取角色');
    });
    return () => { live = false; };
  }, [id, create, retry]);
  return <><Drawer open onOpenChange={(open) => { if (!open) onClose(); }} title={create ? '新建角色' : current?.name ?? '编辑角色'} className="character-detail">
    {current && <div className="toolbar mb-3"><Button onClick={() => setAi(true)}><Sparkles />AI 多轮打磨</Button></div>}
    {error ? <div className="stack"><p role="alert">{error}</p><Button onClick={() => setRetry((value) => value + 1)}>重试</Button></div>
      : current || create ? <CharacterForm key={current?.updated_at ?? id} current={current} close={onClose}
        initialTab={initialTab} onSaved={onSaved} /> : <Skeleton lines={6} />}
  </Drawer>
    {ai && current && <Suspense fallback={null}><AiCreatorModal mode="character" characterId={current.id}
      onApply={() => setRetry((value) => value + 1)} close={() => setAi(false)} /></Suspense>}
  </>;
}
