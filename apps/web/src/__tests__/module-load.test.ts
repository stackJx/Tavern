import { expect, test } from 'vitest';
import { isModuleLoadError } from '../lib/module-load';

test.each([
  'Importing a module script failed.',
  'Failed to fetch dynamically imported module: https://example.test/assets/page-abc.js',
  'error loading dynamically imported module: https://example.test/assets/page.js',
  'Loading chunk 42 failed',
  'Unable to preload CSS for /assets/page.css',
])('identifies stale or unavailable module resources: %s', (message) => {
  expect(isModuleLoadError(message)).toBe(true);
});
test.each(['Cannot read properties of undefined', 'Unexpected module data', 'Network request failed'])('does not mask ordinary runtime errors: %s', (message) => {
  expect(isModuleLoadError(message)).toBe(false);
});
