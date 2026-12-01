import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContextStore {
  requestId: string;
}

export const requestContext = new AsyncLocalStorage<RequestContextStore>();

/** Return the active HTTP request ID from AsyncLocalStorage, if inside a tracked request. */
export function getRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}
