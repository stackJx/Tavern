import { imageJobSchema, type ImageJob, type ImageJobKind } from '@tavern/shared';
import { all, one, run, type Database, type Row } from '../connection.js';

const active = "status IN ('queued','prompting','rendering')";
const now = () => new Date().toISOString();
function decode(row: Row) {
  return imageJobSchema.parse({
    ...row,
    request: JSON.parse(String(row.request_json)),
    result: JSON.parse(String(row.result_json)),
  });
}

export function imageJobRepository(db: Database) {
  function get(id: string) {
    const row = one(db, 'SELECT * FROM image_jobs WHERE id=?', id);
    return row && decode(row);
  }
  return {
    get,
    insert(job: ImageJob, owner: string | null = null) {
      run(
        db,
        'INSERT INTO image_jobs (id,owner_user_id,kind,status,dedupe_key,target_id,target_label,request_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        job.id,
        owner,
        job.kind,
        job.status,
        job.dedupe_key,
        job.target_id,
        job.target_label,
        JSON.stringify(job.request),
        job.created_at,
        job.updated_at,
      );
      return job;
    },
    update(
      id: string,
      fields: Partial<Pick<ImageJob, 'status' | 'result' | 'started_at' | 'finished_at' | 'error_code' | 'error_message'>>,
    ) {
      const job = get(id);
      if (!job) return;
      const next = { ...job, ...fields };
      run(
        db,
        'UPDATE image_jobs SET status=?, result_json=?, started_at=?, finished_at=?, error_code=?, error_message=?, updated_at=? WHERE id=?',
        next.status,
        JSON.stringify(next.result),
        next.started_at,
        next.finished_at,
        next.error_code,
        next.error_message,
        now(),
        id,
      );
    },
    remove(id: string) {
      run(db, 'DELETE FROM image_jobs WHERE id=?', id);
    },
    findActiveByDedupeKey(key: string) {
      const row = one(db, `SELECT * FROM image_jobs WHERE dedupe_key=? AND ${active}`, key);
      return row && decode(row);
    },
    listRecent({
      kind,
      targetId,
      windowMinutes = 30,
      limit = 200,
    }: { kind?: ImageJobKind; targetId?: string; windowMinutes?: number; limit?: number } = {}) {
      const filter = '(? IS NULL OR kind=?) AND (? IS NULL OR target_id=?)';
      const args = [kind, kind, targetId, targetId];
      return all(
        db,
        `SELECT * FROM image_jobs WHERE ${active} AND ${filter}
        UNION ALL SELECT * FROM (SELECT * FROM image_jobs WHERE NOT (${active}) AND updated_at>=? AND ${filter} ORDER BY created_at DESC LIMIT ?)
        ORDER BY created_at DESC`,
        ...args,
        new Date(Date.now() - windowMinutes * 60000).toISOString(),
        ...args,
        limit,
      ).map(decode);
    },
    markOrphanedFailed() {
      const stamp = now();
      run(
        db,
        `UPDATE image_jobs SET status='failed',error_code='SERVER_RESTARTED',error_message='服务已重启，生图任务已中断',finished_at=?,updated_at=? WHERE ${active}`,
        stamp,
        stamp,
      );
    },
    pruneExpired(days = 7) {
      run(
        db,
        `DELETE FROM image_jobs WHERE NOT (${active}) AND updated_at<?`,
        new Date(Date.now() - days * 86400000).toISOString(),
      );
    },
  };
}
