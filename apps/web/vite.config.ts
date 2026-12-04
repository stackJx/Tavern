import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Keep content-hashed chunks for tabs opened before an in-place deployment.
  // Clearing dist here breaks their later lazy imports, even when index.html is fresh.
  build: {
    emptyOutDir: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
            { name: 'vendor-radix', test: /[\\/]node_modules[\\/](radix-ui|@radix-ui|@floating-ui)[\\/]/, priority: 20 },
          ],
        },
      },
    },
  },
  resolve: {
    alias: [
      { find: /^@tavern\/shared$/, replacement: fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)) },
      { find: '@tavern/shared/token-counter', replacement: fileURLToPath(new URL('../../packages/shared/src/utils/token-counter.ts', import.meta.url)) },
      { find: '@tavern/shared/regex-runner', replacement: fileURLToPath(new URL('../../packages/shared/src/utils/regex-runner.ts', import.meta.url)) },
      { find: '@tavern/shared/speech-text', replacement: fileURLToPath(new URL('../../packages/shared/src/utils/speech-text.ts', import.meta.url)) },
      { find: '@tavern/shared/state-utils', replacement: fileURLToPath(new URL('../../packages/shared/src/utils/state-values.ts', import.meta.url)) },
      { find: '@tavern/shared/provider-templates', replacement: fileURLToPath(new URL('../../packages/shared/src/constants/provider-templates.ts', import.meta.url)) },
    ],
  },
  server: {
    host: '0.0.0.0',
    proxy: { '/api': { target: process.env.TAVERN_API_URL ?? 'http://localhost:3001' } },
  },
});
