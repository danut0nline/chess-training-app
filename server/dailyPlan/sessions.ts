import { Hono } from 'hono';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { readJsonBody } from '../internal.ts';
import { requireFetchHeader, requireUser, type Env } from '../middleware.ts';
import { isValidPlanDate, type DailyPlan, type DailyPlanSessionHistory } from '../../shared/dailyPlan.ts';
import { isPlanGenerationInFlight } from './generation.ts';
import { loadFor } from './serving.ts';
import { getSettings } from './store.ts';
import { selectPlanReviews } from './reviews.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function dailyPlanSessionRoutes(deps: { db: Db; config: Config; fetch: typeof fetch }): Hono<Env> {
  const { db, config, fetch: fetchImpl } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  app.get('/', async c => {
    const date = c.req.query('date');
    if (!date || !isValidPlanDate(date)) return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const offset = Number(c.req.query('offset') ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      return c.json({ error: 'offset must be a non-negative integer' }, 422);
    const result = await db.execute({
      sql: `SELECT plan_json FROM daily_plan_session_history
            WHERE user_id = ? AND plan_date = ? ORDER BY archived_at DESC, session_id DESC
            LIMIT 21 OFFSET ?`,
      args: [c.get('user').id, date, offset],
    });
    return c.json({
      sessions: result.rows.slice(0, 20).map(row => JSON.parse(String(row.plan_json)) as DailyPlan),
      hasMore: result.rows.length > 20,
    } satisfies DailyPlanSessionHistory);
  });

  app.post('/', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const body = json.body;
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return c.json({ error: 'Invalid session request' }, 422);
    const { date, sessionId, requestId } = body as Record<string, unknown>;
    if (typeof date !== 'string' || !isValidPlanDate(date))
      return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    if (
      typeof sessionId !== 'string' ||
      !uuid.test(sessionId) ||
      typeof requestId !== 'string' ||
      !uuid.test(requestId) ||
      requestId === sessionId
    )
      return c.json({ error: 'Valid current session and new request IDs are required' }, 422);
    const userId = c.get('user').id;
    const current = await db.execute({
      sql: 'SELECT session_id FROM daily_plans WHERE user_id = ? AND plan_date = ?',
      args: [userId, date],
    });
    if (current.rows[0]?.session_id === requestId)
      return c.json(await loadFor(db, config, fetchImpl, userId, date));
    if (isPlanGenerationInFlight(db, userId, date))
      return c.json({ error: 'Plan generation is still running. Try again when it finishes.' }, 409);
    if (current.rows[0]?.session_id !== sessionId)
      return c.json({ error: 'Daily plan session changed. Refresh before starting a new session.' }, 409);

    const snapshot = await loadFor(db, config, fetchImpl, userId, date);
    if (snapshot.randomError || !snapshot.counts.total || snapshot.counts.completed !== snapshot.counts.total)
      return c.json({ error: 'Finish the current daily plan before starting a new session.' }, 409);
    const settings = await getSettings(db, userId);
    const now = Date.now();
    const reviews = await selectPlanReviews(db, userId, date, now, settings);
    const outcome = await db.transaction('write', async tx => {
      const plan = await tx.execute({
        sql: 'SELECT session_id FROM daily_plans WHERE user_id = ? AND plan_date = ? FOR UPDATE',
        args: [userId, date],
      });
      if (plan.rows[0]?.session_id === requestId) return true;
      if (plan.rows[0]?.session_id !== sessionId) return false;
      const reused = await tx.execute({
        sql: 'SELECT 1 FROM daily_plan_session_history WHERE user_id = ? AND plan_date = ? AND session_id = ?',
        args: [userId, date, requestId],
      });
      if (reused.rows.length) return false;
      const items = await tx.execute({
        sql: 'SELECT completed_at FROM daily_plan_items WHERE user_id = ? AND plan_date = ? FOR UPDATE',
        args: [userId, date],
      });
      if (items.rows.some(item => item.completed_at == null)) return false;
      const hanging = await tx.execute({
        sql: 'SELECT * FROM daily_plan_hanging_exercises WHERE user_id = ? AND plan_date = ?',
        args: [userId, date],
      });
      await tx.batch([
        {
          sql: `INSERT INTO daily_plan_session_history
                (user_id, plan_date, session_id, plan_json, hanging_json, archived_at) VALUES (?, ?, ?, ?, ?, ?)`,
          args: [userId, date, sessionId, JSON.stringify(snapshot), JSON.stringify(hanging.rows), now],
        },
        {
          sql: 'DELETE FROM daily_plan_hanging_exercises WHERE user_id = ? AND plan_date = ?',
          args: [userId, date],
        },
        { sql: 'DELETE FROM daily_plan_items WHERE user_id = ? AND plan_date = ?', args: [userId, date] },
        {
          sql: `UPDATE daily_plans SET session_id = ?, created_at = ?, updated_at = ?,
                puzzle_rating = NULL, rating_min = NULL, rating_max = NULL, hanging_ready = 0,
                blind_ready = 0, settings_applied = 1, opening_enabled = ?, opening_count = ?,
                opening_ready = 0, opening_error = NULL, mistake_explanation = ?
                WHERE user_id = ? AND plan_date = ?`,
          args: [
            requestId,
            now,
            now,
            settings.openingEnabled ? 1 : 0,
            settings.openingCount,
            JSON.stringify(reviews.explanation),
            userId,
            date,
          ],
        },
        ...reviews.statements,
      ]);
      return true;
    });
    if (!outcome)
      return c.json({ error: 'Daily plan session changed. Refresh before starting a new session.' }, 409);
    return c.json(await loadFor(db, config, fetchImpl, userId, date));
  });
  return app;
}
