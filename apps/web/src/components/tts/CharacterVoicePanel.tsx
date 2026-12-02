import { QWEN_AUDIO_31_MODEL, supportsTtsInstructions } from '@tavern/shared';
import type { CharacterVoiceConfig } from '@tavern/shared';
import { optionsFrom } from '../../lib/options';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { Input, Select, Switch } from '../ui';
import { QwenVoiceChoices } from './QwenVoiceChoices';

const emotionModes = {
  auto: '跟随当前状态与旁白自动演绎',
  llm: 'AI 精细情绪导演',
  off: '关闭',
} as const;

export function CharacterVoicePanel({ value, change }: { value: CharacterVoiceConfig; change: (config: CharacterVoiceConfig) => void }) {
  const providers = useCatalog((state) => state.ttsProviders) ?? [];
  const provider = providers.find(({ id }) => id === value.tts_provider_id);
  const effectiveProvider = provider ?? providers.find((item) => item.is_default) ?? providers[0];
  const effectiveModel = value.model.trim() || effectiveProvider?.default_model || '';
  const patch = (fields: Partial<CharacterVoiceConfig>) => change({ ...value, ...fields });
  return <div className="stack">
    <Switch label="允许朗读此角色" checked={value.enabled} onChange={(enabled) => patch({ enabled })} />
    {value.enabled && <>
      <Field label="专属语音服务">{(id) => <Select id={id} label="专属语音服务" value={provider?.id ?? ''}
        options={[{ value: '', label: '跟随默认语音服务' }, ...providers.map(({ id, name }) => ({ value: id, label: name }))]}
        onChange={(tts_provider_id) => patch({ tts_provider_id: tts_provider_id || null, voice_id: '', model: '' })} />}</Field>
      <div className="field-grid single-phone">
        <Field label="专属音色">{(id) => <>
          <Input id={id} value={value.voice_id} placeholder={effectiveProvider?.default_voice}
            onChange={(event) => patch({ voice_id: event.target.value })} />
          {effectiveModel === QWEN_AUDIO_31_MODEL && <QwenVoiceChoices voice={value.voice_id || effectiveProvider?.default_voice || ''}
            choose={(voice_id) => patch({ voice_id })} />}
        </>}</Field>
        {provider?.type !== 'browser' && <Field label="语音模型">{(id) => <Input id={id} value={value.model} placeholder={effectiveProvider?.default_model}
          onChange={(event) => patch({ model: event.target.value })} />}</Field>}
        <Field label="语速">{(id) => <Input id={id} type="number" min={0.5} max={2} step={0.05} value={value.speed}
          onChange={(event) => { if (event.target.validity.valid && event.target.value) patch({ speed: event.target.valueAsNumber }); }} />}</Field>
        <Field label="朗读范围">{(id) => <Select id={id} label="朗读范围" value={value.speak_mode}
          onChange={(speak_mode) => patch({ speak_mode })}
          options={[{ value: 'dialogue_only', label: '仅读台词' }, { value: 'all', label: '朗读全文' }]} />}</Field>
        <Field label="情绪演绎">{(id) => <Select id={id} label="情绪演绎" value={value.emotion_mode}
          options={optionsFrom(emotionModes)} onChange={(emotion_mode) => patch({ emotion_mode })} />}</Field>
        {(value.emotion_mode !== 'off' || supportsTtsInstructions(effectiveModel)) &&
          <Field label="声线气质提示">{(id) => <Input id={id} value={value.voice_style} maxLength={120}
            placeholder="如：清冷克制、语调偏缓" onChange={(event) => patch({ voice_style: event.target.value })} />}</Field>}
      </div>
    </>}
  </div>;
}
