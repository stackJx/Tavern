import { cleanForSpeech, extractDialogueAndNarration, providerSchema } from '@tavern/shared';
import { expect, test, vi } from 'vitest';
import type { LLMProviderAdapter, UnifiedStreamEvent } from '../core/providers/adapter.js';
import { resolveSpeechEmotion } from '../core/tts/emotion.js';

const provider = providerSchema.parse({
  name: 'Mock director', type: 'openai_compatible', base_url: 'https://upstream.test', default_model: 'mock',
  api_key: 'sk-test-token', models_cache: [], id: 'test-director', created_at: '', updated_at: '',
});

test('extracts all supported quotes, separates expression tags, and adds missing pauses', () => {
  const raw = 'She whispers, don\'t move. [shy] [微笑] ![“ignored”](picture.png) “**你好**”「等我！」『再见』＂[朋友](https://example.test)＂ "I don\'t know" ‘I\'m here’';
  expect(extractDialogueAndNarration(raw)).toEqual({
    dialogue: "你好。 等我！ 再见。 朋友。 I don't know. I'm here",
    narration: "She whispers, don't move.",
    segments: ['你好', '等我！', '再见', '朋友', "I don't know", "I'm here"],
    expressionTags: ['shy', '微笑'],
  });
  expect(cleanForSpeech("Don't turn. I'm standing.", 'dialogue_only')).toBe('');
  expect(cleanForSpeech('她轻轻关上门。[happy]')).toBe('她轻轻关上门。');
});

test.each([
  ['她用哭腔开口。', { mood: 'neutral' }, '哭腔'],
  ['她贴在耳边开口。', { feeling: '平静' }, '轻声低语'],
  ['她轻笑一声。', { 心情: '愤怒' }, '怒意'],
  ['她回过头。[shy]', {}, '羞怯'],
  ['她回过头。', {}, '急切'],
])('combines state, expressions, actions, and punctuation for %s', async (narration, stateValues, cue) => {
  const result = await resolveSpeechEmotion({
    mode: 'auto', rawText: narration + '“怎么了？！”', dialogueText: '怎么了？！',
    stateValues, voiceStyle: '清冷克制', signal: new AbortController().signal,
  });
  expect(result).toMatchObject({ source: 'heuristic', instructions: expect.stringContaining(cue) });
  expect(result.instructions).toContain('清冷克制');
});

test('off suppresses emotion and sanitized explicit instructions take precedence', async () => {
  const input = { mode: 'off' as const, rawText: '她哭了。“好。”', dialogueText: '好。', signal: new AbortController().signal };
  expect(await resolveSpeechEmotion(input)).toEqual({ source: 'none', emotionLabel: '', instructions: '' });
  expect(await resolveSpeechEmotion({ ...input, voiceStyle: '清冷克制' })).toMatchObject({
    source: 'style_only', emotionLabel: '', instructions: '基础声线：清冷克制',
  });
  const explicit = await resolveSpeechEmotion({ ...input, voiceStyle: '清冷克制', explicitInstructions: '请\u0000' + '轻声'.repeat(100) });
  expect(explicit).toMatchObject({ source: 'explicit', emotionLabel: '' });
  expect(explicit.instructions).not.toContain('\u0000');
  expect(Array.from(explicit.instructions)).toHaveLength(160);
});

test('uses validated Chinese director output and caches a repeat', async () => {
  const streamChat = vi.fn(async function* (): AsyncGenerator<UnifiedStreamEvent> {
    yield { type: 'delta', text: JSON.stringify({ emotion: '温柔关切', instructions: '把声音放轻，用平稳舒缓的语气说完这句话。' }) };
  });
  const adapter = { streamChat } as unknown as LLMProviderAdapter;
  const input = {
    characterId: 'warm-director-test', mode: 'llm' as const, rawText: '她轻笑。“回家吧。”', dialogueText: '回家吧。',
    stateValues: { mood: '温柔' }, llm: { provider, adapter, model: 'mock' }, signal: new AbortController().signal,
  };
  const first = await resolveSpeechEmotion(input);
  expect(first).toMatchObject({ source: 'llm', emotionLabel: '温柔关切' });
  expect(await resolveSpeechEmotion(input)).toEqual(first);
  expect(streamChat).toHaveBeenCalledTimes(1);
});

test.each(['upstream error', 'invalid JSON', 'timeout'])('falls back to heuristics after %s', async (failure) => {
  const adapter = {
    async *streamChat(): AsyncGenerator<UnifiedStreamEvent> {
      if (failure === 'timeout') await new Promise(() => {});
      if (failure === 'upstream error') throw new Error('Mock failure');
      yield { type: 'delta', text: 'invalid JSON' };
    },
  } as unknown as LLMProviderAdapter;
  const result = await resolveSpeechEmotion({
    characterId: failure, mode: 'llm', rawText: '她压低声音。“跟我来。”', dialogueText: '跟我来。',
    llm: { adapter, provider, model: 'mock' }, signal: new AbortController().signal,
  });
  expect(result).toMatchObject({ source: 'heuristic', emotionLabel: '低声耳语' });
});
