// Hono wiring for the daily-plan API. Generation, serving and attempt
// handling live in their own modules; this file owns HTTP concerns.

import { Hono } from 'hono';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { requireUser, requireFetchHeader, type Env } from '../middleware.ts';
import { parseHangType, readJsonBody } from '../internal.ts';
import { fetchLichessGamePgn } from '../lichessGame.ts';
import { puzzlesByIds, themesForPuzzles } from '../puzzles.ts';
import { gameMistakeCommentsByPuzzleIds } from '../gameMistakeComment.ts';
import { parsePuzzlePayload } from '../lichessPuzzleBatch.ts';
import { flushPendingSubmissions, submissionSummary } from '../submissions.ts';
import { isValidPlanDate, type DailyPlanNext } from '../../shared/dailyPlan.ts';
import type { HangingExercise } from '../../shared/hanging.ts';
import { ensurePlan, isPlanGenerationInFlight, regeneratePlan } from './generation.ts';
import { loadFor, loadPlan, loadSummaryFor, parseKind } from './serving.ts';
import { getPlan, saveSettings } from './store.ts';
import { validateSettingsUpdate } from './validation.ts';
import { handleHangingAttempt, handlePlanAttempt, type AttemptDeps } from './attempts.ts';
import { getEndgameChallenge } from '../endgameRepository.ts';
import { resetUnattemptedWeeklyEndgame } from './endgame.ts';
import { lockDailyPlanItems } from './itemPositions.ts';
import { selectPlanReviews } from './reviews.ts';
import type { PlanError } from './types.ts';
import { dailyPlanSessionRoutes } from './sessions.ts';

