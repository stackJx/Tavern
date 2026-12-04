import { characterVoiceConfigSchema, imageJobSchema, pacingConfigSchema, visualAnchorMaxLength, visualConfigSchema } from '@tavern/shared';
import { describe, expect, it } from 'vitest';
import { VISUAL_ANCHOR_MAX_LENGTH, defaultPacingConfig, defaultVisualConfig, defaultVoiceConfig, parseImageJob } from '../lib/defaults';

describe('defaults parity with shared schemas', () => {
  it('matches schema defaults', () => {
    expect(defaultPacingConfig()).toEqual(pacingConfigSchema.parse({}));
    expect(defaultVisualConfig()).toEqual(visualConfigSchema.parse({}));
    expect(defaultVoiceConfig()).toEqual(characterVoiceConfigSchema.parse({}));
    expect(VISUAL_ANCHOR_MAX_LENGTH).toBe(visualAnchorMaxLength);
  });

  it('returns fresh objects', () => {
    expect(defaultPacingConfig().avoid_phrases).not.toBe(defaultPacingConfig().avoid_phrases);
  });

  const minimal = { id: 'j1', kind: 'world_art', status: 'queued', dedupe_key: 'k', target_id: 't', target_label: 'T', created_at: 'a', updated_at: 'b' };
  const full = {
    ...minimal, status: 'succeeded', request: { a: 1 }, error_code: null, error_message: 'x', started_at: 's', finished_at: 'f',
    result: { asset_path: 'p', prompt: 'q', fallback: true, swipe_index: 2 },
  };
  const invalid: unknown[] = [
    null, 'x', [], {}, { ...minimal, id: '' }, { ...minimal, kind: 'nope' }, { ...minimal, status: 'done' }, { ...minimal, target_id: '' },
    { ...minimal, dedupe_key: 1 }, { ...minimal, request: [] }, { ...minimal, request: 'x' }, { ...minimal, result: { asset_path: 'p' } },
    { ...minimal, result: { asset_path: 'p', prompt: 'q', swipe_index: -1 } }, { ...minimal, error_code: 5 }, { ...minimal, started_at: 5 },
    { ...minimal, created_at: undefined },
  ];

  it.each([minimal, full])('accepts valid payloads like the schema', (payload) => {
    const expected = imageJobSchema.safeParse(payload);
    expect(expected.success).toBe(true);
    expect(parseImageJob(payload)).toEqual(expected.data);
  });

  it.each(invalid)('rejects invalid payloads like the schema', (payload) => {
    expect(imageJobSchema.safeParse(payload).success).toBe(false);
    expect(parseImageJob(payload)).toBeUndefined();
  });
});
