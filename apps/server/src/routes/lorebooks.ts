import { z } from 'zod';
import { aiLoreEntrySchema, lorebookInputSchema, loreEntryInputSchema, loreTestRequestSchema } from '@tavern/shared';
import { Hono } from 'hono';
import { exportSillyTavernLorebook, matchLorebooks, normalizeLorebook } from '../core/lorebook/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, downloadName, parse, readJson, readObject, readUpload, requireFound } from './http.js';

export function lorebookRoutes(db: Database, { lorebooks, characters }: Repositories) {
  const get = (id: string) => requireFound(lorebooks.detail(id), 'Lorebook');
  const getEntry = (bookId: string, entryId: string) => {
    const entry = lorebooks.entries.get(entryId);
    return requireFound(entry?.lorebook_id === bookId ? entry : undefined, 'Lorebook entry');
  };

  return new Hono()
    .get('/', (c) => {
      const embedded = new Set(characters.list().map((card) => card.embedded_lorebook_id));
      return c.json(lorebooks.list().map((book) => ({
        ...book, entry_count: lorebooks.detail(book.id)!.entries.length, is_embedded: embedded.has(book.id),
      })));
    })
    .post('/', async (c) => {
      const fields = parse(lorebookInputSchema, await readJson(c));
      const book = lorebooks.insert(fields);
      return c.json({ ...book, entries: [] }, 201);
    })
    .post('/import', async (c) => {
      const file = c.req.header('content-type')?.toLowerCase().startsWith('multipart/form-data')
        ? await readUpload(c, 20 * 1024 * 1024) : undefined;
      const input = file ? await file.text() : await readJson(c);
      let normalized: ReturnType<typeof normalizeLorebook>;
      try {
        const json = file && typeof input === 'string' ? JSON.parse(input.replace(/^\uFEFF/, '')) as unknown : input;
        normalized = normalizeLorebook(json, file?.name.replace(/\.json$/i, '').trim() || undefined);
      } catch {
        throw new ApiError(400, 'INVALID_LOREBOOK', 'Invalid lorebook JSON');
      }
      const created = transaction(db, () => {
        const book = lorebooks.insert(normalized.book);
        for (const entry of normalized.entries) lorebooks.entries.insert({ ...entry, lorebook_id: book.id });
        return get(book.id);
      });
      return c.json(created, 201);
    })
    .get('/:id', (c) => c.json(get(c.req.param('id'))))
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      lorebooks.update(id, parse(lorebookInputSchema, { ...get(id), ...input }));
      return c.json(get(id));
    })
    .delete('/:id', (c) => {
      requireFound(lorebooks.remove(c.req.param('id')) ? true : undefined, 'Lorebook');
      return c.json({ ok: true });
    })
    .get('/:id/export', (c) => {
      const book = get(c.req.param('id'));
      c.header('Content-Disposition', downloadName(book.name, 'json'));
      return c.json(exportSillyTavernLorebook(book));
    })
    .post('/:id/entries/batch', async (c) => {
      const id = c.req.param('id');
      const { entries } = parse(z.object({ entries: z.array(aiLoreEntrySchema).min(1).max(10) }), await readJson(c));
      const created = transaction(db, () => {
        get(id);
        const firstUid = lorebooks.nextUid(id);
        const rows = entries.map((entry, offset) => lorebooks.entries.insert({
          ...loreEntryInputSchema.parse({ ...entry, uid: firstUid + offset }), lorebook_id: id,
        }));
        lorebooks.update(id, {});
        return rows;
      });
      return c.json(created, 201);
    })
    .post('/:id/entries', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      const created = transaction(db, () => {
        get(id);
        const fields = parse(loreEntryInputSchema, { uid: lorebooks.nextUid(id), ...input });
        const entry = lorebooks.entries.insert({ ...fields, lorebook_id: id });
        lorebooks.update(id, {});
        return entry;
      });
      return c.json(created, 201);
    })
    .patch('/:id/entries/:entryId', async (c) => {
      const { id, entryId } = c.req.param();
      const input = await readObject(c);
      const updated = transaction(db, () => {
        const fields = parse(loreEntryInputSchema, { ...getEntry(id, entryId), ...input });
        const entry = lorebooks.entries.update(entryId, fields);
        lorebooks.update(id, {});
        return entry;
      });
      return c.json(updated);
    })
    .delete('/:id/entries/:entryId', (c) => {
      const { id, entryId } = c.req.param();
      transaction(db, () => {
        getEntry(id, entryId);
        lorebooks.entries.remove(entryId);
        lorebooks.update(id, {});
      });
      return c.json({ ok: true });
    })
    .post('/:id/test', async (c) => {
      const { messages } = parse(loreTestRequestSchema, await readJson(c));
      return c.json(matchLorebooks([get(c.req.param('id'))], messages));
    });
}
