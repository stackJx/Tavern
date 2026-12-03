import { randomInt } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { imageModelOptionSchema } from '@tavern/shared';
import type { ArtOutputFormat, GenerateIllustrationRequest, ImageModelOption, ImageProvider, PublicImageProvider } from '@tavern/shared';
import { ApiError } from '../../routes/http.js';
import { validatePng } from '../card-parser/png-chunks.js';
import { asList, asRecord, endpoint, fetchUpstream, providerHeaders, redactUpstreamText } from '../providers/adapter.js';
import type { Fetch } from '../providers/adapter.js';
import { boundedResponse, downloadImage, maxImageBytes } from './download.js';
import { defaultNegativePrompt } from './styles.js';

export { STYLE_PROFILES, defaultNegativePrompt, imageStyles, resolvePromptDialect, stylePromptFor } from './styles.js';
const sizes = { '16:9': [1024, 576], '3:4': [768, 1024], '1:1': [1024, 1024] } as const;

export function publicImageProvider(provider: ImageProvider): PublicImageProvider {
  const { api_key, extra_headers: _headers, ...rest } = provider;
  const safe = (text: string) => api_key ? text.replaceAll(api_key, '[redacted]') : text;
  return { ...rest, name: safe(rest.name), base_url: safe(rest.base_url), default_model: safe(rest.default_model),
    default_style: safe(rest.default_style), has_api_key: Boolean(api_key), api_key_masked: api_key ? '••••••••' : null };
}

export function detectImage(bytes: Buffer): 'png' | 'jpg' | 'webp' | 'gif' {
  if (bytes.length > maxImageBytes || bytes.length < 12) throw new Error('Image response exceeds limits');
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    validatePng(bytes);
    return 'png';
  }
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  const gifHead = bytes.toString('ascii', 0, 6);
  if (gifHead === 'GIF87a' || gifHead === 'GIF89a') return 'gif';
  throw new Error('Provider did not return a supported image');
}

const decodeImage = (data: string) => {
  if (data.length > Math.ceil(maxImageBytes / 3) * 4) throw new Error('Image response exceeds limits');
  return Buffer.from(data, 'base64');
};

function comfyEndpoint(base: string, path: string) {
  const url = new URL(base);
  url.pathname = url.pathname.replace(/\/(?:prompt|view|object_info(?:\/CheckpointLoaderSimple)?)\/?$/, '').replace(/\/+$/, '') + '/' + path;
  return url;
}

async function jsonUpstream(fetcher: Fetch, url: URL, headers: Headers, signal: AbortSignal, body?: object, limit = 22 * 1024 * 1024) {
  const response = await fetchUpstream(fetcher, url, headers, signal, body);
  return asRecord(JSON.parse((await boundedResponse(response, limit)).toString('utf8')));
}

const imageModelPattern = /image|imagen|dall[-_]?e|novelai|flux|stable[-_ ]?diffusion|sdxl|midjourney|(?:^|[-_/])recraft/i;

function imageHeaders(provider: Pick<ImageProvider, 'type' | 'api_key' | 'extra_headers'>) {
  const gemini = provider.type === 'gemini';
  const headers = providerHeaders(provider, provider.api_key ? gemini
    ? { 'x-goog-api-key': provider.api_key } : { Authorization: 'Bearer ' + provider.api_key } : {});
  if (gemini) headers.delete('Authorization');
  return headers;
}

