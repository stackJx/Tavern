import { PROVIDER_TEMPLATES } from '@tavern/shared/provider-templates';
import { ArrowRight, Plug, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { providersApi } from '../../api/providers';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { Button, Dialog, Input, Select, Skeleton } from '../ui';
import { ModelPicker } from './ModelPicker';
import { useDiscovery } from './use-discovery';

function QuickForm({ close }: { close: () => void }) {
  const [vendor, setVendor] = useState<string>(PROVIDER_TEMPLATES[0].name);
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [tries, setTries] = useState(0);
  const template = PROVIDER_TEMPLATES.find((item) => item.name === vendor)!;
  const discovery = useDiscovery();
  const action = useAction();
  const providers = useCatalog((s) => s.providers);
  const refresh = useCatalog.getState().refresh;
  const id = useChat((s) => s.id);
  const detail = useChat((s) => s.detail);
  const patch = useChat.getState().patch;
  const local = template.name === 'Ollama';
  const ready = local || Boolean(key.trim());
  const models = discovery.result?.models ?? [];

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      void discovery.run({ type: template.type, base_url: template.base_url, api_key: key.trim() }).then((found) => {
        if (found?.ok) setModel(found.models.find((model) => model.id === template.default_model)?.id ?? found.models[0]?.id ?? template.default_model);
      });
    }, local ? 100 : 400);
    return () => clearTimeout(timer);
  }, [key, local, ready, template, tries]);

  return <form className="quick-form stack" onSubmit={(event) => {
    event.preventDefault();
    if (!ready || !discovery.result) return;
    void action.run(async () => {
      const provider = await providersApi.create({
        ...template, api_key: key.trim(), default_model: model.trim() || template.default_model,
        is_default: providers ? providers.length === 0 : (await providersApi.list()).length === 0,
        ...(discovery.result?.ok ? { models_meta: models } : {}),
      });
      await refresh('providers');
      if (id && detail?.id === id) await patch(id, { provider_id: provider.id, model_override: provider.default_model });
      close();
    }, discovery.result.ok ? '模型已接入，可以开始聊天' : '模型配置已保存');
  }}>
    <Field label="模型厂商">{(id) => <Select id={id} label="模型厂商" value={vendor} options={PROVIDER_TEMPLATES.map((item) => ({ value: item.name, label: item.name }))}
      onChange={(value) => { discovery.reset(); setVendor(value); setKey(''); setModel(''); }} />}</Field>
    {!local && <Field label="API Key" hint="密钥由酒馆服务端保存。">{(id) => <Input id={id} type="password" autoComplete="new-password" required
      value={key} placeholder="粘贴厂商提供的 API Key" onChange={(event) => { discovery.reset(); setKey(event.target.value); setModel(''); }} />}</Field>}
    {discovery.loading && <div aria-live="polite"><p className="muted text-sm">正在查找可用模型…</p><Skeleton lines={2} /></div>}
    {models.length > 0 && <Field label="可用模型">{(id) => <ModelPicker id={id} label="可用模型" models={models} value={model} onChange={setModel} />}</Field>}
    {discovery.result && !models.length && <div className="panel stack">
      <p className="muted text-sm">{discovery.result.ok ? '厂商没有返回可用模型。' : '暂时无法获取模型列表。可检查密钥或手动输入模型 ID。'}</p>
      <Field label="模型 ID">{(id) => <Input id={id} value={model} placeholder={template.default_model} onChange={(event) => setModel(event.target.value)} />}</Field>
      <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setTries((n) => n + 1)}><RefreshCw />重试发现</Button>
    </div>}
    <Button className="quick-submit" variant="primary" type="submit" disabled={!ready || discovery.loading || !discovery.result} loading={action.busy}><Plug />保存并开始聊天<ArrowRight /></Button>
  </form>;
}

export function QuickConnectModal() {
  const quickConnect = useUI((s) => s.quickConnect);
  const setQuickConnect = useUI.getState().setQuickConnect;
  return <Dialog open={quickConnect} onOpenChange={setQuickConnect} title="快速接入模型"
    description="选择模型厂商，粘贴密钥，就能挑选可用模型。" className="quick-dialog">
    {quickConnect && <QuickForm close={() => setQuickConnect(false)} />}
  </Dialog>;
}
