import { QWEN_AUDIO_31_MODEL, QWEN_AUDIO_31_VOICES } from '@tavern/shared';
import type { PublicTtsProvider } from '@tavern/shared';
import { Headphones, Plus, Trash2, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ttsApi } from '../../api/tts';
import { useAction } from '../../lib/actions';
import { optionsFrom } from '../../lib/options';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, Collapsible, ConfirmDialog, Dialog, Input, Select, Switch } from '../ui';
import { QwenVoiceChoices } from './QwenVoiceChoices';

const types = { openai_compatible: 'OpenAI 兼容', siliconflow: '硅基流动', fish_audio: 'Fish Audio', browser: '浏览器语音' } as const;

function Editor({ provider, close }: { provider?: PublicTtsProvider; close: () => void }) {
  const [draft, setDraft] = useState({
    name: provider?.name ?? '', type: provider?.type ?? 'browser', base_url: provider?.base_url ?? '',
    default_model: provider?.default_model ?? '', default_voice: provider?.default_voice ?? '', is_default: provider?.is_default ?? false,
  });
  const [key, setKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const { run, busy } = useAction();
  const refresh = useCatalog((state) => state.refresh);
  const patch = (fields: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...fields }));
  const isBrowser = draft.type === 'browser';
  return <Dialog open title={provider ? '编辑语音服务' : '添加语音服务'} onOpenChange={(open) => { if (!open && !busy) close(); }} className="phase5-dialog">
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      if (!draft.name.trim()) return;
      void run(async () => {
        const fields = { ...draft, ...(key.trim() || clearKey ? { api_key: key.trim() } : {}) };
        if (provider) await ttsApi.update(provider.id, fields);
        else await ttsApi.create(fields);
        await refresh('ttsProviders');
        close();
      }, '语音设置已保存');
    }}>
      <Field label="语音服务类型">{(id) => <Select id={id} label="语音服务类型" options={optionsFrom(types)} value={draft.type} onChange={(type) =>
        patch({ type, base_url: '', default_model: '', default_voice: '' })} />}</Field>
      <Field label="服务名称">{(id) => <Input id={id} required autoFocus maxLength={100} value={draft.name} onChange={(e) => patch({ name: e.target.value })} />}</Field>
      {!isBrowser && <>
        <Field label="服务地址" hint="留空使用此类型的默认地址">{(id) => <Input id={id} type="url" value={draft.base_url}
          onChange={(e) => patch({ base_url: e.target.value })} />}</Field>
        <Field label="API 密钥">{(id) => <Input id={id} type="password" autoComplete="new-password" value={key} placeholder={provider?.has_api_key ? provider.api_key_masked : ''}
          disabled={clearKey} onChange={(e) => setKey(e.target.value)} />}</Field>
        {provider?.has_api_key && <Switch label="清除已保存密钥" checked={clearKey} onChange={(value) => { setClearKey(value); if (value) setKey(''); }} />}
      </>}
      <div className="field-grid single-phone">
        {!isBrowser && <Field label="默认模型">{(id) => <>
          <Input id={id} value={draft.default_model} onChange={(e) => patch({ default_model: e.target.value })} />
          {draft.type === 'openai_compatible' && <div className="toolbar">
            <Button type="button" size="sm" onClick={() => patch({
              default_model: QWEN_AUDIO_31_MODEL,
              ...(!draft.default_voice.trim() && { default_voice: QWEN_AUDIO_31_VOICES[0].id }),
            })}><span className="break-text">{QWEN_AUDIO_31_MODEL}</span></Button>
          </div>}
        </>}</Field>}
        <Field label="默认音色" hint={isBrowser ? '浏览器的语音名称或 voiceURI，留空由系统选择' : undefined}>{(id) => <>
          <Input id={id} value={draft.default_voice} onChange={(e) => patch({ default_voice: e.target.value })} />
          {draft.default_model.trim() === QWEN_AUDIO_31_MODEL && <QwenVoiceChoices voice={draft.default_voice}
            choose={(default_voice) => patch({ default_voice })} />}
        </>}</Field>
      </div>
      <Switch label="设为默认服务" checked={draft.is_default} onChange={(is_default) => patch({ is_default })} />
      <div className="toolbar justify-end"><Button onClick={close} disabled={busy}>取消</Button><Button type="submit" variant="primary" loading={busy}>保存语音服务</Button></div>
    </form>
  </Dialog>;
}

export default function VoiceSettings() {
  const providers = useCatalog((state) => state.ttsProviders);
  const refresh = useCatalog((state) => state.refresh);
  const [opened, setOpened] = useState<PublicTtsProvider | 'new'>();
  const [removing, setRemoving] = useState<PublicTtsProvider>();
  const [preview, setPreview] = useState('');
  const { busy, run } = useAction();
  const url = useRef('');
  useEffect(() => () => {
    if (url.current) URL.revokeObjectURL(url.current);
    window.speechSynthesis?.cancel();
  }, []);
  return <div className="view-scroll"><div className="view-container stack">
    <ViewHeading title="语音朗读（TTS）"
      actions={<Button variant="primary" onClick={() => setOpened('new')}><Plus />添加语音服务</Button>} />
    {providers?.length === 0 && <div className="panel toolbar"><Headphones /><p>添加语音服务后，角色消息将显示朗读按钮。浏览器语音无需 API 密钥。</p></div>}
    {providers?.map((provider) => <div className="panel stack" key={provider.id}>
      <div className="toolbar"><strong className="break-text">{provider.name}</strong><Badge>{types[provider.type]}</Badge>{provider.is_default && <Badge variant="accent">默认</Badge>}</div>
      {(provider.default_model || provider.default_voice) && <div className="toolbar">
        {provider.default_model && <Badge>模型 {provider.default_model}</Badge>}
        {provider.default_voice && <Badge>音色 {provider.default_voice}</Badge>}
      </div>}
      <div className="toolbar">
        <Button disabled={busy} onClick={() => setOpened(provider)}>编辑</Button>
        <Button disabled={busy} onClick={() => {
          if (provider.type === 'browser') {
            if (!window.speechSynthesis) return void run(async () => { throw new Error('当前浏览器不支持语音朗读'); });
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance('欢迎来到 AI 酒馆。');
            utterance.lang = 'zh-CN';
            utterance.voice = window.speechSynthesis.getVoices().find((voice) => voice.name === provider.default_voice || voice.voiceURI === provider.default_voice) ?? null;
            window.speechSynthesis.speak(utterance);
            return;
          }
          void run(async () => {
            const response = await ttsApi.test(provider.id);
            const next = URL.createObjectURL(await response.blob());
            if (url.current) URL.revokeObjectURL(url.current);
            url.current = next;
            setPreview(next);
          });
        }}><Volume2 />试听</Button>
        <Button variant="ghost" size="icon" aria-label={'删除语音服务 ' + provider.name} onClick={() => setRemoving(provider)}><Trash2 /></Button>
      </div>
    </div>)}
    {preview && <Collapsible label="试听音频" defaultOpen><audio className="tts-preview" src={preview} controls aria-label="试听音频" /></Collapsible>}
  </div>
    {opened && <Editor provider={opened === 'new' ? undefined : opened} close={() => setOpened(undefined)} />}
    <ConfirmDialog confirm={removing && {
      title: '删除语音服务？', description: removing.name, action: async () => {
        await ttsApi.remove(removing.id);
        await refresh('ttsProviders');
      },
    }} onClose={() => setRemoving(undefined)} />
  </div>;
}
