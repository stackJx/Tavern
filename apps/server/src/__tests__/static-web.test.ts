import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createApp } from '../app.js';
import { openDatabase } from '../db/connection.js';

test('production static files and client routes coexist with real API 404s', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tavern-static-'));
  const db = openDatabase();
  try {
    const assets = join(directory, 'assets');
    await mkdir(assets);
    await writeFile(join(directory, 'index.html'), '<!doctype html><title>AI 酒馆</title>');
    await writeFile(join(assets, 'index-aBcD1234.js'), 'void 0;');
    const app = createApp(db, directory, undefined, directory);
    for (const url of ['/', '/characters/fictional', '/chats/fictional']) {
      const response = await app.request(url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/^text\/html/);
      expect(response.headers.get('cache-control')).toBe('no-cache');
      expect(await response.text()).toContain('AI 酒馆');
    }
    const script = await app.request('/assets/index-aBcD1234.js');
    expect(script.headers.get('cache-control')).toContain('immutable');
    expect(await script.text()).toBe('void 0;');
    expect((await app.request('/api/health')).status).toBe(200);
    for (const path of ['/api', '/api/missing', '/assets/missing.js']) {
      const response = await app.request(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
    expect((await app.request('/chats/fictional', { method: 'POST' })).status).toBe(404);
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
