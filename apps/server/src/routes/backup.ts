import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { exportBackup, installBackup, isDiskDatabase, maxBackupBytes, stageBackup, unpackBackup } from '../core/backup/index.js';
import type { LiveDatabase } from '../db/live.js';
import { ApiError, readUpload } from './http.js';

export function backupRoutes(live: LiveDatabase, dataDir: string, checkIdle: () => Promise<() => void>) {
  let restoring = false;
  return new Hono()
    .get('/export', (c) => {
      let result: ReturnType<typeof exportBackup>;
      try { result = exportBackup(live.connection, join(dataDir, 'assets'), c.req.query('includeSecrets') === 'true'); }
      catch { throw new ApiError(400, 'BACKUP_EXPORT_FAILED', 'Could not export a backup within the size limit'); }
      return new Response(new Uint8Array(result.bytes), {
        headers: { 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${result.filename}"` },
      });
    })
    .post('/restore', async (c) => {
      if (restoring) throw new ApiError(409, 'RESTORE_ACTIVE', 'A backup is already being restored');
      if (!isDiskDatabase(live, dataDir)) {
        throw new ApiError(409, 'RESTORE_DISK_REQUIRED', 'Restore requires the disk database');
      }
      restoring = true;
      let release: (() => void) | undefined;
      let stage: string | undefined;
      try {
        const upload = await readUpload(c, maxBackupBytes);
        if (!upload.name.toLowerCase().endsWith('.zip')) throw new ApiError(400, 'INVALID_BACKUP', 'Expected a .zip backup');
        const input = Buffer.from(await upload.arrayBuffer());
        try {
          const files = unpackBackup(input);
          mkdirSync(dataDir, { recursive: true, mode: 0o700 });
          stage = stageBackup(dataDir, files);
        } catch { throw new ApiError(400, 'INVALID_BACKUP', 'ZIP or SQLite validation failed'); }
        release = await checkIdle();
        try { installBackup(live, dataDir, stage); }
        catch { throw new ApiError(500, 'RESTORE_FAILED', 'Could not install the backup'); }
        return c.json({ ok: true });
      } finally {
        release?.();
        restoring = false;
        if (stage) rmSync(stage, { recursive: true, force: true });
      }
    });
}
