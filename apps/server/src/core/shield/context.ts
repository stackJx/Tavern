import type { Character, LorebookWithEntries, Preset, PromptPreview } from '@tavern/shared';
import { buildProtectionFingerprints, PromptLeakGuard } from './leak-guard.js';

export type ProtectedContext = { character: Character; preset?: Preset; lorebooks: LorebookWithEntries[] };

export function hasPrivatePrompt({ character, preset, lorebooks }: ProtectedContext) {
  return character.is_protected || Boolean(preset?.is_protected) || lorebooks.some(({ is_protected }) => is_protected);
}

export function guardFor({ character, preset, lorebooks }: ProtectedContext, preview: PromptPreview, otherCharacters: Character[]) {
  const { description, personality, scenario, system_prompt, post_history_instructions, mes_example } = character;
  const sensitive = [description, personality, scenario, system_prompt, post_history_instructions, mes_example];
  const hit = new Set(preview.loreTrace.triggeredEntries.map(({ entry }) => entry.id));
  for (const book of lorebooks) for (const entry of book.entries) if (hit.has(entry.id)) sensitive.push(entry.content);
  for (const block of preset?.prompt_blocks ?? []) if (block.enabled) sensitive.push(block.content);
  for (const row of preview.messages) {
    if (row.role === 'system' && row.source !== 'history' && row.source !== 'director_note') sensitive.push(row.content);
  }
  for (const other of otherCharacters) sensitive.push(other.description, other.personality);
  const publicTexts = [character, ...otherCharacters].flatMap((item) => [item.name, item.first_mes, ...item.alternate_greetings]);
  return new PromptLeakGuard(buildProtectionFingerprints(sensitive, publicTexts));
}
