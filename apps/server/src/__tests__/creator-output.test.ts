import { describe, expect, test, vi } from 'vitest';
import { aiCreatorSessionSchema, providerSchema } from '@tavern/shared';
import { parseCreatorOutput } from '../core/ai-assist/creator-output.js';
import { coCreate } from '../core/ai-assist/co-creator.js';
import type { LLMProviderAdapter, StreamChatParams, UnifiedStreamEvent } from '../core/providers/adapter.js';

const entry = { name: 'Glass Bridge', keys: ['bridge'], content: 'A footbridge over a quiet canal.', position: 'top' };
const characterPatch = {
  name: 'Mira', description: 'A fictional map keeper.', personality: 'Patient',
  scenario: 'A floating library.', first_mes: 'Which map shall we unfold?',
  alternate_greetings: ['Welcome to the library.'], tags: ['exploration'],
  system_prompt: 'Keep the setting fictional.', post_history_instructions: 'Maintain continuity.',
};
const wrap = (body: unknown) => `<tavern_draft>${JSON.stringify(body)}</tavern_draft>`;
const fixtureCredential = 'fixture-provider-credential-not-for-logs';

function expectSchemaFailure(body: unknown) {
  const result = parseCreatorOutput(JSON.stringify(body));
  expect(result.patch).toBeUndefined();
  expect(result.reason).toBe('schema');
  expect(result.issues?.length).toBeGreaterThan(0);
  for (const issue of result.issues ?? []) {
    expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
    expect(typeof issue.code).toBe('string');
    expect(issue.code.length).toBeGreaterThan(0);
    expect(Array.isArray(issue.path)).toBe(true);
  }
  return result;
}

