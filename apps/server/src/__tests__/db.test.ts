import {
  characterInputSchema, chatInputSchema, lorebookInputSchema, loreEntryInputSchema,
  personaInputSchema, presetInputSchema, providerInputSchema, tokenCounter,
} from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { all, one, openDatabase, run } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import type { Repositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

let db: Database;
let repos: Repositories;

beforeEach(() => {
  db = openDatabase();
  migrate(db);
  repos = createRepositories(db);
});
afterEach(() => db.close());

test('creates the application tables and the FTS index, sets PRAGMAs and re-applies migration safely', () => {
  migrate(db);
  expect(all(db, "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'memory_vault_fts_*'")).toHaveLength(30);
  expect(all(db, 'SELECT * FROM schema_migrations')).toHaveLength(15);
  expect(one(db, 'PRAGMA foreign_keys')?.foreign_keys).toBe(1);
  expect(one(db, 'PRAGMA busy_timeout')?.timeout).toBe(5000);
  expect(one(db, 'SELECT ? AS value', undefined)?.value).toBeNull();
});

test('v14 upgrades old providers without changing credentials and persists explicit thinking settings', () => {
  const provider = repos.providers.insert({
    ...providerInputSchema.parse({ name: 'Old Qwen', type: 'openai_compatible', base_url: 'https://provider.test', api_key: 'keep-secret', extra_headers: { 'X-Secret': 'keep-header' } }),
    models_cache: ['vendor/Qwen_3.8_27B_Uncensored'], models_meta: [],
  });
  db.exec(`ALTER TABLE providers DROP COLUMN qwen_thinking_mode;
    ALTER TABLE providers DROP COLUMN qwen_thinking_transport;
    DELETE FROM schema_migrations WHERE version = 14;`);
  migrate(db);
  migrate(db);
  expect(repos.providers.get(provider.id)).toMatchObject({
    qwen_thinking_mode: 'auto', qwen_thinking_transport: 'chat_template', api_key: 'keep-secret', extra_headers: { 'X-Secret': 'keep-header' },
    models_cache: provider.models_cache,
  });
  repos.providers.update(provider.id, { qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native' });
  expect(createRepositories(db).providers.get(provider.id)).toMatchObject({ qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native' });
});

test('seeds a preset, persona, and guide once including after deletion', () => {
  seed(db);
  seed(db);
  expect(repos.presets.list()).toHaveLength(1);
  expect(repos.presets.getDefault()).toMatchObject({ is_default: true, sampler_params: { context_window: 32768, max_tokens: 1024 } });
  expect(repos.personas.list()).toMatchObject([{ name: 'User', is_default: true }]);
  expect(repos.characters.list()).toMatchObject([{ name: 'Tavern Guide', alternate_greetings: [expect.any(String)] }]);
  repos.characters.remove(repos.characters.list()[0].id);
  seed(db);
  expect(repos.characters.list()).toEqual([]);
});

test('round-trips six repositories, enforces default switching and SQLite foreign keys', () => {
  const book = repos.lorebooks.insert(lorebookInputSchema.parse({ name: 'Setting', is_global: true }));
  const entry = repos.lorebooks.entries.insert({ ...loreEntryInputSchema.parse({ keys: ['moon'] }), lorebook_id: book.id });
  const character = repos.characters.insert(characterInputSchema.parse({
    name: 'A', embedded_lorebook_id: book.id, tags: ['星'], extensions: { extra: true },
  }));
  repos.characters.setBindings(character.id, [book.id, book.id]);
  const persona = repos.personas.insert(personaInputSchema.parse({ name: 'U', is_default: true }));
  const other = repos.personas.insert(personaInputSchema.parse({ name: 'V', is_default: true }));
  const preset = repos.presets.insert(presetInputSchema.parse({ name: 'Default' }));
  const provider = repos.providers.insert({
    ...providerInputSchema.parse({ name: 'Local', type: 'openai_compatible', base_url: 'http://localhost:11434', api_key: 'local-key' }),
    models_cache: ['model'], models_meta: [],
  });
  const chat = repos.chats.insert(chatInputSchema.parse({
    title: 'Chat', character_id: character.id, persona_id: persona.id, preset_id: preset.id, provider_id: provider.id,
  }));
  const message = repos.chats.addMessage(chat.id, 'user', '你好abcd');
  expect(message.token_count).toBe(tokenCounter.countMessage(message));
  expect(repos.characters.get(character.id)).toEqual(character);
  expect(repos.characters.bindings(character.id)).toEqual([book.id]);
  expect(repos.lorebooks.detail(book.id)?.entries).toEqual([entry]);
  expect(repos.personas.getDefault()?.id).toBe(other.id);
  expect(repos.providers.get(provider.id)?.models_cache).toEqual(['model']);
  repos.providers.remove(provider.id);
  repos.lorebooks.remove(book.id);
  expect(repos.chats.get(chat.id)?.provider_id).toBeNull();
  expect(repos.characters.get(character.id)?.embedded_lorebook_id).toBeNull();
  expect(repos.characters.bindings(character.id)).toEqual([]);
  expect(repos.lorebooks.entries.get(entry.id)).toBeUndefined();
  repos.characters.remove(character.id);
  expect(repos.chats.get(chat.id)).toBeUndefined();
  expect(repos.chats.listMessages(chat.id)).toEqual([]);
});

test('single message deletion maintains linear parent pointers and swipe fields', () => {
  const character = repos.characters.insert(characterInputSchema.parse({ name: 'A' }));
  const chat = repos.chats.insert(chatInputSchema.parse({ title: 'Chat', character_id: character.id }));
  const first = repos.chats.addMessage(chat.id, 'assistant', 'hello');
  const second = repos.chats.addMessage(chat.id, 'user', 'hi');
  const third = repos.chats.addMessage(chat.id, 'assistant', 'welcome');
  repos.chats.deleteMessages(chat.id, second.id, false);
  expect(repos.chats.updateMessage(chat.id, third.id, 'welcome back')).toMatchObject({
    parent_id: first.id, seq: 2, swipes: ['welcome back'], active_swipe_index: 0,
  });
});

test('v3 upgrades an existing conversation without rewriting messages or presets', () => {
  seed(db);
  const preset = repos.presets.getDefault()!;
  const oldBlocks = preset.prompt_blocks.filter(({ identifier }) => identifier !== 'chat_memory');
  repos.presets.update(preset.id, { prompt_blocks: oldBlocks });
  const character = repos.characters.list()[0];
  const chat = repos.chats.insert(chatInputSchema.parse({ title: 'Old', character_id: character.id }));
  const reply = repos.chats.addMessage(chat.id, 'assistant', 'Original');
  db.exec(`
    DROP TABLE chat_memories;
    DROP INDEX idx_messages_chat_parent;
    ALTER TABLE chats DROP COLUMN active_leaf_message_id;
    ALTER TABLE chats DROP COLUMN memory_config_json;
    DELETE FROM schema_migrations WHERE version = 3;
  `);
  migrate(db);
  migrate(db);
  expect(repos.chats.get(chat.id)).toMatchObject({
    active_leaf_message_id: null, memory_config: { enabled: true, compact_threshold_ratio: 0.72, skip_compacted_history: true },
  });
  expect(repos.chats.listMessages(chat.id)).toEqual([reply]);
  expect(repos.presets.get(preset.id)?.prompt_blocks).toEqual(oldBlocks);
  expect(repos.chats.addMessage(chat.id, 'user', 'Next').parent_id).toBe(reply.id);
});

test('v4 keeps existing chat content and applies disabled visual defaults', () => {
  seed(db);
  const chat = repos.chats.insert(chatInputSchema.parse({ title: 'Legacy', character_id: repos.characters.list()[0].id }));
  const message = repos.chats.addMessage(chat.id, 'assistant', 'Before v4');
  db.exec(`
    DROP TABLE regex_scripts;
    DROP TABLE app_settings;
    ALTER TABLE chats DROP COLUMN visual_config_json;
    DELETE FROM schema_migrations WHERE version = 4;
  `);
  migrate(db);
  migrate(db);
  expect(repos.chats.get(chat.id)).toMatchObject({
    active_leaf_message_id: message.id, visual_config: { background_path: null, portrait_mode: 'off', auto_expression: false },
  });
  expect(repos.chats.getMessage(chat.id, message.id)?.content).toBe('Before v4');
});

test('v5 preserves v4 content, adds opt-in defaults and round-trips state configuration', () => {
  const character = repos.characters.insert(characterInputSchema.parse({ name: 'Old' }));
  const chat = repos.chats.insert(chatInputSchema.parse({ title: 'Old chat', character_id: character.id }));
  const message = repos.chats.addMessage(chat.id, 'assistant', 'Before v5');
  db.exec(`
    DROP TABLE message_states;
    ALTER TABLE characters DROP COLUMN state_config_json;
    ALTER TABLE chats DROP COLUMN state_enabled;
    DELETE FROM schema_migrations WHERE version = 5;
  `);
  migrate(db);
  migrate(db);
  expect(repos.chats.listMessages(chat.id)).toEqual([message]);
  expect(repos.chats.get(chat.id)?.state_enabled).toBeNull();
  expect(repos.characters.get(character.id)?.state_config.mode).toBe('none');
  expect(repos.chats.update(chat.id, { state_enabled: true })?.state_enabled).toBe(true);
  expect(repos.chats.update(chat.id, { state_enabled: false })?.state_enabled).toBe(false);
  const state_config = characterInputSchema.parse({ name: 'Old', state_config: { mode: 'declarative' } }).state_config;
  expect(repos.characters.update(character.id, { state_config })?.state_config).toEqual(state_config);
});

test('v6 upgrades a v5 conversation with single-chat and opt-in voice defaults', () => {
  const character = repos.characters.insert(characterInputSchema.parse({ name: 'Legacy' }));
  const chat = repos.chats.insert(chatInputSchema.parse({ title: 'Old chat', character_id: character.id }));
  const message = repos.chats.addMessage(chat.id, 'assistant', 'Before v6');
  db.exec(`
    DROP TABLE chat_participants;
    DROP TABLE tts_providers;
    ALTER TABLE characters DROP COLUMN voice_config_json;
    ALTER TABLE chats DROP COLUMN chat_mode;
    ALTER TABLE chats DROP COLUMN group_config_json;
    ALTER TABLE messages DROP COLUMN speaker_character_id;
    DELETE FROM schema_migrations WHERE version = 6;
  `);
  migrate(db);
  migrate(db);
  expect(repos.chats.listActivePath(chat.id)).toEqual([message]);
  expect(message.speaker_character_id).toBeNull();
  expect(repos.chats.get(chat.id)).toMatchObject({ chat_mode: 'single', group_config: { activation_strategy: 'round_robin' } });
  expect(repos.characters.get(character.id)?.voice_config.tts_provider_id).toBeNull();
});

test('v7 upgrades a v6 conversation with reading mode and offline recall defaults', () => {
  const character = repos.characters.insert(characterInputSchema.parse({ name: 'Legacy' }));
  const chat = repos.chats.insert(chatInputSchema.parse({ title: 'Old chat', character_id: character.id }));
  const message = repos.chats.addMessage(chat.id, 'assistant', 'Before v7');
  db.exec(`
    DROP TABLE memory_vault_fts;
    DROP TABLE memory_vault;
    DROP TABLE image_providers;
    DROP TABLE message_illustrations;
    ALTER TABLE chats DROP COLUMN vault_config_json;
    DELETE FROM schema_migrations WHERE version = 7;
  `);
  migrate(db);
  migrate(db);
  expect(repos.chats.listActivePath(chat.id)).toEqual([message]);
  expect(repos.chats.get(chat.id)).toMatchObject({
    vault_config: { enabled: true, inherit_character_vault: true }, visual_config: { vn_mode: false, ambience_path: null },
  });
  expect(one(db, "SELECT sql FROM sqlite_schema WHERE name = 'memory_vault_fts'")?.sql).toContain("tokenize='trigram'");
});

test('cloud bootstrap adopts v7-era data once and keeps credentials outside public users', async () => {
  const { initializeCloud } = await import('../core/cloud/accounts.js');
  seed(db);
  const persona = repos.personas.getDefault()!;
  const card = repos.characters.list()[0];
  const chat = repos.chats.insert(chatInputSchema.parse({ title: 'Earlier', character_id: card.id }));
  const store = initializeCloud(db, 'Owner', 'owner passphrase');
  const admin = store.authenticate('owner', 'owner passphrase')!;
  expect(admin).toMatchObject({ role: 'admin', username: 'owner' });
  expect(admin).not.toHaveProperty('password_hash');
  expect(repos.chats.get(chat.id)?.owner_user_id).toBe(admin.id);
  expect(repos.personas.get(persona.id)?.owner_user_id).toBe(admin.id);
  initializeCloud(db, 'other', 'second passphrase');
  expect(store.list()).toHaveLength(1);
});

test('v9 upgrades a v8 database and stores ordered creator snapshots with a cascading delete', () => {
  seed(db);
  const character = repos.characters.list()[0];
  db.exec('DROP TABLE ai_creator_turns; DROP TABLE ai_creator_sessions; ALTER TABLE lorebooks DROP COLUMN cover_path; ALTER TABLE lorebooks DROP COLUMN assets_json; ALTER TABLE lorebook_entries DROP COLUMN image_path; ALTER TABLE chats DROP COLUMN pacing_config_json; ALTER TABLE providers DROP COLUMN qwen_thinking_mode; ALTER TABLE providers DROP COLUMN qwen_thinking_transport');
  run(db, 'DELETE FROM schema_migrations WHERE version >= 9');
  migrate(db);
  migrate(db);
  expect(repos.characters.get(character.id)).toEqual(character);
  const session = repos.aiCreator.insert({
    owner_user_id: null, kind: 'lorebook', title: 'Planning', target_character_id: null, target_lorebook_id: null,
    language: 'en', with_lorebook: true, locked_fields: [], provider_id: null, model_override: null,
    current_draft: { entries: [] }, status: 'draft',
  });
  repos.aiCreator.append(session.id, { id: 'u', content: 'Ideas?' },
    { id: 'a', content: 'Try a forest.', draft_snapshot: { entries: [] }, changed_fields: [] }, { entries: [] });
  expect(repos.aiCreator.detail(session.id)?.turns.map(({ seq, role }) => [seq, role])).toEqual([[1, 'user'], [2, 'assistant']]);
  expect(repos.aiCreator.snapshot(session.id, 'a')).toEqual({ entries: [] });
  repos.aiCreator.remove(session.id);
  expect(one(db, 'SELECT * FROM ai_creator_turns WHERE session_id = ?', session.id)).toBeUndefined();
});
