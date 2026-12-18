import { Hono } from 'hono';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { fetchPuzzleDashboard, ReconnectError } from './lichess.ts';
import { requireUser, type Env } from './middleware.ts';
import { LICHESS_DASHBOARD_DAYS } from '../shared/lichess.ts';
import type { PuzzleDashboard, StatsDashboard } from '../shared/lichess.ts';

export interface StatsDeps {
  db: Db;
  config: Config;
  fetch: typeof fetch;
}

const DEFAULT_DAYS = 30;

export function statsRoutes({ db, config, fetch }: StatsDeps): Hono<Env> {
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  app.get('/dashboard', async c => {
    const rawDays = c.req.query('days');
    const days = rawDays === undefined ? DEFAULT_DAYS : Number(rawDays);
    if (!Number.isInteger(days) || !(LICHESS_DASHBOARD_DAYS as readonly number[]).includes(days))
      return c.json({ error: `days must be one of ${LICHESS_DASHBOARD_DAYS.join(', ')}` }, 422);

    const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
    const userId = c.get('user').id;

    if (!refresh) {
      const cached = await db.execute({
        sql: 'SELECT payload, fetched_at FROM lichess_dashboard WHERE user_id = ? AND days = ?',
        args: [userId, days],
      });
      const row = cached.rows[0];
      if (row) {
        try {
          const dashboard = JSON.parse(String(row.payload)) as PuzzleDashboard;
          return c.json({
            dashboard,
            fetchedAt: Number(row.fetched_at),
            cached: true,
          } satisfies StatsDashboard);
        } catch {
          // Corrupt cache entry: fall through and refetch.
        }
      }
    }

    try {
      const dashboard = await fetchPuzzleDashboard(db, config, userId, fetch, days);
      const fetchedAt = Date.now();
      await db.execute({
        sql: `INSERT INTO lichess_dashboard (user_id, days, payload, fetched_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(user_id, days) DO UPDATE SET
                payload = excluded.payload,
                fetched_at = excluded.fetched_at`,
        args: [userId, days, JSON.stringify(dashboard), fetchedAt],
      });
      return c.json({ dashboard, fetchedAt, cached: false } satisfies StatsDashboard);
    } catch (err) {
      if (err instanceof ReconnectError) return c.json({ error: err.message, code: 'reconnect' }, 401);
      console.error('Failed to load Lichess puzzle dashboard', err);
      return c.json({ error: 'Failed to load Lichess puzzle dashboard' }, 502);
    }
  });

  return app;
}
