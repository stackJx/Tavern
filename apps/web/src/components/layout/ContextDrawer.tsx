import { BookOpenText, Cable, FileText, Gauge, PanelRightClose, ScanText, SlidersHorizontal } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { stateEnabled } from '@tavern/shared/state-utils';
import { tokenCounter } from '@tavern/shared/token-counter';
import type { ChatDetail, PromptPreview, Role } from '@tavern/shared';
import { chatsApi } from '../../api/chats';
import { contextLabel } from '../../lib/model-display';
import { useAction } from '../../lib/actions';
import { optionsFrom, roleLabels } from '../../lib/options';
import { useShallow } from 'zustand/react/shallow';
import { useCatalog } from '../../stores/catalog.store';
import { usePlayer } from '../../stores/account.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { PacingControls } from '../chat/PacingControls';
import { Field } from '../Field';
import { Badge, Button, Collapsible, Drawer, Input, Select, Skeleton, Textarea } from '../ui';

const StateHudPanel = lazy(() => import('../state/StateHudPanel'));
const ChatVaultPanel = lazy(() => import('../vault/ChatVaultPanel'));
const GroupManagement = lazy(() => import('../chat/GroupManagement'));
const AppearancePanel = lazy(() => import('../chat/AppearancePanel'));
const MemoryPanel = lazy(() => import('../chat/MemoryPanel'));
const CharacterDetailDrawer = lazy(() => import('../characters/CharacterDetailDrawer').then(({ CharacterDetailDrawer }) => ({ default: CharacterDetailDrawer })));

