import { z } from 'zod';
import { aiLoreEntrySchema, batchDeleteIdsSchema, lorebookInputSchema, loreEntryInputSchema, loreTestRequestSchema } from '@tavern/shared';
import { Hono } from 'hono';
import { exportSillyTavernLorebook, matchLorebooks, normalizeLorebook } from '../core/lorebook/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { cloudScope } from '../core/cloud/scope.js';
import { clearDanglingVisualPaths, removeLorebookArtFiles, removeLorebookDir } from '../core/image-gen/art-files.js';
import { worldArtRoutes } from './world-art.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { createAdapters } from '../core/providers/index.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { batchDelete } from './batch-delete.js';
import { ApiError, downloadName, parse, readJson, readObject, readUpload, requireFound } from './http.js';

export function lorebookRoutes(db: Database, repos: Repositories, assetRoot: string, adapters: ReturnType<typeof createAdapters>, fetcher: Fetch, diagnostics?: DiagnosticsService) {
  const { lorebooks, characters, chats } = repos;
  const get = (id: string) => requireFound(lorebooks.detail(id), 'Lorebook');
  const getEntry = (bookId: string, entryId: string) => {
    const entry = lorebooks.entries.get(entryId);
    return requireFound(entry?.lorebook_id === bookId ? entry : undefined, 'Lorebook entry');
  };

  const prefix = (id: string) => `lorebooks/${id}/`;
  function deleteBook(id: string) {
    transaction(db, () => {
      requireFound(lorebooks.remove(id) ? true : undefined, 'Lorebook');
      clearDanglingVisualPaths(repos, [prefix(id)]);
      cloudScope.exit(() => {
        for (const chat of chats.list()) if (chat.active_lorebook_ids.includes(id)) {
          chats.update(chat.id, { active_lorebook_ids: chat.active_lorebook_ids.filter((key) => key !== id) });
        }
      });
    });
    removeLorebookDir(assetRoot, id);
  }
  function deleteEntry(id: string, entryId: string) {
    const path = getEntry(id, entryId).image_path;
    transaction(db, () => {
      lorebooks.entries.remove(entryId);
      lorebooks.update(id, {});
      if (path) clearDanglingVisualPaths(repos, [path]);
    });
    if (path?.startsWith(prefix(id))) removeLorebookArtFiles(assetRoot, [path]);
  }

  return new Hono()
    .route('/', worldArtRoutes(db, repos, assetRoot, adapters, fetcher, diagnostics))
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
    .post('/batch-delete', async (c) => {
      const { ids } = parse(batchDeleteIdsSchema, await readJson(c));
      return c.json(await batchDelete(ids, deleteBook));
    })
    .get('/:id/delete-impact', (c) => {
      const id = c.req.param('id');
      const { entries } = get(id);
      const cards = characters.list();
      return c.json({
        bound_character_count: cards.filter((card) => characters.bindings(card.id).includes(id)).length,
        embedded_character_name: cards.find((card) => card.embedded_lorebook_id === id)?.name ?? null,
        referenced_background_chat_count: cloudScope.exit(() => chats.list()).filter(({ visual_config }) =>
          visual_config.background_path?.startsWith(prefix(id))).length,
        entry_count: entries.length,
      });
    })
    .get('/:id', (c) => c.json(get(c.req.param('id'))))
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      lorebooks.update(id, parse(lorebookInputSchema, { ...get(id), ...input }));
      return c.json(get(id));
    })
    .delete('/:id', (c) => {
      deleteBook(c.req.param('id'));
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
    .post('/:id/entries/batch-delete', async (c) => {
      const id = c.req.param('id');
      const { ids } = parse(batchDeleteIdsSchema, await readJson(c));
      get(id);
      return c.json(await batchDelete(ids, (entryId) => deleteEntry(id, entryId)));
    })
    .delete('/:id/entries/:entryId', (c) => {
      const { id, entryId } = c.req.param();
      deleteEntry(id, entryId);
      return c.json({ ok: true });
    })
    .post('/:id/test', async (c) => {
      const { messages } = parse(loreTestRequestSchema, await readJson(c));
      return c.json(matchLorebooks([get(c.req.param('id'))], messages));
    });
}
