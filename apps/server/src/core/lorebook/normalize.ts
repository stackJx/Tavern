import { lorebookInputSchema, loreEntryInputSchema } from '@tavern/shared';
import type { LorebookWithEntries, LoreEntry, LorePosition, Role, SelectiveLogic } from '@tavern/shared';

const positionMap: Record<string, LorePosition> = {
  '0': 'before_char', '1': 'after_char', '2': 'top', '3': 'bottom', '4': 'at_depth',
  before_char: 'before_char', after_char: 'after_char', top: 'top', bottom: 'bottom',
  at_depth: 'at_depth', before_an: 'top', after_an: 'bottom',
};
const roleMap: Record<string, Role> = { '0': 'system', '1': 'user', '2': 'assistant', system: 'system', user: 'user', assistant: 'assistant' };
const logicMap: Record<string, SelectiveLogic> = {
  '0': 'and_any', '1': 'not_all', '2': 'not_any', '3': 'and_all',
  and_any: 'and_any', not_all: 'not_all', not_any: 'not_any', and_all: 'and_all',
};

function lookup<T>(map: Record<string, T>, raw: unknown): T | undefined {
  return (typeof raw === 'string' || typeof raw === 'number') && Object.hasOwn(map, raw) ? map[raw] : undefined;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown) { return typeof value === 'string' ? value : undefined; }
function boolean(value: unknown) { return typeof value === 'boolean' ? value : undefined; }
function integer(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}
function nonnegative(value: unknown) {
  const number = integer(value);
  return number !== undefined && number >= 0 ? number : undefined;
}
function keys(value: unknown) {
  return Array.isArray(value) ? value.filter((key) => typeof key === 'string') : undefined;
}

export function normalizeLorebook(raw: unknown, fallbackName = 'Imported lorebook') {
  const source = object(raw);
  if (!source) throw new Error('A lorebook must be a JSON object');
  const extension = object(source.extensions);
  const input = source.entries;
  if (input !== undefined && !Array.isArray(input) && !object(input)) throw new Error('Invalid lorebook entries');
  const asList = Array.isArray(input) ? input.map((entry, index) => [String(index), entry] as const)
    : Object.entries(object(input) ?? {});
  const book = lorebookInputSchema.parse({
    name: text(source.name)?.trim() || fallbackName,
    description: text(source.description),
    scan_depth: nonnegative(source.scan_depth ?? source.scanDepth),
    token_budget: nonnegative(source.token_budget ?? source.tokenBudget),
    recursive_scanning: boolean(source.recursive_scanning ?? source.recursiveScanning),
    max_recursion_steps: nonnegative(source.max_recursion_steps ?? source.maxRecursionSteps),
    is_global: boolean(source.is_global ?? source.isGlobal),
    extensions: extension,
  });
  const entries = asList.map(([key, rawEntry], index) => {
    const entry = object(rawEntry);
    if (!entry) throw new Error('Invalid lorebook entry');
    const ext = object(entry.extensions);
    const enabled = boolean(entry.disable);
    return loreEntryInputSchema.parse({
      uid: nonnegative(entry.uid ?? entry.id) ?? nonnegative(Number(key)) ?? index,
      name: text(entry.name) ?? text(entry.comment),
      comment: text(entry.comment),
      keys: keys(entry.keys ?? entry.key),
      secondary_keys: keys(entry.secondary_keys ?? entry.keysecondary),
      content: text(entry.content),
      enabled: enabled === undefined ? boolean(entry.enabled) : !enabled,
      constant: boolean(entry.constant),
      selective: boolean(entry.selective),
      selective_logic: lookup(logicMap, entry.selective_logic ?? entry.selectiveLogic ?? ext?.selective_logic ?? ext?.selectiveLogic),
      use_regex: boolean(entry.use_regex ?? entry.useRegex ?? ext?.use_regex),
      case_sensitive: boolean(entry.case_sensitive ?? entry.caseSensitive ?? ext?.case_sensitive ?? ext?.caseSensitive),
      insertion_order: integer(entry.insertion_order ?? entry.order),
      priority: integer(entry.priority ?? ext?.priority),
      position: (typeof ext?.position === 'string' ? lookup(positionMap, ext.position) : undefined)
        ?? lookup(positionMap, entry.position) ?? lookup(positionMap, ext?.position),
      depth: nonnegative(entry.depth ?? ext?.depth),
      role: lookup(roleMap, entry.role ?? ext?.role),
      exclude_recursion: boolean(entry.exclude_recursion ?? entry.excludeRecursion ?? ext?.exclude_recursion ?? ext?.excludeRecursion),
      prevent_recursion: boolean(entry.prevent_recursion ?? entry.preventRecursion ?? ext?.prevent_recursion ?? ext?.preventRecursion),
      extensions: ext,
    });
  });
  return { book, entries };
}

function cardEntry(entry: LoreEntry) {
  return {
    id: entry.uid, name: entry.name, comment: entry.comment, keys: entry.keys,
    secondary_keys: entry.secondary_keys, content: entry.content, enabled: entry.enabled,
    constant: entry.constant, selective: entry.selective, insertion_order: entry.insertion_order,
    priority: entry.priority, use_regex: entry.use_regex, case_sensitive: entry.case_sensitive,
    position: entry.position === 'before_char' ? 'before_char' : 'after_char',
    extensions: {
      ...entry.extensions, position: entry.position, depth: entry.depth, role: entry.role,
      selective_logic: entry.selective_logic, exclude_recursion: entry.exclude_recursion,
      prevent_recursion: entry.prevent_recursion,
    },
  };
}

export function exportEmbeddedLorebook(book: LorebookWithEntries) {
  const { id: _id, created_at: _created, updated_at: _updated, entries, ...config } = book;
  return { ...config, entries: entries.map(cardEntry) };
}

const stPositions = ['before_char', 'after_char', 'top', 'bottom', 'at_depth'];
const stRoles = ['system', 'user', 'assistant'];
const stLogics = ['and_any', 'not_all', 'not_any', 'and_all'];

export function exportSillyTavernLorebook(book: LorebookWithEntries) {
  const { entries, ...config } = exportEmbeddedLorebook(book);
  const used = new Set<number>();
  let next = 0;
  const records = book.entries.map((entry) => {
    let uid = entry.uid;
    if (used.has(uid)) {
      while (used.has(next)) next++;
      uid = next;
    }
    used.add(uid);
    return [String(uid), {
      uid,
      name: entry.name,
      comment: entry.comment,
      key: entry.keys,
      keysecondary: entry.secondary_keys,
      content: entry.content,
      disable: !entry.enabled,
      constant: entry.constant,
      selective: entry.selective,
      selectiveLogic: stLogics.indexOf(entry.selective_logic),
      useRegex: entry.use_regex,
      caseSensitive: entry.case_sensitive,
      order: entry.insertion_order,
      priority: entry.priority,
      position: stPositions.indexOf(entry.position),
      depth: entry.depth,
      role: stRoles.indexOf(entry.role),
      excludeRecursion: entry.exclude_recursion,
      preventRecursion: entry.prevent_recursion,
      extensions: entry.extensions,
    }];
  });
  return { ...config, entries: Object.fromEntries(records) };
}
