import { createImageJobRequestSchema, imageJobKindSchema } from '@tavern/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import type { createImageJobRunner } from '../core/image-gen/job-runner.js';
import { ownerId } from '../core/cloud/scope.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, requireFound } from './http.js';

export function imageJobRoutes(repos: Repositories, runner: ReturnType<typeof createImageJobRunner>) {
  const jobs = repos.imageJobs;
  const query = z.object({
    kind: imageJobKindSchema.optional(),
    target_id: z.string().optional(),
    window_minutes: z.coerce.number().int().min(0).max(10080).optional(),
  });
  return new Hono()
    .get('/', (c) => {
      const { kind, target_id, window_minutes } = parse(query, c.req.query());
      return c.json({ jobs: jobs.listRecent({ kind, targetId: target_id, windowMinutes: window_minutes }) });
    })
    .post('/', async (c) =>
      c.json(
        { job: runner.enqueue(parse(createImageJobRequestSchema, await readJson(c)), { ownerUserId: ownerId() }) },
        202,
      ),
    )
    .get('/:id', (c) => c.json({ job: requireFound(jobs.get(c.req.param('id')), 'Image job') }))
    .post('/:id/cancel', (c) => c.json({ job: runner.cancel(c.req.param('id')) }))
    .delete('/:id', (c) => {
      const job = requireFound(jobs.get(c.req.param('id')), 'Image job');
      if (!job.finished_at) throw new ApiError(409, 'IMAGE_JOB_ACTIVE', '请先取消任务');
      jobs.remove(job.id);
      return c.json({ ok: true });
    });
}
