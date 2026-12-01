import { aiLoreEntrySchema, batchDeleteCharactersSchema, loreEntryInputSchema, lorebookInputSchema } from '@tavern/shared';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { characterInputSchema, idSchema } from '@tavern/shared';
import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { assetUri, maxCharxBytes, maxEntryBytes } from '../core/card-parser/charx.js';
import { exportCard, parseCharacterFile, solidPng, writePngCard } from '../core/card-parser/index.js';
import { readAvatar, removeOwnedAvatar } from './avatar-files.js';
import { exportEmbeddedLorebook, normalizeLorebook } from '../core/lorebook/normalize.js';
import { normalizeRegex } from '../core/regex/normalize.js';
import { isPlayer, sanitizeCharacterForPlayer } from '../core/shield/sanitize.js';
import { clearDanglingVisualPaths } from '../core/image-gen/art-files.js';
import { characterArtRoutes, detachedAvatar } from './character-art.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { createAdapters } from '../core/providers/index.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { batchDelete } from './batch-delete.js';
import type { characterManagement } from './character-management.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { localAsset } from './assets.js';
import { publicChat } from './providers.js';
import { ApiError, downloadName, parse, readJson, readObject, readUpload, requireFound } from './http.js';

const editable = characterInputSchema.omit({ spec: true, avatar_path: true, assets: true, embedded_lorebook_id: true });
const bindingSchema = z.array(idSchema);

