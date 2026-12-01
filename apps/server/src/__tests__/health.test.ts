import { expect, test } from 'vitest';
import { createApp } from '../app.js';
import { openDatabase } from '../db/connection.js';

test('health reports a working SQLite runtime', async () => {
  const db = openDatabase();
  try {
    const response = await createApp(db).request('/api/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok', version: '0.1.0', sqlite: 'ok', timestamp: expect.any(String) });
  } finally {
    db.close();
  }
});
