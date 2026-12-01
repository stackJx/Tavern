import {
  characterInputSchema, chatInputSchema, lorebookInputSchema, loreEntryInputSchema, personaInputSchema, presetInputSchema,
  tokenCounter,
} from '@tavern/shared';
import type { LorebookWithEntries, PromptBlock, PromptMessage } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { assemblePrompt, resolveMacros } from '../core/prompt/index.js';
import type { MacroContext } from '../core/prompt/index.js';
import { openDatabase } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';

const times = { created_at: 'test', updated_at: 'test' };
const character = {
  id: 'char', ...times, ...characterInputSchema.parse({
    name: 'Luna', description: '{{char}} charts the night', personality: 'Cheerful',
    scenario: 'On a ship', system_prompt: 'Stay on deck', post_history_instructions: 'Make a choice',
  }),
};
const persona = { id: 'persona', ...times, ...personaInputSchema.parse({ name: 'Mira', description: 'An explorer' }) };
const preset = { id: 'preset', ...times, ...presetInputSchema.parse({ name: 'Preset' }) };
const history: PromptMessage[] = [
  { role: 'assistant', content: 'Welcome' }, { role: 'user', content: 'Where is the moon?' },
  { role: 'assistant', content: 'Behind the clouds' },
];
const chat = { author_note: '', author_note_depth: 2, author_note_role: 'system' as const };

test('resolves supported macros, casing and random with stable context', () => {
  const now = new Date(2026, 10, 30, 13, 15);
  const context: MacroContext = { character, persona, history, now, random: () => 0.66 };
  expect(resolveMacros(
    '{{CHAR}}/{{user}}/{{persona}}/{{description}}/{{personality}}/{{scenario}}/{{system}}/' +
    '{{lastMessage}}/{{lastUserMessage}}/{{lastCharMessage}}/{{random::a::b}}/{{unknown}}', context,
  )).toBe('Luna/Mira/An explorer/{{char}} charts the night/Cheerful/On a ship/Stay on deck/Behind the clouds/Where is the moon?/Behind the clouds/b/{{unknown}}');
  expect(resolveMacros('{{time}}/{{date}}/{{weekday}}', context))
    .toBe(`${now.toLocaleTimeString()}/${now.toLocaleDateString()}/${now.toLocaleDateString(undefined, { weekday: 'long' })}`);
  expect(resolveMacros('{{user}}', { character, history: [] })).toBe('User');
});

test('orders fixed blocks, filters blanks and inserts three kinds of depth entries', () => {
  const lorebook: LorebookWithEntries = {
    id: 'book', cover_path: null, assets: [], ...times, ...lorebookInputSchema.parse({ name: 'Sky' }),
    entries: [
      { id: 'lore1', lorebook_id: 'book', image_path: null, ...times, ...loreEntryInputSchema.parse({ keys: ['moon'], content: 'Lore for {{user}}', position: 'at_depth', depth: 1, role: 'assistant' }) },
      { id: 'lore2', lorebook_id: 'book', image_path: null, ...times, ...loreEntryInputSchema.parse({ constant: true, content: 'Top lore', position: 'top' }) },
    ],
  };
  const blocks: PromptBlock[] = [
    ...preset.prompt_blocks,
    { id: 'empty', identifier: 'custom', name: 'Empty', enabled: true, role: 'system', content: '   ' },
    { id: 'depth', identifier: 'custom', name: 'Depth', enabled: true, role: 'user', content: 'Depth zero', injection_position: 'at_depth', injection_depth: 0 },
  ];
  const result = assemblePrompt({
    character, persona, preset: { ...preset, prompt_blocks: blocks }, lorebooks: [lorebook], history,
    chat: { ...chat, author_note: 'Note at two', author_note_depth: 2 },
  });
  expect(result.messages.map(({ source, content }) => [source, content])).toEqual([
    ['main', expect.stringContaining('Luna')],
    ['lore_top', 'Top lore'], ['persona', 'An explorer'],
    ['char_description', 'Luna charts the night'], ['char_personality', 'Cheerful'],
    ['char_scenario', 'On a ship'], ['char_system', 'Stay on deck'],
    ['history', 'Welcome'], ['author_note', 'Note at two'], ['history', 'Where is the moon?'],
    ['lore_at_depth', 'Lore for Mira'], ['history', 'Behind the clouds'], ['custom', 'Depth zero'],
    ['post_history', 'Make a choice'],
  ]);
  expect(result.messages.find(({ source }) => source === 'lore_at_depth')?.role).toBe('assistant');
  expect(result.stats).toMatchObject({
    droppedMessagesCount: 0,
    historyTokens: history.reduce((sum, message) => sum + tokenCounter.countMessage(message), 0),
    totalTokens: result.messages.reduce((sum, message) => sum + message.tokens, 0),
    loreTokens: result.messages.filter((message) => message.source.startsWith('lore_')).reduce((sum, message) => sum + message.tokens, 0),
  });
});

