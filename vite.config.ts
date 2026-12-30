import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    allowedHosts: ['app', 'localhost', '127.0.0.1'],
  },
});
