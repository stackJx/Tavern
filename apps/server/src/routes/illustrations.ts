import { cleanForSpeech, generateIllustrationRequestSchema, imageProviderInputSchema } from '@tavern/shared';
import type { GenerateIllustrationRequest, ImageProvider } from '@tavern/shared';
import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { generateDraft } from '../core/ai-assist/index.js';
import { generateImage, imageStyles, publicImageProvider } from '../core/image-gen/index.js';
import { removeIllustrationFiles, saveIllustration } from '../core/image-gen/files.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { createAdapters } from '../core/providers/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, readObject, requireFound } from './http.js';
import { safeProviderUrl } from './vault.js';

const redact = (provider: ImageProvider, text: string) => provider.api_key ? text.replaceAll(provider.api_key, '[redacted]') : text;

export function imageProviderRoutes(repos: Repositories, fetcher: Fetch) {
  const providers = repos.imageProviders;
  const get = (id: string) => requireFound(providers.get(id), 'Image provider');
  function config(input: unknown) {
    const fields = parse(imageProviderInputSchema, input);
    if (!fields.default_model && fields.type === 'comfyui') throw new ApiError(400, 'IMAGE_MODEL_REQUIRED', 'Choose a ComfyUI checkpoint filename');
    return { ...fields, base_url: safeProviderUrl(fields.base_url),
      default_model: fields.default_model || (fields.type === 'gemini' ? 'gemini-2.5-flash-image' : 'gpt-image-1') };
  }
  return new Hono()
    .use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); })
    .get('/', (c) => c.json(providers.list().map(publicImageProvider)))
    .post('/', async (c) => c.json(publicImageProvider(providers.insert(config(await readJson(c)))), 201))
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      const previous = get(id);
      const draft = config({ ...previous, ...input, api_key: input.api_key ?? '' });
      const reuse = draft.type === previous.type && new URL(draft.base_url).origin === new URL(previous.base_url).origin;
      return c.json(publicImageProvider(providers.update(id, { ...draft,
        api_key: input.api_key === undefined && reuse ? previous.api_key : draft.api_key,
        extra_headers: input.extra_headers === undefined && !reuse ? {} : draft.extra_headers,
      })!));
    })
    .delete('/:id', (c) => {
      requireFound(providers.remove(c.req.param('id')) ? true : undefined, 'Image provider');
      return c.json({ ok: true });
    })
    .post('/:id/test', async (c) => {
      const provider = get(c.req.param('id'));
      try {
        const image = await generateImage(fetcher, provider, 'A plain watercolor postcard showing a quiet green hill, no text', '1:1',
          AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(75_000)]));
        return c.json({ ok: true, format: image.ext, bytes: image.bytes.length });
      } catch { throw new ApiError(502, 'IMAGE_UPSTREAM', 'The provider did not return a valid image'); }
    });
}

export function clearDeletedIllustrationBackgrounds(repos: Repositories, paths: readonly string[]) {
  if (!paths.length) return;
  const removed = new Set(paths);
  for (const chat of repos.chats.list()) {
    if (chat.visual_config.background_path && removed.has(chat.visual_config.background_path)) {
      repos.chats.update(chat.id, { visual_config: { ...chat.visual_config, background_path: null } });
    }
  }
}

