import type { RegexScript, RegexScriptInput, RegexTestRequest } from '@tavern/shared';
import { apiPath, json, segment } from './client';

type Scope = Pick<RegexScriptInput, 'scope' | 'character_id'>;
function query(filters: Scope) {
  const params = new URLSearchParams({ scope: filters.scope });
  if (filters.character_id) params.set('characterId', filters.character_id);
  return '?' + params;
}
export const regexApi = {
  list: (scope: Scope, signal?: AbortSignal) => json<RegexScript[]>('/regex' + query(scope), 'GET', undefined, signal),
  create: (input: RegexScriptInput) => json<RegexScript>('/regex', 'POST', input),
  update: (id: string, input: Partial<RegexScriptInput>) => json<RegexScript>('/regex/' + segment(id), 'PATCH', input),
  remove: (id: string) => json('/regex/' + segment(id), 'DELETE'),
  import: (scripts: unknown, scope: Scope) => json<RegexScript[]>('/regex/import', 'POST', { ...scope, scripts }),
  export: (scope: Scope) => apiPath('/regex/export' + query(scope)),
  test: (input: RegexTestRequest, signal?: AbortSignal) =>
    json<{ result: string; matches: number; warnings: string[]; durationMs: number }>('/regex/test', 'POST', input, signal),
};