function ContextFields({ chat }: { chat: ChatDetail }) {
  const personas = useCatalog((state) => state.personas) ?? [];
  const providers = useCatalog((state) => state.providers) ?? [];
  const presets = useCatalog((state) => state.presets) ?? [];
  const lorebooks = useCatalog((state) => state.lorebooks) ?? [];
  const generating = useChat((state) => state.generation?.id === chat.id);
  const player = usePlayer();
  const setInspector = useUI((state) => state.setInspector);
  const setShortcut = useUI((state) => state.setShortcut);
  const sendShortcut = useUI((state) => state.sendShortcut);
  const [model, setModel] = useState(chat.model_override ?? '');
  const [note, setNote] = useState(chat.author_note);
  const [depth, setDepth] = useState(chat.author_note_depth);
  const [role, setRole] = useState<Role>(chat.author_note_role);
  const [budget, setBudget] = useState<PromptPreview['stats']>();
  const [configureHud, setConfigureHud] = useState(false);
  const draft = useChat((state) => state.drafts[chat.id] ?? '');
  const action = useAction();
  const stateConfig = chat.character.state_config;
  const disabled = action.busy || generating;
  useEffect(() => {
    const controller = new AbortController();
    if (generating) return;
    const timer = setTimeout(() => {
      void chatsApi.preview(chat.id, draft, controller.signal).then(({ stats }) => setBudget(stats)).catch(() => {
        if (!controller.signal.aborted) setBudget(undefined);
      });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [chat.id, chat.updated_at, chat.messages.length, chat.memory?.id, draft, generating]);

  const save = (fields: Parameters<ReturnType<typeof useChat.getState>['patch']>[1]) => void action.run(() => useChat.getState().patch(chat.id, fields), '会话设置已保存');
  const selectedProvider = providers.find((provider) => provider.id === (chat.provider_id ?? chat.provider?.id));
  const contextWindow = budget?.contextWindow ?? chat.preset?.sampler_params.context_window;
  const usage = budget && contextWindow ? Math.min(100, (budget.totalTokens + budget.maxResponseTokens) / contextWindow * 100) : 0;
  const selectOptions = (entries: { id: string; name: string }[]) => [
    { value: '', label: '使用默认' }, ...entries.map(({ id, name }) => ({ value: id, label: name })),
  ];
  return <div className="context-content stack">
    <Collapsible defaultOpen label="对话配置" icon={<SlidersHorizontal size={16} aria-hidden="true" />}>
      <div className="stack">
        <Field label="人设">{(id) => <Select id={id} label="人设" disabled={disabled} value={chat.persona_id ?? ''} options={selectOptions(personas)} onChange={(value) => save({ persona_id: value || null })} />}</Field>
        <Field label="提示词预设">{(id) => <Select id={id} label="提示词预设" disabled={disabled} value={chat.preset_id ?? ''} options={selectOptions(presets)} onChange={(value) => save({ preset_id: value || null })} />}</Field>
        <div className="stack">
          <Field label="模型 Provider">{(id) => <Select id={id} label="模型 Provider" disabled={disabled} value={chat.provider_id ?? ''} options={selectOptions(providers)} onChange={(value) => save({ provider_id: value || null })} />}</Field>
          <form className="stack" onSubmit={(event) => { event.preventDefault(); save({ model_override: model.trim() || null }); }}>
            <Field label="模型覆盖">{(id) => <><Input id={id} list={id + '-models'} value={model} disabled={disabled} placeholder={chat.provider?.default_model || '输入模型 ID'} onChange={(event) => setModel(event.target.value)} />
              <datalist id={id + '-models'}>{selectedProvider?.models_cache.map((entry) => <option key={entry} value={entry} />)}</datalist></>}</Field>
            {model !== (chat.model_override ?? '') && <Button type="submit" size="sm" disabled={disabled}>应用模型</Button>}
          </form>
        </div>
      </div>
    </Collapsible>
    <Collapsible defaultOpen label="节奏与篇幅" icon={<Gauge size={16} aria-hidden="true" />}>
      <PacingControls chat={chat} />
    </Collapsible>
    <Collapsible label="启用世界书" icon={<BookOpenText size={16} aria-hidden="true" />}>
      {!lorebooks.length ? <p className="muted text-sm">暂无世界书</p> : lorebooks.map((book) => <label className="check-row" key={book.id}>
        <input type="checkbox" checked={book.is_global || chat.active_lorebook_ids.includes(book.id)} disabled={book.is_global || disabled} onChange={(event) => save({
          active_lorebook_ids: event.target.checked ? [...chat.active_lorebook_ids, book.id] : chat.active_lorebook_ids.filter((id) => id !== book.id),
        })} />
        <span>{book.name}</span>{book.is_global && <Badge>全局</Badge>}{chat.character.embedded_lorebook_id === book.id && <Badge variant="info">内嵌</Badge>}
      </label>)}
    </Collapsible>
    <Collapsible label="作者注释" icon={<FileText size={16} aria-hidden="true" />}>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); save({ author_note: note, author_note_depth: depth, author_note_role: role }); }}>
        <Textarea aria-label="作者注释正文" value={note} onChange={(event) => setNote(event.target.value)} placeholder="插入对话上下文的叙事指引" rows={3} />
        <div className="field-grid">
          <Field label="注入深度">{(id) => <Input id={id} type="number" min={0} value={depth} onChange={(event) => setDepth(Math.max(0, Number(event.target.value)))} />}</Field>
          <Field label="注入角色">{(id) => <Select id={id} label="注入角色" value={role} options={optionsFrom(roleLabels)} onChange={setRole} />}</Field>
        </div>
        <Button type="submit" disabled={disabled || (note === chat.author_note && depth === chat.author_note_depth && role === chat.author_note_role)}>保存注释</Button>
      </form>
    </Collapsible>
    {stateEnabled(stateConfig, null) && <Collapsible label="状态栏设置">
      <Field label="本会话状态栏">{(id) => <Select id={id} label="本会话状态栏" disabled={disabled}
        value={chat.state_enabled === null ? 'follow' : chat.state_enabled ? 'on' : 'off'}
        options={[{ value: 'follow', label: '跟随角色卡' }, { value: 'on', label: '开启' }, { value: 'off', label: '关闭' }]}
        onChange={(value) => save({ state_enabled: value === 'follow' ? null : value === 'on' })} />}</Field>
    </Collapsible>}
    {!player && !stateEnabled(stateConfig, null) && <Collapsible label="状态栏（未开启）">
      <div className="stack">
        <p className="muted text-sm">在角色卡的状态栏标签页应用恋爱养成、奇幻 RPG 或悬疑推理模板，也可配置自定义沙箱。</p>
        <Button size="sm" disabled={disabled} onClick={() => setConfigureHud(true)}>去角色卡开启</Button>
      </div>
    </Collapsible>}
    {configureHud && !player && <Suspense fallback={null}>
      <CharacterDetailDrawer key={chat.character.id} id={chat.character.id} initialTab="state"
        onSaved={() => useChat.getState().load(chat.id)} onClose={() => setConfigureHud(false)} />
    </Suspense>}
    {stateConfig.hud_position === 'drawer' && stateEnabled(stateConfig, chat.state_enabled) &&
      <Suspense fallback={null}><StateHudPanel chat={chat} /></Suspense>}
    {chat.chat_mode === 'group' && <Suspense fallback={null}><GroupManagement chat={chat} /></Suspense>}
    <Suspense fallback={<Skeleton lines={1} />}><AppearancePanel chat={chat} /></Suspense>
    <Suspense fallback={<Skeleton lines={1} />}><MemoryPanel chat={chat} /></Suspense>
    <Suspense fallback={null}><ChatVaultPanel chat={chat} /></Suspense>
    <div className="panel stack">
      <h3>上下文预算</h3>
      <div className="context-budget" role="progressbar" aria-label="上下文预算用量" aria-valuenow={Math.round(usage)}><span style={{ width: usage + '%' }} /></div>
      <p className="mono muted text-xs">{budget?.totalTokens.toLocaleString() ?? '—'} / {contextWindow ? contextLabel(contextWindow) : '—'} tok</p>
      {budget && <Badge variant={budget.contextSource === 'model' ? 'accent' : 'default'}>
        {budget.contextSource === 'model' ? '模型自动' : chat.preset?.sampler_params.auto_context_window === false ? '预设手动' : '预设上限 · 等待模型数据'}
      </Badge>}
      {draft && <p className="mono muted text-xs">草稿约 {tokenCounter.countText(draft)} tok</p>}
      <Button onClick={() => setInspector(true)}><ScanText />检查完整 Prompt</Button>
    </div>
    <Field label="发送快捷键">{(id) => <Select id={id} label="发送快捷键" value={sendShortcut} onChange={setShortcut} options={[
      { value: 'enter', label: 'Enter 发送' }, { value: 'modifier', label: 'Cmd/Ctrl + Enter 发送' },
    ]} />}</Field>
  </div>;
}

export function ContextDrawer({ chat, desktop }: { chat: ChatDetail; desktop: boolean }) {
  const { contextDesktop, contextMobile, inspector } = useUI(useShallow((state) => ({ contextDesktop: state.contextDesktop, contextMobile: state.contextMobile, inspector: state.inspector })));
  const setContext = useUI.getState().setContext;
  if (desktop) return contextDesktop ? <aside className="context-pane" aria-label="会话设置">
    <div className="context-head"><h2><Cable size={15} className="inline mr-1 accent" />会话设置</h2>
      <Button size="icon" variant="ghost" aria-label="折叠会话设置" onClick={() => setContext(false, true)}><PanelRightClose /></Button></div>
    <ContextFields key={chat.id} chat={chat} />
  </aside> : null;
  return <Drawer open={contextMobile && !inspector} onOpenChange={(open) => setContext(open, false)} title="会话设置" className="context-overlay">
    <ContextFields key={chat.id} chat={chat} />
  </Drawer>;
}
