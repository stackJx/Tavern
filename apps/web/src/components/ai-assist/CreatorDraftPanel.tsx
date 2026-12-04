import { creatorCharacterDraftSchema, creatorLorebookDraftSchema } from '@tavern/shared';
import type { AiCreatorSession, CreatorCharacterDraft, CreatorDraft, CreatorLockableField, CreatorLoreEntry } from '@tavern/shared';
import { ImagePlus, LockKeyhole, LockKeyholeOpen, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { aiCreatorApi } from '../../api/ai-creator';
import { useAction } from '../../lib/actions';
import ArtGeneratorModal from '../illustrations/ArtGeneratorModal';
import { ArtLightbox, ArtThumbnail } from '../illustrations/ArtPreview';
import { optionsFrom, positionLabels } from '../../lib/options';
import { Field } from '../Field';
import { Badge, Button, Collapsible, ConfirmDialog, Input, Select, Switch, TagInput, Textarea } from '../ui';

export const fieldLabels: Record<CreatorLockableField, string> = {
  name: '角色名称', description: '角色描述', personality: '性格', scenario: '故事背景', first_mes: '开场白',
  alternate_greetings: '备选开场白', tags: '角色标签', system_prompt: '系统提示词',
  post_history_instructions: '历史后置指令', lore_entries: '世界书词条',
};
const textFields = [
  ['name', 300, 1], ['description', 12000, 3], ['personality', 6000, 2], ['scenario', 6000, 3], ['first_mes', 8000, 3],
] as const;
const advancedFields = [['system_prompt', 6000], ['post_history_instructions', 6000]] as const;

function DraftField({ name, locked, highlighted, toggle, children, section }: {
  name: CreatorLockableField; locked: boolean; highlighted: boolean; section?: boolean;
  toggle: () => void; children: (id: string) => ReactNode;
}) {
  const id = useId();
  const label = fieldLabels[name];
  return <section className={'creator-field' + (highlighted ? ' creator-highlight' : '')} aria-labelledby={id + '-label'}>
    <div className="creator-field-heading">
      {section ? <h3 id={id + '-label'}>{label}</h3> : <label id={id + '-label'} htmlFor={id}>{label}</label>}
      {highlighted && <Badge variant="accent">本轮已更新</Badge>}
      <Button variant="ghost" size="icon" className={locked ? 'creator-locked' : undefined}
        aria-pressed={locked} aria-label={'锁定' + label} title={locked ? '点击解锁' : '禁止 AI 修改'} onClick={toggle}>
        {locked ? <LockKeyhole /> : <LockKeyholeOpen />}
      </Button>
    </div>
    {children(id)}
  </section>;
}

export function draftValid(session: AiCreatorSession) {
  return session.kind === 'lorebook'
    ? creatorLorebookDraftSchema.safeParse(session.current_draft).success
    : creatorCharacterDraftSchema.safeParse(session.current_draft).success;
}

export function CreatorDraftPanel({ session, busy, artBusy = false, highlighted, onEdit, onLock, prepareArt, onArtUpdated }: {
  session: AiCreatorSession; busy: boolean; artBusy?: boolean; highlighted: CreatorLockableField[];
  prepareArt: () => Promise<void>; onArtUpdated: (session: AiCreatorSession) => void;
  onEdit: (draft: CreatorDraft, field: CreatorLockableField) => void; onLock: (field: CreatorLockableField) => void;
}) {
  const [drawing, setDrawing] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [deletingArt, setDeletingArt] = useState(false);
  const action = useAction();
  const art = session.draft_art_path;
  const artTitle = session.kind === 'character' ? '角色草稿配图' : '世界草稿封面';
  const character = session.kind === 'character' ? session.current_draft : undefined;
  const entries = session.kind === 'character' ? session.current_draft.lore_entries : session.current_draft.entries;
  const visibleLore = session.kind === 'lorebook' || session.with_lorebook || entries.length > 0;
  const edit = (fields: Partial<CreatorCharacterDraft>, field: CreatorLockableField) => {
    if (character) onEdit({ ...character, ...fields }, field);
  };
  const changeEntries = (next: CreatorLoreEntry[]) => {
    if (character) edit({ lore_entries: next }, 'lore_entries');
    else onEdit({ entries: next }, 'lore_entries');
  };
  const editEntry = (id: string, patch: Partial<CreatorLoreEntry>) =>
    changeEntries(entries.map((entry) => entry.id === id ? { ...entry, ...patch } : entry));
  const field = (name: CreatorLockableField, render: (id: string) => ReactNode, section = false) =>
    <DraftField key={name} name={name} section={section} locked={session.locked_fields.includes(name)}
      highlighted={highlighted.includes(name)} toggle={() => onLock(name)}>{render}</DraftField>;
  return <fieldset disabled={busy} className="creator-editor">
    <legend className="sr-only">编辑实时草案</legend>
    <section className="panel stack">
      {art && <ArtThumbnail path={art} title={artTitle} cover={session.kind === 'lorebook'} onView={() => setViewing(true)} />}
      <div className="toolbar">
        <Button variant="ghost" disabled={artBusy} loading={action.busy} onClick={() => void action.run(async () => {
          await prepareArt();
          setDrawing(true);
        })}><ImagePlus />{art ? '重绘配图' : 'AI 生成配图'}</Button>
        {art && <Button variant="ghost" disabled={artBusy} size="icon" aria-label="移除草稿配图" onClick={() => setDeletingArt(true)}><Trash2 /></Button>}
      </div>
      {art && <p className="muted text-sm">应用草稿时，此配图将随角色或世界书保存。</p>}
    </section>
    {drawing && <ArtGeneratorModal mode="creator" session={session} onGenerated={onArtUpdated} close={() => setDrawing(false)} />}
    <ArtLightbox image={art && viewing ? { path: art, title: artTitle } : undefined} close={() => setViewing(false)} />
    <ConfirmDialog confirm={deletingArt ? {
      title: '移除草稿配图？', description: '当前草稿配图将被删除。已应用到角色或世界书的图片会保留。',
      action: async () => onArtUpdated(await aiCreatorApi.deleteArt(session.id)),
    } : undefined} onClose={() => setDeletingArt(false)} />
    {character && <>
      {textFields.map(([name, maxLength, rows]) => field(name, (id) => rows === 1
        ? <Input id={id} value={character[name]} maxLength={maxLength} onChange={(event) => edit({ [name]: event.target.value }, name)} />
        : <Textarea id={id} value={character[name]} rows={rows} maxLength={maxLength}
          onChange={(event) => edit({ [name]: event.target.value }, name)} />))}
      {field('alternate_greetings', () => <div className="creator-field-stack">
        {character.alternate_greetings.map((value, index) => <div className="creator-inline-edit" key={index}>
          <Textarea aria-label={'备选开场白 ' + (index + 1)} rows={2} value={value} maxLength={8000} onChange={(event) =>
            edit({ alternate_greetings: character.alternate_greetings.map((text, i) => i === index ? event.target.value : text) }, 'alternate_greetings')} />
          <Button variant="ghost" size="icon" aria-label={'移除备选开场白 ' + (index + 1)} onClick={() =>
            edit({ alternate_greetings: character.alternate_greetings.filter((_, i) => i !== index) }, 'alternate_greetings')}><Trash2 /></Button>
        </div>)}
        <Button disabled={character.alternate_greetings.length >= 8}
          onClick={() => edit({ alternate_greetings: [...character.alternate_greetings, ''] }, 'alternate_greetings')}><Plus />添加备选开场白</Button>
      </div>, true)}
      {field('tags', (id) => <TagInput id={id} label={fieldLabels.tags} value={character.tags} maxTags={16} maxLength={100}
        onChange={(tags) => edit({ tags }, 'tags')} />)}
      <Collapsible label="高级提示词" indicator={advancedFields.some(([name]) => highlighted.includes(name)) ? <Badge variant="accent">本轮已更新</Badge> : undefined}>
        <div className="creator-field-stack">{advancedFields.map(([name, maxLength]) => field(name, (id) =>
          <Textarea id={id} value={character[name]} maxLength={maxLength} rows={3}
            onChange={(event) => edit({ [name]: event.target.value }, name)} />))}</div>
      </Collapsible>
    </>}
    {visibleLore && field('lore_entries', () => <div className="creator-field-stack">
      {entries.map((entry, index) => <article key={entry.id} className="creator-lore-entry">
        <div className="toolbar justify-between">
          <Switch label={'导入词条 ' + (entry.name || index + 1)} checked={entry.selected}
            onChange={(selected) => editEntry(entry.id, { selected })} />
          <Button variant="ghost" size="icon" aria-label={'移除词条 ' + (entry.name || index + 1)} onClick={() =>
            changeEntries(entries.filter(({ id }) => id !== entry.id))}><Trash2 /></Button>
        </div>
        <Field label="词条名称">{(id) => <Input id={id} maxLength={300} value={entry.name}
          onChange={(event) => editEntry(entry.id, { name: event.target.value })} />}</Field>
        <Field label="触发关键词">{(id) => <TagInput id={id} label="触发关键词" value={entry.keys} maxTags={15} maxLength={100}
          onChange={(keys) => editEntry(entry.id, { keys })} />}</Field>
        <Field label="词条正文">{(id) => <Textarea id={id} rows={3} maxLength={6000} value={entry.content}
          onChange={(event) => editEntry(entry.id, { content: event.target.value })} />}</Field>
        <Field label="注入位置">{(id) => <Select id={id} label="注入位置" options={optionsFrom(positionLabels)} value={entry.position}
          disabled={busy} onChange={(position) => editEntry(entry.id, { position })} />}</Field>
      </article>)}
      {!entries.length && <p className="muted text-sm">可以先和 AI 讨论地点、人物或故事规则。</p>}
      <Button disabled={entries.length >= (character ? 16 : 24)} onClick={() =>
        changeEntries([...entries, { id: 'draft-' + crypto.getRandomValues(new Uint32Array(4)).join('-'), name: '', keys: [], content: '', position: 'after_char', selected: true }])}>
        <Plus />添加词条
      </Button>
    </div>, true)}
  </fieldset>;
}
