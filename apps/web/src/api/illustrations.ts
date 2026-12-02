import type { GenerateIllustrationRequest, ImageModelOption, ImagePromptDialect, ImageProvider, ImageProviderModelDiscovery,
  MessageIllustration, PublicImageProvider } from '@tavern/shared';
import { json, segment } from './client';

const providers = '/image-providers';
const path = (chat: string) => '/chats/' + segment(chat);
const scene = (chat: string, message: string) => path(chat) + '/messages/' + segment(message) + '/illustrate';

export const imageApi = {
  providers: () => json<PublicImageProvider[]>(providers),
  createProvider: (fields: Partial<ImageProvider>) => json<PublicImageProvider>(providers, 'POST', fields),
  updateProvider: (id: string, fields: Partial<ImageProvider>) => json<PublicImageProvider>(providers + '/' + segment(id), 'PATCH', fields),
  removeProvider: (id: string) => json(providers + '/' + segment(id), 'DELETE'),
  discoverModels: (input: ImageProviderModelDiscovery) => json<{ models: ImageModelOption[] }>(providers + '/models', 'POST', input),
  testProvider: (id: string) => json<{ ok: boolean; format: string; bytes: number; durationMs?: number; previewDataUrl?: string }>(
    providers + '/' + segment(id) + '/test', 'POST'),
  prompt: (chat: string, message: string, args: GenerateIllustrationRequest, signal?: AbortSignal) =>
    json<{ prompt: string; changeNote?: string; negativePrompt?: string; dialect?: ImagePromptDialect; style: string; swipeIndex: number }>(
      scene(chat, message) + '/prompt', 'POST', args, signal),
  create: (chat: string, message: string, args: GenerateIllustrationRequest, signal?: AbortSignal) =>
    json<MessageIllustration>(scene(chat, message), 'POST', args, signal),
  remove: (chat: string, id: string) => json(path(chat) + '/illustrations/' + segment(id), 'DELETE'),
};
