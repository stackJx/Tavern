import type { CloudSettings, PlayerModelOption, PublicUser, QuotaStatus } from '@tavern/shared';
import { json, segment } from './client';

export interface AccountStatus { mode: 'local' | 'cloud'; needsAdminSetup: boolean; user: PublicUser | null; quota: QuotaStatus | null }
export type UserWithUsage = PublicUser & { quota: QuotaStatus };
export interface Invite { code: string; created_by: string; created_at: string; max_uses: number; used_count: number; expires_at: string | null; note: string }
export interface Audit { id: string; user_id: string | null; ip: string; event_type: string; target_id: string | null; created_at: string }
const auth = '/auth/';
export const accountApi = {
  me: (signal?: AbortSignal) => json<AccountStatus>(auth + 'me', 'GET', undefined, signal),
  enter: (mode: 'login' | 'register' | 'setup-admin', data: object) => json<AccountStatus>(auth + mode, 'POST', data),
  logout: () => json<AccountStatus>(auth + 'logout', 'POST'),
  quota: () => json<QuotaStatus>(auth + 'quota'),
  models: () => json<PlayerModelOption[]>('/models/available'),
};
const admin = '/admin/';
export const adminApi = {
  users: () => json<UserWithUsage[]>(admin + 'users'),
  changeUser: (id: string, fields: Partial<Pick<PublicUser, 'status' | 'daily_message_limit' | 'daily_token_limit'>>) =>
    json<UserWithUsage>(admin + 'users/' + segment(id), 'PATCH', fields),
  invites: () => json<Invite[]>(admin + 'invites'),
  createInvite: (fields: Pick<Invite, 'max_uses' | 'expires_at' | 'note'>) => json<Invite>(admin + 'invites', 'POST', fields),
  removeInvite: (code: string) => json(admin + 'invites/' + segment(code), 'DELETE'),
  audit: (page: number) => json<{ items: Audit[]; page: number; pageSize: number; total: number }>(admin + 'audit-logs?page=' + page),
  settings: () => json<CloudSettings>(admin + 'settings'),
  saveSettings: (fields: CloudSettings) => json<CloudSettings>(admin + 'settings', 'PUT', fields),
};
