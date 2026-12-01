import type { PublicUser } from '@tavern/shared';
import { nanoid } from 'nanoid';
import { one, run, transaction } from '../../db/connection.js';
import { ApiError } from '../../routes/http.js';
import type { Accounts } from './accounts.js';

const today = () => new Date().toISOString().slice(0, 10);

export function audit(accounts: Accounts, event: string, ip: string, userId?: string, target?: string, detail: Record<string, unknown> = {}) {
  run(accounts.db, `INSERT INTO security_audit_logs (id,user_id,ip,event_type,target_id,detail_json,created_at) VALUES (?,?,?,?,?,?,?)`,
    nanoid(), userId, ip, event, target, JSON.stringify(detail), new Date().toISOString());
}

export function createQuota(accounts: Accounts) {
  const locked = new Set<string>();
  function status(user: PublicUser, date = today()) {
    const use = one(accounts.db, 'SELECT * FROM user_usage_daily WHERE user_id = ? AND date_utc = ?', user.id, date);
    const settings = accounts.settings();
    return {
      date_utc: date, messages_used: Number(use?.message_count ?? 0),
      tokens_used: Number(use?.prompt_tokens ?? 0) + Number(use?.completion_tokens ?? 0),
      daily_message_limit: user.daily_message_limit ?? settings.default_daily_message_limit,
      daily_token_limit: user.daily_token_limit ?? settings.default_daily_token_limit,
    };
  }
  function enter(user: PublicUser, ip: string, chatId: string) {
    if (user.role !== 'player') return;
    const quota = status(user);
    const reject = () => {
      audit(accounts, 'quota_exceeded', ip, user.id, chatId);
      throw new ApiError(429, 'QUOTA_EXCEEDED', 'Daily conversation quota exceeded');
    };
    if (quota.messages_used >= quota.daily_message_limit || quota.tokens_used >= quota.daily_token_limit) reject();
    if (locked.has(user.id)) throw new ApiError(409, 'USER_GENERATION_ACTIVE', 'One generation per account may run at a time');
    locked.add(user.id);
    let prompt = 0, completion = 0, attempts = 0;
    let live = true;
    return {
      allowance(promptEstimate: number) {
        const remaining = quota.daily_token_limit - quota.tokens_used - prompt - completion - promptEstimate;
        if (remaining < 1) reject();
        return remaining;
      },
      add(input: number, output: number) {
        attempts++;
        prompt += Math.max(0, Math.min(100_000_000, Math.trunc(input) || 0));
        completion += Math.max(0, Math.min(100_000_000, Math.trunc(output) || 0));
      },
      close() {
        if (!live) return;
        live = false;
        try {
          if (attempts) transaction(accounts.db, () => run(accounts.db, `INSERT INTO user_usage_daily
          (user_id,date_utc,message_count,prompt_tokens,completion_tokens) VALUES (?,?,1,?,?)
          ON CONFLICT (user_id,date_utc) DO UPDATE SET message_count=message_count+1,
          prompt_tokens=prompt_tokens+excluded.prompt_tokens,completion_tokens=completion_tokens+excluded.completion_tokens`,
          user.id, quota.date_utc, prompt, completion));
        } finally { locked.delete(user.id); }
      },
    };
  }
  return { status, enter };
}
export type Quota = ReturnType<typeof createQuota>;
