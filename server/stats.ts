import { Hono } from 'hono';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { fetchPuzzleDashboard, ReconnectError } from './lichess.ts';
import {
  isCacheStale,
  refreshCacheSync,
  triggerBackgroundRefresh,
  type CacheSnapshot,
} from './lichessCache.ts';
import { requireUser, type Env } from './middleware.ts';
import { LICHESS_DASHBOARD_DAYS } from '../shared/lichess.ts';
import type { PuzzleDashboard, StatsDashboard } from '../shared/lichess.ts';

export interface StatsDeps {
  db: Db;
  config: Config;
  fetch: typeof fetch;
}

const DEFAULT_DAYS = 30;
const DASHBOARD_FRESH_MS = 5 * 60_000;

const dashboardResource = (days: number): string => `dashboard:${days}`;

interface CachedDashboard {
  dashboard: PuzzleDashboard;
  fetchedAt: number;
}

const readCachedDashboard = async (
  db: Db,
  userId: string,
  days: number,
): Promise<CacheSnapshot<CachedDashboard>> => {
  const res = await db.execute({
    sql: `SELECT d.payload, d.fetched_at, l.invalidated_at
          FROM lichess_dashboard d
          LEFT JOIN lichess_cache_leases l
            ON l.user_id = d.user_id AND l.resource = ?
          WHERE d.user_id = ? AND d.days = ?`,
    args: [dashboardResource(days), userId, days],
  });
  const row = res.rows[0];
  if (!row) return {};
  try {
    const dashboard = JSON.parse(String(row.payload)) as PuzzleDashboard;
    const fetchedAt = Number(row.fetched_at);
    return {
      value: { dashboard, fetchedAt },
      fetchedAt,
      ...(row.invalidated_at == null ? {} : { invalidatedAt: Number(row.invalidated_at) }),
    };
  } catch {
    // Corrupt cache entry: treat as a miss and refetch.
    return {};
  }
};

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
    const resource = dashboardResource(days);

    const task = async (): Promise<CachedDashboard> => {
      if (!refresh) {
        const current = await readCachedDashboard(db, userId, days);
        if (current.value !== undefined && !isCacheStale(current, DASHBOARD_FRESH_MS)) return current.value;
      }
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
      return { dashboard, fetchedAt };
    };

    const cachedResponse = (cached: CachedDashboard): StatsDashboard => ({
      dashboard: cached.dashboard,
      fetchedAt: cached.fetchedAt,
      cached: true,
    });

    if (!refresh) {
      const cached = await readCachedDashboard(db, userId, days);
      if (cached.value !== undefined) {
        if (!isCacheStale(cached, DASHBOARD_FRESH_MS)) return c.json(cachedResponse(cached.value));
        triggerBackgroundRefresh(db, userId, resource, task, err => {
          if (!(err instanceof ReconnectError))
            console.error('Failed to refresh Lichess puzzle dashboard', err);
        });
        return c.json(cachedResponse(cached.value));
      }
    }

    try {
      const result = await refreshCacheSync<CachedDashboard>({
        db,
        userId,
        resource,
        force: refresh,
        readCached: () => readCachedDashboard(db, userId, days),
        task,
      });
      if (result.value === undefined) {
        return c.json({ error: 'Failed to load Lichess puzzle dashboard' }, 502);
      }
      return c.json({
        dashboard: result.value.dashboard,
        fetchedAt: result.value.fetchedAt,
        cached: !result.refreshed,
      } satisfies StatsDashboard);
    } catch (err) {
      if (err instanceof ReconnectError) return c.json({ error: err.message, code: 'reconnect' }, 401);
      console.error('Failed to load Lichess puzzle dashboard', err);
      return c.json({ error: 'Failed to load Lichess puzzle dashboard' }, 502);
    }
  });

  return app;
}
