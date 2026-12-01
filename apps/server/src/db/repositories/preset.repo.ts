import { presetSchema } from '@tavern/shared';
import type { Database } from '../connection.js';
import { defaultRecords } from './default-records.js';

export function presetRepository(db: Database) {
  return defaultRecords(db, 'presets', presetSchema, { prompt_blocks: [], sampler_params: {} }, ['is_protected']);
}
