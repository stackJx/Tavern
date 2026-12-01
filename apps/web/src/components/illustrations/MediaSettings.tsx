import type { PublicEmbeddingConfig, PublicImageProvider } from '@tavern/shared';
import { FlaskConical, ImagePlus, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { imageApi } from '../../api/illustrations';
import { vaultApi } from '../../api/vault';
import { useAction } from '../../lib/actions';
import { optionsFrom } from '../../lib/options';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, ConfirmDialog, Dialog, Input, Select, Skeleton, Switch } from '../ui';
import { styles } from './IllustrationControls';

const types = { openai_compatible: 'OpenAI 兼容', gemini: 'Gemini', comfyui: 'ComfyUI' } as const;
const endpoints = { openai_compatible: 'https://api.openai.com/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta', comfyui: 'http://127.0.0.1:8188' };

function ImageEditor({ current, close }: { current?: PublicImageProvider; close: () => void }) {
  const [draft, setDraft] = useState({
    name: current?.name ?? '', type: current?.type ?? 'openai_compatible', base_url: current?.base_url ?? endpoints.openai_compatible,
    default_model: current?.default_model ?? '', default_style: current?.default_style ?? 'anime', is_default: current?.is_default ?? false,
  });
  const [key, setKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const { run, busy } = useAction();
  const refresh = useCatalog((state) => state.refresh);
  const patch = (fields: Partial<typeof draft>) => setDraft((before) => ({ ...before, ...fields }));
  const styleOptions = styles.some(({ value }) => value === draft.default_style) ? styles : [...styles, { value: draft.default_style, label: draft.default_style }];
  return <Dialog open title={current ? '编辑生图服务' : '添加生图服务'} onOpenChange={(open) => { if (!open && !busy) close(); }} className="phase5-dialog">
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        const fields = { ...draft, ...(key.trim() || removeKey ? { api_key: removeKey ? '' : key.trim() } : {}) };
        if (current) await imageApi.updateProvider(current.id, fields);
        else await imageApi.createProvider(fields);
        await refresh('imageProviders');
        close();
      }, '生图服务已保存');
    }}>
      <Field label="服务名称">{(id) => <Input id={id} required value={draft.name} onChange={(event) => patch({ name: event.target.value })} />}</Field>
      <Field label="生图接口类型">{(id) => <Select id={id} label="生图接口类型" value={draft.type} options={optionsFrom(types)}
        onChange={(type) => patch({ type, base_url: endpoints[type], default_model: '' })} />}</Field>
      <Field label="生图服务地址">{(id) => <Input id={id} type="url" required value={draft.base_url} onChange={(event) => patch({ base_url: event.target.value })} />}</Field>
      <Field label="生图 API 密钥">{(id) => <Input id={id} type="password" autoComplete="new-password" value={key} placeholder={current?.api_key_masked ?? ''}
        disabled={removeKey} onChange={(event) => setKey(event.target.value)} />}</Field>
      {current?.has_api_key && <Switch label="清除生图密钥" checked={removeKey} onChange={setRemoveKey} />}
      <Field label={draft.type === 'comfyui' ? 'Checkpoint 文件名' : '默认生图模型'}>{(id) =>
        <Input id={id} value={draft.default_model} required={draft.type === 'comfyui'} onChange={(event) => patch({ default_model: event.target.value })} />}</Field>
      <Field label="默认画风">{(id) => <Select id={id} label="默认画风" value={draft.default_style} options={styleOptions}
        onChange={(default_style) => patch({ default_style })} />}</Field>
      <Switch label="设为默认生图服务" checked={draft.is_default} onChange={(is_default) => patch({ is_default })} />
      <Button type="submit" variant="primary" loading={busy}>保存生图服务</Button>
    </form>
  </Dialog>;
}

