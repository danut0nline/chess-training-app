import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Env } from './middleware.ts';

export async function createSiteApp(api: Hono<Env>, distDir: string): Promise<Hono<Env>> {
  const indexHtml = await readFile(join(distDir, 'index.html'), 'utf8');

  api.all('/api', c => c.json({ error: 'Not found' }, 404));
  api.all('/api/*', c => c.json({ error: 'Not found' }, 404));
  api.use('*', serveStatic({ root: distDir }));
  api.get('*', c => c.html(indexHtml));

  return api;
}
