import {
  characterInputSchema,
  chatInputSchema,
  pacingConfigSchema,
  personaInputSchema,
  presetInputSchema,
  providerInputSchema,
} from '@tavern/shared';
import type { PromptBlock, PromptMessage } from '@tavern/shared';
import { afterEach, describe, expect, test } from 'vitest';
import { createApp } from '../app.js';
import {
  assemblePrompt,
  buildAntiRepetitionNote,
  buildPacingDirective,
  detectPromptLanguage,
  parseExampleDialogue,
  resolveDialoguePrefill,
} from '../core/prompt/index.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';

const encoder = new TextEncoder();
const sse = (chunks: string[]) => new Response(
  encoder.encode(
    chunks.map((text) => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n').join('')
    + 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n'
    + 'data: [DONE]\n\n',
  ),
  { headers: { 'Content-Type': 'text/event-stream' } },
);

const times = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

describe('Anti-AI-slop & natural RP prompt engine', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  test('detectPromptLanguage distinguishes Chinese and English cards/history', () => {
    const zhChar = characterInputSchema.parse({
      name: '邵迟',
      description: '钟楼底下修怀表的老师傅，脾气有点硬，但手稳。',
      personality: '说话直接',
      first_mes: '“放柜台上吧。”',
    });
    const enChar = characterInputSchema.parse({
      name: 'Vesper',
      description: 'Lantern-bearer at the harbor gate.',
      personality: 'Clipped and dry.',
      first_mes: '"Late ferry?"',
    });

    expect(detectPromptLanguage({ character: zhChar })).toBe('zh');
    expect(detectPromptLanguage({ character: enChar })).toBe('en');
    expect(detectPromptLanguage({
      character: enChar,
      history: [{ role: 'user', content: '这么晚还守着钟楼没睡，就为了等楼上那口破钟？' }],
    })).toBe('zh');
  });

  test('buildPacingDirective generates concise zh directives, honors dialogue_density, omits forced hooks, and supports natural hint', () => {
    const zhDefault = buildPacingDirective(pacingConfigSchema.parse({}), { language: 'zh' })!;
    expect(zhDefault).toContain('不必每轮强行抛反问');
    expect(zhDefault).toContain('地道口语人话');

    const dialogueFirst = buildPacingDirective(
      pacingConfigSchema.parse({ dialogue_density: 'dialogue_first' }),
      { language: 'zh', regenerateHint: 'natural' },
    )!;
    expect(dialogueFirst).toContain('对白优先');
    expect(dialogueFirst).toContain('去 AI 味');

    const offDialogueFirst = buildPacingDirective(
      pacingConfigSchema.parse({ pacing_mode: 'off', reply_length: 'auto', anti_godmodding: false, dialogue_density: 'dialogue_first' }),
      { language: 'zh' },
    )!;
    expect(offDialogueFirst).toContain('口语对话占 80% 以上');
  });

  test('buildAntiRepetitionNote returns undefined on clean history and flags repeated clichés, motifs, question streaks, and avoidPhrases', () => {
    const cleanHistory: PromptMessage[] = [
      { role: 'user', content: '修好了吗？' },
      { role: 'assistant', content: '“早着呢，放炉边坐会。”' },
      { role: 'user', content: '要多少钱？' },
      { role: 'assistant', content: '他指了指门后的伞架。“看机芯伤成什么样。”' },
    ];
    expect(buildAntiRepetitionNote({ history: cleanHistory, language: 'zh' })).toBeUndefined();

    const sloppyHistory: PromptMessage[] = [
      { role: 'assistant', content: '邵迟推了推放大镜，嘴角勾起一抹弧度。“这不仅仅是一块表，而是你的试探？你怎么看？”' },
      { role: 'assistant', content: '邵迟摘下放大镜擦了擦，空气仿佛凝固。“这不是修理，而是你的耐心不够？你说呢？”' },
    ];
    const note = buildAntiRepetitionNote({
      history: sloppyHistory,
      avoidPhrases: ['声音低了半个调'],
      language: 'zh',
      ignoreNames: ['邵迟'],
    })!;
    expect(note).toContain('【防复读】');
    expect(note).toContain('不是…而是…');
    expect(note).toContain('放大镜');
    expect(note).toContain('反问收尾');
    expect(note).toContain('声音低了半个调');
    expect(note).not.toContain('「邵迟」');
  });

  test('parseExampleDialogue & assemblePrompt convert <START> dialogues into real user/assistant turns and fall back cleanly', () => {
    const character = {
      id: 'c1',
      ...times,
      ...characterInputSchema.parse({
        name: '邵迟',
        description: '修表匠',
        mes_example: [
          '<START>',
          '{{user}}: 这表还修得好吗？',
          '{{char}}: 放柜台上，别晃。',
          '<START>',
          '{{user}}: 多少钱？',
          '{{char}}: 先拆开看看再说。',
        ].join('\n'),
      }),
    };
    const persona = { id: 'p1', ...times, ...personaInputSchema.parse({ name: '阿林' }) };
    const preset = { id: 'pr1', ...times, ...presetInputSchema.parse({ name: 'Preset' }) };
    const assembled = assemblePrompt({
      character,
      persona,
      preset,
      chat: { author_note: '', author_note_depth: 2, author_note_role: 'system' },
      history: [{ role: 'user', content: '你好' }],
      lorebooks: [],
    });

    const exampleMsgs = assembled.messages.filter((msg) => msg.source === 'mes_example');
    expect(exampleMsgs.map((msg) => [msg.role, msg.content])).toEqual([
      ['user', '这表还修得好吗？'],
      ['assistant', '放柜台上，别晃。'],
      ['user', '多少钱？'],
      ['assistant', '先拆开看看再说。'],
    ]);

    // Unstructured prose falls back to a single block message
    const proseResult = assemblePrompt({
      character: { ...character, mes_example: '他总是用极短的句子回应客人。' },
      persona,
      preset,
      chat: { author_note: '', author_note_depth: 2, author_note_role: 'system' },
      history: [{ role: 'user', content: '你好' }],
      lorebooks: [],
    });
    expect(proseResult.messages.filter((msg) => msg.source === 'mes_example')).toEqual([
      expect.objectContaining({ role: 'system', content: '他总是用极短的句子回应客人。' }),
    ]);

    // Custom template content on mes_example block disables split and respects wrapper
    const wrappedPreset = {
      ...preset,
      prompt_blocks: preset.prompt_blocks.map((block: PromptBlock) =>
        block.identifier === 'mes_example' ? { ...block, content: '范例：\n{{content}}' } : block,
      ),
    };
    const wrappedResult = assemblePrompt({
      character,
      persona,
      preset: wrappedPreset,
      chat: { author_note: '', author_note_depth: 2, author_note_role: 'system' },
      history: [{ role: 'user', content: '你好' }],
      lorebooks: [],
    });
    expect(wrappedResult.messages.filter((msg) => msg.source === 'mes_example')).toHaveLength(1);
    expect(parseExampleDialogue('{{user}}: hi\n{{char}}: hello', '邵迟', '阿林')).toBeNull();
  });

  test('resolveDialoguePrefill & streaming apply prefill cleanly, deduplicate leading quote, support natural hint & partial PATCH', async () => {
    expect(resolveDialoguePrefill({
      enabled: true,
      provider: { type: 'openai_compatible', base_url: 'https://api.openai.com/v1' },
      model: 'gpt-5',
      language: 'zh',
    })).toBeUndefined();
    expect(resolveDialoguePrefill({
      enabled: true,
      provider: { type: 'gemini', base_url: 'https://generativelanguage.googleapis.com' },
      model: 'gemini-2.5-flash',
      language: 'zh',
    })).toBeUndefined();
    expect(resolveDialoguePrefill({
      enabled: true,
      provider: { type: 'openai_compatible', base_url: 'https://mock.test/v1' },
      model: 'deepseek-chat',
      modelInfo: { supports_reasoning: true },
      language: 'zh',
    })).toBeUndefined();
    expect(resolveDialoguePrefill({
      enabled: true,
      provider: { type: 'openai_compatible', base_url: 'https://mock.test/v1' },
      model: 'deepseek-chat',
      language: 'zh',
    })).toBe('“');

    const db = openDatabase();
    migrate(db);
    const upstreamBodies: { messages: PromptMessage[] }[] = [];
    const app = createApp(db, undefined, async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: PromptMessage[] };
      upstreamBodies.push(body);
      // Echo opening quote on first chunk to test deduplication
      return sse(['“先放这儿，明天再来拿。”']);
    });
    cleanups.push(() => app.closeDatabase());

    const repos = createRepositories(db);
    repos.providers.insert({
      ...providerInputSchema.parse({
        name: 'Mock',
        type: 'openai_compatible',
        base_url: 'https://mock.test/v1',
        api_key: 'sk-test',
        default_model: 'deepseek-chat',
      }),
      models_cache: [],
      models_meta: [],
      is_default: true,
    });
    repos.presets.insert(presetInputSchema.parse({ name: 'Default', is_default: true }));
    const char = repos.characters.insert(characterInputSchema.parse({
      name: '邵迟',
      description: '钟楼里的老修表匠',
      first_mes: '“伞放门后头。”',
    }));
    const chat = repos.chats.insert(chatInputSchema.parse({
      title: '钟楼',
      character_id: char.id,
      pacing_config: pacingConfigSchema.parse({ dialogue_prefill: true, avoid_phrases: ['空气凝固'] }),
    }));

    // Partial PATCH preserves existing dialogue_prefill & avoid_phrases
    const patchRes = await app.request('/api/chats/' + chat.id, {
      method: 'PATCH',
      body: JSON.stringify({ pacing_config: { dialogue_density: 'dialogue_first' } }),
    });
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).pacing_config).toMatchObject({
      dialogue_prefill: true,
      avoid_phrases: ['空气凝固'],
      dialogue_density: 'dialogue_first',
      anti_repetition: true,
    });

    const streamRes = await app.request('/api/chats/' + chat.id + '/messages/stream', {
      method: 'POST',
      body: JSON.stringify({ mode: 'send', content: '这表还能修吗？' }),
    });
    expect(streamRes.status).toBe(200);
    await streamRes.text();

    // Upstream received assistant prefill and compact Chinese pacing + avoid_phrases
    const sent = upstreamBodies[0].messages;
    expect(sent.at(-1)).toEqual({ role: 'assistant', content: '“' });
    const pacingMsg = sent.find((msg) => msg.role === 'system' && msg.content.includes('对白优先'));
    expect(pacingMsg?.content).toContain('【防复读】');
    expect(pacingMsg?.content).toContain('「空气凝固」');

    // Stored message did not double-quote ("““")
    const msgs = repos.chats.listMessages(chat.id);
    const lastAssistant = msgs.at(-1)!;
    expect(lastAssistant.content).toBe('“先放这儿，明天再来拿。”');

    // Regenerate with hint: 'natural'
    const regenRes = await app.request('/api/chats/' + chat.id + '/messages/stream', {
      method: 'POST',
      body: JSON.stringify({ mode: 'regenerate', targetMessageId: lastAssistant.id, hint: 'natural' }),
    });
    expect(regenRes.status).toBe(200);
    await regenRes.text();
    const regenSent = upstreamBodies[1].messages;
    expect(regenSent.some((msg) => msg.content.includes('去 AI 味'))).toBe(true);
  });
});
