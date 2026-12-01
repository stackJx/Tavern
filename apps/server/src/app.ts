import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { getCookie } from 'hono/cookie';
import { Hono } from 'hono';
import type { ActiveSummaries } from './core/memory/index.js';
import { loadAuth, sessionCookie, verifySession } from './core/auth/index.js';
import { initializeCloud } from './core/cloud/accounts.js';
import { adminRoutes, cloudAuthRoutes } from './routes/cloud.js';
import { audit, createQuota } from './core/cloud/quota.js';
import { cloudSession } from './core/cloud/session.js';
import { playerModels, playerRouteAllowed } from './core/shield/sanitize.js';
import { cloudScope } from './core/cloud/scope.js';
import { externalOrigin, requestIp } from './core/proxy.js';
import { backgroundWork } from './core/background-work.js';
import { createVault } from './core/vault/index.js';
import { embeddingRoutes, vaultRoutes } from './routes/vault.js';
import { createAdapters } from './core/providers/index.js';
import type { Fetch } from './core/providers/adapter.js';
import { one } from './db/connection.js';
import type { Database } from './db/connection.js';
import { createRepositories } from './db/repositories/index.js';
import { liveDatabase } from './db/live.js';
import { readEnv } from './env.js';
import type { ActiveCreatorStreams } from './core/ai-assist/co-creator.js';
import { aiCreatorRoutes } from './routes/ai-creator.js';
import { aiAssistRoutes } from './routes/ai-assist.js';
import { ttsRoutes } from './routes/tts.js';
import { authRoutes } from './routes/auth.js';
import { backupRoutes } from './routes/backup.js';
import { imageProviderRoutes } from './routes/illustrations.js';
import { assetRoutes } from './routes/assets.js';
import { characterRoutes } from './routes/characters.js';
import { chatRoutes, requireIdle } from './routes/chats.js';
import type { ActiveGenerations } from './routes/chats.js';
import { providerRoutes } from './routes/providers.js';
import { personaRoutes } from './routes/personas.js';
import { regexRoutes } from './routes/regex.js';
import { presetRoutes } from './routes/presets.js';
import { healthRoutes } from './routes/health.js';
import { lorebookRoutes } from './routes/lorebooks.js';
import { ApiError } from './routes/http.js';

