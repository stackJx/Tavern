import { lorebookInputSchema, loreEntryInputSchema } from '@tavern/shared';
import type { LorebookWithEntries, LoreEntry, SelectiveLogic } from '@tavern/shared';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { matchLorebooks, normalizeLorebook } from '../core/lorebook/index.js';
import { openDatabase } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate } from '../db/migrations.js';

const date = '2026-11-30';
type EntryFields = Partial<Parameters<typeof loreEntryInputSchema.parse>[0]> & Partial<Omit<LoreEntry, 'id' | 'lorebook_id' | 'created_at' | 'updated_at'>>;
function world(entries: Record<string, EntryFields>, options = {}, id = 'world'): LorebookWithEntries {
  return {
    ...lorebookInputSchema.parse({ name: id, ...options }),
    id, created_at: date, updated_at: date, cover_path: null, assets: [],
    entries: Object.entries(entries).map(([name, fields]) => ({
      ...loreEntryInputSchema.parse({ name, ...fields }),
      id: id + '/' + name, lorebook_id: id, image_path: null, created_at: date, updated_at: date,
    })),
  };
}

test('normalizes SillyTavern object and CC array fields and extension positions', () => {
  const { entries } = normalizeLorebook({
    entries: {
      20: { key: ['Cat'], keysecondary: ['Moon'], disable: true, position: 0, role: 2, selectiveLogic: 3 },
      21: { position: 2, extensions: { position: 'at_depth', depth: 6 } },
      22: { position: 99, disable: false, enabled: false },
    },
  });
  expect(entries).toMatchObject([
    { uid: 20, keys: ['Cat'], secondary_keys: ['Moon'], enabled: false, position: 'before_char', role: 'assistant', selective_logic: 'and_all' },
    { position: 'at_depth', depth: 6 },
    { position: 'after_char', enabled: true },
  ]);
  expect(normalizeLorebook({ entries: [{ id: 3, enabled: false, position: 'after_an' }] }).entries[0])
    .toMatchObject({ uid: 3, enabled: false, position: 'bottom' });
});

const cases: [SelectiveLogic, boolean, boolean, boolean][] = [
  ['and_any', false, true, true], ['and_all', false, false, true],
  ['not_any', true, false, false], ['not_all', true, true, false],
];
test.each(cases)('evaluates %s with zero, one and all secondary keys', (selective_logic, zero, one, both) => {
  const book = world({ entry: { keys: ['gate'], secondary_keys: ['sun', 'moon'], selective_logic } });
  for (const [text, expected] of [['gate', zero], ['gate sun', one], ['gate sun moon', both]] as const) {
    expect(matchLorebooks([book], [text]).triggeredEntries.length > 0).toBe(expected);
  }
});

test('handles regex literals, invalid patterns, case sensitivity, scan depth and disabled entries', () => {
  const book = world({
    regex: { keys: ['/f[o]+g/i'] },
    invalid: { keys: ['/(/i'], use_regex: true },
    case: { keys: ['Moon'], case_sensitive: true },
    old: { keys: ['old'] },
    disabled: { constant: true, enabled: false },
    constant: { constant: true },
  }, { scan_depth: 1 });
  const trace = matchLorebooks([book], ['old Moon', 'FOOG moon']);
  expect(trace.triggeredEntries.map((hit) => hit.entry.name)).toEqual(['regex', 'constant']);
  expect(trace.warnings).toMatchObject([{ key: '/(/i', message: expect.any(String) }]);
});

