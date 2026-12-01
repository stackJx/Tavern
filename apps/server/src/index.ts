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
