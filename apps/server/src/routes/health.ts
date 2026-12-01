import { TAVERN_VERSION } from '@tavern/shared';
import { Hono } from 'hono';

export function healthRoutes(checkDatabase: () => void) {
  return new Hono().get('/', (c) => {
    checkDatabase();
    return c.json({ status: 'ok', version: TAVERN_VERSION, sqlite: 'ok', timestamp: new Date().toISOString() });
  });
}
