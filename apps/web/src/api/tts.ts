import type { PublicTtsProvider, TtsProvider, TtsSynthesizeRequest } from '@tavern/shared';
import { json, request, segment } from './client';

type TtsFields = Partial<Omit<TtsProvider, 'id' | 'created_at' | 'updated_at'>>;
const providers = '/tts/providers';
export const ttsApi = {
  list: () => json<PublicTtsProvider[]>(providers),
  create: (fields: TtsFields) => json<PublicTtsProvider>(providers, 'POST', fields),
  update: (id: string, fields: TtsFields) => json<PublicTtsProvider>(providers + '/' + segment(id), 'PATCH', fields),
  remove: (id: string) => json(providers + '/' + segment(id), 'DELETE'),
  test: (id: string) => request(providers + '/' + segment(id) + '/test', 'POST'),
  synthesize: (input: TtsSynthesizeRequest, signal: AbortSignal) => request('/tts/synthesize', 'POST', input, signal),
};
