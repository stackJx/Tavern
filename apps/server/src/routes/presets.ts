import { presetInputSchema } from '@tavern/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, readObject, requireFound } from './http.js';

export function presetRoutes(db: Database, { presets }: Repositories) {
  const get = (id: string) => requireFound(presets.get(id), 'Preset');
  return new Hono()
    .get('/', (c) => c.json(presets.list()))
    .post('/', async (c) => c.json(presets.insert(parse(presetInputSchema, await readJson(c))), 201))
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      const current = get(id);
      const sampler = input.sampler_params === undefined ? {} : parse(z.record(z.string(), z.unknown()), input.sampler_params);
      const samplerParams: Record<string, unknown> = { ...current.sampler_params, ...sampler };
      for (const key of ['top_k', 'min_p', 'presence_penalty', 'frequency_penalty']) {
        if (samplerParams[key] === null) delete samplerParams[key];
      }
      const fields = parse(presetInputSchema, {
        ...current, ...input, sampler_params: samplerParams,
      });
      return c.json(presets.update(id, fields));
    })
    .delete('/:id', (c) => {
      const id = c.req.param('id');
      transaction(db, () => {
        const current = get(id);
        if (presets.list().length <= 1) throw new ApiError(409, 'LAST_PRESET', 'Cannot delete the last preset');
        presets.remove(id);
        if (current.is_default) {
          const fallback = presets.getDefault();
          if (fallback) presets.update(fallback.id, { is_default: true });
        }
      });
      return c.json({ ok: true });
    })
    .post('/:id/duplicate', async (c) => {
      const input = await readObject(c, true);
      const current = get(c.req.param('id'));
      const fields = parse(presetInputSchema, { ...current, name: input.name ?? `${current.name} (copy)`, is_default: false });
      return c.json(presets.insert(fields), 201);
    });
}
