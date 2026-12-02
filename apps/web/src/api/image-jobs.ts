import type { CreateImageJobRequest, ImageJob, ImageJobKind } from '@tavern/shared';
import { json, segment } from './client';
const path = '/image-jobs';
export const imageJobsApi = {
  list(params: { kind?: ImageJobKind; target_id?: string } = {}) {
    const query = new URLSearchParams(Object.entries(params));
    return json<{ jobs: ImageJob[] }>(path + (query.size ? '?' + query : ''));
  },
  create: (input: CreateImageJobRequest) => json<{ job: ImageJob }>(path, 'POST', input),
  get: (id: string) => json<{ job: ImageJob }>(path + '/' + segment(id)),
  cancel: (id: string) => json<{ job: ImageJob }>(path + '/' + segment(id) + '/cancel', 'POST'),
  remove: (id: string) => json(path + '/' + segment(id), 'DELETE'),
};
