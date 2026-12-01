import { createHash } from 'node:crypto';
import { embeddingConfigSchema } from '@tavern/shared';
import type { EmbeddingConfig, PublicEmbeddingConfig } from '@tavern/shared';
import { one, run } from '../../db/connection.js';
import type { Database } from '../../db/connection.js';
import { asRecord, endpoint, fetchUpstream } from '../providers/adapter.js';
import type { Fetch } from '../providers/adapter.js';

export function embeddingSettings(db: Database) {
  return {
    read() {
      const row = one(db, "SELECT value_json FROM app_settings WHERE key = 'embedding_config'");
      try {
        return embeddingConfigSchema.parse(row ? JSON.parse(String(row.value_json)) : {});
      } catch { return embeddingConfigSchema.parse({}); }
    },
    write(config: EmbeddingConfig) {
      run(db, `INSERT INTO app_settings (key, value_json, updated_at) VALUES ('embedding_config', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`, JSON.stringify(config), new Date().toISOString());
    },
  };
}

export function publicEmbedding(config: EmbeddingConfig): PublicEmbeddingConfig {
  const { api_key, ...values } = config;
  const redact = (text: string) => api_key ? text.replaceAll(api_key, '[redacted]') : text;
  return { ...values, base_url: redact(values.base_url), model: redact(values.model), has_api_key: Boolean(api_key),
    api_key_masked: api_key ? '••••••••' : null };
}

export function embeddingModel(config: EmbeddingConfig) {
  return createHash('sha256').update(JSON.stringify([config.type, config.base_url, config.model])).digest('hex');
}

export function unitVector(input: unknown): number[] | undefined {
  if (!Array.isArray(input) || !input.length || input.length > 8192
    || !input.every((value) => typeof value === 'number' && Number.isFinite(value))) return;
  const scale = Math.max(...input.map(Math.abs));
  if (!scale) return;
  const scaled = input.map((value) => value / scale);
  const norm = Math.sqrt(scaled.reduce((sum, value) => sum + value ** 2, 0));
  return scaled.map((value) => value / norm);
}

export const embeddingAvailable = (config: EmbeddingConfig) =>
  Boolean(config.enabled && config.base_url && config.model && (config.type === 'openai_compatible' || config.api_key));

export async function embed(fetcher: Fetch, config: EmbeddingConfig, text: string, query: boolean, cancel?: AbortSignal) {
  if (!embeddingAvailable(config) || !text.trim()) return;
  try {
    const gemini = config.type === 'gemini';
    const model = config.model.replace(/^models\//, '');
    const url = endpoint(config.base_url, gemini ? 'v1beta' : 'v1',
      gemini ? 'models/' + encodeURIComponent(model) + ':embedContent' : 'embeddings', ['embeddings']);
    const headers = new Headers({ 'Content-Type': 'application/json', ...(gemini
      ? { 'x-goog-api-key': config.api_key } : config.api_key ? { Authorization: 'Bearer ' + config.api_key } : {}) });
    const timeout = AbortSignal.timeout(query ? 1100 : 6000);
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    const response = await fetchUpstream(fetcher, url, headers, signal, gemini
      ? { model: 'models/' + model, content: { parts: [{ text }] }, taskType: query ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT' }
      : { model, input: text });
    const reader = response.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let raw = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        raw += decoder.decode(value, { stream: true });
        if (raw.length > 512_000) { await reader.cancel(); return; }
      }
      raw += decoder.decode();
    } finally { reader.releaseLock(); }
    const data = asRecord(JSON.parse(raw));
    return unitVector(gemini ? asRecord(data.embedding).values
      : Array.isArray(data.data) ? asRecord(data.data[0]).embedding : undefined);
  } catch { return undefined; }
}