export async function discoverImageModels(fetcher: Fetch,
  provider: Pick<ImageProvider, 'type' | 'base_url' | 'api_key' | 'extra_headers'>, signal: AbortSignal) {
  const { type, base_url } = provider;
  const url = type === 'comfyui' ? comfyEndpoint(base_url, 'object_info/CheckpointLoaderSimple')
    : type === 'gemini' ? endpoint(base_url, 'v1beta', 'models', ['models'])
      : endpoint(base_url, 'v1', 'models', ['images/generations', 'models']);
  const headers = imageHeaders(provider);
  const result = await jsonUpstream(fetcher, url, headers, AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    undefined, 2 * 1024 * 1024);
  const checkpoint = asRecord(asRecord(asRecord(result.CheckpointLoaderSimple).input).required).ckpt_name;
  const candidates = type === 'comfyui' ? asList(asList(checkpoint)[0]).map((id) => ({ id, isImage: true }))
    : type === 'gemini' ? asList(result.models).map((candidate) => {
      const item = asRecord(candidate);
      const id = typeof item.name === 'string' ? item.name.replace(/^models\//, '') : '';
      const isImage = imageModelPattern.test(id) || asList(item.supportedGenerationMethods)
        .some((method) => typeof method === 'string' && /image|imagen/i.test(method));
      return { id, label: item.displayName, isImage };
    }).filter(({ isImage }) => isImage)
    : asList(result.data).map((candidate) => {
      const { id, name, type } = asRecord(candidate);
      return { id, label: typeof name === 'string' && name.trim() ? name : undefined,
        isImage: type === 'image' || (typeof id === 'string' && imageModelPattern.test(id)) };
    });
  const models = new Map<string, ImageModelOption>();
  for (const candidate of candidates) {
    const option = imageModelOptionSchema.safeParse(candidate);
    if (!option.success) continue;
    const { id, label, isImage } = option.data;
    if (redactUpstreamText(id, headers) !== id) continue;
    if (!models.has(id) || isImage) models.set(id, { id, label: label && redactUpstreamText(label, headers), isImage });
  }
  return [...models.values()].sort((a, b) => Number(b.isImage) - Number(a.isImage));
}

async function runComfy(fetcher: Fetch, provider: ImageProvider, prompt: string, width: number, height: number,
  headers: Headers, signal: AbortSignal, negativePrompt?: string) {
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: provider.default_model } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: negativePrompt?.trim() || defaultNegativePrompt('booru_tags'), clip: ['1', 1] } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '5': { class_type: 'KSampler', inputs: {
      model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0],
      seed: randomInt(2 ** 32), steps: 25, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1,
    } },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'Tavern' } },
  };
  const queued = await jsonUpstream(fetcher, comfyEndpoint(provider.base_url, 'prompt'), headers, signal, { prompt: workflow }, 128_000);
  if (typeof queued.prompt_id !== 'string' || !/^[\w-]{1,160}$/.test(queued.prompt_id)) throw new Error('ComfyUI did not accept the job');
  while (!signal.aborted) {
    const row = asRecord((await jsonUpstream(fetcher, comfyEndpoint(provider.base_url, 'history/' + queued.prompt_id), headers, signal, undefined, 512_000))[queued.prompt_id]);
    if (asRecord(row.status).status_str === 'error') throw new Error('ComfyUI generation failed');
    const outputs = Object.values(asRecord(row.outputs)).flatMap((value) => asList(asRecord(value).images));
    const asset = asRecord(outputs[0]);
    if (typeof asset.filename === 'string' && /^[^/\\\x00-\x1f]{1,250}$/.test(asset.filename)) {
      const url = comfyEndpoint(provider.base_url, 'view');
      url.searchParams.set('filename', asset.filename);
      url.searchParams.set('type', 'output');
      if (typeof asset.subfolder === 'string' && asset.subfolder.split('/').every((part) =>
        /^[\w-]*$/.test(part))) url.searchParams.set('subfolder', asset.subfolder);
      return boundedResponse(await fetchUpstream(fetcher, url, headers, signal), maxImageBytes);
    }
    if (asRecord(row.status).completed === true) break;
    await setTimeout(600, undefined, { signal });
  }
  throw new Error('ComfyUI did not return an image');
}

export interface ImageAnimationOptions {
  outputFormat?: ArtOutputFormat;
  frameCount?: number;
  frameDurationMs?: number;
}

