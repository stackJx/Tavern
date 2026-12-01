import { creatorDraftPatchSchema } from '@tavern/shared';
import type { CreatorDraftPatch } from '@tavern/shared';

const knownFields = new Set([
  'patch', 'lore_ops', 'op', 'entry', 'entries', 'id', 'name', 'description', 'personality',
  'scenario', 'first_mes', 'alternate_greetings', 'tags', 'system_prompt',
  'post_history_instructions', 'lore_entries', 'keys', 'content', 'position',
]);
type Issue = { path: (string | number)[]; code: string };
export type CreatorOutput = { patch?: CreatorDraftPatch; reason?: 'json' | 'schema'; issues?: Issue[] };
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Normalize only unambiguous, known output envelopes; never salvage partial JSON or partial patches. */
export function parseCreatorOutput(text: string): CreatorOutput {
  let json = text.trim();
  if (json.startsWith('<tavern_draft>') && json.endsWith('</tavern_draft>')) {
    json = json.slice('<tavern_draft>'.length, -'</tavern_draft>'.length).trim();
  }
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\s*```$/i.exec(json);
  if (fence) json = fence[1].trim();
  let input: unknown;
  try { input = JSON.parse(json); }
  catch { return { reason: 'json' }; }
  if (record(input)) {
    const root = { ...input };
    const patch = record(root.patch) ? { ...root.patch } : undefined;
    const aliases: { owner: Record<string, unknown>; key: string }[] = [];
    if (patch && Object.hasOwn(patch, 'lore_entries')) aliases.push({ owner: patch, key: 'lore_entries' });
    for (const key of ['lore_entries', 'entries']) {
      if (Object.hasOwn(root, key)) aliases.push({ owner: root, key });
    }
    if (aliases.length) {
      if (aliases.length !== 1 || Object.hasOwn(root, 'lore_ops') || !Array.isArray(aliases[0].owner[aliases[0].key])) {
        return { reason: 'schema', issues: [{ path: ['lore_ops'], code: 'ambiguous_lore_envelope' }] };
      }
      const { owner, key } = aliases[0];
      root.lore_ops = [{ op: 'replace_all', entries: owner[key] }];
      delete owner[key];
    }
    if (patch) root.patch = patch;
    input = root;
  }
  const parsed = creatorDraftPatchSchema.safeParse(input);
  if (parsed.success) return { patch: parsed.data };
  // Never log raw model output, unknown property names, Zod messages, or rejected values.
  return {
    reason: 'schema', issues: parsed.error.issues.slice(0, 12).map(({ path, code }) => ({
      path: path.map((part) => typeof part === 'number' ? part : knownFields.has(String(part)) ? String(part) : '[field]'), code,
    })),
  };
}
