import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Context, Next } from 'hono';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import { processPendingOpeningGames, readOpeningOccurrences } from './repertoireIncremental.ts';
import { readSession, SESSION_COOKIE } from './sessions.ts';

type Dependencies = { db: Db; config: Config; fetch: typeof fetch };

export function repertoireIncrementalRoutes({ db, config, fetch }: Dependencies): Hono<Env> {
  const app = new Hono<Env>();
  app.use('*', requireUser(db));
  app.get('/occurrences', async c => c.json(await readOpeningOccurrences(db, c.get('user').id)));
  app.get('/status', async c => {
    const pending = await db.execute<{ game_id: string; error: string | null }>({
      sql: `SELECT game_id, error FROM repertoire_analysis_receipts
            WHERE user_id = ? AND state = 'pending' ORDER BY created_at, game_id LIMIT 20`,
      args: [c.get('user').id],
    });
    const count = await db.execute<{ count: string }>({
      sql: `SELECT COUNT(*) AS count FROM repertoire_analysis_receipts WHERE user_id = ? AND state = 'pending'`,
      args: [c.get('user').id],
    });
    const ineligible = await db.execute<{ game_id: string; error: string | null }>({
      sql: `SELECT game_id, error FROM repertoire_analysis_receipts
            WHERE user_id = ? AND state = 'ineligible' ORDER BY created_at, game_id LIMIT 20`,
      args: [c.get('user').id],
    });
    const ineligibleCount = await db.execute<{ count: string }>({
      sql: `SELECT COUNT(*) AS count FROM repertoire_analysis_receipts WHERE user_id = ? AND state = 'ineligible'`,
      args: [c.get('user').id],
    });
    return c.json({
      pending: Number(count.rows[0]?.count ?? 0),
      games: pending.rows,
      ineligible: Number(ineligibleCount.rows[0]?.count ?? 0),
      ineligibleGames: ineligible.rows,
    });
  });
  app.post('/process', async c => {
    try {
      return c.json(await processPendingOpeningGames(db, config, fetch, c.get('user').id));
    } catch {
      return c.json(
        { error: 'Opening processing is pending. Reconnect or reconcile the study and retry.' },
        503,
      );
    }
  });
  return app;
}

/** Resume only on same-origin fetches; failed work must never block the requested page. */
export function resumeOpeningGames({ db, config, fetch }: Dependencies) {
  return async (c: Context<Env>, next: Next): Promise<void> => {
    const repertoire = c.req.path === '/api/repertoire' || c.req.path === '/api/repertoire/';
    const daily = c.req.path === '/api/daily-plan/overview';
    if (c.req.method === 'GET' && (repertoire || daily) && c.req.header('x-requested-with') === 'fetch') {
      try {
        const user = await readSession(db, getCookie(c, SESSION_COOKIE));
        if (user) {
          let enabled = repertoire;
          if (daily) {
            const settings = await db.execute<{ settings: string }>({
              sql: 'SELECT settings FROM repertoire_settings WHERE user_id = ?',
              args: [user.id],
            });
            enabled = JSON.parse(settings.rows[0]?.settings ?? '{}').dailyEnabled === true;
          }
          if (enabled) {
            const pending = await db.execute({
              sql: `SELECT 1 FROM repertoire_analysis_receipts WHERE user_id = ? AND state = 'pending' LIMIT 1`,
              args: [user.id],
            });
            if (pending.rows.length) await processPendingOpeningGames(db, config, fetch, user.id);
          }
        }
      } catch {
        // The original page remains usable; a later request retries the receipt.
      }
    }
    await next();
  };
}
