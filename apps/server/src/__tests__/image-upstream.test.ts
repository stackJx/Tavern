import { expect, test } from 'vitest';
import { UpstreamError } from '../core/providers/adapter.js';
import { ApiError } from '../routes/http.js';
import { imageUpstreamContext, toImageUpstreamApiError } from '../routes/image-upstream.js';

const provider = {
  type: 'openai_compatible', api_key: 'private-api-key',
  extra_headers: { 'x-token': 'private-header-token' },
};
const privateMessage = 'private-api-key private-header-token private image prompt';

test.each([
  new DOMException(privateMessage, 'TimeoutError'),
  Object.assign(new Error(privateMessage), { name: 'TimeoutError' }),
])('classifies a local timeout as actionable 504 without exposing local error content', (error) => {
  const failure = toImageUpstreamApiError(error, provider);
  expect(failure).toMatchObject({ status: 504, code: 'IMAGE_UPSTREAM_TIMEOUT' });
  expect(failure.message).toContain('超时');
  expect(failure.message).toContain('重试');
  const context = imageUpstreamContext(error, provider);
  expect(context).toEqual({
    provider_type: 'openai_compatible', error_class: 'timeout',
    upstream_status: undefined, upstream_message: undefined,
  });
  for (const value of [failure.message, JSON.stringify(context)]) {
    expect(value).not.toContain('private');
    expect(value).not.toMatch(/安全|审核|拒绝/);
  }
});

test('distinguishes local abort from timeout and safety rejection', () => {
  const error = new DOMException(privateMessage, 'AbortError');
  const failure = toImageUpstreamApiError(error, provider);
  expect(failure).toMatchObject({ status: 502, code: 'IMAGE_UPSTREAM_ABORTED' });
  expect(failure.message).toContain('重试');
  expect(failure.message).not.toMatch(/超时|安全|审核|拒绝|private/);
  expect(imageUpstreamContext(error, provider)).toMatchObject({ error_class: 'aborted' });
  expect(JSON.stringify(imageUpstreamContext(error, provider))).not.toContain('private');
});

test.each([
  [400, 400, 'IMAGE_UPSTREAM_INVALID'],
  [422, 400, 'IMAGE_UPSTREAM_INVALID'],
  [401, 502, 'IMAGE_UPSTREAM_AUTH'],
  [403, 502, 'IMAGE_UPSTREAM_AUTH'],
  [404, 502, 'IMAGE_UPSTREAM_NOT_FOUND'],
  [429, 429, 'IMAGE_UPSTREAM_RATE_LIMIT'],
  [500, 502, 'IMAGE_UPSTREAM'],
])('preserves upstream HTTP %i handling and credential redaction', (upstream, status, code) => {
  // A provider safety response is still an HTTP rejection, not a local timeout/abort.
  const error = new UpstreamError(upstream, 'Safety policy rejected request: private-api-key private-header-token TimeoutError AbortError');
  error.name = 'TimeoutError';
  const failure = toImageUpstreamApiError(error, provider);
  expect(failure).toMatchObject({ status, code });
  expect(failure.message).toContain('Safety policy rejected request: [redacted] [redacted]');
  const context = imageUpstreamContext(error, provider);
  expect(context).toMatchObject({ error_class: 'http', upstream_status: upstream });
  expect(JSON.stringify(context)).not.toContain('private');
});

test('does not infer a timeout or safety rejection from arbitrary local text', () => {
  const error = Object.assign(new Error(privateMessage + ' TimeoutError safety rejection'), {
    name: privateMessage, cause: new DOMException(privateMessage, 'TimeoutError'),
  });
  expect(toImageUpstreamApiError(error, provider)).toMatchObject({ status: 502, code: 'IMAGE_UPSTREAM' });
  expect(imageUpstreamContext(error, provider)).toEqual({
    provider_type: 'openai_compatible', error_class: 'unknown',
    upstream_status: undefined, upstream_message: undefined,
  });
});

test('preserves explicit API errors even when their name resembles a timeout', () => {
  const error = new ApiError(400, 'EXPLICIT_ERROR', 'Already handled');
  error.name = 'TimeoutError';
  expect(toImageUpstreamApiError(error, provider)).toBe(error);
  expect(imageUpstreamContext(error, provider)).toMatchObject({ error_class: 'api' });
});
