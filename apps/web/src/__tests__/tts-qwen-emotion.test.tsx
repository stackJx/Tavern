// @vitest-environment happy-dom
import { characterVoiceConfigSchema, QWEN_AUDIO_31_MODEL, QWEN_AUDIO_31_VOICES } from '@tavern/shared';
import type { PublicTtsProvider } from '@tavern/shared';
import { act, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { toast } from 'sonner';
import { ttsApi } from '../api/tts';
import { CharacterVoicePanel } from '../components/tts/CharacterVoicePanel';
import VoiceSettings from '../components/tts/VoiceSettings';
import { useCatalog } from '../stores/catalog.store';
import { useSpeech } from '../stores/speech.store';
import { useDom } from './dom-fixture';

const dom = useDom();
const provider: PublicTtsProvider = {
  id: 'mock-tts', name: '我的语音服务', type: 'openai_compatible', base_url: 'https://upstream.test/v1',
  default_model: 'tts-1', default_voice: '', is_default: true, has_api_key: false, api_key_masked: '',
  created_at: '', updated_at: '',
};

function input(label: string) {
  const field = Array.from(document.querySelectorAll('label')).find((item) => item.textContent === label);
  return document.getElementById(field!.htmlFor) as HTMLInputElement;
}

async function typeInto(field: HTMLInputElement, value: string) {
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => useCatalog.setState({ ttsProviders: [provider] }));
afterEach(() => {
  useSpeech.getState().stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('Qwen model and voice shortcuts preserve the service address, name, and entered key', async () => {
  await dom.render(<VoiceSettings />);
  expect(document.body.textContent).toContain('模型 tts-1');
  await act(() => dom.button('编辑').click());
  await typeInto(input('API 密钥'), 'sk-test-token');
  await act(() => dom.button(QWEN_AUDIO_31_MODEL).click());
  expect(input('默认模型').value).toBe(QWEN_AUDIO_31_MODEL);
  expect(input('默认音色').value).toBe(QWEN_AUDIO_31_VOICES[0].id);
  expect(input('服务地址').value).toBe(provider.base_url);
  expect(input('服务名称').value).toBe(provider.name);
  expect(input('API 密钥').value).toBe('sk-test-token');
  const choices = QWEN_AUDIO_31_VOICES.map(({ label, id }) => dom.button(label + ' · ' + id));
  expect(choices[0].getAttribute('aria-pressed')).toBe('true');
  await act(() => choices[3].click());
  expect(input('默认音色').value).toBe(QWEN_AUDIO_31_VOICES[3].id);
  await act(() => dom.button(QWEN_AUDIO_31_MODEL).click());
  expect(input('默认音色').value).toBe(QWEN_AUDIO_31_VOICES[3].id);
});

test('character controls use dialogue and automatic emotion by default and follow the default provider model', async () => {
  useCatalog.setState({ ttsProviders: [{ ...provider, default_model: QWEN_AUDIO_31_MODEL }] });
  const changed = vi.fn();
  function Panel() {
    const [value, setValue] = useState(() => characterVoiceConfigSchema.parse({}));
    return <CharacterVoicePanel value={value} change={(next) => { setValue(next); changed(next); }} />;
  }
  await dom.render(<Panel />);
  expect(document.querySelector('[aria-label="朗读范围"]')?.textContent).toContain('仅读台词');
  expect(document.querySelector('[aria-label="情绪演绎"]')?.textContent).toContain('跟随当前状态与旁白自动演绎');
  const choices = QWEN_AUDIO_31_VOICES.map(({ label, id }) => dom.button(label + ' · ' + id));
  await act(() => choices[1].click());
  await typeInto(input('声线气质提示'), '清冷克制、语调偏缓');
  expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({
    speak_mode: 'dialogue_only', emotion_mode: 'auto', voice_id: QWEN_AUDIO_31_VOICES[1].id, voice_style: '清冷克制、语调偏缓',
  }));
});

test('does not send narration-only requests and records the returned emotion during playback', async () => {
  const synthesize = vi.spyOn(ttsApi, 'synthesize').mockResolvedValue(new Response('ID3', {
    headers: { 'Content-Type': 'audio/mpeg', 'X-TTS-Emotion': encodeURIComponent('委屈哽咽') },
  }));
  const error = vi.spyOn(toast, 'error').mockReturnValue(0);
  class AudioStub {
    play = vi.fn(async () => {});
    pause = vi.fn();
  }
  vi.stubGlobal('Audio', AudioStub);
  await useSpeech.getState().play('narration', { text: '*她轻轻转身*', provider });
  await useSpeech.getState().play('browser-narration', { text: '*她轻轻转身*', provider: { ...provider, type: 'browser' } });
  expect(synthesize).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledTimes(2);
  expect(error.mock.calls[0][0]).toBe('该消息没有可朗读的台词');

  const text = '*她略带哭腔* “请留下来。”';
  await useSpeech.getState().play('dialogue', { text, provider });
  expect(synthesize).toHaveBeenCalledWith(expect.objectContaining({ text, speak_mode: 'dialogue_only' }), expect.any(AbortSignal));
  expect(useSpeech.getState()).toMatchObject({ key: 'dialogue', status: 'playing', emotion: '委屈哽咽' });
  useSpeech.getState().stop();
  expect(useSpeech.getState().emotion).toBeUndefined();
});
