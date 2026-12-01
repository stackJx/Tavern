import type { Preset, SamplerParams } from '@tavern/shared';
import { json, segment } from './client';

type OptionalSamplerField = 'top_k' | 'min_p' | 'presence_penalty' | 'frequency_penalty';
type SamplerPatch = Omit<Partial<SamplerParams>, OptionalSamplerField> & Partial<Record<OptionalSamplerField, number | null>>;
export type PresetPatch = Omit<Partial<Preset>, 'sampler_params'> & { sampler_params?: SamplerPatch };

const path = (id: string) => '/presets/' + segment(id);
export const presetsApi = {
  list: () => json<Preset[]>('/presets'),
  create: (preset: Partial<Preset>) => json<Preset>('/presets', 'POST', preset),
  update: (id: string, preset: PresetPatch) => json<Preset>(path(id), 'PATCH', preset),
  duplicate: (id: string) => json<Preset>(path(id) + '/duplicate', 'POST', {}),
  remove: (id: string) => json(path(id), 'DELETE'),
};
