import { defineConfig } from 'vitest/config';

export default defineConfig({
  css: {
    preprocessorOptions: {
      scss: {
        // Bootstrap 5.3 still uses deprecated global built-in functions,
        // legacy color functions and @import. Silence those warnings until
        // Bootstrap ships a Dart Sass 3.0-compatible release.
        silenceDeprecations: ['global-builtin', 'color-functions', 'import'],
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
  },
});