export function dailyPlanRoutes(deps: { db: Db; config: Config; fetch: typeof fetch }): Hono<Env> {
  const { db, config, fetch: fetchImpl } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));
  app.use('*', async (c, next) => {
    const mutable =
      c.req.method === 'POST' &&
      ['/attempts', '/hanging-attempts', '/settings'].some(path => c.req.path.endsWith(path));
    const readingNext = c.req.method === 'GET' && c.req.path.endsWith('/next');
    if (mutable || readingNext) {
      let date: unknown = c.req.query('date');
      let sessionId: unknown = c.req.query('sessionId');
      if (mutable) {
        const guard = requireFetchHeader(c);
        if (guard) return guard;
        const json = await readJsonBody(c);
        if ('response' in json) return json.response;
        if (json.body && typeof json.body === 'object' && !Array.isArray(json.body)) {
          const body = json.body as Record<string, unknown>;
          date = body.date;
          sessionId = body.sessionId;
        }
      }
      if (typeof date === 'string' && isValidPlanDate(date)) {
        const result = await db.execute({
          sql: `SELECT session_id, EXISTS (
                  SELECT 1 FROM daily_plan_session_history h
                  WHERE h.user_id = p.user_id AND h.plan_date = p.plan_date
                ) AS has_history FROM daily_plans p WHERE user_id = ? AND plan_date = ?`,
          args: [c.get('user').id, date],
        });
        const plan = result.rows[0];
        if (
          plan &&
          ((sessionId !== undefined && sessionId !== plan.session_id) ||
            (mutable && sessionId === undefined && plan.has_history))
        )
          return c.json({ error: 'Daily plan session changed. Return to Daily plan and refresh.' }, 409);
      }
    }
    await next();
  });
  app.route('/sessions', dailyPlanSessionRoutes(deps));

  const attemptDeps: AttemptDeps = {
    db,
    config,
    fetch: fetchImpl,
    ensurePlan: (userId, planDate) => ensurePlan(db, config, fetchImpl, userId, planDate),
    loadPlan: (userId, planDate, error) => loadPlan(db, userId, planDate, error),
  };

  app.get('/overview', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const date = c.req.query('date');
    if (!date || !isValidPlanDate(date)) return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    return c.json(await loadFor(db, config, fetchImpl, c.get('user').id, date));
  });

  app.post('/settings', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const parsed = validateSettingsUpdate(json.body);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const userId = c.get('user').id;
    // A concurrent load may be generating this plan right now; let that
    // generation finish instead of deleting rows it is about to insert.
    const existingRow = await getPlan(db, userId, parsed.date);
    const existing = isPlanGenerationInFlight(db, userId, parsed.date) ? undefined : existingRow;
    let appliedToCurrentPlan = true;
    let generationError: PlanError | undefined;
    if (existing) {
      const completed = await db.execute({
        sql: `SELECT COUNT(*) AS n FROM daily_plan_items i
              WHERE i.user_id = ? AND i.plan_date = ? AND i.completed_at IS NOT NULL`,
        args: [userId, parsed.date],
      });
      appliedToCurrentPlan = Number(completed.rows[0]?.n ?? 0) === 0;
    }
    if (appliedToCurrentPlan) {
      await resetUnattemptedWeeklyEndgame(db, userId, parsed.settings);
    }
    await saveSettings(db, userId, parsed.settings);

    if (existing) {
      if (appliedToCurrentPlan) {
        generationError = await regeneratePlan(db, config, fetchImpl, userId, parsed.date, async () => {
          const now = Date.now();
          const reviews = await selectPlanReviews(db, userId, parsed.date, now, parsed.settings);
          return db.transaction('write', async tx => {
            await lockDailyPlanItems(tx, userId, parsed.date);
            const items = await tx.execute({
              sql: `SELECT i.completed_at FROM daily_plan_items i
                    WHERE i.user_id = ? AND i.plan_date = ? FOR UPDATE OF i`,
              args: [userId, parsed.date],
            });
            if (items.rows.some(item => item.completed_at != null)) {
              appliedToCurrentPlan = false;
              await tx.execute({
                sql: 'UPDATE daily_plans SET settings_applied = 0, updated_at = ? WHERE user_id = ? AND plan_date = ?',
                args: [now, userId, parsed.date],
              });
              return false;
            }
            await tx.batch([
              {
                sql: 'DELETE FROM daily_plan_hanging_exercises WHERE user_id = ? AND plan_date = ?',
                args: [userId, parsed.date],
              },
              {
                sql: 'DELETE FROM daily_plan_items WHERE user_id = ? AND plan_date = ?',
                args: [userId, parsed.date],
              },
              {
                sql: `UPDATE daily_plans
                    SET puzzle_rating = NULL, rating_min = NULL, rating_max = NULL,
                        hanging_ready = 0, blind_ready = 0, settings_applied = 1,
                        mistake_explanation = ?, updated_at = ?
                    WHERE user_id = ? AND plan_date = ?`,
                args: [JSON.stringify(reviews.explanation), now, userId, parsed.date],
              },
              ...reviews.statements,
            ]);
            return true;
          });
        });
      } else {
        await db.execute({
          sql: 'UPDATE daily_plans SET settings_applied = 0, updated_at = ? WHERE user_id = ? AND plan_date = ?',
          args: [Date.now(), userId, parsed.date],
        });
      }
    }

    return c.json({
      plan: generationError
        ? await loadPlan(db, userId, parsed.date, generationError)
        : await loadFor(db, config, fetchImpl, userId, parsed.date),
      appliedToCurrentPlan,
    });
  });

  app.get('/next', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const date = c.req.query('date');
    if (!date || !isValidPlanDate(date)) return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const userId = c.get('user').id;
    const pendingSql = `SELECT position, kind, puzzle_id, puzzle_payload FROM daily_plan_items
              WHERE user_id = ? AND plan_date = ? AND completed_at IS NULL
              ORDER BY position LIMIT 1`;
    const [plan, pendingRes] = await Promise.all([
      loadSummaryFor(db, config, fetchImpl, userId, date),
      db.execute({ sql: pendingSql, args: [userId, date] }),
    ]);
    // The parallel pending read can resolve before loadSummaryFor finishes
    // generating/syncing items, so re-read it once when it looks stale.
    let row = pendingRes.rows[0];
    if (row === undefined || (String(row.kind) === 'review' && plan.counts.review.completed > 0)) {
      const refreshed = await db.execute({ sql: pendingSql, args: [userId, date] });
      row = refreshed.rows[0];
    }
    if (!row) return c.json({ done: true, plan } satisfies DailyPlanNext);

    const puzzleId = String(row.puzzle_id);
    const kind = parseKind(row.kind);
    const position = Number(row.position);
    if (kind === 'hanging') {
      const exerciseRes = await db.execute({
        sql: `SELECT * FROM daily_plan_hanging_exercises
              WHERE id = ? AND user_id = ? AND plan_date = ?`,
        args: [puzzleId, userId, date],
      });
      const exerciseRow = exerciseRes.rows[0];
      if (!exerciseRow) return c.json({ error: 'Hanging exercise missing from daily plan' }, 500);
      const hanging: HangingExercise = {
        id: puzzleId,
        position: position + 1,
        type: parseHangType(exerciseRow.type),
        fen: String(exerciseRow.fen),
        orientation: String(exerciseRow.fen).split(' ')[1] === 'b' ? 'black' : 'white',
        prompt: JSON.parse(String(exerciseRow.payload)),
        wrongAttempts: 0,
      };
      return c.json({
        done: false,
        plan,
        puzzle: {
          id: puzzleId,
          fen: hanging.fen,
          moves: '',
          rating: Number(exerciseRow.puzzle_rating),
          themes: [],
          kind,
          mode: 'normal',
          position,
          index: position + 1,
          total: plan.counts.total,
          hanging,
        },
      } satisfies DailyPlanNext);
    }
    if (kind === 'endgame') {
      const challenge = await getEndgameChallenge(db, puzzleId);
      if (!challenge) return c.json({ error: 'Weekly endgame challenge missing from daily plan' }, 500);
      return c.json({
        done: false,
        plan,
        endgame: {
          challengeId: puzzleId,
          position,
          index: position + 1,
          total: plan.counts.total,
        },
      } satisfies DailyPlanNext);
    }

    // DB is source of truth (correction #21); payload kept for backward compat.
    const payload = parsePuzzlePayload(row.puzzle_payload == null ? undefined : String(row.puzzle_payload));
    const [puzzles, themesMap, comments] = await Promise.all([
      puzzlesByIds(db, [puzzleId]),
      themesForPuzzles(db, [puzzleId]),
      gameMistakeCommentsByPuzzleIds(db, [puzzleId]),
    ]);
    const comment = comments.get(puzzleId);
    const [puzzle] = puzzles;
    if (puzzle) {
      const themes = themesMap.get(puzzleId) ?? payload?.themes ?? [];
      return c.json({
        done: false,
        plan,
        puzzle: {
          ...puzzle,
          themes,
          ...(comment ? { comment } : {}),
          kind,
          mode: kind === 'calculation' ? 'completeCalculation' : 'normal',
          position,
          index: position + 1,
          total: plan.counts.total,
        },
      } satisfies DailyPlanNext);
    }
    if (payload) {
      return c.json({
        done: false,
        plan,
        puzzle: {
          id: payload.id,
          fen: payload.fen,
          moves: payload.moves,
          rating: payload.rating,
          themes: payload.themes,
          ...(comment ? { comment } : {}),
          kind,
          mode: kind === 'calculation' ? 'completeCalculation' : 'normal',
          position,
          index: position + 1,
          total: plan.counts.total,
        },
      } satisfies DailyPlanNext);
    }
    return c.json({ error: 'Puzzle missing from library' }, 500);
  });

  app.get('/puzzles/:puzzleId/game', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const date = c.req.query('date');
    if (!date || !isValidPlanDate(date)) return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const result = await db.execute({
      sql: `SELECT i.puzzle_payload, p.game_url FROM daily_plan_items i
            LEFT JOIN puzzles p ON p.id = i.puzzle_id
            WHERE i.user_id = ? AND i.plan_date = ? AND i.puzzle_id = ? AND i.kind = 'blind'`,
      args: [c.get('user').id, date, c.req.param('puzzleId')],
    });
    const row = result.rows[0];
    if (!row) return c.json({ error: 'Blind puzzle not found in this daily plan' }, 404);
    const payload = parsePuzzlePayload(row.puzzle_payload == null ? undefined : String(row.puzzle_payload));
    const gameUrl = payload?.gameUrl ?? (row.game_url == null ? null : String(row.game_url));
    const game = await fetchLichessGamePgn(db, gameUrl, config, fetchImpl);
    if ('error' in game) return c.json({ error: game.error }, game.status);
    return c.json(game);
  });

  app.post('/attempts', c => handlePlanAttempt(c, attemptDeps));

  app.post('/hanging-attempts', c => handleHangingAttempt(c, attemptDeps));

  app.get('/submissions', async c => c.json(await submissionSummary(db, c.get('user').id)));

  app.post('/submissions/retry', async c =>
    c.json(await flushPendingSubmissions(db, config, fetchImpl, c.get('user').id)),
  );

  return app;
}
