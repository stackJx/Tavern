import { characterArtGenerateRequestSchema, characterArtPromptRequestSchema } from '@tavern/shared';
import type { Character, CharacterArtTarget } from '@tavern/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import sharp from 'sharp';
import { assetUri } from '../core/card-parser/charx.js';
import { clearDanglingVisualPaths, removeCharacterRelativeAsset, saveCharacterArtFile } from '../core/image-gen/art-files.js';
import { buildCharacterArtPrompt, redactArtText } from '../core/image-gen/character-art.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { createAdapters } from '../core/providers/index.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { renderArt } from './art-render.js';
import { ApiError, parse, readJson, requireFound } from './http.js';
import { localAsset } from './assets.js';

export function detachedAvatar(card: Character, next: string) {
  const old = card.avatar_path;
  if (old && old !== next && old.startsWith(card.id + '/') &&
    !card.assets.some(({ uri }) => charAssetPath(card.id, uri) === old)) return old;
}

function charAssetPath(id: string, uri: string) {
  const path = assetUri(uri);
  return path ? id + '/' + path : undefined;
}

async function hasTransparency(bytes: Buffer) {
  try {
    const picture = sharp(bytes, { limitInputPixels: 16 * 1024 * 1024 });
    if (!(await picture.metadata()).hasAlpha) return false;
    return !(await picture.stats()).isOpaque;
  } catch { return false; }
}

export function createCharacterArtService(db: Database, repos: Repositories, root: string, adapters: ReturnType<typeof createAdapters>,
  fetcher: Fetch, diagnostics?: DiagnosticsService) {
  const { characters } = repos;
  const get = (id: string) => requireFound(characters.get(id), 'Character');
  const validate = (target: CharacterArtTarget, name?: string) => {
    if (target === 'expression' && !name) throw new ApiError(400, 'EXPRESSION_REQUIRED', 'Enter an expression name');
  };
  const uriSchema = z.object({ uri: z.string().min(1).max(2000) });
  const removeOld = (id: string, path?: string) => {
    if (path) removeCharacterRelativeAsset(root, id, path.slice(id.length + 1));
  };

  async function generate(id: string, input: ReturnType<typeof characterArtGenerateRequestSchema.parse>, request: AbortSignal, rendering?: () => void) {
    validate(input.target, input.expression_name);
    const card = get(id);
    const { target, style, aspect_ratio } = input;
    const image = await renderArt(repos, fetcher, input, aspect_ratio, request,
      (signal) => buildCharacterArtPrompt({ repos, adapters, signal }, card, {
        target,
        style,
        expression_name: input.expression_name,
        extra_notes: input.extra_notes,
        output_format: input.output_format,
        image_provider_id: input.provider_id,
      }),
      diagnostics, rendering);
    return saveCharacterArtResult(id, input, image, request);
  }

  async function saveCharacterArtResult(id: string, input: ReturnType<typeof characterArtGenerateRequestSchema.parse>,
    image: Awaited<ReturnType<typeof renderArt>>, request: AbortSignal) {
    const { target, style, aspect_ratio, set_as_avatar } = input;
    const hasAlpha = target !== 'avatar' && await hasTransparency(image.bytes);
    request.throwIfAborted();
    const latest = get(id);
    const name = input.expression_name ? redactArtText(repos, input.expression_name) : target;
    const asset_path = saveCharacterArtFile(root, id, target, image.ext, image.bytes, name);
    const uri = 'embedded://' + asset_path.slice(id.length + 1);
    const updateAvatar = set_as_avatar || target === 'avatar';
    const old = updateAvatar ? detachedAvatar(latest, asset_path) : undefined;
    try {
      transaction(db, () => {
        characters.update(id, {
          ...(target !== 'avatar' && { assets: [...latest.assets, {
            type: target === 'expression' ? 'emotion' : 'portrait', name, uri, ext: image.ext, has_alpha: hasAlpha,
          }] }),
          ...(updateAvatar && { avatar_path: asset_path }),
        });
        if (old) clearDanglingVisualPaths(repos, [old]);
      });
    } catch (error) { removeOld(id, asset_path); throw error; }
    removeOld(id, old);
    return {
      character: get(id),
      asset: { target, uri, asset_path, name, prompt: image.prompt, style, aspect_ratio },
      fallback: image.fallback,
      dialect: image.dialect,
      ...(image.negative_prompt ? { negative_prompt: image.negative_prompt } : {}),
      ...(image.extracted_anchor ? { extracted_anchor: image.extracted_anchor } : {}),
    };
  }
  return { generate, get, validate, removeOld, uriSchema };
}

export function characterArtRoutes(db: Database, repos: Repositories, root: string, adapters: ReturnType<typeof createAdapters>,
  fetcher: Fetch, detail: (id: string) => Character, diagnostics?: DiagnosticsService) {
  const { characters } = repos;
  const { generate, get, validate, removeOld, uriSchema } = createCharacterArtService(db, repos, root, adapters, fetcher, diagnostics);
  return new Hono()
    .post('/:id/art/prompt', async (c) => {
      const input = parse(characterArtPromptRequestSchema, await readJson(c));
      validate(input.target, input.expression_name);
      return c.json(await buildCharacterArtPrompt({ repos, adapters, signal: c.req.raw.signal }, get(c.req.param('id')), input));
    })
    .post('/:id/art/generate', async (c) => {
      const id = c.req.param('id');
      const input = parse(characterArtGenerateRequestSchema, await readJson(c));
      const result = await generate(id, input, c.req.raw.signal);
      return c.json({ ...result, character: detail(id) }, 201);
    })
    .post('/:id/avatar-from-asset', async (c) => {
      const id = c.req.param('id');
      const { uri } = parse(uriSchema, await readJson(c));
      const path = assetUri(uri);
      if (!path || !get(id).assets.some((asset) => asset.uri === uri) || !await localAsset(root, id, path, true)) {
        throw new ApiError(404, 'NOT_FOUND', 'Character image not found');
      }
      const card = get(id);
      requireFound(card.assets.find((asset) => asset.uri === uri), 'Character image');
      const next = id + '/' + path;
      const old = detachedAvatar(card, next);
      transaction(db, () => {
        characters.update(id, { avatar_path: next });
        if (old) clearDanglingVisualPaths(repos, [old]);
      });
      removeOld(id, old);
      return c.json(detail(id));
    })
    .delete('/:id/assets', async (c) => {
      const id = c.req.param('id');
      const { uri } = parse(uriSchema, await readJson(c));
      const card = get(id);
      requireFound(card.assets.find((asset) => asset.uri === uri), 'Character asset');
      const path = charAssetPath(id, uri);
      const assets = card.assets.filter((asset) => asset.uri !== uri);
      const remove = path && !assets.some((asset) => charAssetPath(id, asset.uri) === path) ? path : undefined;
      transaction(db, () => {
        characters.update(id, { assets, ...(remove && card.avatar_path === path && { avatar_path: null }) });
        if (remove) clearDanglingVisualPaths(repos, [remove]);
      });
      removeOld(id, remove);
      return c.json(detail(id));
    });
}
