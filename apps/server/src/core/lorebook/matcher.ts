import { tokenCounter } from '@tavern/shared';
import type { LorebookWithEntries, LoreEntry, LoreHit, LoreTrace, TokenCounter } from '@tavern/shared';

interface KeyOptions {
  useRegex: boolean;
  caseSensitive: boolean;
  warn?: (message: string) => void;
}

export function matchKey(text: string, rawKey: string, { useRegex, caseSensitive, warn }: KeyOptions): boolean {
  if (!rawKey) return false;
  const explicit = /^\/([\s\S]*)\/([A-Za-z]*)$/.exec(rawKey);
  if (useRegex || explicit) {
    try {
      const pattern = explicit ? explicit[1] : rawKey;
      const flags = explicit ? explicit[2] : caseSensitive ? '' : 'i';
      return new RegExp(pattern, flags).test(text);
    } catch {
      warn?.('Invalid regular expression');
      return false;
    }
  }
  return caseSensitive ? text.includes(rawKey) : text.toLowerCase().includes(rawKey.toLowerCase());
}

function matches(entry: LoreEntry, text: string, step: number, counter: TokenCounter, trace: LoreTrace): LoreHit | undefined {
  const { use_regex: useRegex, case_sensitive: caseSensitive } = entry;
  const matchesKey = (key: string) => matchKey(text, key, {
    useRegex,
    caseSensitive,
    warn(message) {
      if (!trace.warnings.some((warning) => warning.entryId === entry.id && warning.key === key)) {
        trace.warnings.push({ lorebookId: entry.lorebook_id, entryId: entry.id, key, message });
      }
    },
  });
  const createHit = (matchedKeys: string[], matchedSecondaryKeys: string[]) => ({
    entry, matchedKeys, matchedSecondaryKeys, recursionStep: step, tokens: counter.countText(entry.content),
  });
  if (entry.constant) return createHit([], []);

  const matchedKeys = entry.keys.filter(matchesKey);
  if (!matchedKeys.length) return;
  if (!entry.selective || !entry.secondary_keys.length) return createHit(matchedKeys, []);
  const matchedSecondaryKeys = entry.secondary_keys.filter(matchesKey);
  const count = matchedSecondaryKeys.length;
  const all = count === entry.secondary_keys.length;
  const accepted = {
    and_any: count > 0,
    and_all: all,
    not_any: count === 0,
    not_all: !all,
  }[entry.selective_logic];
  if (accepted) return createHit(matchedKeys, matchedSecondaryKeys);
}

export function matchLorebooks(
  books: readonly LorebookWithEntries[], messages: readonly (string | { content: string })[], counter = tokenCounter,
): LoreTrace {
  const trace: LoreTrace = {
    buckets: { top: [], before_char: [], after_char: [], bottom: [], at_depth: [] },
    triggeredEntries: [], droppedEntries: [], warnings: [], totalTokens: 0,
  };
  const distinct = [...new Map(books.map((book) => [book.id, book])).values()];
  const sources = distinct.map((book) => ({
    book,
    baseText: book.scan_depth === 0 ? '' : messages.slice(-book.scan_depth)
      .map((message) => typeof message === 'string' ? message : message.content).join('\n'),
  }));
  const maxSteps = distinct.reduce((max, book) => book.recursive_scanning ? Math.max(max, book.max_recursion_steps) : max, 0);
  const seen = new Set<string>();
  const recursionContent: string[] = [];
  for (let step = 0; step <= maxSteps; step++) {
    const newContent: string[] = [];
    const recursiveText = recursionContent.join('\n');
    for (const { book, baseText } of sources) {
      if (step > 0 && (!book.recursive_scanning || step > book.max_recursion_steps)) continue;
      const text = recursiveText ? `${baseText}\n${recursiveText}` : baseText;
      for (const entry of book.entries) {
        if (!entry.enabled || seen.has(entry.id) || (step > 0 && entry.exclude_recursion)) continue;
        const hit = matches(entry, text, step, counter, trace);
        if (!hit) continue;
        seen.add(entry.id);
        trace.triggeredEntries.push(hit);
        if (!entry.prevent_recursion && entry.content) newContent.push(entry.content);
      }
    }
    if (!newContent.length) break;
    recursionContent.push(...newContent);
  }

  const remaining = new Map(distinct.map((book) => [book.id, book.token_budget]));
  const byOrder = (a: LoreEntry, b: LoreEntry) => a.insertion_order - b.insertion_order;
  const prioritized = [...trace.triggeredEntries].sort(
    (a, b) => b.entry.priority - a.entry.priority || byOrder(a.entry, b.entry),
  );
  for (const hit of prioritized) {
    const budget = remaining.get(hit.entry.lorebook_id) ?? 0;
    if (hit.tokens > budget) {
      trace.droppedEntries.push(hit);
      continue;
    }
    remaining.set(hit.entry.lorebook_id, budget - hit.tokens);
    trace.totalTokens += hit.tokens;
    trace.buckets[hit.entry.position].push(hit.entry);
  }
  for (const bucket of Object.values(trace.buckets)) bucket.sort(byOrder);
  return trace;
}