export function chatIllustrationRoutes(
  db: Database, repos: Repositories, adapters: ReturnType<typeof createAdapters>, fetcher: Fetch, assetRoot: string,
) {
  const { chats, imageProviders } = repos;
  const generating = new Set<string>();
  function target(chatId: string, messageId: string, input: GenerateIllustrationRequest) {
    const chat = requireFound(chats.get(chatId), 'Chat');
    const message = requireFound(chats.getMessage(chatId, messageId), 'Message');
    const index = input.swipeIndex ?? message.active_swipe_index;
    const swipes = message.swipes.length ? message.swipes : [message.content];
    const content = swipes[index];
    if (content === undefined) throw new ApiError(400, 'INVALID_SWIPE_INDEX', 'Swipe index is out of range');
    if (!content.trim()) throw new ApiError(409, 'EMPTY_SCENE', 'The selected message has no scene yet');
    const provider = input.providerId ? requireFound(imageProviders.get(input.providerId), 'Image provider') : imageProviders.getDefault();
    if (!provider) throw new ApiError(409, 'IMAGE_PROVIDER_REQUIRED', 'Configure an image provider first');
    const style = redact(provider, input.style ?? provider.default_style);
    return { chat, message, index, content, provider, style };
  }
  return new Hono()
    .post('/:chatId/messages/:messageId/illustrate/prompt', async (c) => {
      const args = parse(generateIllustrationRequestSchema, await readJson(c, true));
      const { chat, message, content, provider: image, style } = target(c.req.param('chatId'), c.req.param('messageId'), args);
      const card = repos.characters.get(message.speaker_character_id ?? chat.character_id);
      const provider = (chat.provider_id && repos.providers.get(chat.provider_id)) || repos.providers.getDefault();
      const model = chat.model_override || provider?.default_model;
      if (!provider || !model) throw new ApiError(409, 'PROVIDER_REQUIRED', 'Configure a chat model to generate a scene description');
      try {
        const context = chats.tree(chat.id).pathTo(message.parent_id).slice(-4).map(({ content }) => cleanForSpeech(content).slice(0, 1200));
        const result = await generateDraft({
          adapter: adapters[provider.type], provider, model,
          schema: z.object({ prompt: z.string().trim().min(1).max(8000) }),
          instructions: 'Create one image prompt from the scene. Describe appearance, pose, composition, light and background. Avoid letters and watermarks. Return JSON with one string key: prompt.',
          input: { character: card?.name, appearance: card?.description.slice(0, 2500), context, scene: cleanForSpeech(content).slice(0, 3500),
            style: imageStyles[style] ?? style, aspectRatio: args.aspectRatio ?? '16:9' },
          signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(45_000)]),
        });
        return c.json({ prompt: redact(image, result.prompt), style, swipeIndex: args.swipeIndex ?? message.active_swipe_index });
      } catch { throw new ApiError(502, 'IMAGE_PROMPT_FAILED', 'The chat model could not prepare the image prompt'); }
    })
    .post('/:chatId/messages/:messageId/illustrate', async (c) => {
      const args = parse(generateIllustrationRequestSchema, await readJson(c, true));
      const { chat, message, index, content, provider, style } = target(c.req.param('chatId'), c.req.param('messageId'), args);
      const key = message.id + ':' + index;
      if (generating.has(key) || generating.size >= 4) throw new ApiError(409, 'ILLUSTRATION_ACTIVE', 'An illustration is already being generated');
      generating.add(key);
      let asset: string | undefined;
      try {
        const prompt = redact(provider, args.prompt ?? (imageStyles[style] ?? style) + '. ' + cleanForSpeech(content).slice(0, 5000));
        const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(120_000)]);
        let rendered: Awaited<ReturnType<typeof generateImage>>;
        try { rendered = await generateImage(fetcher, provider, prompt, args.aspectRatio ?? '16:9', signal); signal.throwIfAborted(); }
        catch { throw new ApiError(502, 'IMAGE_UPSTREAM', 'The provider did not return a valid image'); }
        const latest = chats.getMessage(chat.id, message.id);
        if (!latest || JSON.stringify(latest.swipes) !== JSON.stringify(message.swipes)
          || (latest.swipes[index] ?? latest.content) !== content) {
          throw new ApiError(409, 'SWIPE_CHANGED', 'The selected message version changed during generation');
        }
        const id = nanoid();
        asset = saveIllustration(assetRoot, chat.id, id, rendered.ext, rendered.bytes);
        return c.json(chats.illustrations.insert({
          id, chat_id: chat.id, message_id: message.id, swipe_index: index, asset_path: asset, prompt_used: prompt,
          style, model: redact(provider, provider.default_model), provider_name: redact(provider, provider.name), created_at: new Date().toISOString(),
        }), 201);
      } catch (error) {
        if (asset) removeIllustrationFiles(assetRoot, [asset]);
        throw error;
      } finally { generating.delete(key); }
    })
    .delete('/:chatId/illustrations/:illustrationId', (c) => {
      const { chatId, illustrationId } = c.req.param();
      const art = requireFound(chats.illustrations.get(chatId, illustrationId), 'Illustration');
      transaction(db, () => {
        chats.illustrations.remove(chatId, illustrationId);
        clearDeletedIllustrationBackgrounds(repos, [art.asset_path]);
      });
      removeIllustrationFiles(assetRoot, [art.asset_path]);
      return c.json({ ok: true });
    });
}
