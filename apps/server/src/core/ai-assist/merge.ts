import { isDeepStrictEqual } from 'node:util';
import { nanoid } from 'nanoid';
import { creatorLockableFieldSchema } from '@tavern/shared';
import type {
  CreatorDraft, CreatorDraftPatch, CreatorLockableField, CreatorLoreEntry, CreatorLoreOp,
} from '@tavern/shared';

function applyLoreOps(current: CreatorLoreEntry[], ops: CreatorLoreOp[], limit: number) {
  let entries = [...current];
  for (const operation of ops) {
    switch (operation.op) {
      case 'add':
        if (entries.length < limit) entries.push({ ...operation.entry, id: nanoid(), selected: true });
        break;
      case 'update':
        entries = entries.map((entry) => entry.id === operation.id ? { ...entry, ...operation.entry } : entry);
        break;
      case 'remove':
        entries = entries.filter(({ id }) => id !== operation.id);
        break;
      case 'replace_all': {
        const used = new Set<string>();
        entries = operation.entries.map((entry) => {
          const previous = entries.find((old) => !used.has(old.id)
            && isDeepStrictEqual(entry, { name: old.name, keys: old.keys, content: old.content, position: old.position }));
          if (previous) { used.add(previous.id); return previous; }
          return { ...entry, id: nanoid(), selected: true };
        });
        break;
      }
    }
  }
  return entries;
}

export function mergeDraftPatch(current: CreatorDraft, change: CreatorDraftPatch, locks: CreatorLockableField[], withLorebook: boolean) {
  const changedFields: CreatorLockableField[] = [];
  const locked = new Set(locks);
  const ops = change.lore_ops ?? [];
  if ('entries' in current) {
    const entries = locked.has('lore_entries') ? current.entries : applyLoreOps(current.entries, ops, 24);
    if (!isDeepStrictEqual(entries, current.entries)) changedFields.push('lore_entries');
    return { draft: { entries }, changedFields };
  }
  const patch = change.patch ?? {};
  const draft = { ...current };
  for (const key of creatorLockableFieldSchema.options) {
    if (locked.has(key)) continue;
    if (key === 'lore_entries') {
      if (withLorebook) draft.lore_entries = applyLoreOps(current.lore_entries, ops, 16);
    } else {
      const value = patch[key];
      if (value !== undefined) Object.assign(draft, { [key]: value });
    }
    if (!isDeepStrictEqual(current[key], draft[key])) changedFields.push(key);
  }
  return { draft, changedFields };
}
