import { AsyncLocalStorage } from 'node:async_hooks';
import { nanoid } from 'nanoid';
import { imageJobSchema, imageJobResultSchema, type CreateImageJobRequest, type ImageJobResult } from '@tavern/shared';
import type { Database } from '../../db/connection.js';
import type { Repositories } from '../../db/repositories/index.js';
import { createCharacterArtService } from '../../routes/character-art.js';
import { createCreatorArtService } from '../../routes/ai-creator.js';
import { createWorldArtService } from '../../routes/world-art.js';
import { createChatIllustrationService } from '../../routes/illustrations.js';
import { ApiError, requireFound } from '../../routes/http.js';
import type { ActiveCreatorStreams } from '../ai-assist/co-creator.js';
import type { DiagnosticsService } from '../diagnostics/index.js';
import type { Fetch } from '../providers/adapter.js';
import type { createAdapters } from '../providers/index.js';
import { createRedactor } from '../diagnostics/redact.js';

type Execute = (signal: AbortSignal, rendering: () => void) => Promise<ImageJobResult>;
interface Work {
  id: string;
  prompting: boolean;
  execute: Execute;
}
interface Dependencies {
  db: Database;
  repos: Repositories;
  root: string;
  adapters: ReturnType<typeof createAdapters>;
  fetcher: Fetch;
  creatorStreams: ActiveCreatorStreams;
  diagnostics: DiagnosticsService;
  quiescing: () => boolean;
  maxConcurrent?: number;
  maxQueued?: number;
  jobTimeoutMs?: number;
}
export function createImageJobRunner({
  db,
  repos,
  root,
  adapters,
  fetcher,
  creatorStreams,
  diagnostics,
  quiescing,
  maxConcurrent = 2,
  maxQueued = 12,
  jobTimeoutMs = 150_000,
}: Dependencies) {
  const jobs = repos.imageJobs;
  const redactor = createRedactor(db);
  const character = createCharacterArtService(db, repos, root, adapters, fetcher, diagnostics);
  const world = createWorldArtService(db, repos, root, adapters, fetcher, diagnostics);
  const creator = createCreatorArtService(repos, adapters, creatorStreams, fetcher, root, diagnostics);
  const chat = createChatIllustrationService(repos, adapters, fetcher, root, diagnostics);
  const waiting: Work[] = [];
  const running = new Map<string, AbortController>();
  let closed = false;
  function recover() {
    jobs.markOrphanedFailed();
    jobs.pruneExpired();
  }
  const jobsAvailable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='image_jobs'").get());
  if (jobsAvailable) recover();
  function prepare(input: CreateImageJobRequest): {
    target_id: string;
    target_label: string;
    dedupe_key: string;
    execute: Execute;
  } {
    switch (input.kind) {
      case 'character_art': {
        const { character_id: id, args } = input;
        character.validate(args.target, args.expression_name);
        return {
          target_id: id,
          target_label: character.get(id).name,
          dedupe_key: `character:${id}:${args.target}:${args.expression_name ?? ''}`,
          execute: async (signal, rendering) => {
            const { asset, character: _card, ...info } = await character.generate(id, args, signal, rendering);
            return { ...asset, ...info };
          },
        };
      }
      case 'world_art': {
        const { lorebook_id: id, args } = input;
        return {
          target_id: id,
          target_label: world.verify(id, args, true).book.name,
          dedupe_key: `world:${id}:${args.target}:${args.entry_id ?? ''}`,
          execute: async (signal, rendering) => {
            const art = await world.generate(id, args, signal, rendering);
            return { ...art, prompt: art.prompt!, target: args.target, entry_id: args.entry_id };
          },
        };
      }
      case 'creator_art': {
        const { session_id: id, args } = input;
        creator.get(id);
        creator.idle(id);
        return {
          target_id: id,
          target_label: creator.get(id).title,
          dedupe_key: 'creator:' + id,
          execute: (signal, rendering) => creator.generate(id, args, signal, rendering, true),
        };
      }
      case 'chat_illustration': {
        const { chat_id: id, message_id: messageId, args } = input;
        const target = chat.target(id, messageId, args);
        const index = target.index;
        const verify = () => {
          const latest = requireFound(repos.chats.getMessage(id, messageId), 'Message');
          if (
            latest.active_swipe_index !== target.message.active_swipe_index ||
            (latest.swipes[index] ?? latest.content) !== target.content
          )
            throw new ApiError(409, 'SWIPE_CHANGED', 'The selected message version changed during generation');
        };
        return {
          target_id: id,
          target_label: target.chat.title,
          dedupe_key: `chat:${id}:${messageId}:${index}`,
          execute: async (signal, rendering) => {
            verify();
            const description =
              input.auto_prompt && !args.prompt
                ? await chat.describe(id, messageId, { ...args, swipeIndex: index }, signal)
                : undefined;
            signal.throwIfAborted();
            verify();
            rendering();
            const art = await chat.generate(id, messageId, { ...args, ...description, swipeIndex: index }, signal);
            return {
              asset_path: art.asset_path,
              prompt: art.prompt_used,
              negative_prompt: description?.negativePrompt ?? args.negativePrompt,
              dialect: description?.dialect,
              illustration_id: art.id,
              swipe_index: index,
            };
          },
        };
      }
    }
  }
  const stamp = () => new Date().toISOString();
  async function run(work: Work) {
    const controller = new AbortController();
    running.set(work.id, controller);
    const timer = setTimeout(() => controller.abort('TIMEOUT'), jobTimeoutMs);
    try {
      jobs.update(work.id, { status: work.prompting ? 'prompting' : 'rendering', started_at: stamp() });
      const result = await work.execute(controller.signal, () => {
        controller.signal.throwIfAborted();
        jobs.update(work.id, { status: 'rendering' });
      });
      if (!closed)
        jobs.update(work.id, { status: 'succeeded', result: imageJobResultSchema.parse(redactor.scrubRecord(imageJobResultSchema.parse(result))), finished_at: stamp() });
    } catch (error) {
      if (!closed) {
        const reason = controller.signal.reason;
        const code =
          reason === 'TIMEOUT'
            ? 'IMAGE_JOB_TIMEOUT'
            : error instanceof ApiError
              ? error.code === 'NOT_FOUND'
                ? 'TARGET_DELETED'
                : error.code
              : 'IMAGE_JOB_FAILED';
        jobs.update(
          work.id,
          reason === 'USER_CANCELLED'
            ? { status: 'cancelled', finished_at: stamp() }
            : {
                status: 'failed',
                error_code: code,
                error_message:
                  reason === 'TIMEOUT'
                    ? '生图任务超时'
                    : error instanceof ApiError
                      ? redactor.scrubString(error.message)
                      : '生图任务失败',
                finished_at: stamp(),
              },
        );
      }
    } finally {
      clearTimeout(timer);
      running.delete(work.id);
      pump();
    }
  }
  function pump() {
    while (!closed && waiting.length && running.size < maxConcurrent) void run(waiting.shift()!);
  }
  function enqueue(input: CreateImageJobRequest, options?: { ownerUserId?: string | null }) {
    if (closed || quiescing()) throw new ApiError(409, 'RESTORE_BUSY', '服务正在切换数据库');
    const providerId = input.kind === 'chat_illustration' ? input.args.providerId : input.args.provider_id;
    if (!(providerId ? repos.imageProviders.get(providerId) : repos.imageProviders.getDefault()))
      throw new ApiError(409, 'IMAGE_PROVIDER_REQUIRED', '请先配置生图服务');
    const { execute, ...target } = prepare(input);
    redactor.invalidate();
    target.dedupe_key = redactor.scrubString(target.dedupe_key);
    const existing = jobs.findActiveByDedupeKey(target.dedupe_key);
    if (existing) throw new ApiError(409, 'IMAGE_JOB_ACTIVE', '已有生图任务', { job: existing });
    if (waiting.length >= maxQueued && running.size >= maxConcurrent)
      throw new ApiError(429, 'IMAGE_JOB_QUEUE_FULL', '生图队列已满');
    const safe = redactor.scrubRecord(input);
    const job = jobs.insert(
      imageJobSchema.parse({
        ...target,
        target_label: redactor.scrubString(target.target_label),
        id: nanoid(),
        kind: input.kind,
        status: 'queued',
        request: safe,
        created_at: stamp(),
        updated_at: stamp(),
      }),
      options?.ownerUserId,
    );
    const context = AsyncLocalStorage.snapshot();
    waiting.push({
      id: job.id,
      prompting: !input.args.prompt && (input.kind !== 'chat_illustration' || input.auto_prompt),
      execute: (s, r) => context(execute, s, r),
    });
    pump();
    return job;
  }
  return {
    enqueue,
    recover,
    get activeCount() {
      return running.size + waiting.length;
    },
    cancel(id: string) {
      const job = requireFound(jobs.get(id), 'Image job');
      if (job.finished_at) return job;
      const idx = waiting.findIndex((work) => work.id === id);
      if (idx >= 0) waiting.splice(idx, 1);
      running.get(id)?.abort('USER_CANCELLED');
      if (idx >= 0 || running.has(id)) jobs.update(id, { status: 'cancelled', finished_at: stamp() });
      return jobs.get(id) ?? job;
    },
    shutdown() {
      closed = true;
      waiting.length = 0;
      for (const controller of running.values()) controller.abort('SERVER_RESTARTED');
      if (jobsAvailable) jobs.markOrphanedFailed();
    },
  };
}
