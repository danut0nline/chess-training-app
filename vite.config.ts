import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    proxy: {
      // The Hono API runs separately in dev (pnpm dev:server).
      '/api': 'http://localhost:8080',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
  },
});
