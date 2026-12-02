import { cleanForSpeech, generateIllustrationRequestSchema, imageProviderInputSchema, imageProviderModelDiscoverySchema } from '@tavern/shared';
import type { GenerateIllustrationRequest } from '@tavern/shared';
import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { discoverImageModels, generateImage, publicImageProvider, resolvePromptDialect, stylePromptFor } from '../core/image-gen/index.js';
import { clearDanglingVisualPaths } from '../core/image-gen/art-files.js';
import { removeIllustrationFiles, saveIllustration } from '../core/image-gen/files.js';
import { buildSceneIllustrationPrompt } from '../core/image-gen/scene-art.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { createAdapters } from '../core/providers/index.js';
import { getRequestId } from '../core/diagnostics/context.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, readObject, requireFound } from './http.js';
import { imageUpstreamContext, redact, toImageUpstreamApiError } from './image-upstream.js';
import { safeProviderUrl } from './vault.js';

export function imageProviderRoutes(repos: Repositories, fetcher: Fetch, diagnostics?: DiagnosticsService) {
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
    .post('/models', async (c) => {
      const input = parse(imageProviderModelDiscoverySchema, await readJson(c));
      const base_url = safeProviderUrl(input.base_url);
      const saved = input.provider_id ? get(input.provider_id) : undefined;
      const reuse = input.api_key === undefined && saved?.type === input.type
        && new URL(saved.base_url).origin === new URL(base_url).origin;
      const provider = { type: input.type, base_url, api_key: reuse ? saved.api_key : input.api_key ?? '',
        extra_headers: reuse ? saved.extra_headers : {} };
      try {
        return c.json({ models: await discoverImageModels(fetcher, provider, c.req.raw.signal) });
      } catch (error) {
        throw toImageUpstreamApiError(error, provider);
      }
    })
    .post('/', async (c) => {
      const created = providers.insert(config(await readJson(c)));
      diagnostics?.invalidateSecrets();
      return c.json(publicImageProvider(created), 201);
    })
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      const previous = get(id);
      const draft = config({ ...previous, ...input, api_key: input.api_key ?? '' });
      const reuse = draft.type === previous.type && new URL(draft.base_url).origin === new URL(previous.base_url).origin;
      const updated = providers.update(id, { ...draft,
        api_key: input.api_key === undefined && reuse ? previous.api_key : draft.api_key,
        extra_headers: input.extra_headers === undefined && !reuse ? {} : draft.extra_headers,
      })!;
      diagnostics?.invalidateSecrets();
      return c.json(publicImageProvider(updated));
    })
    .delete('/:id', (c) => {
      requireFound(providers.remove(c.req.param('id')) ? true : undefined, 'Image provider');
      diagnostics?.invalidateSecrets();
      return c.json({ ok: true });
    })
    .post('/:id/test', async (c) => {
      const provider = get(c.req.param('id'));
      const started = performance.now();
      const requestId = getRequestId() ?? null;
      try {
        const image = await generateImage(fetcher, provider, 'A plain watercolor postcard showing a quiet green hill, no text', '1:1',
          AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(75_000)]));
        const durationMs = Math.round(performance.now() - started);
        const thumbnail = await sharp(image.bytes).resize({ width: 256, withoutEnlargement: true })
          .webp({ quality: 78 }).toBuffer().catch(() => undefined);
        diagnostics?.recordMetric({
          kind: 'image_gen',
          name: `imageProvider.test:${provider.type}`,
          request_id: requestId,
          status_code: 200,
          ok: true,
          duration_ms: durationMs,
          meta: { provider_type: provider.type },
        });
        return c.json({ ok: true, format: image.ext, bytes: image.bytes.length, durationMs,
          previewDataUrl: thumbnail && 'data:image/webp;base64,' + thumbnail.toString('base64') });
      } catch (error) {
        const failure = toImageUpstreamApiError(error, provider);
        const duration_ms = Math.round(performance.now() - started);
        if (!c.req.raw.signal.aborted) {
          diagnostics?.recordMetric({
            kind: 'image_gen',
            name: `imageProvider.test:${provider.type}`,
            request_id: requestId,
            status_code: failure.status,
            ok: false,
            duration_ms,
            error_code: failure.code,
            meta: { provider_type: provider.type },
          });
          diagnostics?.recordEvent({
            level: 'error',
            source: 'server_upstream',
            request_id: requestId,
            code: failure.code,
            message: failure.message,
            route: c.req.path,
            method: c.req.method,
            status_code: failure.status,
            duration_ms,
            context: imageUpstreamContext(error, provider),
          });
        }
        throw failure;
      }
    });
}