export function resolveGifFrameSize(aspectRatio: NonNullable<GenerateIllustrationRequest['aspectRatio']>, frameCount: number): string {
  if (frameCount > 12) {
    return aspectRatio === '1:1' ? '640x640' : aspectRatio === '16:9' ? '768x432' : '512x688';
  }
  return aspectRatio === '1:1' ? '768x768' : aspectRatio === '16:9' ? '896x512' : '576x768';
}

export function resolveOpenAiImageSize(
  aspectRatio: NonNullable<GenerateIllustrationRequest['aspectRatio']>,
  model: string,
): string {
  if (aspectRatio === '1:1') return '1024x1024';
  if (/(?:^|\/)dall-e-3(?:$|[-.])/i.test(model.trim())) {
    return aspectRatio === '16:9' ? '1792x1024' : '1024x1792';
  }
  return aspectRatio === '16:9' ? '1536x1024' : '1024x1536';
}

export async function generateImage(fetcher: Fetch, provider: ImageProvider, text: string,
  aspectRatio: NonNullable<GenerateIllustrationRequest['aspectRatio']>, signal: AbortSignal, negativePrompt?: string, animation?: ImageAnimationOptions) {
  const isGif = animation?.outputFormat === 'gif';
  if (isGif && provider.type !== 'openai_compatible') {
    throw new ApiError(400, 'GIF_UNSUPPORTED_PROVIDER', 'Animated GIF generation requires an OpenAI-compatible GPT image provider');
  }
  const gemini = provider.type === 'gemini';
  const model = provider.default_model.replace(/^models\//, '');
  const headers = imageHeaders(provider);
  headers.set('Content-Type', 'application/json');
  const [width, height] = sizes[aspectRatio];
  let bytes: Buffer;
  if (provider.type === 'comfyui') {
    bytes = await runComfy(fetcher, provider, text, width, height, headers, signal, negativePrompt);
  } else if (gemini) {
    const imagen = /^imagen[-_]/i.test(model);
    const action = imagen ? 'predict' : 'generateContent';
    const result = await jsonUpstream(fetcher, endpoint(provider.base_url, 'v1beta',
      'models/' + encodeURIComponent(model) + ':' + action), headers, signal, imagen
      ? { instances: [{ prompt: text }], parameters: { sampleCount: 1, aspectRatio } }
      : { contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio } } });
    const candidates = asList(result.candidates).flatMap((candidate) => asList(asRecord(asRecord(candidate).content).parts));
    const data = imagen ? asRecord(asList(result.predictions)[0]).bytesBase64Encoded
      : candidates.map((part) => asRecord(asRecord(part).inlineData ?? asRecord(part).inline_data).data).find((value) => typeof value === 'string');
    if (typeof data !== 'string') throw new Error('Gemini did not return an image');
    bytes = decodeImage(data);
  } else {
    const size = resolveOpenAiImageSize(aspectRatio, model);
    const payload = isGif
      ? (() => {
          const frame_count = Math.min(16, Math.max(2, Math.round(animation?.frameCount ?? 9)));
          const frame_duration_ms = Math.min(2000, Math.max(50, Math.round((animation?.frameDurationMs ?? 200) / 10) * 10));
          return {
            model,
            prompt: text,
            size: resolveGifFrameSize(aspectRatio, frame_count),
            n: 1,
            output_format: 'gif',
            frame_count,
            frame_duration_ms,
          };
        })()
      : { model, prompt: text, size, n: 1 };
    const result = await jsonUpstream(fetcher, endpoint(provider.base_url, 'v1', 'images/generations', ['images/generations']), headers, signal, payload);
    const image = asRecord(asList(result.data)[0]);
    if (typeof image.b64_json === 'string') bytes = decodeImage(image.b64_json);
    else if (typeof image.url === 'string') bytes = await downloadImage(fetcher, image.url, provider.base_url, signal);
    else throw new Error('Provider did not return an image');
  }
  if (provider.api_key.length >= 8 && bytes.includes(Buffer.from(provider.api_key))) throw new Error('Image response rejected');
  return { bytes, ext: detectImage(bytes) };
}
export { rewriteImagePrompt } from './prompt-refine.js';
