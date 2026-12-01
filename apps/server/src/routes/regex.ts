import { regexScopeSchema, regexScriptInputSchema, regexTestRequestSchema } from '@tavern/shared';
import type { RegexScriptInput } from '@tavern/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import { exportRegex, normalizeRegex } from '../core/regex/normalize.js';
import { runRegex } from '../core/regex/runner.js';
import type { Database } from '../db/connection.js';
import { transaction } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, downloadName, parse, readJson, readObject, requireFound } from './http.js';

export function regexRoutes(db: Database, { regex, characters }: Repositories) {
  const checked = (fields: RegexScriptInput) => {
    if (fields.character_id) requireFound(characters.get(fields.character_id), 'Character');
    if (fields.min_depth !== null && fields.max_depth !== null && fields.min_depth > fields.max_depth) {
      throw new ApiError(400, 'INVALID_DEPTH', 'Minimum depth exceeds maximum depth');
    }
    return fields;
  };

  return new Hono()
    .get('/', (c) => c.json(regex.filtered(parse(regexScopeSchema.optional(), c.req.query('scope')), c.req.query('characterId'))))
    .post('/', async (c) => c.json(regex.insert(checked(parse(regexScriptInputSchema, await readJson(c)))), 201))
    .patch('/:id', async (c) => {
      const input = await readObject(c);
      const id = c.req.param('id');
      const previous = requireFound(regex.get(id), 'Regex script');
      const fields = checked(parse(regexScriptInputSchema, { ...previous, ...input }));
      return c.json(regex.update(id, fields));
    })
    .delete('/:id', (c) => {
      requireFound(regex.remove(c.req.param('id')) || undefined, 'Regex script');
      return c.json({ ok: true });
    })
    .post('/import', async (c) => {
      const input = await readJson(c);
      const wrapper = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
      const scope = parse(regexScopeSchema, wrapper.scope ?? c.req.query('scope') ?? 'global');
      const character_id = parse(z.string().nullable(), wrapper.character_id ?? c.req.query('characterId') ?? null);
      const value = wrapper.scripts ?? input;
      let scripts: RegexScriptInput[];
      try { scripts = normalizeRegex(value, { scope, character_id }); }
      catch { throw new ApiError(400, 'INVALID_REGEX_IMPORT', 'Expected a SillyTavern Regex object or array'); }
      if (!scripts.length || scripts.length > 1000) throw new ApiError(400, 'INVALID_REGEX_IMPORT', 'Expected between 1 and 1000 rules');
      const existing = regex.filtered(scope, character_id ?? undefined).filter((script) => script.character_id === character_id);
      const last = existing.reduce((max, entry) => Math.max(max, entry.sort_order), 99);
      return c.json(transaction(db, () => scripts.map((fields, index) =>
        regex.insert(checked({ ...fields, sort_order: last + index + 1 })))), 201);
    })
    .get('/export', (c) => {
      c.header('Content-Disposition', downloadName('tavern-regex', 'json'));
      return c.json(exportRegex(regex.filtered(parse(regexScopeSchema.optional(), c.req.query('scope')), c.req.query('characterId'))));
    })
    .post('/test', async (c) => {
      const { sample, role, depth, ...input } = parse(regexTestRequestSchema, await readJson(c));
      const start = performance.now();
      const result = await runRegex({
        samples: [{ content: sample, role, depth }], mode: 'display', validateAll: true,
        rules: [{ ...input, enabled: true, apply_to_display: true, apply_to_prompt: false }],
      });
      return c.json({ result: result.contents[0], matches: result.matches, warnings: result.warnings, durationMs: Math.round(performance.now() - start) });
    });
}
