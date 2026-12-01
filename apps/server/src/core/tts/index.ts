import { cleanForSpeech } from '@tavern/shared';
import type { PublicTtsProvider, TtsProvider } from '@tavern/shared';
import { endpoint, fetchUpstream, providerHeaders } from '../providers/adapter.js';
import type { Fetch } from '../providers/adapter.js';

export { cleanForSpeech };
export const ttsDefaults = {
  openai_compatible: { url: 'https://api.openai.com/v1', model: 'tts-1', voice: 'alloy' },
  siliconflow: { url: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/CosyVoice2-0.5B', voice: 'alex' },
  fish_audio: { url: 'https://api.fish.audio/v1', model: '', voice: '' },
  browser: { url: '', model: '', voice: '' },
};
const maxAudioBytes = 16 * 1024 * 1024;

export function publicTtsProvider(provider: TtsProvider): PublicTtsProvider {
  const { api_key, extra_headers: _headers, ...publicFields } = provider;
  const redact = (value: string) => api_key ? value.replaceAll(api_key, '[redacted]') : value;
  return { ...publicFields, name: redact(provider.name), base_url: redact(provider.base_url),
    default_model: redact(provider.default_model), default_voice: redact(provider.default_voice),
    has_api_key: Boolean(api_key), api_key_masked: api_key ? '••••••••' : '' };
}

export function normalizeVoice(provider: TtsProvider, model: string, voice: string) {
  return provider.type === 'siliconflow' && voice && !voice.includes(':') ? model + ':' + voice : voice;
}

export async function requestAudio(
  fetcher: Fetch, provider: TtsProvider, model: string, voice: string, speed: number, text: string, signal: AbortSignal,
) {
  const fish = provider.type === 'fish_audio';
  const headers = providerHeaders(provider, {
    Authorization: provider.api_key ? 'Bearer ' + provider.api_key : '',
    ...(fish && model ? { model } : {}),
  });
  headers.set('Content-Type', 'application/json');
  headers.set('Accept', 'audio/mpeg');
  const url = endpoint(provider.base_url, 'v1', fish ? 'tts' : 'audio/speech', ['audio/speech', 'tts']);
  const body = fish ? { text, reference_id: voice || undefined, format: 'mp3', prosody: { speed } }
    : { model, voice, speed, input: text, response_format: 'mp3' };
  const response = await fetchUpstream(fetcher, url, headers, signal, body);
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if ((type && !['audio/mpeg', 'audio/mp3', 'application/octet-stream'].includes(type))
    || Number(response.headers.get('content-length')) > maxAudioBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Invalid audio response');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing audio');
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxAudioBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Audio exceeds the size limit');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks, length);
  if (length < 3 || (bytes.subarray(0, 3).toString() !== 'ID3' && !(bytes[0] === 255 && (bytes[1] & 224) === 224))
    || (provider.api_key.length >= 8 && bytes.includes(Buffer.from(provider.api_key)))) {
    throw new Error('Invalid MP3 audio');
  }
  return bytes;
}