function EmbeddingForm({ initial }: { initial: PublicEmbeddingConfig }) {
  const [draft, setDraft] = useState(initial);
  const [key, setKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const { run, busy } = useAction();
  const patch = (fields: Partial<PublicEmbeddingConfig>) => setDraft((before) => ({ ...before, ...fields }));
  return <form className="panel stack" onSubmit={(event) => {
    event.preventDefault();
    void run(async () => {
      const { has_api_key: _has, api_key_masked: _masked, ...fields } = draft;
      setDraft(await vaultApi.saveEmbedding({ ...fields, ...(key.trim() || clearKey ? { api_key: clearKey ? '' : key.trim() } : {}) }));
      setKey('');
      setClearKey(false);
    }, '回忆检索设置已保存');
  }}>
    <h2>回忆检索</h2>
    <Switch label="启用 Embedding 向量召回" checked={draft.enabled} onChange={(enabled) => patch({ enabled })} />
    {!draft.enabled && <p className="muted text-sm">当前使用本地全文与双字词匹配。</p>}
    {draft.enabled && <>
      <Field label="向量接口类型">{(id) => <Select id={id} label="向量接口类型" value={draft.type} options={optionsFrom({ openai_compatible: 'OpenAI 兼容', gemini: 'Gemini' })}
        onChange={(type) => patch({ type, base_url: endpoints[type], model: type === 'gemini' ? 'gemini-embedding-001' : 'text-embedding-3-small' })} />}</Field>
      <Field label="向量服务地址">{(id) => <Input id={id} type="url" required value={draft.base_url} onChange={(event) => patch({ base_url: event.target.value })} />}</Field>
      <Field label="向量模型">{(id) => <Input id={id} required value={draft.model} onChange={(event) => patch({ model: event.target.value })} />}</Field>
      <Field label="向量 API 密钥">{(id) => <Input id={id} type="password" autoComplete="new-password" value={key} disabled={clearKey}
        placeholder={draft.api_key_masked ?? ''} onChange={(event) => setKey(event.target.value)} />}</Field>
      {draft.has_api_key && <Switch label="清除向量密钥" checked={clearKey} onChange={setClearKey} />}
    </>}
    <Button type="submit" loading={busy}>保存回忆检索设置</Button>
  </form>;
}

export default function MediaSettings({ embedded = false }: { embedded?: boolean } = {}) {
  const [editor, setEditor] = useState<PublicImageProvider | 'new'>();
  const [remove, setRemove] = useState<PublicImageProvider>();
  const [config, setConfig] = useState<PublicEmbeddingConfig>();
  const [failed, setFailed] = useState(false);
  const providers = useCatalog((state) => state.imageProviders);
  const refresh = useCatalog((state) => state.refresh);
  const { run, busy } = useAction();
  useEffect(() => {
    if (!embedded) void vaultApi.embedding().then(setConfig).catch(() => setFailed(true));
  }, [embedded]);
  return <div className={embedded ? 'stack' : 'view-scroll'}><div className={embedded ? 'stack' : 'view-container stack'}>
    <ViewHeading title={embedded ? '生图服务' : '生图与回忆检索'} actions={<Button variant="primary" onClick={() => setEditor('new')}><ImagePlus />添加生图服务</Button>} />
    {!providers ? <Skeleton lines={2} /> : providers.length === 0 ? <p className="muted">添加生图服务后，消息可生成剧情插画。</p>
      : providers.map((provider) => <div key={provider.id} className="panel stack">
        <div className="toolbar"><strong className="break-text">{provider.name}</strong><Badge>{types[provider.type]}</Badge>{provider.is_default && <Badge>默认</Badge>}</div>
        <div className="toolbar">
          <Button onClick={() => setEditor(provider)}><Pencil />编辑</Button>
          <Button disabled={busy} onClick={() => void run(() => imageApi.testProvider(provider.id), '生图测试通过')}><FlaskConical />测试生图</Button>
          <Button size="icon" variant="ghost" aria-label={'删除生图服务 ' + provider.name} onClick={() => setRemove(provider)}><Trash2 /></Button>
        </div>
      </div>)}
    {!embedded && (config ? <EmbeddingForm initial={config} /> : failed ? <p role="alert">无法加载回忆检索设置。</p> : <Skeleton lines={2} />)}
    {editor && <ImageEditor current={editor === 'new' ? undefined : editor} close={() => setEditor(undefined)} />}
    <ConfirmDialog confirm={remove && {
      title: '删除生图服务？', description: remove.name, action: async () => { await imageApi.removeProvider(remove.id); await refresh('imageProviders'); },
    }} onClose={() => setRemove(undefined)} />
  </div></div>;
}