test('keeps an oversized newest user turn and reports exact dropped history', () => {
  const long = '你'.repeat(1200);
  const bounded = { ...preset, sampler_params: { ...preset.sampler_params, context_window: 300, max_tokens: 200 } };
  const log: PromptMessage[] = [history[0], { role: 'user', content: long }, history[2]];
  const result = assemblePrompt({ character, preset: bounded, chat, history: log, lorebooks: [] });
  expect(result.messages.filter(({ source }) => source === 'history').map(({ content }) => content)).toEqual([long, history[2].content]);
  expect(result.stats.droppedMessagesCount).toBe(1);
  expect(result.stats.historyTokens).toBe(tokenCounter.countMessage(log[1]) + tokenCounter.countMessage(log[2]));
});

let db: Database;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  db = openDatabase();
  migrate(db);
  app = createApp(db);
});
afterEach(() => db.close());

test('duplicates presets, merges sampler settings, manages personas and previews without persisting the draft', async () => {
  const call = (path: string, method = 'GET', input?: unknown) => app.request('/api' + path, {
    method, body: input === undefined ? undefined : JSON.stringify(input),
  });
  const base = await (await call('/presets', 'POST', { name: 'Base', is_default: true, sampler_params: { temperature: 0.3 } })).json();
  expect((await call('/presets/' + base.id, 'DELETE')).status).toBe(409);
  const duplicateResponse = await call('/presets/' + base.id + '/duplicate', 'POST', { name: 'Duplicate' });
  expect(duplicateResponse.status).toBe(201);
  const duplicate = await duplicateResponse.json();
  expect(duplicate).toMatchObject({ name: 'Duplicate', is_default: false, prompt_blocks: base.prompt_blocks });
  const updated = await (await call('/presets/' + duplicate.id, 'PATCH', { sampler_params: { top_p: 0.7, top_k: 20 }, is_default: true })).json();
  expect(updated).toMatchObject({ is_default: true, sampler_params: { top_p: 0.7, temperature: 0.3 } });
  const reset = await (await call('/presets/' + duplicate.id, 'PATCH', { sampler_params: { top_k: null } })).json();
  expect(reset.sampler_params).toMatchObject({ top_p: 0.7, temperature: 0.3 });
  expect(reset.sampler_params).not.toHaveProperty('top_k');
  const alice = await (await call('/personas', 'POST', { name: 'Alice', is_default: true })).json();
  const bob = await (await call('/personas', 'POST', { name: 'Bob', description: 'A traveler' })).json();
  expect((await call('/personas/' + bob.id, 'PATCH', { is_default: true })).status).toBe(200);
  expect(await (await call('/personas')).json()).toMatchObject([{ id: bob.id, is_default: true }, { id: alice.id, is_default: false }]);
  const repos = createRepositories(db);
  const player = repos.characters.insert(characterInputSchema.parse({ name: 'Guide' }));
  const createdChat = repos.chats.insert(chatInputSchema.parse({ title: 'Chat', character_id: player.id }));
  const global = repos.lorebooks.insert(lorebookInputSchema.parse({ name: 'Forest', is_global: true }));
  repos.lorebooks.entries.insert({ ...loreEntryInputSchema.parse({ keys: ['green'], content: 'A green forest' }), lorebook_id: global.id });
  const preview = await call('/chats/' + createdChat.id + '/preview-prompt', 'POST', { draftUserMessage: 'green' });
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({
    messages: [
      { content: expect.stringContaining('Bob') }, { source: 'persona', content: 'A traveler' },
      { source: 'lore_after_char', content: 'A green forest' }, { source: 'history', content: 'green' },
      { source: 'pacing_control', role: 'system', content: expect.stringContaining('Bob') },
    ],
  });
  expect(repos.chats.listMessages(createdChat.id)).toEqual([]);
  expect((await call('/personas/' + bob.id, 'DELETE')).status).toBe(200);
  expect(repos.personas.getDefault()?.id).toBe(alice.id);
});
