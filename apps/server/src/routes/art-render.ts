import type { ArtAspectRatio, ArtOutputFormat, ImagePromptDialect } from '@tavern/shared';
import { getRequestId } from '../core/diagnostics/context.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { redactArtText } from '../core/image-gen/character-art.js';
import { defaultNegativePrompt, generateImage, resolvePromptDialect } from '../core/image-gen/index.js';
import type { Fetch } from '../core/providers/adapter.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, requireFound } from './http.js';
import { imageUpstreamContext, toImageUpstreamApiError } from './image-upstream.js';

export interface ArtPromptDescription {
  prompt: string;
  fallback: boolean;
  dialect?: ImagePromptDialect;
  negative_prompt?: string;
  extracted_anchor?: string;
}

export async function renderArt(repos: Repositories, fetcher: Fetch,
  input: { provider_id?: string; prompt?: string; negative_prompt?: string; output_format?: ArtOutputFormat; frame_count?: number; frame_duration_ms?: number }, ratio: ArtAspectRatio, request: AbortSignal,
  describe: (signal: AbortSignal) => Promise<ArtPromptDescription>,
  diagnostics?: DiagnosticsService, rendering?: () => void) {
  const provider = input.provider_id ? requireFound(repos.imageProviders.get(input.provider_id), 'Image provider') : repos.imageProviders.getDefault();
  if (!provider) throw new ApiError(409, 'IMAGE_PROVIDER_REQUIRED', 'Configure an image provider first');
  const timeoutMs = input.output_format === 'gif' ? 120_000 : 90_000;
  const signal = AbortSignal.any([request, AbortSignal.timeout(timeoutMs)]);
  const started = performance.now();
  const requestId = getRequestId() ?? null;
  try {
    const dialect = resolvePromptDialect(provider);
    const description: ArtPromptDescription = input.prompt
      ? {
          prompt: input.prompt,
          fallback: false,
          dialect,
          negative_prompt: input.negative_prompt?.trim() || (dialect === 'booru_tags' ? defaultNegativePrompt(dialect) : undefined),
        }
      : await describe(signal);
    const prompt = redactArtText(repos, description.prompt);
    const negative_prompt = description.negative_prompt ? redactArtText(repos, description.negative_prompt) : undefined;
    signal.throwIfAborted();
    rendering?.();
    const picture = await generateImage(
      fetcher,
      provider,
      prompt,
      ratio,
      signal,
      negative_prompt,
      input.output_format === 'gif'
        ? { outputFormat: 'gif', frameCount: input.frame_count, frameDurationMs: input.frame_duration_ms }
        : undefined,
    );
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
    return {
      ...picture,
      prompt,
      fallback: description.fallback,
      dialect: description.dialect ?? dialect,
      ...(negative_prompt ? { negative_prompt } : {}),
      ...(description.extracted_anchor ? { extracted_anchor: description.extracted_anchor } : {}),
    };
  } catch (error) {
    const failure = toImageUpstreamApiError(error, provider);
    const duration_ms = Math.round(performance.now() - started);
    if (!request.aborted) {
      const { code, status } = failure;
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
          message: failure.message,
          status_code: status,
          duration_ms,
          context: { ...imageUpstreamContext(error, provider), ratio },
        });
      }
    }
    throw failure;
  }
}
