import type { CharacterDeleteImpact } from '@tavern/shared';
import { ApiError } from '../../api/client';

type Target = { id: string; name: string };
type ImpactRow = { target: Target; impact: CharacterDeleteImpact } | { target: Target; missing: boolean };

export async function loadCharacterDeleteImpacts(targets: Target[],
  load: (id: string, signal: AbortSignal) => Promise<CharacterDeleteImpact>, signal: AbortSignal): Promise<ImpactRow[]> {
  const rows: ImpactRow[] = [];
  const concurrency = 6;
  for (let index = 0; index < targets.length; index += concurrency) {
    signal.throwIfAborted();
    const batch = await Promise.all(targets.slice(index, index + concurrency).map(async (target) => {
      try { return { target, impact: await load(target.id, signal) }; }
      catch (error) {
        signal.throwIfAborted();
        return { target, missing: error instanceof ApiError && error.status === 404 };
      }
    }));
    rows.push(...batch);
  }
  return rows;
}

export function characterDeleteOptions(rows: ImpactRow[], force: boolean) {
  const eligible = rows.flatMap((row) => 'impact' in row && !row.impact.other_user_chat_count ? [row] : []);
  return {
    grouped: eligible.some(({ impact }) => impact.groups.length > 0),
    exclusive: eligible.some(({ impact }) => impact.exclusive_embedded_lorebook !== null),
    disabled: !eligible.some(({ impact }) => force || impact.groups.length === 0),
  };
}
