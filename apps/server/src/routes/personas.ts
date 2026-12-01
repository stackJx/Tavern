import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { personaInputSchema } from '@tavern/shared';
import { Hono } from 'hono';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { readAvatar, removeOwnedAvatar } from './avatar-files.js';
import { parse, readJson, readObject, requireFound } from './http.js';

export function personaRoutes(db: Database, { personas }: Repositories, assetRoot: string) {
  const get = (id: string) => requireFound(personas.get(id), 'Persona');
  const avatarRoot = join(assetRoot, 'personas');
  return new Hono()
    .get('/', (c) => c.json(personas.list()))
    .post('/', async (c) => c.json(personas.insert(parse(personaInputSchema, await readJson(c))), 201))
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      return c.json(personas.update(id, parse(personaInputSchema, { ...get(id), ...input })));
    })
    .post('/:id/avatar', async (c) => {
      const id = c.req.param('id');
      get(id);
      const { bytes, filename } = await readAvatar(c);
      const directory = join(avatarRoot, id);
      const target = join(directory, filename);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      let previous;
      let updated;
      try {
        await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
        previous = get(id);
        updated = requireFound(personas.update(id, { avatar_path: `personas/${id}/${filename}` }), 'Persona');
      } catch (error) {
        await rm(target, { force: true });
        if (!personas.get(id)) await rm(directory, { recursive: true, force: true });
        throw error;
      }
      if (previous.avatar_path?.startsWith('personas/')) {
        await removeOwnedAvatar(avatarRoot, id, previous.avatar_path.slice('personas/'.length));
      }
      return c.json(updated);
    })
    .delete('/:id', async (c) => {
      const id = c.req.param('id');
      transaction(db, () => {
        const current = get(id);
        personas.remove(id);
        if (current.is_default) {
          const fallback = personas.getDefault();
          if (fallback) personas.update(fallback.id, { is_default: true });
        }
      });
      await rm(join(avatarRoot, id), { recursive: true, force: true });
      return c.json({ ok: true });
    });
}
