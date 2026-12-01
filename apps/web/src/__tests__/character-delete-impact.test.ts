import type { CharacterDeleteImpact } from '@tavern/shared';
import { expect, test } from 'vitest';
import { ApiError } from '../api/client';
import { characterDeleteOptions, loadCharacterDeleteImpacts } from '../components/characters/character-delete-impact';

const signal = new AbortController().signal;
const target = (id: string) => ({ id, name: id });
const group = { id: 'room', title: 'Group', participant_count: 3, will_delete_group: false };
const impact = (fields: Partial<CharacterDeleteImpact> = {}): CharacterDeleteImpact => ({
  solo_chat_count: 0, groups: [], other_user_chat_count: 0, exclusive_embedded_lorebook: null, ...fields,
});
const rows = [
  { target: target('missing'), missing: true },
  { target: target('other'), impact: impact({ other_user_chat_count: 2 }) },
  { target: target('grouped'), impact: impact({ groups: [group] }) },
];

test('requires force when every eligible character is in a group', () => {
  expect(characterDeleteOptions(rows, false)).toEqual({ disabled: true, grouped: true, exclusive: false });
  expect(characterDeleteOptions(rows, true).disabled).toBe(false);
});

test('enables a mixed batch without force, but never enables a wholly unavailable batch', () => {
  expect(characterDeleteOptions([...rows, { target: target('solo'), impact: impact() }], false).disabled).toBe(false);
  expect(characterDeleteOptions(rows.slice(0, 2), true).disabled).toBe(true);
});

test('limits pending requests and retains result order when individual requests fail', async () => {
  const targets = Array.from({ length: 23 }, (_, index) => target(String(index)));
  let pending = 0;
  let maxPending = 0;
  const result = await loadCharacterDeleteImpacts(targets, async (id) => {
    pending++;
    maxPending = Math.max(maxPending, pending);
    try {
      await new Promise((resolve) => setTimeout(resolve, (23 - Number(id)) % 3));
      if (id === '5') throw new ApiError('Missing', 'NOT_FOUND', 404);
      if (id === '8') throw new Error('Temporary error');
      return impact();
    } finally { pending--; }
  }, signal);

  expect(maxPending).toBe(6);
  expect(result.map((row) => row.target.id)).toEqual(targets.map(({ id }) => id));
  expect(result[5]).toEqual({ target: targets[5], missing: true });
  expect(result[8]).toEqual({ target: targets[8], missing: false });
  expect(result[22]).toEqual({ target: targets[22], impact: impact() });
});

test('closing the dialog can cancel outstanding impact requests', async () => {
  const controller = new AbortController();
  const result = loadCharacterDeleteImpacts([target('one')], (_, request) => new Promise((_, reject) => {
    request.addEventListener('abort', () => reject(request.reason), { once: true });
  }), controller.signal);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
});
