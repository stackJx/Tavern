import { isDeepStrictEqual } from 'node:util';
import {
  aiCharacterDraftSchema, aiCreatorCreateSessionSchema, aiCreatorTurnStreamRequestSchema, aiCreatorUpdateSessionSchema,
  characterInputSchema, creatorCharacterDraftSchema, creatorKindSchema, creatorLoreEntrySchema, creatorLorebookDraftSchema,
  idSchema, lorebookInputSchema, loreEntryInputSchema, creatorDraftArtPromptRequestSchema, creatorDraftArtGenerateRequestSchema,
} from '@tavern/shared';
import type { AiCreatorSession, AiCreatorSseEvents, Character, CreatorLoreEntry } from '@tavern/shared';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { coCreate } from '../core/ai-assist/co-creator.js';
import type { ActiveCreatorStreams } from '../core/ai-assist/co-creator.js';
import { clearDanglingVisualPaths, copyCreatorArtToCharacter, copyCreatorArtToLorebook,
  removeCharacterRelativeAsset, removeCreatorDraftArtFile, removeCreatorDraftDir, removeLorebookArtFiles, saveCreatorDraftArt,
} from '../core/image-gen/art-files.js';
import { buildCharacterArtPrompt } from '../core/image-gen/character-art.js';
import type { ArtPromptOptions } from '../core/image-gen/character-art.js';
import { buildWorldArtPrompt } from '../core/image-gen/world-art.js';
import type { Fetch } from '../core/providers/adapter.js';
import { getRequestId } from '../core/diagnostics/context.js';
import { startSseHeartbeat } from '../core/sse-heartbeat.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { renderArt } from './art-render.js';
import { detachedAvatar } from './character-art.js';
import { mergeDraftPatch } from '../core/ai-assist/merge.js';
import type { createAdapters } from '../core/providers/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, requireFound } from './http.js';

const requiredFields = ['name', 'description', 'personality', 'scenario', 'first_mes'] as const;
const revertInput = z.object({ turnId: idSchema });

const textFields = [...requiredFields, 'system_prompt', 'post_history_instructions'] as const;
const characterFields = [...textFields, 'alternate_greetings', 'tags'] as const;

function seedDraft(card?: Character, lore_entries: CreatorLoreEntry[] = []) {
  const text = card && Object.fromEntries(textFields.map((field) => [
    field, card[field].slice(0, creatorCharacterDraftSchema.shape[field].unwrap().maxLength ?? undefined),
  ]));
  return creatorCharacterDraftSchema.parse({
    ...text, lore_entries,
    alternate_greetings: card?.alternate_greetings.slice(0, 8).map((value) => value.slice(0, 8000)),
    tags: card?.tags.slice(0, 16).map((value) => value.slice(0, 100)),
  });
}

function draftFor(session: AiCreatorSession, input: unknown) {
  return session.kind === 'character' ? parse(creatorCharacterDraftSchema.strict(), input)
    : parse(creatorLorebookDraftSchema.strict(), input);
}

