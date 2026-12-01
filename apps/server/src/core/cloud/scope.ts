import { AsyncLocalStorage } from 'node:async_hooks';
import type { PublicUser } from '@tavern/shared';

export const cloudScope = new AsyncLocalStorage<{ user: PublicUser; ip: string }>();
export const ownerId = () => cloudScope.getStore()?.user.id;
