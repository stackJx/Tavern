import { ttsProviderInputSchema, ttsSynthesizeRequestSchema } from '@tavern/shared';
import { Hono } from 'hono';
import { getRequestId } from '../core/diagnostics/context.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import type { Fetch } from '../core/providers/adapter.js';
import { cleanForSpeech, normalizeVoice, publicTtsProvider, requestAudio, ttsDefaults } from '../core/tts/index.js';
import { audioCache, speechCacheKey } from '../core/tts/cache.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, readObject, requireFound } from './http.js';

function providerUrl(raw: string, fallback: string) {
  try {
    const url = new URL(raw || fallback);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
    return url.toString();
  } catch { throw new ApiError(400, 'INVALID_TTS_URL', 'Provide a valid HTTP or HTTPS TTS base URL'); }
}

export function ttsRoutes(repos: Repositories, cacheDir: string, fetcher: Fetch = fetch, diagnostics?: DiagnosticsService) {
  const providers = repos.ttsProviders;
  const read = (id: string) => requireFound(providers.get(id), 'TTS provider');
  const cached = audioCache(cacheDir);
  const audio = (bytes: Buffer, hit: boolean) => new Response(new Uint8Array(bytes), {
    headers: { 'Content-Type': 'audio/mpeg', 'X-Content-Type-Options': 'nosniff', 'X-TTS-Cache': hit ? 'HIT' : 'MISS', 'Cache-Control': 'no-store' },
  });
  const generate = async (provider: ReturnType<typeof read>, text: string, model: string, chosenVoice: string, speed: number, signal: AbortSignal) => {
    const voice = normalizeVoice(provider, model, chosenVoice);
    const started = performance.now();
    const requestId = getRequestId() ?? null;
    try {
      const result = await cached(speechCacheKey(provider.id, model, voice, speed, text), () =>
        requestAudio(fetcher, provider, model, voice, speed, text, AbortSignal.any([signal, AbortSignal.timeout(60_000)])));
      diagnostics?.recordMetric({
        kind: 'llm_upstream',
        name: `tts.synthesize:${provider.type}`,
        request_id: requestId,
        status_code: 200,
        ok: true,
        duration_ms: Math.round(performance.now() - started),
        meta: { provider_type: provider.type, cache_hit: result.hit },
      });
      return audio(result.bytes, result.hit);
    } catch (error) {
      const duration_ms = Math.round(performance.now() - started);
      if (!signal.aborted) {
        diagnostics?.recordMetric({
          kind: 'llm_upstream',
          name: `tts.synthesize:${provider.type}`,
          request_id: requestId,
          status_code: 502,
          ok: false,
          duration_ms,
          error_code: 'TTS_UPSTREAM',
          meta: { provider_type: provider.type },
        });
        diagnostics?.recordEvent({
          level: 'error',
          source: 'server_upstream',
          request_id: requestId,
          code: 'TTS_UPSTREAM',
          message: error instanceof Error ? error.message : 'TTS audio synthesis failed',
          stack: error instanceof Error ? (error.stack ?? null) : null,
          route: '/api/tts/synthesize',
          method: 'POST',
          status_code: 502,
          duration_ms,
          context: { provider_type: provider.type },
        });
      }
      throw new ApiError(502, 'TTS_UPSTREAM', 'Could not synthesize audio with the selected provider');
    }
  };

  return new Hono()
    .use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); })
    .get('/providers', (c) => c.json(providers.list().map(publicTtsProvider)))
    .post('/providers', async (c) => {
      const fields = parse(ttsProviderInputSchema, await readJson(c));
      const defaults = ttsDefaults[fields.type];
      const browser = fields.type === 'browser';
      const provider = providers.insert({
        ...fields, base_url: browser ? '' : providerUrl(fields.base_url, defaults.url),
        api_key: browser ? '' : fields.api_key, extra_headers: browser ? {} : fields.extra_headers,
        default_model: fields.default_model || defaults.model, default_voice: fields.default_voice || defaults.voice,
      });
      diagnostics?.invalidateSecrets();
      return c.json(publicTtsProvider(provider), 201);
    })
    .patch('/providers/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      const current = read(id);
      const typeChanged = input.type !== undefined && input.type !== current.type;
      const fields = parse(ttsProviderInputSchema, {
        ...current, ...(typeChanged && { base_url: '', default_model: '', default_voice: '' }), ...input, api_key: input.api_key ?? '',
      });
      const defaults = ttsDefaults[fields.type];
      const browser = fields.type === 'browser';
      const base_url = browser ? '' : providerUrl(fields.base_url, defaults.url);
      const reuse = !typeChanged && (browser || new URL(current.base_url).origin === new URL(base_url).origin);
      const api_key = browser ? '' : input.api_key !== undefined ? fields.api_key : reuse ? current.api_key : '';
      const extra_headers = browser || (!reuse && input.extra_headers === undefined) ? {} : fields.extra_headers;
      const provider = requireFound(providers.update(id, { ...fields, base_url, api_key, extra_headers,
        default_model: fields.default_model || defaults.model, default_voice: fields.default_voice || defaults.voice,
      }), 'TTS provider');
      diagnostics?.invalidateSecrets();
      return c.json(publicTtsProvider(provider));
    })
    .delete('/providers/:id', (c) => {
      requireFound(providers.remove(c.req.param('id')) ? true : undefined, 'TTS provider');
      diagnostics?.invalidateSecrets();
      return c.json({ ok: true });
    })
    .post('/providers/:id/test', async (c) => {
      const provider = read(c.req.param('id'));
      if (provider.type === 'browser') return c.json({ browser: true });
      const started = performance.now();
      const requestId = getRequestId() ?? null;
      try {
        const bytes = await requestAudio(fetcher, provider, provider.default_model,
          normalizeVoice(provider, provider.default_model, provider.default_voice), 1, '欢迎来到 AI 酒馆。', c.req.raw.signal.aborted
            ? c.req.raw.signal : AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(30_000)]));
        diagnostics?.recordMetric({
          kind: 'llm_upstream',
          name: `tts.test:${provider.type}`,
          request_id: requestId,
          status_code: 200,
          ok: true,
          duration_ms: Math.round(performance.now() - started),
          meta: { provider_type: provider.type },
        });
        return audio(bytes, false);
      } catch (error) {
        const duration_ms = Math.round(performance.now() - started);
        if (!c.req.raw.signal.aborted) {
          diagnostics?.recordMetric({
            kind: 'llm_upstream',
            name: `tts.test:${provider.type}`,
            request_id: requestId,
            status_code: 502,
            ok: false,
            duration_ms,
            error_code: 'TTS_UPSTREAM',
            meta: { provider_type: provider.type },
          });
          diagnostics?.recordEvent({
            level: 'error',
            source: 'server_upstream',
            request_id: requestId,
            code: 'TTS_UPSTREAM',
            message: error instanceof Error ? error.message : 'TTS provider test failed',
            stack: error instanceof Error ? (error.stack ?? null) : null,
            route: c.req.path,
            method: c.req.method,
            status_code: 502,
            duration_ms,
            context: { provider_type: provider.type },
          });
        }
        throw new ApiError(502, 'TTS_UPSTREAM', 'The selected provider did not return playable audio');
      }
    })
    .post('/synthesize', async (c) => {
      const input = parse(ttsSynthesizeRequestSchema, await readJson(c));
      const chat = input.chatId ? requireFound(repos.chats.get(input.chatId), 'Chat') : undefined;
      if (input.messageId && !chat) throw new ApiError(400, 'CHAT_REQUIRED', 'Provide the conversation ID with a message ID');
      const message = chat && input.messageId ? requireFound(repos.chats.getMessage(chat.id, input.messageId), 'Message') : undefined;
      const characterId = message ? message.speaker_character_id ?? chat?.character_id : input.characterId ?? chat?.character_id;
      const voiceConfig = characterId && repos.characters.get(characterId)?.voice_config || undefined;
      if (voiceConfig?.enabled === false) throw new ApiError(409, 'VOICE_DISABLED', 'This character has disabled speech');
      const text = cleanForSpeech(input.text, input.speak_mode ?? voiceConfig?.speak_mode);
      if (!text) throw new ApiError(400, 'EMPTY_SPEECH_TEXT', 'There is no text to read');
      const bound = voiceConfig?.tts_provider_id ? providers.get(voiceConfig.tts_provider_id) : undefined;
      const provider = input.providerId ? read(input.providerId) : bound ?? providers.getDefault();
      if (!provider) throw new ApiError(409, 'TTS_PROVIDER_REQUIRED', 'Configure a TTS provider first');
      const voiceOverrides = !voiceConfig?.tts_provider_id || voiceConfig.tts_provider_id === provider.id ? voiceConfig : undefined;
      const model = voiceOverrides?.model || provider.default_model;
      const voice = input.voice || voiceOverrides?.voice_id || provider.default_voice;
      const speed = input.speed ?? voiceConfig?.speed ?? 1;
      if (provider.type === 'browser') return c.json({ browser: true, text, voice, speed });
      return generate(provider, text, model, voice, speed, c.req.raw.signal);
    });
}