test('scans recursively across active books, applies flags, and respects maximum rounds', () => {
  const first = world({
    start: { keys: ['gate'], content: 'river' },
    stop: { constant: true, content: 'locked', prevent_recursion: true },
  }, { recursive_scanning: true, max_recursion_steps: 2 });
  const second = world({
    one: { keys: ['river'], content: 'sea' },
    two: { keys: ['sea'], content: 'sky' },
    three: { keys: ['sky'] },
    excluded: { keys: ['river'], exclude_recursion: true },
    prevented: { keys: ['locked'] },
  }, { recursive_scanning: true, max_recursion_steps: 2 }, 'another');
  const disabled = world({
    initial: { keys: ['gate'] }, nested: { keys: ['river'] },
  }, {}, 'disabled');
  const limited = world({
    early: { keys: ['river'] }, late: { keys: ['sea'] },
  }, { recursive_scanning: true, max_recursion_steps: 1 }, 'limited');
  expect(matchLorebooks([first, second, disabled, limited], ['gate']).triggeredEntries.map(({ entry, recursionStep }) => [entry.name, recursionStep]))
    .toEqual([['start', 0], ['stop', 0], ['initial', 0], ['one', 1], ['early', 1], ['two', 2]]);
});

test('budgets per book by priority, then sorts injection buckets by insertion order', () => {
  const book = world({
    low: { constant: true, content: 'abcd', priority: 10, insertion_order: 0 },
    over: { constant: true, content: 'x'.repeat(17), priority: 100, insertion_order: 4 },
    highLate: { constant: true, content: 'abcd', priority: 90, insertion_order: 100 },
    highEarly: { constant: true, content: 'abcd', priority: 60, insertion_order: 40 },
  }, { token_budget: 2 });
  const second = world({ other: { constant: true, content: 'abcd', position: 'top' } }, { token_budget: 1 }, 'second');
  const trace = matchLorebooks([book, second], []);
  expect(trace.buckets.after_char.map(({ name }) => name)).toEqual(['highEarly', 'highLate']);
  expect(trace.buckets.top.map(({ name }) => name)).toEqual(['other']);
  expect(trace.droppedEntries.map(({ entry }) => entry.name)).toEqual(['over', 'low']);
  expect(trace.totalTokens).toBe(3);
});

describe('Lorebook REST API', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    db = openDatabase();
    migrate(db);
    app = createApp(db);
  });
  afterEach(() => db.close());

  const request = (path: string, method: string, input?: unknown) =>
    app.request('/api/lorebooks' + path, { method, body: input === undefined ? undefined : JSON.stringify(input) });

  test('imports JSON, edits, tests, round-trips export, and deletes scoped entries', async () => {
    const response = await request('/import', 'POST', { name: 'Town', entries: { 0: { key: ['shop'], content: 'A sign', position: 0 } } });
    expect(response.status).toBe(201);
    const book = await response.json();
    const path = '/' + book.id;
    expect(await (await request('', 'GET')).json()).toMatchObject([{ entry_count: 1 }]);
    expect(await (await request(path, 'PATCH', { is_global: true, token_budget: 10 })).json()).toMatchObject({ is_global: true });
    const entryResponse = await request(path + '/entries', 'POST', { constant: true, content: 'Square' });
    expect(entryResponse.status).toBe(201);
    const entry = await entryResponse.json();
    const entryPath = path + '/entries/' + entry.id;
    expect(await (await request(entryPath, 'PATCH', { position: 'bottom' })).json()).toMatchObject({ constant: true, position: 'bottom' });
    expect(await (await request(path + '/test', 'POST', { messages: ['shop'] })).json()).toMatchObject({
      totalTokens: 4, triggeredEntries: [{ recursionStep: 0 }, { recursionStep: 0 }],
      buckets: { before_char: [{ keys: ['shop'] }], bottom: [{ content: 'Square' }] },
    });
    const exported = await (await request(path + '/export', 'GET')).json();
    expect(normalizeLorebook(exported).entries).toMatchObject([{ position: 'before_char' }, { position: 'bottom' }]);
    const other = await (await request('', 'POST', { name: 'Other' })).json();
    expect((await request('/' + other.id + '/entries/' + entry.id, 'DELETE')).status).toBe(404);
    expect((await request(entryPath, 'DELETE')).status).toBe(200);
    expect((await request(path, 'DELETE')).status).toBe(200);
    expect((await request(path, 'GET')).status).toBe(404);
  });
});
