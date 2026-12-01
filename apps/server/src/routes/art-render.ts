import type { ArtAspectRatio } from '@tavern/shared';
import { redactArtText } from '../core/image-gen/character-art.js';
import { generateImage } from '../core/image-gen/index.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, requireFound } from './http.js';

export async function renderArt(repos: Repositories, fetcher: Fetch,
  input: { provider_id?: string; prompt?: string }, ratio: ArtAspectRatio, request: AbortSignal,
  describe: (signal: AbortSignal) => Promise<{ prompt: string; fallback: boolean }>) {
  const provider = input.provider_id ? requireFound(repos.imageProviders.get(input.provider_id), 'Image provider') : repos.imageProviders.getDefault();
  if (!provider) throw new ApiError(409, 'IMAGE_PROVIDER_REQUIRED', 'Configure an image provider first');
  const signal = AbortSignal.any([request, AbortSignal.timeout(90_000)]);
  try {
    const description = input.prompt ? { prompt: input.prompt, fallback: false } : await describe(signal);
    const prompt = redactArtText(repos, description.prompt);
    const picture = await generateImage(fetcher, provider, prompt, ratio, signal);
    signal.throwIfAborted();
    return { ...picture, prompt, fallback: description.fallback };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'IMAGE_UPSTREAM', 'The provider did not return a valid image');
  }
}
