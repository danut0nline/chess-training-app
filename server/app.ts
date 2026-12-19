import { Hono } from 'hono';
import { authRoutes } from './auth.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { Env } from './middleware.ts';
import { statsRoutes } from './stats.ts';
import { dailyPlanRoutes } from './dailyPlan.ts';
import { solveRoutes } from './solve.ts';
import { woodpeckerRoutes } from './woodpecker.ts';
import { reviewRoutes } from './review.ts';

export interface AppDeps {
  db: Db;
  config: Config;
  fetch?: typeof fetch;
}

export function createApp({ db, config, fetch: fetchImpl }: AppDeps): Hono<Env> {
  const fetch = fetchImpl ?? globalThis.fetch;
  const app = new Hono<Env>();

  // CSRF guard: browsers only send this custom header same-origin (CORS is off).
  app.use('/api/*', async (c, next) => {
    const method = c.req.method;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && c.req.header('x-requested-with') !== 'fetch')
      return c.json({ error: 'Missing X-Requested-With header' }, 403);
    await next();
  });

  app.get('/api/health', c => c.json({ ok: true }));
  app.route('/api/auth', authRoutes({ db, config, fetch }));
  app.route('/api/daily-plan', dailyPlanRoutes({ db, config, fetch }));
  app.route('/api/solve', solveRoutes({ db, config, fetch }));
  app.route('/api/woodpecker', woodpeckerRoutes({ db, config, fetch }));
  app.route('/api/review', reviewRoutes({ db, config, fetch }));
  app.route('/api/stats', statsRoutes({ db, config, fetch }));
  return app;
}
