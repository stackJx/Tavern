import { Cable, Download, FlaskConical, Plus, Save, Trash2 } from 'lucide-react';
import type { ProviderType, PublicProvider } from '@tavern/shared';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { providersApi } from '../../api/providers';
import type { ProviderFields } from '../../api/providers';
import { parseProviderHeaders, providerDiscoveryFields, providerSaveFields } from './provider-settings-fields';
import { useAction } from '../../lib/actions';
import { modelOptions } from '../../lib/model-display';
import { optionsFrom } from '../../lib/options';
import { useAccount } from '../../stores/account.store';
import { ModelPolicy } from './ModelPolicy';
import { useCatalog } from '../../stores/catalog.store';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, Collapsible, ConfirmDialog, EmptyState, Input, Select, Skeleton, Switch, Textarea } from '../ui';
import type { Confirm } from '../ui';
import { ModelPicker } from './ModelPicker';
import { TemplatePicker } from './TemplatePicker';
import type { Template } from './TemplatePicker';
import { useDiscovery } from './use-discovery';

const labels: Record<ProviderType, string> = { openai_compatible: 'OpenAI 兼容', anthropic: 'Anthropic', gemini: 'Google Gemini' };
const blank: ProviderFields = { name: '', type: 'openai_compatible', base_url: '', api_key: '', default_model: '', is_default: false, qwen_thinking_mode: 'auto', qwen_thinking_transport: 'chat_template' };

function ProviderForm({ current, template, finish }: { current?: PublicProvider; template?: Template; finish: (id?: string) => void }) {
  const cloud = useAccount((state) => state.account?.mode === 'cloud');
  const providers = useCatalog((s) => s.providers);
  const refresh = useCatalog.getState().refresh;
  const [draft, setDraft] = useState<ProviderFields>(current ? {
    name: current.name, type: current.type, base_url: current.base_url, default_model: current.default_model, is_default: current.is_default, api_key: '', exposed_to_players: current.exposed_to_players, allowed_models: current.allowed_models,
    qwen_thinking_mode: current.qwen_thinking_mode ?? 'auto', qwen_thinking_transport: current.qwen_thinking_transport ?? 'chat_template',
  } : { ...blank, ...template, is_default: !providers?.length });
  const [headers, setHeaders] = useState('');
  const [resetHeaders, setResetHeaders] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>();
  const action = useAction();
  const discovery = useDiscovery();
  const id = current?.id;
  const update = (values: Partial<ProviderFields>) => setDraft((state) => ({ ...state, ...values }));
  const scope = current?.base_url === draft.base_url && current?.type === draft.type;
  const ready = Boolean(draft.base_url.trim() && draft.name.trim());
  const found = discovery.result?.ok ? discovery.result.models : undefined;
  const models = found ?? (scope ? modelOptions(current) : []);

  function parsedHeaders() {
    return parseProviderHeaders(headers, resetHeaders);
  }

  function discover() {
    const fields = providerDiscoveryFields(draft, id, parsedHeaders());
    return discovery.run(fields).then((result) => {
      if (result?.ok && result.models.length) {
        setDraft((state) => state.default_model && result.models.some((model) => model.id === state.default_model) ? state
          : { ...state, default_model: result.models.find((model) => model.id === template?.default_model)?.id ?? result.models[0].id });
      }
      if (result?.ok && id && scope && !draft.api_key && fields.extra_headers === undefined) void refresh('providers');
      return result;
    });
  }

  useEffect(() => {
    if (!draft.api_key.trim() || !ready) return;
    const timer = setTimeout(() => { void action.run(discover); }, 450);
    return () => clearTimeout(timer);
  }, [draft.api_key, draft.base_url, draft.type, ready, headers, resetHeaders]);

  const changeConnection = (fields: Partial<ProviderFields>) => { discovery.reset(); update(fields); };
  return <>
    <form className="panel stack" onSubmit={(event) => {
      event.preventDefault();
      void action.run(async () => {
        const fields = providerSaveFields(draft, parsedHeaders(), found);
        const saved = id ? await providersApi.update(id, fields) : await providersApi.create(fields);
        update({ api_key: '', default_model: saved.default_model });
        setHeaders('');
        setResetHeaders(false);
        discovery.reset();
        await refresh('providers');
        finish(saved.id);
      }, '模型配置已保存');
    }}>
      <div className="panel-title"><h2>{current ? '编辑接入' : '新建接入'}</h2></div>
      <Field label="名称">{(id) => <Input id={id} required value={draft.name} onChange={(event) => update({ name: event.target.value })} />}</Field>
      <Field label="API Key">{(id) => <Input id={id} type="password" autoComplete="new-password" placeholder={current?.api_key_masked ?? '粘贴密钥即可自动查找模型'}
        value={draft.api_key} onChange={(event) => changeConnection({ api_key: event.target.value })} />}</Field>
      <div className="toolbar">
        <Button disabled={!ready || action.busy} onClick={() => void action.run(discover)} loading={discovery.loading}><Download />获取模型与上下文</Button>
        {current && <Button disabled={!ready || action.busy} variant="ghost" onClick={() => void action.run(async () => {
          const result = await discover();
          if (result?.ok) toast.success(`连接成功 · ${result.latencyMs} ms`);
          else if (result) toast.error(`连接失败 · ${result.latencyMs} ms`);
        })}><FlaskConical />测试连接</Button>}
      </div>
      {discovery.result && <p className="muted text-sm" role="status">
        {discovery.result.ok ? `已获取 ${models.length} 个可用模型 · ${discovery.result.latencyMs} ms` : '模型发现失败。检查接入地址与密钥，或手动输入模型 ID。'}
      </p>}
      {!!models.length && <Field label="已发现的模型">{(id) => <ModelPicker id={id} label="已发现的模型" models={models} value={draft.default_model}
        onChange={(default_model) => update({ default_model })} />}</Field>}
      <Field label="默认模型 ID">{(id) => <Input id={id} value={draft.default_model} placeholder="选择模型或手动输入"
        onChange={(event) => update({ default_model: event.target.value })} />}</Field>
      <Collapsible label="接入地址与高级设置" defaultOpen={!current && !template}>
        <div className="stack">
          <Field label="协议类型">{(id) => <Select id={id} label="协议类型" options={optionsFrom(labels)} value={draft.type} onChange={(type) => changeConnection({ type })} />}</Field>
          <Field label="Base URL">{(id) => <Input id={id} type="url" required placeholder="https://api.example.com/v1" value={draft.base_url}
            onChange={(event) => changeConnection({ base_url: event.target.value })} />}</Field>
          {draft.type === 'openai_compatible' && <>
            <Field label="Qwen3 思考模式" hint="自动跟随上游，不发送控制字段；启用或关闭仅作用于 Qwen3 系列。此设置控制模型生成思考，不是仅隐藏推理显示。">{(id) =>
              <Select id={id} label="Qwen3 思考模式" value={draft.qwen_thinking_mode ?? 'auto'}
                options={optionsFrom({ auto: '自动（跟随上游）', enabled: '启用思考', disabled: '关闭思考' })}
                onChange={(qwen_thinking_mode) => update({ qwen_thinking_mode })} />}</Field>
            <Field label="Qwen3 思考参数格式" hint="仅在上游支持时配置，请按服务商文档选择。vLLM 使用 chat_template_kwargs.enable_thinking；DashScope 兼容接口使用顶层 enable_thinking。不支持时可能报错，不会自动重试其他格式。">{(id) =>
              <Select id={id} label="Qwen3 思考参数格式" value={draft.qwen_thinking_transport ?? 'chat_template'}
                options={optionsFrom({ chat_template: '聊天模板参数（vLLM）', native: '顶层参数（DashScope 兼容）' })}
                onChange={(qwen_thinking_transport) => update({ qwen_thinking_transport })} />}</Field>
          </>}
          <Switch label="设为默认接入" checked={draft.is_default} onChange={(is_default) => update({ is_default })} />
          <Field label="额外请求头 JSON" hint="新字典会替换原有请求头。地址切换到其他厂商时请重新填写密钥。">{(id) =>
            <Textarea id={id} value={headers} onChange={(event) => { discovery.reset(); setHeaders(event.target.value); }} />}</Field>
          {Boolean(current?.extra_header_names.length) && <Switch label="清空已保存的请求头" checked={resetHeaders} onChange={(value) => { discovery.reset(); setResetHeaders(value); }} />}
        </div>
      </Collapsible>
      {cloud && <Collapsible label="模型开放策略">
        <ModelPolicy exposed={draft.exposed_to_players ?? true} allowed={draft.allowed_models ?? []}
          models={[draft.default_model, ...models.map(({ id }) => id)]} change={(exposed_to_players, allowed_models) => update({ exposed_to_players, allowed_models })} />
      </Collapsible>}
      <div className="toolbar">
        <Button type="submit" variant="primary" loading={action.busy && !discovery.loading} disabled={!ready || discovery.loading}><Save />保存配置</Button>
        {id && <Button variant="ghost" onClick={() => setConfirm({
          title: '删除接入？', description: `「${current.name}」及其本地密钥将被删除。`, action: async () => {
            await providersApi.remove(id);
            await refresh('providers');
            finish();
            toast.success('接入已删除');
          },
        })}><Trash2 />删除配置</Button>}
      </div>
    </form>
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </>;
}

