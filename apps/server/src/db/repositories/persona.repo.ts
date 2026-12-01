import { personaSchema } from '@tavern/shared';
import type { Database } from '../connection.js';
import { defaultRecords } from './default-records.js';

export function personaRepository(db: Database) {
  return defaultRecords(db, 'personas', personaSchema, {}, [], true);
}
