import type { CharacterVoiceConfig, ImageJob, PacingConfig, VisualConfig } from '@tavern/shared';

// Zod-free mirrors of shared schema defaults (parity enforced by __tests__/defaults-parity.test.ts).
export const VISUAL_ANCHOR_MAX_LENGTH = 600;

export const defaultPacingConfig = (): PacingConfig => ({
  pacing_mode: 'beat', reply_length: 'medium', anti_godmodding: true, auto_stop_sequences: true, trim_incomplete: true,
  soft_max_tokens: null, vn_paragraph_paging: true, dialogue_density: 'balanced', anti_repetition: true,
  avoid_phrases: [], dialogue_prefill: false,
});

export const defaultVisualConfig = (): VisualConfig => ({
  vn_mode: false, ambience_path: null, ambience_volume: 0.35, background_path: null, background_blur: 6,
  background_dim: 0.68, portrait_mode: 'off', portrait_frame: 'auto', portrait_asset_path: null, auto_expression: false,
});

export const defaultVoiceConfig = (): CharacterVoiceConfig => ({
  enabled: true, tts_provider_id: null, voice_id: '', model: '', speed: 1, speak_mode: 'dialogue_only',
  emotion_mode: 'auto', voice_style: '',
});

const KINDS = ['chat_illustration', 'character_art', 'world_art', 'creator_art'];
const STATUSES = ['queued', 'prompting', 'rendering', 'succeeded', 'failed', 'cancelled'];
const reqStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const str = (v: unknown): v is string => typeof v === 'string';
const nullableStr = (v: unknown) => v === undefined || v === null || str(v);

function validResult(r: unknown): boolean {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = r as Record<string, unknown>;
  if (!str(o.asset_path) || !str(o.prompt)) return false;
  for (const k of ['negative_prompt', 'dialect', 'extracted_anchor', 'target', 'uri']) if (o[k] !== undefined && !str(o[k])) return false;
  for (const k of ['illustration_id', 'entry_id']) if (o[k] !== undefined && !reqStr(o[k])) return false;
  if (o.fallback !== undefined && typeof o.fallback !== 'boolean') return false;
  if (o.swipe_index !== undefined && !(Number.isInteger(o.swipe_index) && (o.swipe_index as number) >= 0)) return false;
  return true;
}

export function parseImageJob(raw: unknown): ImageJob | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (!reqStr(o.id) || !reqStr(o.target_id) || !str(o.dedupe_key) || !str(o.target_label) || !str(o.created_at) || !str(o.updated_at)) return undefined;
  if (!KINDS.includes(o.kind as string) || !STATUSES.includes(o.status as string)) return undefined;
  const request = o.request ?? {};
  if (typeof request !== 'object' || Array.isArray(request)) return undefined;
  if (o.result !== undefined && o.result !== null && !validResult(o.result)) return undefined;
  if (!nullableStr(o.error_code) || !nullableStr(o.error_message) || !nullableStr(o.started_at) || !nullableStr(o.finished_at)) return undefined;
  return {
    ...(o as object), id: o.id, kind: o.kind, status: o.status, dedupe_key: o.dedupe_key, target_id: o.target_id,
    target_label: o.target_label, request, result: o.result ?? null, error_code: o.error_code ?? null,
    error_message: o.error_message ?? null, started_at: o.started_at ?? null, finished_at: o.finished_at ?? null,
    created_at: o.created_at, updated_at: o.updated_at,
  } as ImageJob;
}
