import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

export class ApiError extends Error {
  constructor(readonly status: ContentfulStatusCode, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

export function requireFound<T>(value: T | undefined | null, resource: string): T {
  if (value == null) throw new ApiError(404, 'NOT_FOUND', `${resource} not found`);
  return value;
}

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    // Zod issue text can contain an invalid record key supplied by a client.
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request fields', result.error.issues.map(
      ({ code, path }) => ({ code, field: typeof path[0] === 'string' ? path[0] : undefined }),
    ));
  }
  return result.data;
}

export async function readJson(c: Context, optional = false): Promise<unknown> {
  const text = await c.req.text();
  if (!text.trim() && optional) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
}

const objectSchema = z.record(z.string(), z.unknown());
export async function readObject(c: Context, optional = false) {
  return parse(objectSchema, await readJson(c, optional));
}

export async function readUploadForm(c: Context, limit: number): Promise<{ file: File; form: FormData }> {
  // Limit actual wire bytes before multipart parsing as Content-Length may be absent.
  const length = Number(c.req.header('content-length'));
  if (length > limit + 65536) throw new ApiError(400, 'FILE_TOO_LARGE', 'Upload exceeds the size limit');
  const reader = c.req.raw.body?.getReader();
  if (!reader) throw new ApiError(400, 'INVALID_UPLOAD', 'A multipart file is required');
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit + 65536) {
        await reader.cancel();
        throw new ApiError(400, 'FILE_TOO_LARGE', 'Upload exceeds the size limit');
      }
      chunks.push(Buffer.from(value));
    }
    const form = await new Response(Buffer.concat(chunks, size), {
      headers: { 'Content-Type': c.req.header('content-type') ?? '' },
    }).formData();
    const file = form.get('file');
    if (!(file instanceof File)) throw new ApiError(400, 'INVALID_UPLOAD', 'Multipart field file is required');
    if (file.size > limit) throw new ApiError(400, 'FILE_TOO_LARGE', 'Upload exceeds the size limit');
    return { file, form };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'INVALID_UPLOAD', 'Could not read multipart upload');
  } finally {
    reader.releaseLock();
  }
}

export function downloadName(name: string, extension: string) {
  return `attachment; filename="download.${extension}"; filename*=UTF-8''${encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (character) => '%' + character.charCodeAt(0).toString(16))}.${extension}`;
}

export async function readUpload(c: Context, limit: number) {
  return (await readUploadForm(c, limit)).file;
}
