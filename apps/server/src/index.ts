import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { openDatabase } from './db/connection.js';
import { migrate } from './db/migrations.js';
import { seed } from './db/seed.js';
import { readEnv } from './env.js';

const { port, host, dataDir } = readEnv();
const db = openDatabase(join(dataDir, 'tavern.db'));
migrate(db);
seed(db);

const webRoot = fileURLToPath(new URL('../../web/dist/', import.meta.url));
const app = createApp(db, dataDir, undefined, webRoot);
const server = serve({
  fetch: app.fetch,
  port,
  hostname: host,
}, ({ port, address }) => {
  console.log(`Tavern listening on http://${address}:${port}`);
});
server.once('close', app.closeDatabase);

process.on('unhandledRejection', (reason) => {
  app.diagnostics.recordEvent({
    level: 'error',
    source: 'server_process',
    code: 'UNHANDLED_REJECTION',
    message: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? (reason.stack ?? null) : null,
  });
});

let shuttingDown = false;
function stopServer() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
}
process.once('SIGINT', stopServer);
process.once('SIGTERM', stopServer);

process.on('uncaughtException', async (error) => {
  app.diagnostics.recordEvent({
    level: 'fatal',
    source: 'server_process',
    code: 'UNCAUGHT_EXCEPTION',
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? (error.stack ?? null) : null,
  });
  if (shuttingDown) return;
  shuttingDown = true;
  try { await app.closeDatabase(); } catch { /* ignore shutdown cleanup failure */ }
  try { server.close(); } catch { /* ignore shutdown cleanup failure */ }
  process.exit(1);
});
