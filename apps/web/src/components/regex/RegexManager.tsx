import { ArrowDown, ArrowUp, Braces, Download, FlaskConical, Plus, Save, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { RegexScript, RegexScriptInput } from '@tavern/shared';
import { regexApi } from '../../api/regex';
import { reportError, useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, Collapsible, ConfirmDialog, EmptyState, Input, Select, Skeleton, Switch, TagInput, Textarea, buttonClass } from '../ui';
import type { Confirm } from '../ui';

type Scope = Pick<RegexScriptInput, 'scope' | 'character_id'>;
function empty(scope: Scope): RegexScriptInput {
  return {
    ...scope, name: '', find_regex: '', replace_string: '', trim_strings: [],
    apply_to_user: false, apply_to_ai: true, apply_to_display: true, apply_to_prompt: false,
    min_depth: null, max_depth: null, enabled: true, sort_order: 100, extensions: {},
  };
}

function Tester({ draft }: { draft: RegexScriptInput }) {
  const [sample, setSample] = useState('');
  const [role, setRole] = useState<'user' | 'assistant'>('assistant');
  const [depth, setDepth] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof regexApi.test>>>();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!sample || !draft.find_regex) { setResult(undefined); setPending(false); return; }
    const controller = new AbortController();
    setPending(true);
    const timer = setTimeout(() => {
      const { find_regex, replace_string, trim_strings, apply_to_user, apply_to_ai, min_depth, max_depth } = draft;
      void regexApi.test({ sample, role, depth, find_regex, replace_string, trim_strings, apply_to_user, apply_to_ai, min_depth, max_depth }, controller.signal)
        .then((next) => { if (!controller.signal.aborted) setResult(next); })
        .catch((error) => { if (!controller.signal.aborted) reportError(error); })
        .finally(() => { if (!controller.signal.aborted) setPending(false); });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [sample, role, depth, draft.find_regex, draft.replace_string, draft.trim_strings, draft.apply_to_user, draft.apply_to_ai, draft.min_depth, draft.max_depth]);
  return <div className="stack">
    <Field label="样例文本">{(id) => <Textarea id={id} rows={4} value={sample} maxLength={200000}
      onChange={(event) => setSample(event.target.value)} />}</Field>
    <div className="field-grid">
      <Field label="样例角色">{(id) => <Select id={id} label="样例角色" value={role} onChange={setRole} options={[
        { value: 'assistant', label: '角色' }, { value: 'user', label: '用户' },
      ]} />}</Field>
      <Field label="距末尾条数">{(id) => <Input id={id} min={0} type="number" value={depth}
        onChange={(event) => setDepth(Math.max(0, Math.floor(Number(event.target.value))))} />}</Field>
    </div>
    {pending ? <Skeleton lines={2} /> : result && <div className="panel stack" aria-live="polite">
      <div className="toolbar"><Badge>{result.matches} 处匹配</Badge><Badge className="mono">{result.durationMs} ms</Badge></div>
      <p className="pre-wrap" aria-label="替换结果">{result.result || '（空）'}</p>
      {result.warnings.map((warning) => <p key={warning} className="muted text-sm">{warning}</p>)}
    </div>}
  </div>;
}

function Editor({ selected, scope, nextOrder, onSave, onDelete }: {
  selected?: RegexScript; scope: Scope; nextOrder: number; onSave: (id: string) => Promise<void>; onDelete: (item: Confirm) => void;
}) {
  const [draft, setDraft] = useState<RegexScriptInput>(selected ?? { ...empty(scope), sort_order: nextOrder });
  const action = useAction();
  const update = (patch: Partial<RegexScriptInput>) => setDraft((prior) => ({ ...prior, ...patch }));
  return <div className="stack regex-editor">
    <form className="panel stack" onSubmit={(event) => {
      event.preventDefault();
      void action.run(async () => {
        const rule = selected ? await regexApi.update(selected.id, draft) : await regexApi.create(draft);
        await onSave(rule.id);
      }, '正则规则已保存');
    }}>
      <Field label="规则名称">{(id) => <Input id={id} required value={draft.name} onChange={(event) => update({ name: event.target.value })} />}</Field>
      <Field label="查找正则" hint="可使用 /表达式/flags 写法。">{(id) => <Input id={id} className="mono" required maxLength={4096}
        value={draft.find_regex} onChange={(event) => update({ find_regex: event.target.value })} />}</Field>
      <Field label="替换为" hint="支持捕获组和 {{match}}。留空会移除匹配文本。">{(id) => <Textarea id={id} rows={3} maxLength={16384}
        value={draft.replace_string} onChange={(event) => update({ replace_string: event.target.value })} />}</Field>
      <div className="field-grid">
        {([{ label: '应用到用户', key: 'apply_to_user' }, { label: '应用到角色', key: 'apply_to_ai' },
           { label: '展示态清洗', key: 'apply_to_display' }, { label: '发送态清洗', key: 'apply_to_prompt' }] as const).map(({ label, key }) =>
          <Switch key={key} label={label} checked={draft[key]} onChange={(value) => update({ [key]: value })} />)}
      </div>
      <Collapsible label="深度与修剪">
        <div className="stack">
          <div className="field-grid">
            {([{ label: '最小倒数深度', key: 'min_depth' }, { label: '最大倒数深度', key: 'max_depth' }] as const).map(({ label, key }) =>
              <Field key={key} label={label}>{(id) => <Input id={id} type="number" min={0} value={draft[key] ?? ''}
                onChange={(event) => update({ [key]: event.target.value === '' ? null : Number(event.target.value) })} />}</Field>)}
          </div>
          <Field label="匹配时移除的字符串">{(id) => <TagInput id={id} label="修剪字符串" value={draft.trim_strings} onChange={(trim_strings) => update({ trim_strings })} />}</Field>
        </div>
      </Collapsible>
      <div className="toolbar">
        <Button type="submit" variant="primary" loading={action.busy}><Save />保存规则</Button>
        {selected && <Button variant="ghost" onClick={() => onDelete({
          title: '删除正则规则？', description: `「${selected.name}」将从规则列表移除。`,
          action: async () => { await regexApi.remove(selected.id); await onSave(''); },
        })}><Trash2 />删除规则</Button>}
      </div>
    </form>
    <Collapsible label="实时测试器" icon={<FlaskConical size={16} />}><Tester draft={draft} /></Collapsible>
  </div>;
}

export default function RegexManager() {
  const characters = useCatalog((state) => state.characters) ?? [];
  const [scope, setScope] = useState<RegexScriptInput['scope']>('global');
  const [character, setCharacter] = useState('');
  const [rules, setRules] = useState<RegexScript[]>();
  const [selected, setSelected] = useState('');
  const [confirm, setConfirm] = useState<Confirm>();
  const [revision, setRevision] = useState(0);
  const [formVersion, setFormVersion] = useState(0);
  const action = useAction();
  const filters = { scope, character_id: scope === 'character' ? character || characters[0]?.id || null : null };
  const available = scope === 'global' || Boolean(filters.character_id);
  const active = rules?.find((rule) => rule.id === selected);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    setRules(undefined);
    void regexApi.list(filters, controller.signal).then((next) => { if (!controller.signal.aborted) setRules(next); })
      .catch((error) => { if (!controller.signal.aborted) { setRules([]); reportError(error); } });
    return () => controller.abort();
  }, [filters.scope, filters.character_id, revision, available]);

  function refresh(id = selected, reset = false) {
    setSelected(id); setRevision((value) => value + 1);
    if (reset) setFormVersion((value) => value + 1);
  }

  function move(index: number, delta: number) {
    if (!rules) return;
    const order = [...rules];
    const [item] = order.splice(index, 1);
    order.splice(index + delta, 0, item);
    void action.run(async () => {
      await Promise.all(order.map(({ id }, i) => regexApi.update(id, { sort_order: 100 + i })));
      refresh();
    }, '规则顺序已更新');
  }
  return <div className="view-scroll"><div className="view-container">
    <ViewHeading title="正则规则" description="分别清理阅读时显示的文本，或发送给模型的历史。"
      actions={<>
        <FileButton accept=".json,application/json" disabled={!available || action.busy} onFile={(file) => void action.run(async () => {
          const imported = await regexApi.import(JSON.parse(await file.text()), filters);
          refresh(imported[0]?.id ?? '');
        }, 'ST 正则规则已导入')}><Upload />导入 ST Regex</FileButton>
        {available && <a className={buttonClass()} href={regexApi.export(filters)} download><Download size={16} />导出规则</a>}
      </>} />
    <div className="field-grid regex-filters">
      <Field label="规则范围">{(id) => <Select id={id} label="规则范围" value={scope}
        onChange={(value) => { setScope(value); setSelected(''); }} options={[{ value: 'global', label: '全局' }, { value: 'character', label: '指定角色' }]} />}</Field>
      {scope === 'character' && <Field label="角色">{(id) => <Select id={id} label="角色" value={filters.character_id ?? ''}
        onChange={(value) => { setCharacter(value); setSelected(''); }} options={characters.map(({ id, name }) => ({ value: id, label: name }))} />}</Field>}
    </div>
    {available ? <div className="regex-layout">
      <div className="panel stack">
        <Button onClick={() => { setSelected(''); setFormVersion((value) => value + 1); }}><Plus />新增规则</Button>
        {!rules ? <Skeleton /> : rules.map((rule, index) => <div className="regex-row" key={rule.id}>
          <Button variant="ghost" className="regex-name" aria-current={selected === rule.id ? 'true' : undefined}
            onClick={() => setSelected(rule.id)}>{rule.name}</Button>
          <Switch label={rule.name + '启用'} checked={rule.enabled} disabled={action.busy}
            onChange={(enabled) => void action.run(async () => { await regexApi.update(rule.id, { enabled }); refresh(selected, true); })} />
          <Button size="icon" variant="ghost" disabled={index === 0 || action.busy} aria-label={'上移 ' + rule.name} onClick={() => move(index, -1)}><ArrowUp /></Button>
          <Button size="icon" variant="ghost" disabled={index === rules.length - 1 || action.busy} aria-label={'下移 ' + rule.name} onClick={() => move(index, 1)}><ArrowDown /></Button>
        </div>)}
      </div>
      <Editor key={(active?.id ?? 'new') + filters.scope + (filters.character_id ?? '') + formVersion}
        selected={active} scope={filters} nextOrder={Math.max(99, ...(rules?.map(({ sort_order }) => sort_order) ?? [])) + 1}
        onSave={async (id) => refresh(id, true)} onDelete={setConfirm} />
    </div> : <EmptyState title="还没有可选角色" icon={<Braces />} />}
  </div><ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} /></div>;
}
