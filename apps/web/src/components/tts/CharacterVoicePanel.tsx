import type { CharacterVoiceConfig } from '@tavern/shared';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { Input, Select, Switch } from '../ui';

export function CharacterVoicePanel({ value, change }: { value: CharacterVoiceConfig; change: (config: CharacterVoiceConfig) => void }) {
  const providers = useCatalog((state) => state.ttsProviders) ?? [];
  const provider = providers.find(({ id }) => id === value.tts_provider_id);
  const patch = (fields: Partial<CharacterVoiceConfig>) => change({ ...value, ...fields });
  return <div className="stack">
    <Switch label="允许朗读此角色" checked={value.enabled} onChange={(enabled) => patch({ enabled })} />
    {value.enabled && <>
      <Field label="专属语音服务">{(id) => <Select id={id} label="专属语音服务" value={provider?.id ?? ''}
        options={[{ value: '', label: '跟随默认语音服务' }, ...providers.map(({ id, name }) => ({ value: id, label: name }))]}
        onChange={(tts_provider_id) => patch({ tts_provider_id: tts_provider_id || null, voice_id: '', model: '' })} />}</Field>
      <div className="field-grid single-phone">
        <Field label="专属音色">{(id) => <Input id={id} value={value.voice_id} placeholder={provider?.default_voice}
          onChange={(event) => patch({ voice_id: event.target.value })} />}</Field>
        {provider?.type !== 'browser' && <Field label="语音模型">{(id) => <Input id={id} value={value.model} placeholder={provider?.default_model}
          onChange={(event) => patch({ model: event.target.value })} />}</Field>}
        <Field label="语速">{(id) => <Input id={id} type="number" min={0.5} max={2} step={0.05} value={value.speed}
          onChange={(event) => { if (event.target.validity.valid && event.target.value) patch({ speed: event.target.valueAsNumber }); }} />}</Field>
        <Field label="朗读范围">{(id) => <Select id={id} label="朗读范围" value={value.speak_mode}
          onChange={(speak_mode) => patch({ speak_mode })}
          options={[{ value: 'all', label: '朗读全文' }, { value: 'dialogue_only', label: '仅读台词' }]} />}</Field>
      </div>
    </>}
  </div>;
}
