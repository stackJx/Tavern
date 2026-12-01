import type { AuthStatus } from '@tavern/shared';
import { apiPath, json, segment, upload } from './client';

export const authStatusEvent = 'tavern:auth-status';
export const announceAuth = (status: AuthStatus) => window.dispatchEvent(new CustomEvent(authStatusEvent, { detail: status }));
export const systemApi = {
  status: (signal?: AbortSignal) => json<AuthStatus>('/auth/status', 'GET', undefined, signal),
  setup: (passcode: string, currentPasscode?: string) => json<AuthStatus>('/auth/setup', 'POST', { passcode, currentPasscode }),
  login: (passcode: string) => json<AuthStatus>('/auth/login', 'POST', { passcode }),
  logout: () => json<AuthStatus>('/auth/logout', 'POST'),
  disable: (passcode: string) => json<AuthStatus>('/auth/disable', 'POST', { passcode }),
  backup: (includeSecrets = false) => apiPath('/backup/export?includeSecrets=' + includeSecrets),
  restore: (file: File) => upload<{ ok: boolean }>('/backup/restore', file),
};
export interface Background { name: string; path: string }
export const backgroundsApi = {
  list: (signal?: AbortSignal) => json<Background[]>('/assets/backgrounds', 'GET', undefined, signal),
  upload: (file: File) => upload<Background>('/assets/backgrounds', file),
  remove: (name: string) => json('/assets/backgrounds/' + segment(name), 'DELETE'),
};

export interface AmbienceAsset { name: string; path: string; label: string }
export const ambienceApi = {
  list: (signal?: AbortSignal) => json<AmbienceAsset[]>('/assets/ambience', 'GET', undefined, signal),
  upload: (file: File) => upload<AmbienceAsset>('/assets/ambience', file),
  remove: (name: string) => json('/assets/ambience/' + segment(name), 'DELETE'),
};
