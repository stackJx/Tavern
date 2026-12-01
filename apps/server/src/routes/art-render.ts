import type { ArtAspectRatio } from '@tavern/shared';
import { getRequestId } from '../core/diagnostics/context.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { redactArtText } from '../core/image-gen/character-art.js';
import { generateImage } from '../core/image-gen/index.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, requireFound } from './http.js';

export async function renderArt(repos: Repositories, fetcher: Fetch,
  input: { provider_id?: string; prompt?: string }, ratio: ArtAspectRatio, request: AbortSignal,
  describe: (signal: AbortSignal) => Promise<{ prompt: string; fallback: boolean }>,
  diagnostics?: DiagnosticsService) {
  const provider = input.provider_id ? requireFound(repos.imageProviders.get(input.provider_id), 'Image provider') : repos.imageProviders.getDefault();
  if (!provider) throw new ApiError(409, 'IMAGE_PROVIDER_REQUIRED', 'Configure an image provider first');
  const signal = AbortSignal.any([request, AbortSignal.timeout(90_000)]);
  const started = performance.now();
  const requestId = getRequestId() ?? null;
  try {
    const description = input.prompt ? { prompt: input.prompt, fallback: false } : await describe(signal);
    const prompt = redactArtText(repos, description.prompt);
    const picture = await generateImage(fetcher, provider, prompt, ratio, signal);
    signal.throwIfAborted();
    diagnostics?.recordMetric({
      kind: 'image_gen',
      name: `renderArt:${provider.type}`,
      request_id: requestId,
      status_code: 200,
      ok: true,
      duration_ms: Math.round(performance.now() - started),
      meta: { provider_type: provider.type, ratio },
    });
    return { ...picture, prompt, fallback: description.fallback };
  } catch (error) {
    const duration_ms = Math.round(performance.now() - started);
    if (!request.aborted) {
      const code = error instanceof ApiError ? error.code : 'IMAGE_UPSTREAM';
      const status = error instanceof ApiError ? error.status : 502;
      diagnostics?.recordMetric({
        kind: 'image_gen',
        name: `renderArt:${provider.type}`,
        request_id: requestId,
        status_code: status,
        ok: false,
        duration_ms,
        error_code: code,
        meta: { provider_type: provider.type, ratio },
      });
      if (!(error instanceof ApiError) || error.status >= 500) {
        diagnostics?.recordEvent({
          level: 'error',
          source: 'server_upstream',
          request_id: requestId,
          code,
          message: error instanceof Error ? error.message : 'Image generation upstream failed',
          stack: error instanceof Error ? (error.stack ?? null) : null,
          status_code: status,
          duration_ms,
          context: { provider_type: provider.type, ratio },
        });
      }
    }
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'IMAGE_UPSTREAM', 'The provider did not return a valid image');
  }
}
