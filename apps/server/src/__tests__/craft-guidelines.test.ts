import {
  creatorCharacterDraftSchema,
  creatorLorebookDraftSchema,
  providerInputSchema,
  tokenCounter,
} from '@tavern/shared';
import type { AiCreatorSession, ProviderConfig } from '@tavern/shared';
import { afterEach, describe, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { coCreate } from '../core/ai-assist/co-creator.js';
import {
  characterCraftGuidelines,
  loreEntryCraftGuidelines,
  worldbookCraftGuidelines,
} from '../core/ai-assist/craft-guidelines.js';
import type { LLMProviderAdapter, StreamChatParams } from '../core/providers/adapter.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';

const encoder = new TextEncoder();
const openAiSse = (content: string) => new Response(
  encoder.encode(
    'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n',
  ),
  { headers: { 'Content-Type': 'text/event-stream' } },
);

describe('Milestone P-3: AI creator craft guidelines', () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  test('characterCraftGuidelines covers anti-godmodding, length, open hook, anti-slop, and Rule of Three ban in zh and en', () => {
    const zh = characterCraftGuidelines('zh');
    expect(zh).toContain('180–360');
    expect(zh).toContain('2–3');
    expect(zh).toContain('{{user}}');
    expect(zh).toContain('开放互动钩子');
    expect(zh).toContain('三连排比');
    expect(zh).toContain('说教');
    expect(zh).toContain('嘴角勾起一抹不易察觉的弧度');
    expect(zh).toContain('Show, don\'t tell');

    const en = characterCraftGuidelines('en');
    expect(en).toContain('120–240 words');
    expect(en).toContain('2–3');
    expect(en).toContain('NEVER write dialogue, actions, decisions, or inner thoughts for {{user}}');
    expect(en).toContain('open interactive hook');
    expect(en).toContain('Rule of Three');
    expect(en).toContain('moralizing wrap-up summaries');
    expect(en).toContain('a smirk played on his lips');
    expect(en).toContain('Show, don\'t tell');

    // Compact token budget (~220-420 tokens) so it does not crowd draft budget
    expect(tokenCounter.countText(zh)).toBeLessThanOrEqual(420);
    expect(tokenCounter.countText(en)).toBeLessThanOrEqual(420);
  });

  test('worldbookCraftGuidelines and loreEntryCraftGuidelines enforce atomic entries, high-SNR keys, stopword bans, and positions', () => {
    const zh = worldbookCraftGuidelines('zh');
    expect(zh).toContain('120–350');
    expect(zh).toContain('3–8');
    expect(zh).toContain('"世界"');
    expect(zh).toContain('"world"');
    expect(zh).toContain('before_char');
    expect(zh).toContain('after_char');
    expect(zh).toContain('at_depth');
    expect(zh).toContain('可玩性钩子');

    const en = worldbookCraftGuidelines('en');
    expect(en).toContain('1 entry = 1 distinct entity');
    expect(en).toContain('120–350');
    expect(en).toContain('3–8');
    expect(en).toContain('"world"');
    expect(en).toContain('"people"');
    expect(en).toContain('before_char');
    expect(en).toContain('after_char');
    expect(en).toContain('at_depth');
    expect(en).toContain('Playable hooks');

    expect(tokenCounter.countText(zh)).toBeLessThanOrEqual(420);
    expect(tokenCounter.countText(en)).toBeLessThanOrEqual(420);

    expect(loreEntryCraftGuidelines('zh')).toContain('120–350');
    expect(loreEntryCraftGuidelines('en')).toContain('120–350');
  });

  test('POST /api/ai-assist/character and /lorebook inject craft guidelines for zh and en', async () => {
    const db = openDatabase();
    migrate(db);
    const captured: { messages: { role: string; content: string }[] }[] = [];
    const app = createApp(db, undefined, async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
      captured.push(body);
      const sys = body.messages[0].content;
      if (sys.includes('worldbook entries')) {
        return openAiSse(JSON.stringify({
          entries: [
            { name: 'Clocktower', keys: ['Clocktower', 'Bell Ward'], content: 'Bronze gears groan at midnight.', position: 'after_char' },
          ],
        }));
      }
      return openAiSse(JSON.stringify({
        name: 'Vesper',
        description: 'Lantern-bearer at the harbor gate.',
        personality: 'Speaks in clipped maritime shorthand.',
        scenario: 'Rain batters the customs pier at dusk.',
        first_mes: 'She raises the oil lamp until the brass ring catches your sleeve.\n\n"Late ferry?"',
        alternate_greetings: [],
        tags: ['harbor'],
        lore_entries: sys.includes('Include 1–5 lore_entries')
          ? [{ name: 'Customs Pier', keys: ['Customs Pier', 'Gate Seven'], content: 'Salt-crusted stones hide smuggler steps.', position: 'after_char' }]
          : [],
      }));
    });
    cleanups.push(() => app.closeDatabase());

    const repos = createRepositories(db);
    repos.providers.insert({
      ...providerInputSchema.parse({
        name: 'Mock',
        type: 'openai_compatible',
        base_url: 'https://mock.test/v1',
        api_key: 'sk-test',
        default_model: 'mock-model',
      }),
      models_cache: [],
      models_meta: [],
    });

    // Character zh with_lorebook: true
    const charZh = await app.request('/api/ai-assist/character', {
      method: 'POST',
      body: JSON.stringify({ idea: 'Harbor watchwoman', language: 'zh', with_lorebook: true }),
    });
    expect(charZh.status).toBe(200);
    expect(captured[0].messages[0].content).toContain(characterCraftGuidelines('zh'));
    expect(captured[0].messages[0].content).toContain(loreEntryCraftGuidelines('zh'));

    // Character en with_lorebook: false
    const charEn = await app.request('/api/ai-assist/character', {
      method: 'POST',
      body: JSON.stringify({ idea: 'Harbor watchwoman', language: 'en', with_lorebook: false }),
    });
    expect(charEn.status).toBe(200);
    expect(captured[1].messages[0].content).toContain(characterCraftGuidelines('en'));
    expect(captured[1].messages[0].content).not.toContain(loreEntryCraftGuidelines('en'));

    // Lorebook en
    const loreEn = await app.request('/api/ai-assist/lorebook', {
      method: 'POST',
      body: JSON.stringify({ topic: 'Harbor clocktower', count: 1, language: 'en' }),
    });
    expect(loreEn.status).toBe(200);
    expect(captured[2].messages[0].content).toContain(worldbookCraftGuidelines('en'));

    // Lorebook zh
    const loreZh = await app.request('/api/ai-assist/lorebook', {
      method: 'POST',
      body: JSON.stringify({ topic: '海港钟楼', count: 1, language: 'zh' }),
    });
    expect(loreZh.status).toBe(200);
    expect(captured[3].messages[0].content).toContain(worldbookCraftGuidelines('zh'));
  });

  test('coCreate injects character, attached lore, or worldbook craft guidelines while preserving draft protocol', async () => {
    const prompts: string[] = [];
    const adapter: LLMProviderAdapter = {
      async *streamChat(params: StreamChatParams) {
        prompts.push(params.messages[0].content);
        yield { type: 'delta', text: 'Let us shape the opening moment.' };
        yield { type: 'done', finishReason: 'stop' };
      },
      async testConnection() {
        return { ok: true, latencyMs: 1, message: 'ok' };
      },
      async discoverModels() {
        return [];
      },
    };
    const provider: ProviderConfig = {
      ...providerInputSchema.parse({
        name: 'Mock',
        type: 'openai_compatible',
        base_url: 'https://mock.test/v1',
        api_key: 'sk-test',
        default_model: 'mock',
      }),
      id: 'p1',
      models_cache: [],
      models_meta: [],
      created_at: '',
      updated_at: '',
    };
    const sessionMeta = {
      id: 's1',
      owner_user_id: null,
      draft_art_path: null,
      title: 'Test',
      seed_character_id: null,
      target_character_id: null,
      target_lorebook_id: null,
      provider_id: null,
      model_override: null,
      locked_fields: [],
      status: 'draft' as const,
      created_at: '',
      updated_at: '',
    };

    const run = (session: AiCreatorSession) => {
      const controller = new AbortController();
      return coCreate({
        adapter,
        provider,
        model: 'mock',
        session,
        history: [],
        input: 'Start',
        signal: controller.signal,
        controller,
        emit: async () => {},
      });
    };

    await run({
      ...sessionMeta,
      kind: 'character',
      language: 'zh',
      with_lorebook: true,
      current_draft: creatorCharacterDraftSchema.parse({}),
    });
    expect(prompts[0]).toContain('<tavern_draft>');
    expect(prompts[0]).toContain(characterCraftGuidelines('zh'));
    expect(prompts[0]).toContain(loreEntryCraftGuidelines('zh'));

    await run({
      ...sessionMeta,
      kind: 'character',
      language: 'en',
      with_lorebook: false,
      current_draft: creatorCharacterDraftSchema.parse({}),
    });
    expect(prompts[1]).toContain(characterCraftGuidelines('en'));
    expect(prompts[1]).not.toContain(loreEntryCraftGuidelines('en'));
    expect(prompts[1]).toContain('Worldbook generation is disabled for this character. Omit lore_ops.');

    await run({
      ...sessionMeta,
      kind: 'lorebook',
      language: 'en',
      with_lorebook: false,
      current_draft: creatorLorebookDraftSchema.parse({}),
    });
    expect(prompts[2]).toContain('<tavern_draft>');
    expect(prompts[2]).toContain(worldbookCraftGuidelines('en'));
    expect(prompts[2]).not.toContain(characterCraftGuidelines('en'));
  });
});
