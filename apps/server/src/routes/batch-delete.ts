import type { BatchDeleteResult } from '@tavern/shared';
import { ApiError } from './http.js';

export async function batchDelete(ids: string[], remove: (id: string) => unknown | Promise<unknown>): Promise<BatchDeleteResult> {
  const result: BatchDeleteResult = { deleted_ids: [], skipped: [] };
  for (const id of new Set(ids)) {
    try {
      await remove(id);
      result.deleted_ids.push(id);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      result.skipped.push({ id, code: error.code, message: error.message, details: error.details });
    }
  }
  return result;
}