export function clearDeletedIllustrationBackgrounds(repos: Repositories, paths: readonly string[]) {
  clearDanglingVisualPaths(repos, paths);
}

// Both the synchronous endpoint and the job worker reserve the same message version.
const illustrationLocks = new WeakMap<Repositories, Set<string>>();
export function createChatIllustrationService(
  repos: Repositories, adapters: ReturnType<typeof createAdapters>, fetcher: Fetch, assetRoot: string, diagnostics?: DiagnosticsService,
) {
  const { chats, imageProviders } = repos;
  const generating = illustrationLocks.get(repos) ?? new Set<string>();
  illustrationLocks.set(repos, generating);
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
  async function describe(chatId: string, messageId: string, args: GenerateIllustrationRequest, request: AbortSignal) {
    const { chat, message, content, provider: image, style } = target(chatId, messageId, args);
    const provider = (chat.provider_id && repos.providers.get(chat.provider_id)) || repos.providers.getDefault();
    const model = chat.model_override || provider?.default_model;
    if (!provider || !model) throw new ApiError(409, 'PROVIDER_REQUIRED', 'Configure a chat model to generate a scene description');
    const started = performance.now();
    const requestId = getRequestId() ?? null;
    try {
      const history = chats.tree(chat.id).pathTo(message.parent_id);
      const promptResult = await buildSceneIllustrationPrompt({
        repos,
        adapters,
        textProvider: provider,
        textModel: model,
        imageProvider: image,
        chat,
        message,
        history,
        sceneContent: content,
        style,
        aspectRatio: args.aspectRatio ?? '16:9',
        outputFormat: args.outputFormat,
        userNotes: args.userNotes,
        basePrompt: args.basePrompt,
        baseNegativePrompt: args.baseNegativePrompt,
        refineInstruction: args.refineInstruction,
        signal: request,
      });
      diagnostics?.recordMetric({
        kind: 'llm_upstream',
        name: `illustration.prompt:${provider.type}`,
        request_id: requestId,
        status_code: 200,
        ok: true,
        duration_ms: Math.round(performance.now() - started),
        meta: { provider_type: provider.type },
      });
      return {
        prompt: redact(image, promptResult.prompt),
        ...(promptResult.negativePrompt ? { negativePrompt: redact(image, promptResult.negativePrompt) } : {}),
        changeNote: promptResult.changeNote ? redact(image, promptResult.changeNote) : undefined,
        dialect: promptResult.dialect,
        style,
        swipeIndex: args.swipeIndex ?? message.active_swipe_index,
      };
    } catch (error) {
      const duration_ms = Math.round(performance.now() - started);
      if (!request.aborted) {
        diagnostics?.recordMetric({
          kind: 'llm_upstream',
          name: `illustration.prompt:${provider.type}`,
          request_id: requestId,
          status_code: 502,
          ok: false,
          duration_ms,
          error_code: 'IMAGE_PROMPT_FAILED',
          meta: { provider_type: provider.type },
        });
        diagnostics?.recordEvent({
          level: 'error',
          source: 'server_upstream',
          request_id: requestId,
          code: 'IMAGE_PROMPT_FAILED',
          message: error instanceof Error ? error.message : 'Illustration prompt generation failed',
          stack: error instanceof Error ? (error.stack ?? null) : null,
          route: `/api/chats/${chatId}/messages/${messageId}/illustrate/prompt`,
          method: 'POST',
          status_code: 502,
          duration_ms,
          context: imageUpstreamContext(error, provider),
        });
      }
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, 'IMAGE_PROMPT_FAILED', 'The chat model could not prepare the image prompt');
    }
  }
  async function generate(chatId: string, messageId: string, args: GenerateIllustrationRequest, request: AbortSignal) {
    const { chat, message, index, content, provider, style } = target(chatId, messageId, args);
    const key = message.id + ':' + index;
    if (generating.has(key) || generating.size >= 4) throw new ApiError(409, 'ILLUSTRATION_ACTIVE', 'An illustration is already being generated');
    generating.add(key);
    try {
      const dialect = resolvePromptDialect(provider);
      const fallbackNotes = args.userNotes?.trim() ? args.userNotes.trim() + '. ' : '';
      const prompt = redact(
        provider,
        args.prompt ?? `${stylePromptFor(style, dialect)}. ${fallbackNotes}${cleanForSpeech(content).slice(0, 5000)}`,
      );
      const negativePrompt = args.negativePrompt?.trim() ? redact(provider, args.negativePrompt.trim()) : undefined;
      const signal = AbortSignal.any([request, AbortSignal.timeout(120_000)]);
      const aspectRatio = args.aspectRatio ?? '16:9';
      const started = performance.now();
      const requestId = getRequestId() ?? null;
      let rendered: Awaited<ReturnType<typeof generateImage>>;
      try {
        rendered = await generateImage(
          fetcher,
          provider,
          prompt,
          aspectRatio,
          signal,
          negativePrompt,
          args.outputFormat === 'gif'
            ? { outputFormat: 'gif', frameCount: args.frameCount, frameDurationMs: args.frameDurationMs }
            : undefined,
        );
        signal.throwIfAborted();
        diagnostics?.recordMetric({
          kind: 'image_gen',
          name: `illustration:${provider.type}`,
          request_id: requestId,
          status_code: 200,
          ok: true,
          duration_ms: Math.round(performance.now() - started),
          meta: { provider_type: provider.type, aspect_ratio: aspectRatio },
        });
      } catch (error) {
        const failure = toImageUpstreamApiError(error, provider);
        const duration_ms = Math.round(performance.now() - started);
        if (!request.aborted) {
          diagnostics?.recordMetric({
            kind: 'image_gen',
            name: `illustration:${provider.type}`,
            request_id: requestId,
            status_code: failure.status,
            ok: false,
            duration_ms,
            error_code: failure.code,
            meta: { provider_type: provider.type, aspect_ratio: aspectRatio },
          });
          diagnostics?.recordEvent({
            level: 'error',
            source: 'server_upstream',
            request_id: requestId,
            code: failure.code,
            message: failure.message,
            route: `/api/chats/${chatId}/messages/${messageId}/illustrate`,
            method: 'POST',
            status_code: failure.status,
            duration_ms,
            context: { ...imageUpstreamContext(error, provider), aspect_ratio: aspectRatio },
          });
        }
        throw failure;
      }
      return saveChatIllustrationResult({chat,message,index,content,provider,style}, rendered, prompt);
    } finally { generating.delete(key); }
  }
  function saveChatIllustrationResult({ chat, message, index, content, provider, style }: ReturnType<typeof target>,
    rendered: Awaited<ReturnType<typeof generateImage>>, prompt: string) {
      const latest = chats.getMessage(chat.id, message.id);
    if (!latest) throw new ApiError(404, 'TARGET_DELETED', 'Target message was deleted');
    if (latest.active_swipe_index !== message.active_swipe_index || JSON.stringify(latest.swipes) !== JSON.stringify(message.swipes)
      || (latest.swipes[index] ?? latest.content) !== content) {
      throw new ApiError(409, 'SWIPE_CHANGED', 'The selected message version changed during generation');
    }
    const id = nanoid();
    const asset = saveIllustration(assetRoot, chat.id, id, rendered.ext, rendered.bytes);
    try {
      return chats.illustrations.insert({
        id, chat_id: chat.id, message_id: message.id, swipe_index: index, asset_path: asset, prompt_used: prompt,
        style, model: redact(provider, provider.default_model), provider_name: redact(provider, provider.name), created_at: new Date().toISOString(),
      });
    } catch (error) {
      removeIllustrationFiles(assetRoot, [asset]);
      throw error;
    }
  }
  return { target, describe, generate };
}

export function chatIllustrationRoutes(
  db: Database, repos: Repositories, adapters: ReturnType<typeof createAdapters>, fetcher: Fetch, assetRoot: string, diagnostics?: DiagnosticsService,
) {
  const { chats } = repos;
  const { describe, generate } = createChatIllustrationService(repos, adapters, fetcher, assetRoot, diagnostics);
  return new Hono()
    .post('/:chatId/messages/:messageId/illustrate/prompt', async (c) => {
      const args = parse(generateIllustrationRequestSchema, await readJson(c, true));
      return c.json(await describe(c.req.param('chatId'), c.req.param('messageId'), args, c.req.raw.signal));
    })
    .post('/:chatId/messages/:messageId/illustrate', async (c) => {
      const args = parse(generateIllustrationRequestSchema, await readJson(c, true));
      return c.json(await generate(c.req.param('chatId'), c.req.param('messageId'), args, c.req.raw.signal), 201);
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
