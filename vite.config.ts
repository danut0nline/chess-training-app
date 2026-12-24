import { defineConfig } from 'vitest/config';
import pkg from './package.json';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version ?? '1.0.0'),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
  },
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
  },
});
