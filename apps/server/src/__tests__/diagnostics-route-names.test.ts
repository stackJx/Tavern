import { expect, test } from 'vitest';
import { normalizeRoute } from '../core/diagnostics/redact.js';

test('distinguishes model discovery from provider ID routes without exposing IDs', () => {
  expect(normalizeRoute('/api/providers/discover')).toBe('/api/providers/discover');
  expect(normalizeRoute('/api/providers/private-provider-id')).toBe('/api/providers/:id');
});
