import type { AiCharacterDraft, AiLoreEntry } from '@tavern/shared';
import { Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { charactersApi } from '../../api/characters';
import { json } from '../../api/client';
import { lorebooksApi } from '../../api/lorebooks';
import { useAction } from '../../lib/actions';
import { startChat } from '../../lib/start-chat';
import { optionsFrom, positionLabels } from '../../lib/options';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { Button, Collapsible, Dialog, Input, Select, Switch, TagInput, Textarea } from '../ui';

const labels = { description: '角色描述', personality: '性格', scenario: '情景', first_mes: '开场白' } as const;
type Props = { close: () => void } & ({ mode: 'character' } | { mode: 'lorebook'; bookId: string; onImport: () => Promise<void> });
type Row = { value: AiLoreEntry; selected: boolean };

export default function AiCreatorModal(props: Props) {
  const characterMode = props.mode === 'character';
  const title = characterMode ? 'AI 生成角色' : 'AI 扩写词条';
  const [topic, setTopic] = useState('');
  const [style, setStyle] = useState('');
  const [withBook, setWithBook] = useState(true);
  const [count, setCount] = useState(5);
  const [language, setLanguage] = useState<'zh' | 'en'>('zh');
  const [characterId, setCharacter] = useState('');
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [draft, setDraft] = useState<AiCharacterDraft>();
  const [rows, setRows] = useState<Row[]>();
  const [created, setCreated] = useState('');
  const { providers = [], characters = [], refresh } = useCatalog();
  const request = useAction();
  const save = useAction();
  const controller = useRef<AbortController>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const updateRow = (index: number, update: (row: Row) => Row) => setRows((before) => before?.map((row, i) => index === i ? update(row) : row));
  const updateDraft = (fields: Partial<AiCharacterDraft>) => setDraft((before) => before && { ...before, ...fields });
  const preview = rows !== undefined;
  const selected = rows?.filter(({ selected }) => selected).map(({ value }) => value) ?? [];

  function generate() {
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    const settings = { language, provider_id: provider || undefined, model_override: model.trim() || undefined };
    void request.run(async () => {
      const result = characterMode ? await json<AiCharacterDraft>('/ai-assist/character', 'POST', {
        ...settings, idea: topic.trim(), style, with_lorebook: withBook,
      }, abort.signal) : undefined;
      const entries = result?.lore_entries ?? (await json<{ entries: AiLoreEntry[] }>('/ai-assist/lorebook', 'POST', {
        ...settings, topic: topic.trim(), count, character_id: characterId || undefined,
      }, abort.signal)).entries;
      setDraft(result);
      setRows(entries.map((value) => ({ value, selected: true })));
    });
  }

  function confirm() {
    void save.run(async () => {
      if (props.mode === 'character' && draft) {
        let id = created;
        if (!id) {
          id = (await charactersApi.create({ ...draft, lore_entries: selected })).id;
          setCreated(id);
          await refresh('characters', 'lorebooks');
        }
        await startChat(id);
      } else if (props.mode === 'lorebook') {
        await lorebooksApi.addEntries(props.bookId, selected);
        await props.onImport();
      }
      props.close();
    }, characterMode ? '角色已保存' : '已导入选中的词条');
  }

  return <Dialog open title={title} onOpenChange={(open) => { if (!open && !save.busy) props.close(); }} className="phase5-dialog">
    <form className="stack" onSubmit={(event) => { event.preventDefault(); if (preview) confirm(); else generate(); }}>
      {!preview ? <>
        <Field label={characterMode ? '角色灵感' : '扩写主题'}>{(id) => <Textarea id={id} rows={4} minLength={2} maxLength={2000} required autoFocus value={topic}
          onChange={(event) => setTopic(event.target.value)} placeholder={characterMode ? '例如，一位会倾听梦境的钟表匠' : '例如，城中掌管旧物交易的公会'} />}</Field>
        {characterMode ? <>
          <Field label="风格（可选）">{(id) => <Input id={id} value={style} maxLength={2000} onChange={(event) => setStyle(event.target.value)} />}</Field>
          <Switch label="生成配套世界书" checked={withBook} onChange={setWithBook} />
        </> : <div className="field-grid single-phone">
          <Field label="生成条数">{(id) => <Input id={id} type="number" min={1} max={10} required value={count}
            onChange={(event) => setCount(Number(event.target.value))} />}</Field>
          <Field label="参考角色">{(id) => <Select id={id} label="参考角色" value={characterId} onChange={setCharacter}
            options={[{ label: '不关联角色', value: '' }, ...characters.map(({ id, name }) => ({ label: name, value: id }))]} />}</Field>
        </div>}
        <Collapsible label="语言与模型">
          <div className="stack">
            <Field label="输出语言">{(id) => <Select id={id} label="输出语言" value={language} onChange={setLanguage}
              options={[{ value: 'zh', label: '简体中文' }, { value: 'en', label: 'English' }]} />}</Field>
            <Field label="生成模型接入">{(id) => <Select id={id} label="生成模型接入" value={provider} onChange={setProvider}
              options={[{ value: '', label: '使用默认接入' }, ...providers.map(({ id, name }) => ({ value: id, label: name }))]} />}</Field>
            <Field label="模型名称（可选）">{(id) => <Input id={id} value={model} onChange={(event) => setModel(event.target.value)} />}</Field>
          </div>
        </Collapsible>
      </> : <>
        {draft && <div className="stack">
          <Field label="角色名称">{(id) => <Input id={id} value={draft.name} required onChange={(event) => updateDraft({ name: event.target.value })} />}</Field>
          {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => <Field key={key} label={labels[key]}>{(id) =>
            <Textarea id={id} rows={3} value={draft[key]} onChange={(event) => updateDraft({ [key]: event.target.value })} />}</Field>)}
          <Collapsible label="备选开场白与标签">
            <div className="stack">
              {draft.alternate_greetings.map((text, index) => <Field label={'备选开场白 ' + (index + 1)} key={index}>{(id) =>
                <Textarea id={id} rows={2} value={text} onChange={(event) => updateDraft({
                  alternate_greetings: draft.alternate_greetings.map((value, i) => i === index ? event.target.value : value),
                })} />}</Field>)}
              <Field label="角色标签">{(id) => <TagInput id={id} label="角色标签" value={draft.tags}
                onChange={(tags) => updateDraft({ tags })} />}</Field>
            </div>
          </Collapsible>
        </div>}
        {!!rows?.length && <div className="stack">
          <h3>世界书词条 <span className="muted">{selected.length} / {rows.length}</span></h3>
          {rows.map(({ value, selected }, index) => <div className="panel stack ai-entry" key={index}>
            <label className="check-row"><input type="checkbox" checked={selected} onChange={(event) =>
              updateRow(index, (row) => ({ ...row, selected: event.target.checked }))} /><strong>{value.name}</strong></label>
            <p className="muted text-sm break-text">{value.content}</p>
            <p className="muted text-sm break-text">{value.keys.join('、')} · {positionLabels[value.position]}</p>
          </div>)}
        </div>}
      </>}
      <div className="toolbar justify-end">
        {preview && !created && <Button disabled={save.busy} onClick={() => { setRows(undefined); setDraft(undefined); }}>返回修改灵感</Button>}
        {!preview && <Button onClick={props.close}>取消</Button>}
        <Button type="submit" variant="primary" loading={request.busy || save.busy}
          disabled={preview ? characterMode ? !draft?.name.trim() : !selected.length : topic.trim().length < 2}>
          <Sparkles aria-hidden="true" />{request.busy ? '正在生成草案' : preview
            ? characterMode ? created ? '开始对话' : '保存并开始对话' : '导入选中词条' : '生成草案'}</Button>
      </div>
    </form>
  </Dialog>;
}