export function createCreatorArtService(repos: Repositories, adapters: ReturnType<typeof createAdapters>, active: ActiveCreatorStreams, fetcher: Fetch, assetRoot: string, diagnostics?: DiagnosticsService) {
  const { aiCreator } = repos;
  const get = (id: string) => requireFound(aiCreator.get(id), 'Creator session');
  const idle = (id: string) => {
    if (active.has(id)) throw new ApiError(409, 'CREATOR_STREAM_ACTIVE', 'Wait for the current creator turn to finish');
  };
  function describe(session: AiCreatorSession, options: ArtPromptOptions, signal: AbortSignal) {
    const context = { repos, adapters, signal };
    return session.kind === 'character'
      ? buildCharacterArtPrompt(context, session.current_draft, { ...options, target: 'avatar' })
      : buildWorldArtPrompt(context, { name: session.title, description: '', entries: session.current_draft.entries }, { ...options, target: 'cover' });
  }

  async function generate(id: string, input: ReturnType<typeof creatorDraftArtGenerateRequestSchema.parse>, request: AbortSignal, rendering?: () => void) {
    const session = get(id);
    idle(id);
    const controller = new AbortController();
    active.set(id, controller);
    try {
      const ratio = input.aspect_ratio ?? (session.kind === 'character' ? '1:1' : '16:9');
      const image = await renderArt(repos, fetcher, input, ratio, AbortSignal.any([controller.signal, request]),
        (signal) => describe(session, { style: input.style, extra_notes: input.extra_notes, output_format: input.output_format, image_provider_id: input.provider_id }, signal), diagnostics, rendering);
      return saveCreatorDraftArtResult(id, image, request);
    } finally { active.delete(id); }
  }
  function saveCreatorDraftArtResult(id: string, image: Awaited<ReturnType<typeof renderArt>>, request: AbortSignal) {
    request.throwIfAborted();
    const session = get(id);
    const draft_art_path = saveCreatorDraftArt(assetRoot, id, image.ext, image.bytes);
    let updated;
    try { updated = requireFound(aiCreator.update(id, { draft_art_path }), 'Creator session'); }
    catch (error) { removeCreatorDraftArtFile(assetRoot, draft_art_path); throw error; }
    if (session.draft_art_path) removeCreatorDraftArtFile(assetRoot, session.draft_art_path);
    return { session: updated, asset_path: draft_art_path, prompt: image.prompt, fallback: image.fallback, dialect: image.dialect, negative_prompt: image.negative_prompt, extracted_anchor: image.extracted_anchor };
  }
  return { generate, get, idle, describe };
}