describe('parseCreatorOutput', () => {
  test.each([
    ['plain JSON', (text: string) => ` \n${text}\n `],
    ['markdown JSON fence', (text: string) => `\n\`\`\`json\n${text}\n\`\`\`\n`],
    ['draft tag', (text: string) => `<tavern_draft>${text}</tavern_draft>`],
  ])('accepts %s without changing a normal character patch', (_name, render) => {
    const expected = { patch: characterPatch };
    expect(parseCreatorOutput(render(JSON.stringify(expected)))).toEqual({ patch: expected });
  });

  test('preserves every supported lore operation and its order', () => {
    const expected = {
      patch: { scenario: 'The library has moved upstream.' },
      lore_ops: [
        { op: 'add', entry },
        { op: 'update', id: 'bridge-entry', entry: { content: 'A newly repaired bridge.' } },
        { op: 'remove', id: 'old-entry' },
        { op: 'replace_all', entries: [entry] },
      ],
    };
    expect(parseCreatorOutput(JSON.stringify(expected))).toEqual({ patch: expected });
  });

  test('normalizes patch.lore_entries while retaining all regular patch fields', () => {
    expect(parseCreatorOutput(JSON.stringify({ patch: { ...characterPatch, lore_entries: [entry] } }))).toEqual({
      patch: { patch: characterPatch, lore_ops: [{ op: 'replace_all', entries: [entry] }] },
    });
  });

  test.each(['lore_entries', 'entries'])('normalizes the top-level %s alias', (alias) => {
    const result = parseCreatorOutput(JSON.stringify({ [alias]: [entry] }));
    expect(result.reason).toBeUndefined();
    expect(result.patch?.lore_ops).toEqual([{ op: 'replace_all', entries: [entry] }]);
    expect(result.patch).not.toHaveProperty(alias);
  });

  test('retains character fields beside a top-level lore_entries alias', () => {
    expect(parseCreatorOutput(JSON.stringify({ patch: { name: 'Mira' }, lore_entries: [entry] }))).toEqual({
      patch: { patch: { name: 'Mira' }, lore_ops: [{ op: 'replace_all', entries: [entry] }] },
    });
  });

  test('accepts legacy entries carrying existing draft id and selected metadata', () => {
    const result = parseCreatorOutput(JSON.stringify({ patch: { lore_entries: [{ ...entry, id: 'bridge-entry', selected: false }] } }));
    expect(result.reason).toBeUndefined();
    expect(result.patch?.lore_ops).toEqual([{ op: 'replace_all', entries: [entry] }]);
  });

  test('treats an empty legacy array as an explicit replace_all, not as an absent edit', () => {
    const result = parseCreatorOutput(JSON.stringify({ patch: { lore_entries: [] } }));
    expect(result.patch?.lore_ops).toEqual([{ op: 'replace_all', entries: [] }]);
    expect(result.reason).toBeUndefined();
  });

  test.each([
    { patch: { lore_entries: [entry] }, lore_ops: [] },
    { lore_entries: [entry], lore_ops: [] },
    { entries: [entry], lore_ops: [{ op: 'add', entry }] },
    { patch: { lore_entries: [] }, lore_ops: [{ op: 'remove', id: 'old-entry' }] },
    { patch: { lore_entries: [entry] }, lore_entries: [entry] },
    { patch: { lore_entries: [entry] }, entries: [entry] },
    { lore_entries: [entry], entries: [entry] },
  ])('rejects competing lore envelopes instead of choosing one: %j', (body) => {
    expectSchemaFailure(body);
  });

  test.each([
    { patch: { name: 'Mira' }, unrecognized_root: 'hidden-root-value' },
    { patch: { name: 'Mira', unrecognized_patch: 'hidden-patch-value' } },
  ])('rejects unknown root and patch fields atomically: %j', (body) => {
    expectSchemaFailure(body);
  });

  test.each([
    { patch: { name: 'Mira', scenario: 23 } },
    { patch: { name: 'Mira', alternate_greetings: 'Welcome' } },
    { patch: { name: 'Mira', tags: [23] } },
    { patch: { name: 'Mira', lore_entries: 'not-an-array' } },
    { patch: { name: 'Mira' }, lore_entries: [{ ...entry, position: 'somewhere_else' }] },
    { patch: { name: 'Mira' }, entries: [{ ...entry, keys: [] }] },
    { patch: { name: 'Mira' }, lore_ops: [{ op: 'update', id: 'bridge-entry', entry: { content: 23 } }] },
    { patch: { name: 'Mira' }, lore_ops: [{ op: 'invent_operation', entry }] },
  ])('never returns the valid subset of a patch with an invalid field: %j', (body) => {
    expectSchemaFailure(body);
  });

  test.each(['[]', 'null', '"a fictional note"', '23'])('classifies valid JSON with the wrong root as schema failure: %s', (text) => {
    const result = parseCreatorOutput(text);
    expect(result.patch).toBeUndefined();
    expect(result.reason).toBe('schema');
  });

  test.each([
    '', '{bad', '{"patch":{"name":"Mira"}', '{"patch":{"name":"Mira',
    '```json\n{"patch":{"name":"Mira"}\n```',
    '<tavern_draft>{"patch":{"name":"Mira"}</tavern_draft>',
  ])('does not invent missing JSON when input is truncated or malformed: %j', (text) => {
    const result = parseCreatorOutput(text);
    expect(result.patch).toBeUndefined();
    expect(result.reason).toBe('json');
  });

  test('does not expose unknown field names or values in diagnostics', () => {
    const unknown = 'fixture_private_field_name';
    const value = 'fixture_private_field_value';
    const result = expectSchemaFailure({ patch: { name: 'Mira', [unknown]: { nested_private_name: value } } });
    const diagnostics = JSON.stringify(result);
    expect(diagnostics).not.toContain(unknown);
    expect(diagnostics).not.toContain('nested_private_name');
    expect(diagnostics).not.toContain(value);
    expect(diagnostics).not.toContain('Mira');
    expect(result.issues?.some(({ path }) => path.includes('patch'))).toBe(true);
    // Unknown path segments, when reported, use this placeholder rather than raw keys.
    for (const issue of result.issues ?? []) {
      expect(issue.path.every((segment) => typeof segment === 'number' || ['patch', '[field]'].includes(segment))).toBe(true);
    }
  });

  test('keeps known diagnostic path segments and array indices but not invalid values', () => {
    const value = 'fixture_private_position_value';
    const result = expectSchemaFailure({ lore_ops: [{ op: 'add', entry }, { op: 'add', entry: { ...entry, position: value } }] });
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['lore_ops', 1, 'entry', 'position'], code: expect.any(String) }),
    ]));
    expect(JSON.stringify(result.issues)).not.toContain(value);
  });

  test('does not include a rejected unknown operation value in diagnostics', () => {
    const operation = 'fixture_private_operation_value';
    const result = expectSchemaFailure({ lore_ops: [{ op: operation, entry }] });
    expect(JSON.stringify(result.issues)).not.toContain(operation);
  });
});

