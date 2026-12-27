import { Hono } from 'hono';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { decodeBatchRefreshHints } from './batchRefreshContext.ts';
import { refreshPuzzleBatchCache } from './lichessPuzzleBatch.ts';
import { requireUser, type Env } from './middleware.ts';

export interface LichessBatchRefreshDeps {
  db: Db;
  config: Config;
  fetch: typeof fetch;
}

export function lichessBatchRefreshRoutes({ db, config, fetch }: LichessBatchRefreshDeps): Hono<Env> {
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  app.post('/refresh', async c => {
    let raw: unknown;
    try {
      const body = (await c.req.json()) as unknown;
      raw =
        typeof body === 'object' && body !== null && !Array.isArray(body)
          ? (body as Record<string, unknown>).refresh
          : undefined;
    } catch {
      raw = undefined;
    }
    const hints = decodeBatchRefreshHints(raw);
    if (!hints) return c.json({ error: 'Invalid refresh request' }, 422);
    const summary = await refreshPuzzleBatchCache(db, config, c.get('user').id, fetch, hints);
    return c.json(summary);
  });

  return app;
}
