import { providerSchema } from '@tavern/shared';
import type { Database } from '../connection.js';
import { defaultRecords } from './default-records.js';

export function providerRepository(db: Database) {
  return defaultRecords(db, 'providers', providerSchema, { models_cache: [], models_meta: [], extra_headers: {}, allowed_models: [] }, ['exposed_to_players']);
}