export function createApp(db: Database, dataDir = readEnv().dataDir, fetcher?: Fetch, webRoot?: string, config = readEnv()) {
  const app = new Hono();
  const live = liveDatabase(db);
  db = live.connection;
  let apiRequests = 0;
  let quiescing = false;
  const background = backgroundWork();
  const repos = createRepositories(db);
  const assetRoot = join(dataDir, 'assets');
  const active: ActiveGenerations = new Map();
  const creatorStreams: ActiveCreatorStreams = new Map();
  const summaries: ActiveSummaries = new Map();
  const adapters = createAdapters(fetcher);
  const vault = createVault(db, fetcher, background);
  const cloud = config.mode === 'cloud' ? initializeCloud(db, config.adminUsername, config.adminPassword) : undefined;
  const session = cloud && cloudSession(cloud, config);
  const quota = cloud && createQuota(cloud);
  app.use('/api/*', async (c, next) => {
    if (quiescing) throw new ApiError(409, 'RESTORE_BUSY', 'Backup restore is preparing to switch databases');
    apiRequests++;
    try {
      const path = c.req.path;
      const origin = c.req.header('origin');
      if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && origin && origin !== externalOrigin(c, config.trustProxy)) {
        throw new ApiError(403, 'INVALID_ORIGIN', 'This request must come from the Tavern interface');
      }
      if (cloud && session) {
        c.header('Cache-Control', 'no-store');
        if ((c.req.method === 'GET' && path === '/api/health') || path.startsWith('/api/auth/')) {
          await next();
          return;
        }
        const user = session.read(c);
        if (!user) throw new ApiError(401, 'AUTH_REQUIRED', 'Sign in to continue');
        if (user.status === 'disabled') throw new ApiError(403, 'ACCOUNT_DISABLED', 'This account is disabled');
        const ip = requestIp(c, config.trustProxy);
        const chatMatch = /^\/api\/(?:chats|assets\/illustrations)\/([^/]+)/.exec(path);
        const personaMatch = /^\/api\/(?:personas|assets\/personas)\/([^/]+)/.exec(path);
        return await cloudScope.run({ user, ip }, async () => {
          const scopeId = (match: RegExpExecArray) => {
            try { return decodeURIComponent(match[1]); } catch { return ''; }
          };
          const requested = chatMatch && path !== '/api/chats/import' ? repos.chats.get(scopeId(chatMatch)) : undefined;
          if ((chatMatch && path !== '/api/chats/import' && (!requested || (user.role === 'player' && !repos.characters.get(requested.character_id)?.is_published)))
            || (personaMatch && !repos.personas.get(scopeId(personaMatch)))) {
            audit(cloud, 'unauthorized_access', ip, user.id, undefined, { resource: chatMatch ? 'chat' : 'persona' });
            throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
          }
          if (user.role === 'player') {
            if (!playerRouteAllowed(path, c.req.method)) throw new ApiError(403, 'FORBIDDEN', 'Administrator access required');
            if (path === '/api/presets') return c.json(repos.presets.list().map(({ id, name, description, is_default }) => ({ id, name, description, is_default })));
          }
          await next();
          c.res.headers.set('Cache-Control', 'no-store');
        });
      }
      if ((c.req.method === 'GET' && path === '/api/health') || path.startsWith('/api/auth/')) {
        await next();
        return;
      }
      const lock = loadAuth(db);
      if (lock?.enabled && !verifySession(lock, getCookie(c, sessionCookie))) {
        return c.json({ error: { code: 'AUTH_REQUIRED', message: 'Access passcode required' } }, 401, { 'Cache-Control': 'no-store' });
      }
      await next();
      if (lock?.enabled) c.res.headers.set('Cache-Control', 'no-store');
    } finally { apiRequests--; }
  });
  app.route('/api/ai-assist/sessions', aiCreatorRoutes(db, repos, adapters, creatorStreams));
  app.route('/api/ai-assist', aiAssistRoutes(repos, adapters));
  app.route('/api/vault', vaultRoutes(repos, vault));
  app.route('/api/settings/embedding', embeddingRoutes(vault));
  app.route('/api/image-providers', imageProviderRoutes(repos, fetcher ?? fetch));
  app.route('/api/tts', ttsRoutes(repos, join(dataDir, 'cache', 'tts'), fetcher));
  if (cloud && session && quota) {
    app.route('/api/auth', cloudAuthRoutes(cloud, session, quota, config.trustProxy));
    app.route('/api/admin', adminRoutes(cloud, quota));
    app.get('/api/models/available', (c) => c.json(playerModels(repos.providers.list())));
  } else {
    app.get('/api/auth/me', (c) => c.json({ mode: 'local', needsAdminSetup: false, user: null, quota: null }, 200, { 'Cache-Control': 'no-store' }));
    app.route('/api/auth', authRoutes(db, config.trustProxy));
  }
  app.route('/api/backup', backupRoutes(live, dataDir, async () => {
    if (apiRequests > 1 || active.size || summaries.size || creatorStreams.size) {
      throw new ApiError(409, 'RESTORE_BUSY', 'Wait for active requests and generation before restoring a backup');
    }
    quiescing = true;
    const release = () => { quiescing = false; background.resume(); };
    vault.clearQueue();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([background.pause(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ApiError(409, 'RESTORE_BUSY', 'Wait for background tasks to stop')), 1500);
      })]);
      return release;
    } catch (error) { release(); throw error; }
    finally { clearTimeout(timer); }
  }));
  app.route('/api/health', healthRoutes(() => { one(db, 'SELECT 1'); }));
  app.route('/api/characters', characterRoutes(db, repos, assetRoot, (id) => {
    if (repos.chats.participants.roomsFor(id).length) {
      throw new ApiError(409, 'CHARACTER_IN_GROUP', 'Remove this character from group conversations before deleting it');
    }
    const user = cloudScope.getStore()?.user;
    if (user && one(db, 'SELECT 1 FROM chats WHERE character_id = ? AND owner_user_id IS NOT ? LIMIT 1', id, user.id)) {
      throw new ApiError(409, 'CHARACTER_IN_USE', 'Unpublish characters that are in use by another account');
    }
    const affected = repos.chats.list(id);
    for (const chat of affected) requireIdle(active, chat.id);
    for (const chat of affected) summaries.get(chat.id)?.abort();
  }));
  app.route('/api/lorebooks', lorebookRoutes(db, repos));
  app.route('/api/presets', presetRoutes(db, repos));
  app.route('/api/personas', personaRoutes(db, repos, assetRoot));
  app.route('/api/providers', providerRoutes(db, repos, adapters));
  app.route('/api/regex', regexRoutes(db, repos));
  app.route('/api/chats', chatRoutes(db, repos, adapters, active, summaries, vault, fetcher ?? fetch, assetRoot, background, quota, cloud));
  app.route('/api/assets', assetRoutes(repos, assetRoot));
  if (webRoot && existsSync(join(webRoot, 'index.html'))) {
    const serveFile = serveStatic({ root: webRoot });
    const serveIndex = serveStatic({ root: webRoot, path: 'index.html' });
    app.use('*', async (c, next) => {
      const path = c.req.path;
      if (path === '/api' || path.startsWith('/api/') || !['GET', 'HEAD'].includes(c.req.method)) return next();
      const staticFile = await serveFile(c, async () => {});
      if (staticFile) {
        staticFile.headers.set('X-Content-Type-Options', 'nosniff');
        staticFile.headers.set('Cache-Control', /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(path)
          ? 'public, max-age=31536000, immutable' : 'no-cache');
        return staticFile;
      }
      if (extname(path) || path.startsWith('/assets/') || path.split('/').some((part) => part.startsWith('.'))) return next();
      const index = await serveIndex(c, async () => {});
      if (!index) return next();
      index.headers.set('Cache-Control', 'no-cache');
      return index;
    });
  }
  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }, 404));
  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { code: error.code, message: error.message, details: error.details } }, error.status);
    }
    return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } }, 500);
  });
  return Object.assign(app, { closeDatabase: () => { vault.clearQueue(); void background.pause(); live.current().close(); } });
}