export function aiCreatorRoutes(db: Database, repos: Repositories, adapters: ReturnType<typeof createAdapters>, active: ActiveCreatorStreams, fetcher: Fetch, assetRoot: string, diagnostics?: DiagnosticsService) {
  const { aiCreator, characters, lorebooks, providers } = repos;
  const { generate, get, idle, describe } = createCreatorArtService(repos, adapters, active, fetcher, assetRoot, diagnostics);
  const recentLore = (id: string | null | undefined, limit: number) => {
    if (!id) return [];
    return (lorebooks.detail(id)?.entries ?? []).flatMap((entry) => {
      const valid = creatorLoreEntrySchema.safeParse(entry);
      return valid.success ? [valid.data] : [];
    }).slice(0, limit);
  };

  function importLore(target: string | null, title: string, entries: CreatorLoreEntry[]) {
    const book = target ? lorebooks.get(target) : undefined;
    const id = book?.id ?? lorebooks.insert(lorebookInputSchema.parse({ name: title })).id;
    let uid = lorebooks.nextUid(id);
    for (const { id: entryId, name, keys, content, position, selected } of entries) {
      if (!selected) continue;
      const fields = { name, keys, content, position };
      const existing = lorebooks.entries.get(entryId);
      if (existing?.lorebook_id === id) lorebooks.entries.update(entryId, fields);
      else if (!existing) lorebooks.entries.insert({ ...loreEntryInputSchema.parse({ ...fields, uid: uid++ }), lorebook_id: id }, entryId);
      else throw new ApiError(400, 'INVALID_LORE_ENTRY', 'An entry belongs to a different worldbook');
    }
    lorebooks.update(id, {});
    return id;
  }

  function removeAppliedArt(path: string) {
    if (path.startsWith('lorebooks/')) removeLorebookArtFiles(assetRoot, [path]);
    else {
      const split = path.indexOf('/');
      if (split > 0) removeCharacterRelativeAsset(assetRoot, path.slice(0, split), path.slice(split + 1));
    }
  }

  function apply(session: AiCreatorSession) {
    let copied: string | undefined;
    let previousPath: string | undefined;
    const source = session.draft_art_path;
    const copy = (id: string) => {
      if (!source) return;
      if (!source.startsWith(`creator-drafts/${session.id}/`)) throw new ApiError(409, 'DRAFT_ART_MISSING', 'The draft image is unavailable');
      try {
        copied = session.kind === 'character' ? copyCreatorArtToCharacter(assetRoot, source, id)
          : copyCreatorArtToLorebook(assetRoot, source, id);
        return copied;
      } catch { throw new ApiError(409, 'DRAFT_ART_MISSING', 'The draft image is unavailable'); }
    };
    const save = () => transaction(db, () => {
      if (session.kind === 'lorebook') {
        const draft = session.current_draft;
        if (!draft.entries.some(({ selected }) => selected)) throw new ApiError(400, 'DRAFT_INCOMPLETE', 'Select at least one worldbook entry');
        const id = importLore(session.target_lorebook_id, session.title, draft.entries);
        const cover_path = copy(id);
        if (cover_path) {
          previousPath = lorebooks.get(id)?.cover_path ?? undefined;
          lorebooks.update(id, { cover_path });
          if (previousPath) clearDanglingVisualPaths(repos, [previousPath]);
        }
        return { session: aiCreator.update(session.id, { status: 'saved', target_lorebook_id: id })!, lorebook: lorebooks.detail(id)! };
      }
      const { lore_entries, ...draft } = session.current_draft;
      const missing = requiredFields.filter((field) => !draft[field].trim());
      if (missing.length) throw new ApiError(400, 'DRAFT_INCOMPLETE', 'Missing required fields: ' + missing.join(', '), { fields: missing });
      const { lore_entries: _unused, ...validated } = parse(aiCharacterDraftSchema, draft);
      const previous = session.target_character_id ? requireFound(characters.get(session.target_character_id), 'Character') : undefined;
      const chosen = session.with_lorebook && lore_entries.some(({ selected }) => selected);
      const embedded_lorebook_id = chosen
        ? importLore(previous ? previous.embedded_lorebook_id : session.target_lorebook_id, validated.name + ' · 世界书', lore_entries)
        : previous?.embedded_lorebook_id ?? null;
      const input = { ...draft, ...validated, embedded_lorebook_id };
      // Imported cards can exceed the workshop limits. Preserve those values unless edited here.
      const projected = previous && seedDraft(previous);
      const untouched = previous && projected && Object.fromEntries(characterFields
        .filter((field) => isDeepStrictEqual(projected[field], draft[field]))
        .map((field) => [field, previous[field]]));
      let character = previous ? characters.update(previous.id, { ...input, ...untouched })!
        : characters.insert(characterInputSchema.parse(input));
      const avatar_path = copy(character.id);
      if (avatar_path) {
        previousPath = detachedAvatar(character, avatar_path);
        character = characters.update(character.id, { avatar_path })!;
        if (previousPath) clearDanglingVisualPaths(repos, [previousPath]);
      }
      return { session: aiCreator.update(session.id, {
        status: 'saved', target_character_id: character.id, target_lorebook_id: embedded_lorebook_id,
      })!, character };
    });
    try {
      const result = save();
      if (previousPath) removeAppliedArt(previousPath);
      return result;
    } catch (error) {
      if (copied) removeAppliedArt(copied);
      throw error;
    }
  }

  return new Hono()
    .get('/', (c) => c.json(aiCreator.list(c.req.query('kind') === undefined ? undefined : parse(creatorKindSchema, c.req.query('kind')))))
    .post('/', async (c) => {
      const input = parse(aiCreatorCreateSessionSchema, await readJson(c));
      if ((input.kind === 'lorebook' && input.seed_character_id) || (input.kind === 'character' && input.target_lorebook_id)) {
        throw new ApiError(400, 'INVALID_CREATOR_TARGET', 'The target must match the session kind');
      }
      if (input.provider_id) requireFound(providers.get(input.provider_id), 'Provider');
      const card = input.seed_character_id ? requireFound(characters.get(input.seed_character_id), 'Character') : undefined;
      const book = input.target_lorebook_id ? requireFound(lorebooks.get(input.target_lorebook_id), 'Lorebook') : undefined;
      const current_draft = input.kind === 'character' ? seedDraft(card, recentLore(card?.embedded_lorebook_id, 16))
        : creatorLorebookDraftSchema.parse({ entries: recentLore(book?.id, 24) });
      return c.json(aiCreator.insert({
        owner_user_id: null, kind: input.kind, title: input.title ?? card?.name ?? book?.name ?? (input.kind === 'character' ? '新角色草稿' : '新世界书草稿'),
        target_character_id: card?.id ?? null, target_lorebook_id: book?.id ?? card?.embedded_lorebook_id ?? null,
        language: input.language ?? 'zh', provider_id: input.provider_id ?? null, model_override: input.model_override ?? null,
        with_lorebook: input.with_lorebook ?? true, locked_fields: [], current_draft, status: 'draft',
      }), 201);
    })
    .get('/:id', (c) => {
      c.header('Cache-Control', 'no-store');
      const id = c.req.param('id');
      return c.json({ ...requireFound(aiCreator.detail(id), 'Creator session'), generation_active: active.has(id) });
    })
    .get('/:id/generation', (c) => {
      c.header('Cache-Control', 'no-store');
      const id = c.req.param('id');
      get(id);
      const controller = active.get(id);
      return c.json({ active: Boolean(controller), cancelling: controller?.signal.aborted ?? false });
    })
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const { current_draft, ...fields } = parse(aiCreatorUpdateSessionSchema, await readJson(c));
      const session = get(id);
      idle(id);
      if (fields.provider_id) requireFound(providers.get(fields.provider_id), 'Provider');
      return c.json(aiCreator.update(id, {
        ...fields, ...(current_draft !== undefined && { current_draft: draftFor(session, current_draft) }),
      })!);
    })
    .delete('/:id', (c) => {
      const id = c.req.param('id');
      get(id);
      idle(id);
      aiCreator.remove(id);
      removeCreatorDraftDir(assetRoot, id);
      return c.json({ ok: true });
    })
    .post('/:id/art/prompt', async (c) => {
      const options = parse(creatorDraftArtPromptRequestSchema, await readJson(c));
      return c.json(await describe(get(c.req.param('id')), options, c.req.raw.signal));
    })
    .post('/:id/art/generate', async (c) => {
      const id = c.req.param('id');
      const input = parse(creatorDraftArtGenerateRequestSchema, await readJson(c));
      const result = await generate(id, input, c.req.raw.signal);
      return c.json(result, 201);
    })
    .delete('/:id/art', (c) => {
      const id = c.req.param('id');
      const session = get(id);
      idle(id);
      const updated = aiCreator.update(id, { draft_art_path: null });
      if (session.draft_art_path) removeCreatorDraftArtFile(assetRoot, session.draft_art_path);
      return c.json(updated);
    })
    .post('/:id/revert', async (c) => {
      const id = c.req.param('id');
      const { turnId } = parse(revertInput, await readJson(c));
      get(id);
      idle(id);
      const snapshot = requireFound(aiCreator.snapshot(id, turnId), 'Draft snapshot');
      return c.json(aiCreator.update(id, { current_draft: snapshot })!);
    })
    .post('/:id/apply', (c) => {
      const id = c.req.param('id');
      const session = get(id);
      idle(id);
      return c.json(apply(session));
    })
    .post('/:id/abort', (c) => {
      const id = c.req.param('id');
      get(id);
      active.get(id)?.abort();
      return c.json({ ok: true });
    })
    .post('/:id/turn/stream', async (c) => {
      const id = c.req.param('id');
      const { content, current_draft, ...fields } = parse(aiCreatorTurnStreamRequestSchema, await readJson(c));
      const previous = get(id);
      idle(id);
      const providerId = fields.provider_id === undefined ? previous.provider_id : fields.provider_id;
      const provider = providerId ? requireFound(providers.get(providerId), 'Provider') : providers.getDefault();
      const model = (fields.model_override === undefined ? previous.model_override : fields.model_override) || provider?.default_model;
      if (!provider || !model) throw new ApiError(409, 'PROVIDER_REQUIRED', 'Configure a provider and model first');
      const session = aiCreator.update(id, {
        ...fields, ...(current_draft !== undefined && { current_draft: draftFor(previous, current_draft) }),
      })!;
      const history = aiCreator.history(id, 16);
      const userTurnId = nanoid();
      const assistantTurnId = nanoid();
      const controller = new AbortController();
      const request = c.req.raw.signal;
      const requestId = getRequestId() ?? null;
      active.set(id, controller);
      c.header('X-Accel-Buffering', 'no');
      return streamSSE(c, async (stream) => {
        const streamStarted = performance.now();
        let ttfbMs: number | null = null;
        let streamOk = true;
        let streamErrorCode: string | null = null;
        const disconnect = () => { controller.abort(); stream.abort(); };
        request.addEventListener('abort', disconnect, { once: true });
        stream.onAbort(() => controller.abort());
        if (request.aborted) disconnect();
        const deadline = AbortSignal.timeout(120_000);
        const stopHeartbeat = startSseHeartbeat(() => stream.write(': keepalive\n\n'), controller.signal);
        const emit = async <K extends keyof AiCreatorSseEvents>(event: K, data: AiCreatorSseEvents[K]) => {
          if ((event === 'delta' || event === 'reasoning') && ttfbMs === null) {
            ttfbMs = Math.round(performance.now() - streamStarted);
          }
          if (!stream.aborted) await stream.writeSSE({ event, data: JSON.stringify(data) });
        };
        try {
          await emit('start', { userTurnId, assistantTurnId });
          const generationSignal = AbortSignal.any([controller.signal, deadline]);
          const result = await coCreate({
            adapter: adapters[provider.type], provider, model, session, history, input: content, controller,
            signal: generationSignal, emit,
          });
          // A best-effort repair may return a warning after swallowing its deadline error.
          // User cancellation can save partial prose, but an expired deadline must not apply a patch.
          if (!controller.signal.aborted) generationSignal.throwIfAborted();
          const merged = result.patch && !controller.signal.aborted
            ? mergeDraftPatch(session.current_draft, result.patch, session.locked_fields, session.with_lorebook)
            : { draft: session.current_draft, changedFields: [] };
          const saved = aiCreator.append(id, { id: userTurnId, content }, {
            id: assistantTurnId, content: result.content, changed_fields: merged.changedFields,
            draft_snapshot: controller.signal.aborted || result.warning ? null : merged.draft,
          }, merged.draft)!;
          if (result.patch || result.warning) await emit('draft', { ...merged, warning: result.warning });
          await emit('done', saved);
        } catch (error) {
          if (!controller.signal.aborted) {
            streamOk = false;
            const timedOut = deadline.aborted;
            streamErrorCode = timedOut ? 'AI_ASSIST_TIMEOUT' : 'AI_ASSIST_UPSTREAM';
            const message = timedOut ? '生成超过 120 秒，已停止本轮任务；请稍后重试或分步修改草案' : 'Draft generation failed with the selected provider';
            diagnostics?.recordEvent({
              level: 'error',
              source: 'server_sse',
              request_id: requestId,
              code: streamErrorCode,
              message: error instanceof Error ? error.message : 'Draft generation failed with the selected provider',
              stack: error instanceof Error ? (error.stack ?? null) : null,
              route: c.req.path,
              method: c.req.method,
              status_code: timedOut ? 504 : 502,
              duration_ms: Math.round(performance.now() - streamStarted),
              context: { kind: session.kind, provider_type: provider.type, model },
            });
            await emit('error', { code: streamErrorCode, message });
          }
        } finally {
          stopHeartbeat();
          request.removeEventListener('abort', disconnect);
          active.delete(id);
          diagnostics?.recordMetric({
            kind: 'sse_stream',
            name: 'POST /api/ai-assist/sessions/:id/turn/stream',
            request_id: requestId,
            status_code: streamOk ? 200 : streamErrorCode === 'AI_ASSIST_TIMEOUT' ? 504 : 502,
            ok: streamOk,
            duration_ms: Math.round(performance.now() - streamStarted),
            ttfb_ms: ttfbMs,
            error_code: streamErrorCode,
            meta: {
              kind: session.kind,
              provider_type: provider.type,
              model,
              ...(controller.signal.aborted && { aborted: true }),
            },
          });
        }
      });
    });
}