// The adapter is an in-memory scripted stream: these tests never call a provider,
// fetch, a database, or the filesystem.
async function runCreator(responses: { text: string; finishReason?: string }[]) {
  const calls: StreamChatParams[] = [];
  const adapter: LLMProviderAdapter = {
    async *streamChat(params) {
      const response = responses[calls.length];
      calls.push(params);
      if (!response) throw new Error('Unexpected additional repair request');
      yield { type: 'delta', text: response.text } satisfies UnifiedStreamEvent;
      yield { type: 'done', finishReason: response.finishReason ?? 'stop' } satisfies UnifiedStreamEvent;
    },
    async testConnection() { throw new Error('No external connection is allowed'); },
    async discoverModels() { throw new Error('No external connection is allowed'); },
  };
  const controller = new AbortController();
  const session = aiCreatorSessionSchema.parse({
    id: 'fixture-session', kind: 'character', title: 'Fictional library', language: 'en',
    owner_user_id: null, provider_id: null, model_override: null, with_lorebook: true,
    target_character_id: null, target_lorebook_id: null, locked_fields: [], status: 'draft',
    current_draft: { name: 'Original Keeper' }, created_at: '', updated_at: '',
  });
  const provider = providerSchema.parse({
    id: 'fixture-provider', name: 'Local fixture', type: 'openai_compatible',
    base_url: 'https://fixture.invalid', api_key: fixtureCredential, models_cache: [],
    models_meta: [{ id: 'fixture-model', source: 'api', max_output_tokens: 32768 }],
    created_at: '', updated_at: '',
  });
  const result = await coCreate({
    adapter, provider, model: 'fixture-model', session, history: [], input: 'Update the fictional library.',
    signal: controller.signal, controller, emit: async () => {},
  });
  return { result, calls, session };
}

