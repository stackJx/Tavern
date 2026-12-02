import { cleanForSpeech, supportsTtsInstructions } from '@tavern/shared';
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

export function detectAndNormalizeAudio(bytes: Buffer): { bytes: Buffer; contentType: 'audio/mpeg' | 'audio/wav' } {
  if (bytes.length >= 3 && (bytes.subarray(0, 3).toString('ascii') === 'ID3'
    || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) {
    return { bytes, contentType: 'audio/mpeg' };
  }
  if (bytes.length >= 44 && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WAVE') {
    let normalized = bytes;
    if (bytes.readUInt32LE(4) !== bytes.length - 8) {
      normalized = Buffer.from(bytes);
      normalized.writeUInt32LE(bytes.length - 8, 4);
    }
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const size = bytes.readUInt32LE(offset + 4);
      const remaining = bytes.length - offset - 8;
      if (bytes.subarray(offset, offset + 4).toString('ascii') === 'data') {
        if ((size === 0 && remaining > 0) || size > remaining) {
          if (normalized === bytes) normalized = Buffer.from(bytes);
          normalized.writeUInt32LE(remaining, offset + 4);
        }
        return { bytes: normalized, contentType: 'audio/wav' };
      }
      offset += 8 + size + (size % 2);
    }
  }
  throw new Error('Invalid audio payload');
}

export async function requestAudio(
  fetcher: Fetch, provider: TtsProvider, model: string, voice: string, speed: number, text: string, signal: AbortSignal,
  instructions?: string,
) {
  const fish = provider.type === 'fish_audio';
  const headers = providerHeaders(provider, {
    Authorization: provider.api_key ? 'Bearer ' + provider.api_key : '',
    ...(fish && model ? { model } : {}),
  });
  headers.set('Content-Type', 'application/json');
  const accept = Object.entries(provider.extra_headers).findLast(([name]) => name.toLowerCase() === 'accept')?.[1];
  headers.set('Accept', accept ?? '*/*');
  const url = endpoint(provider.base_url, 'v1', fish ? 'tts' : 'audio/speech', ['audio/speech', 'tts']);
  const body = fish ? { text, reference_id: voice || undefined, format: 'mp3', prosody: { speed } }
    : { model, voice, speed, input: text, response_format: 'mp3',
      ...(instructions?.trim() && supportsTtsInstructions(model) ? { instructions: instructions.trim() } : {}) };
  const response = await fetchUpstream(fetcher, url, headers, signal, body);
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if ((type && !['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'application/octet-stream'].includes(type))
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
  if (provider.api_key.length >= 8 && bytes.includes(Buffer.from(provider.api_key))) {
    throw new Error('Invalid audio payload');
  }
  return detectAndNormalizeAudio(bytes);
}