export function characterRoutes(db: Database, repos: Repositories, assetRoot: string, management: ReturnType<typeof characterManagement>,
  adapters: ReturnType<typeof createAdapters>, fetcher: Fetch, diagnostics?: DiagnosticsService) {
  const { characters, chats, lorebooks } = repos;
  const get = (id: string) => requireFound(characters.get(id), 'Character');
  const detail = (id: string) => {
    const character = get(id);
    const bound_lorebook_ids = characters.bindings(id);
    return {
      ...character, bound_lorebook_ids,
      lorebooks: bound_lorebook_ids.map((bookId) => lorebooks.get(bookId)!),
      chats: chats.list(id).map((chat) => publicChat(chat, repos.providers)),
    };
  };

  function updateBindings(id: string, data: unknown) {
    if (data === undefined) return;
    const ids = parse(bindingSchema, data);
    for (const bookId of ids) requireFound(lorebooks.get(bookId), 'Lorebook');
    characters.setBindings(id, ids);
  }

  return new Hono()
    .route('/', characterArtRoutes(db, repos, assetRoot, adapters, fetcher, detail, diagnostics))
    .get('/', (c) => {
      const q = c.req.query('q')?.trim().toLowerCase();
      const tag = c.req.query('tag')?.trim().toLowerCase();
      if (isPlayer()) return c.json(characters.list().filter((card) => card.is_published
        && (!q || card.name.toLowerCase().includes(q)) && (!tag || card.tags.some((value) => value.toLowerCase() === tag)))
        .map(sanitizeCharacterForPlayer));
      const list = characters.list()
        .filter((card) => !q || [card.name, card.description].some((field) => field.toLowerCase().includes(q)))
        .filter((card) => !tag || card.tags.some((value) => value.toLowerCase() === tag))
        .map((card) => ({
          ...card, first_mes_excerpt: Array.from(card.first_mes).slice(0, 160).join(''),
          lorebook_count: new Set([...characters.bindings(card.id), ...(card.embedded_lorebook_id ? [card.embedded_lorebook_id] : [])]).size,
        }));
      return c.json(list);
    })
    .post('/', async (c) => {
      const input = await readObject(c);
      const fields = parse(editable, input);
      const entries = parse(z.array(aiLoreEntrySchema).max(10), input.lore_entries ?? []);
      const character = transaction(db, () => {
        let embedded_lorebook_id: string | null = null;
        if (entries.length) {
          const book = lorebooks.insert(lorebookInputSchema.parse({ name: (fields.name + ' · 世界书').slice(0, 100) }));
          embedded_lorebook_id = book.id;
          entries.forEach((entry, uid) => lorebooks.entries.insert({
            ...loreEntryInputSchema.parse({ ...entry, uid }), lorebook_id: book.id,
          }));
        }
        const created = characters.insert(characterInputSchema.parse({ ...fields, embedded_lorebook_id }));
        updateBindings(created.id, input.bound_lorebook_ids);
        return detail(created.id);
      });
      return c.json(character, 201);
    })
    .post('/import', async (c) => {
      const file = await readUpload(c, maxCharxBytes);
      const limit = extname(file.name).toLowerCase() === '.charx' ? maxCharxBytes : maxEntryBytes;
      if (file.size > limit) throw new ApiError(400, 'FILE_TOO_LARGE', 'Character file exceeds the size limit');
      const input = Buffer.from(await file.arrayBuffer());
      const parsed = (() => {
        try {
          const card = parseCharacterFile(file.name, input);
          const book = card.characterBook;
          const embedded = book && Object.keys(book).some((key) => key !== 'entries'
            || (typeof book.entries === 'object' && book.entries !== null && Object.keys(book.entries).length > 0))
            ? normalizeLorebook(book, `${card.character.name} Lorebook`) : undefined;
          return { ...card, embedded };
        } catch (error) {
          const message = error instanceof Error && /^(Unsafe|Duplicate|\.charx|PNG)/.test(error.message)
            ? error.message : 'Invalid character card';
          throw new ApiError(400, 'INVALID_CARD', message);
        }
      })();
      const id = nanoid();
      const directory = join(assetRoot, id);
      try {
        for (const [path, bytes] of parsed.assets) {
          const output = join(directory, path);
          await mkdir(dirname(output), { recursive: true, mode: 0o700 });
          await writeFile(output, bytes, { flag: 'wx', mode: 0o600 });
        }
        const character = transaction(db, () => {
          let embedded_lorebook_id: string | null = null;
          if (parsed.embedded) {
            const book = lorebooks.insert({ ...parsed.embedded.book, is_global: false });
            for (const entry of parsed.embedded.entries) lorebooks.entries.insert({ ...entry, lorebook_id: book.id });
            embedded_lorebook_id = book.id;
          }
          characters.insert({
            ...parsed.character, embedded_lorebook_id,
            avatar_path: parsed.avatar ? `${id}/${parsed.avatar}` : null,
          }, id);
          const embeddedRegex = parsed.character.extensions.regex_scripts;
          if (Array.isArray(embeddedRegex)) {
            for (const [index, rule] of embeddedRegex.slice(0, 1000).entries()) {
              let normalized;
              try { [normalized] = normalizeRegex(rule, { scope: 'character', character_id: id }); }
              catch { continue; }
              repos.regex.insert({ ...normalized, sort_order: 100 + index });
            }
          }
          return detail(id);
        });
        return c.json(character, 201);
      } catch (error) {
        await rm(directory, { recursive: true, force: true });
        throw error;
      }
    })
    .get('/:id', (c) => {
      const id = c.req.param('id');
      if (!isPlayer()) return c.json(detail(id));
      const card = get(id);
      return c.json(sanitizeCharacterForPlayer(requireFound(card.is_published ? card : undefined, 'Character')));
    })
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      const character = transaction(db, () => {
        const updated = parse(editable, { ...get(id), ...input });
        characters.update(id, updated);
        updateBindings(id, input.bound_lorebook_ids);
        return detail(id);
      });
      return c.json(character);
    })
    .get('/:id/delete-impact', (c) => c.json(management.impact(c.req.param('id'))))
    .post('/batch-delete', async (c) => {
      const { ids, force, delete_embedded_lorebooks } = parse(batchDeleteCharactersSchema, await readJson(c));
      return c.json(await batchDelete(ids, (id) => management.remove(id, force, delete_embedded_lorebooks)));
    })
    .delete('/:id', async (c) => {
      await management.remove(c.req.param('id'), c.req.query('force') === 'true', c.req.query('deleteEmbeddedLorebook') === 'true');
      return c.json({ ok: true });
    })
    .post('/:id/avatar', async (c) => {
      const id = c.req.param('id');
      get(id);
      const { bytes, filename } = await readAvatar(c);
      const relative = `${id}/${filename}`;
      const target = join(assetRoot, relative);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      let previous;
      try {
        await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
        previous = get(id);
        transaction(db, () => {
          requireFound(characters.update(id, { avatar_path: relative }), 'Character');
          const old = detachedAvatar(previous!, relative);
          if (old) clearDanglingVisualPaths(repos, [old]);
        });
      } catch (error) {
        await rm(target, { force: true });
        if (!characters.get(id)) await rm(dirname(target), { recursive: true, force: true });
        throw error;
      }
      if (!previous.assets.some(({ uri }) => `${id}/${assetUri(uri)}` === previous.avatar_path)) {
        await removeOwnedAvatar(assetRoot, id, previous.avatar_path);
      }
      return c.json(detail(id));
    })
    .get('/:id/export', async (c) => {
      const card = get(c.req.param('id'));
      const book = card.embedded_lorebook_id && lorebooks.detail(card.embedded_lorebook_id);
      const exported = exportCard(card, book ? exportEmbeddedLorebook(book) : undefined);
      const format = parse(z.enum(['json', 'png']), c.req.query('format') ?? 'json');
      c.header('Content-Disposition', downloadName(card.name, format));
      if (format === 'json') return c.json(exported);
      const pngPath = card.avatar_path?.toLowerCase().endsWith('.png')
        ? await localAsset(assetRoot, card.id, card.avatar_path.slice(card.id.length + 1)) : undefined;
      const png = pngPath ? await readFile(pngPath) : solidPng();
      return new Response(new Uint8Array(writePngCard(png, exported)), {
        headers: { 'Content-Type': 'image/png', 'Content-Disposition': downloadName(card.name, format) },
      });
    });
}