export default function ProviderSettings({ id }: { id: string }) {
  const providers = useCatalog((s) => s.providers);
  const navigate = useUI((state) => state.navigate);
  const [template, setTemplate] = useState<Template>();
  const [revision, setRevision] = useState(0);
  const current = providers?.find((provider) => provider.id === id) ?? (!id ? providers?.[0] : undefined);
  function start(next?: Template) {
    setTemplate(next);
    setRevision((value) => value + 1);
    navigate('providers', 'new');
  }
  return <div className="view-scroll"><div className="view-container">
    <ViewHeading title="模型接入" actions={<Button variant="primary" onClick={() => start()}><Plus />新增接入</Button>} />
    <TemplatePicker onPick={start} />
    <div className="provider-split">
      <aside className="panel stack"><h2>已接入</h2>
        {!providers ? <Skeleton /> : providers.length ? providers.map((provider) => <Button variant={current?.id === provider.id ? 'secondary' : 'ghost'} key={provider.id}
          className="record-button" aria-current={current?.id === provider.id ? 'true' : undefined} onClick={() => navigate('providers', provider.id)}>
          <strong>{provider.name}</strong><span className="toolbar"><Badge>{labels[provider.type]}</Badge>{provider.is_default && <Badge variant="accent">默认</Badge>}</span>
        </Button>) : <p className="muted text-sm">暂无接入。</p>}
      </aside>
      {current || id === 'new' ? <ProviderForm key={current?.id ?? 'new-' + revision} current={current} template={current ? undefined : template}
        finish={(id) => navigate('providers', id)} />
        : <EmptyState icon={<Cable />} title="接入第一个模型" action={<Button onClick={() => start()}>自定义接入</Button>} />}
    </div>
  </div></div>;
}