describe('coCreate repair and truncation', () => {
  test('returns ordinary discussion without a patch, warning, or repair request', async () => {
    const { result, calls } = await runCreator([{ text: 'Which fictional library would you like to explore?' }]);
    expect(calls).toHaveLength(1);
    expect(result).toEqual({ content: 'Which fictional library would you like to explore?' });
  });

  test('warns about truncation without attempting to repair when no draft tag was started', async () => {
    const { result, calls } = await runCreator([{ text: 'A discussion cut short.', finishReason: 'length' }]);
    expect(calls).toHaveLength(1);
    expect(result.content).toBe('A discussion cut short.');
    expect(result.patch).toBeUndefined();
    expect(result.warning).toMatch(/截断|truncat/i);
  });

  test('diagnostic logs omit credentials, rejected values, unknown fields, and raw finish reasons', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const privateField = 'fixture_unrecognized_private_field';
    const privateValue = 'fixture_private_draft_prose';
    const privateFinish = 'fixture_private_finish_reason';
    try {
      const malformed = { patch: { name: privateValue, [privateField]: fixtureCredential } };
      const { result, calls } = await runCreator([
        { text: wrap(malformed), finishReason: privateFinish },
        { text: JSON.stringify(malformed), finishReason: privateFinish },
      ]);
      expect(calls).toHaveLength(2);
      expect(result.patch).toBeUndefined();
      expect(warning).toHaveBeenCalled();
      const logs = JSON.stringify(warning.mock.calls);
      for (const excluded of [fixtureCredential, privateField, privateValue, privateFinish, 'https://fixture.invalid']) {
        expect(logs).not.toContain(excluded);
      }
      expect(logs).toContain('schema');
    } finally {
      warning.mockRestore();
    }
  });

  test('requests the current model maximum of 32768 generation tokens and leaves a valid normal response unchanged', async () => {
    const expected = { patch: { name: 'Mira' }, lore_ops: [{ op: 'add', entry }] };
    const { result, calls } = await runCreator([{ text: 'A new draft. ' + wrap(expected) }]);
    expect(calls).toHaveLength(1);
    expect(calls[0].sampler.max_tokens).toBe(32768);
    expect(result).toMatchObject({ content: 'A new draft. ', patch: expected });
    expect(result.warning).toBeUndefined();
  });

  test.each([
    ['JSON syntax', '{"patch":{"name":"Mira"}', /reason[^\n]*json/i],
    ['schema validation', JSON.stringify({ patch: { name: 23 } }), /invalid_type/],
  ])('repairs %s once with the same current model maximum of 32768 tokens, schema protocol, and relevant feedback', async (_kind, malformed, feedback) => {
    const expected = { patch: { name: 'Repaired Keeper' } };
    const { result, calls } = await runCreator([
      { text: `A considered suggestion. <tavern_draft>${malformed}</tavern_draft>` },
      { text: '```json\n' + JSON.stringify(expected) + '\n```' },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls.map(({ sampler }) => sampler.max_tokens)).toEqual([32768, 32768]);
    expect(calls[1].sampler.temperature).toBe(0.15);
    const repairMessages = calls[1].messages.map(({ content }) => content).join('\n');
    expect(repairMessages).toContain('patch');
    expect(repairMessages).toContain('lore_ops');
    expect(repairMessages).toContain('replace_all');
    expect(repairMessages).toContain('first_mes');
    expect(repairMessages).toContain('position');
    expect(repairMessages).toMatch(feedback);
    expect(calls[1].messages.at(-1)).toMatchObject({ role: 'user', content: malformed });
    expect(result).toMatchObject({ content: 'A considered suggestion. ', patch: expected });
  });

  test('does not apply complete JSON from a length-finished generation without a successful repair', async () => {
    const expected = { patch: { name: 'Repaired Keeper' } };
    const { result, calls } = await runCreator([
      { text: 'A suggestion. ' + wrap({ patch: { name: 'Truncated Keeper' } }), finishReason: 'length' },
      { text: JSON.stringify(expected) },
    ]);
    expect(calls).toHaveLength(2);
    expect(result.patch).toEqual(expected);
    expect(result.content).toBe('A suggestion. ');
  });

  test('rejects a length-finished repair even if its JSON is complete, warns of truncation, and never retries it', async () => {
    const { result, calls, session } = await runCreator([
      { text: 'A suggestion. ' + wrap({ patch: { name: 'First Cut' } }), finishReason: 'length' },
      { text: JSON.stringify({ patch: { name: 'Second Cut' } }), finishReason: 'length' },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls.map(({ sampler }) => sampler.max_tokens)).toEqual([32768, 32768]);
    expect(result.patch).toBeUndefined();
    expect(result.warning).toMatch(/截断|truncat/i);
    expect(session.current_draft).toMatchObject({ name: 'Original Keeper' });
  });

  test('does not apply a length-finished repair of a syntax failure and performs only one repair', async () => {
    const { result, calls } = await runCreator([
      { text: 'A suggestion. <tavern_draft>{bad</tavern_draft>' },
      { text: JSON.stringify({ patch: { name: 'Second Cut' } }), finishReason: 'length' },
    ]);
    expect(calls).toHaveLength(2);
    expect(result.patch).toBeUndefined();
    expect(result.warning).toMatch(/截断|truncat/i);
  });
});
