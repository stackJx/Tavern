import { extname } from 'node:path';
import { worldArtDeleteRequestSchema, worldArtGenerateRequestSchema, worldArtPromptRequestSchema } from '@tavern/shared';
import type { LoreEntry, LorebookAsset, WorldArtTarget } from '@tavern/shared';
import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { validateAvatar } from '../core/card-parser/media.js';
import { clearDanglingVisualPaths, promoteLorebookArtToBackground, removeLorebookArtFiles, saveLorebookArt } from '../core/image-gen/art-files.js';
import { redactArtText } from '../core/image-gen/character-art.js';
import { buildWorldArtPrompt, hasLorebookArt } from '../core/image-gen/world-art.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { createAdapters } from '../core/providers/index.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { renderArt } from './art-render.js';
import { ApiError, parse, readJson, readUploadForm, requireFound } from './http.js';

export function createWorldArtService(db: Database, repos: Repositories, root: string, adapters: ReturnType<typeof createAdapters>, fetcher: Fetch, diagnostics?: DiagnosticsService) {
  const { lorebooks } = repos;
  const get = (id: string) => requireFound(lorebooks.detail(id), 'Lorebook');
  const getEntry = (id: string, entryId?: string) => {
    if (!entryId) throw new ApiError(400, 'ENTRY_REQUIRED', 'Choose a worldbook entry');
    const entry = lorebooks.entries.get(entryId);
    return requireFound(entry?.lorebook_id === id ? entry : undefined, 'Lorebook entry');
  };
  function verify(id: string, settings: { target: WorldArtTarget; entry_id?: string }, capacity = false) {
    const book = get(id);
    const entry = settings.target === 'entry' ? getEntry(id, settings.entry_id) : undefined;
    if (capacity && settings.target === 'scene' && book.assets.length >= 50) {
      throw new ApiError(409, 'ASSET_LIMIT_REACHED', 'A worldbook can hold up to 50 scene images');
    }
    return { book, entry };
  }
  type Settings = ReturnType<typeof worldArtGenerateRequestSchema.parse>;
  function saveWorldArtResult(id: string, settings: Settings, image: { bytes: Buffer; ext: string; prompt?: string; fallback?: boolean }) {
    const { book, entry } = verify(id, settings, true);
    const path = saveLorebookArt(root, id, settings.target, image.ext, image.bytes, entry?.id);
    const old = settings.target === 'cover' ? book.cover_path : entry?.image_path;
    let asset: LorebookAsset | undefined;
    let updatedEntry: LoreEntry | undefined;
    try {
      transaction(db, () => {
        switch (settings.target) {
          case 'cover':
            lorebooks.update(id, { cover_path: path });
            break;
          case 'scene':
            asset = { id: nanoid(), title: redactArtText(repos, settings.title || '世界场景'), prompt: image.prompt ?? '', style: settings.style,
              aspect_ratio: settings.aspect_ratio, asset_path: path, created_at: new Date().toISOString() };
            lorebooks.update(id, { assets: [...book.assets, asset] });
            break;
          case 'entry':
            updatedEntry = lorebooks.entries.update(entry!.id, { image_path: path });
            lorebooks.update(id, {});
            break;
        }
        if (old) clearDanglingVisualPaths(repos, [old]);
      });
    } catch (error) { removeLorebookArtFiles(root, [path]); throw error; }
    if (old?.startsWith(`lorebooks/${id}/`)) removeLorebookArtFiles(root, [old]);
    return { lorebook: get(id), asset_path: path, asset, entry: updatedEntry, prompt: image.prompt, fallback: image.fallback };
  }

  async function generate(id: string, input: ReturnType<typeof worldArtGenerateRequestSchema.parse>, request: AbortSignal, rendering?: () => void) {
    const { book } = verify(id, input, true);
    const image = await renderArt(repos, fetcher, input, input.aspect_ratio, request,
      (signal) => buildWorldArtPrompt({ repos, adapters, signal }, book, {
        ...input,
        image_provider_id: input.provider_id,
        provider_id: undefined,
      }),
      diagnostics, rendering);
    request.throwIfAborted();
    return { ...saveWorldArtResult(id, input, image), dialect: image.dialect, negative_prompt: image.negative_prompt };
  }
  return { generate, get, verify, saveWorldArtResult };
}

export function worldArtRoutes(db: Database, repos: Repositories, root: string, adapters: ReturnType<typeof createAdapters>, fetcher: Fetch, diagnostics?: DiagnosticsService) {
  const { lorebooks } = repos;
  const { generate, get, verify, saveWorldArtResult } = createWorldArtService(db, repos, root, adapters, fetcher, diagnostics);
  return new Hono()
    .post('/:id/art/prompt', async (c) => {
      const input = parse(worldArtPromptRequestSchema, await readJson(c));
      const { book } = verify(c.req.param('id'), input);
      return c.json(await buildWorldArtPrompt({ repos, adapters, signal: c.req.raw.signal }, book, input));
    })
    .post('/:id/art/generate', async (c) => {
      const id = c.req.param('id');
      const input = parse(worldArtGenerateRequestSchema, await readJson(c));
      const result = await generate(id, input, c.req.raw.signal);
      return c.json(result, 201);
    })
    .post('/:id/art/upload', async (c) => {
      const { file, form } = await readUploadForm(c, 5 * 1024 * 1024);
      if (file.size > 5 * 1024 * 1024) throw new ApiError(400, 'FILE_TOO_LARGE', 'Maximum image size is 5 MB');
      const input = parse(worldArtGenerateRequestSchema, {
        target: form.get('target'), entry_id: form.get('entry_id') ?? undefined, title: form.get('title') ?? undefined,
      });
      const bytes = Buffer.from(await file.arrayBuffer());
      try { validateAvatar(bytes, file.name); }
      catch { throw new ApiError(400, 'INVALID_ART_IMAGE', 'Expected a PNG, JPG, WebP or GIF image'); }
      return c.json(saveWorldArtResult(c.req.param('id'), input, { bytes, ext: extname(file.name).slice(1).toLowerCase() }), 201);
    })
    .delete('/:id/art', async (c) => {
      const id = c.req.param('id');
      const settings = parse(worldArtDeleteRequestSchema, await readJson(c));
      const { book, entry } = verify(id, settings);
      const scene = settings.target === 'scene' ? requireFound(book.assets.find(({ id }) => id === settings.asset_id), 'Scene image') : undefined;
      const path = requireFound(settings.target === 'cover' ? book.cover_path : entry?.image_path ?? scene?.asset_path, 'World image');
      transaction(db, () => {
        if (entry) lorebooks.entries.update(entry.id, { image_path: null });
        lorebooks.update(id, scene ? { assets: book.assets.filter(({ id }) => id !== scene.id) }
          : entry ? {} : { cover_path: null });
        clearDanglingVisualPaths(repos, [path]);
      });
      if (path.startsWith(`lorebooks/${id}/`)) removeLorebookArtFiles(root, [path]);
      return c.json(get(id));
    })
    .post('/:id/art/promote-background', async (c) => {
      const id = c.req.param('id');
      const { asset_path } = parse(z.object({ asset_path: z.string() }), await readJson(c));
      if (!asset_path.startsWith(`lorebooks/${id}/`) || !hasLorebookArt(get(id), asset_path)) {
        throw new ApiError(404, 'NOT_FOUND', 'World image not found');
      }
      try { return c.json(promoteLorebookArtToBackground(root, asset_path), 201); }
      catch { throw new ApiError(404, 'NOT_FOUND', 'World image not found on disk'); }
    });
}
