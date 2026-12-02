import type { ImageProvider } from '@tavern/shared';
import { UpstreamError } from '../core/providers/adapter.js';
import { ApiError } from './http.js';

type ImageCredentials = Pick<ImageProvider, 'api_key'> & Partial<Pick<ImageProvider, 'extra_headers'>>;

export function redact(provider: ImageCredentials, text: string) {
  const secrets = [provider.api_key, ...Object.values(provider.extra_headers ?? {})]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  for (const secret of secrets) text = text.replaceAll(secret, '[redacted]');
  return text;
}

export function imageUpstreamContext(error: unknown, provider: ImageCredentials & { type: string }) {
  return {
    provider_type: provider.type,
    upstream_status: error instanceof UpstreamError ? error.status : undefined,
    upstream_message: error instanceof UpstreamError && error.detail ? redact(provider, error.detail) : undefined,
  };
}

export function toImageUpstreamApiError(error: unknown, provider: ImageCredentials) {
  if (error instanceof ApiError) return error;
  const status = error instanceof UpstreamError ? error.status : undefined;
  const detail = error instanceof UpstreamError && error.detail ? redact(provider, error.detail) : '';
  if (status === 400 || status === 422) return new ApiError(400, 'IMAGE_UPSTREAM_INVALID',
    detail ? `生图参数或模型被上游拒绝：${detail}` : '生图参数或模型不被上游支持');
  if (status === 401 || status === 403) return new ApiError(502, 'IMAGE_UPSTREAM_AUTH',
    detail ? `生图服务鉴权失败或额度不足：${detail}` : '生图服务鉴权失败或额度不足');
  if (status === 404) return new ApiError(502, 'IMAGE_UPSTREAM_NOT_FOUND',
    detail ? `生图接口地址或模型不存在：${detail}` : '生图接口地址或模型不存在');
  if (status === 429) return new ApiError(429, 'IMAGE_UPSTREAM_RATE_LIMIT',
    detail ? `生图服务请求过于频繁：${detail}` : '生图服务请求过于频繁，请稍后再试');
  return new ApiError(502, 'IMAGE_UPSTREAM', detail ? `生图上游异常：${detail}` : 'The provider did not return a valid image');
}
