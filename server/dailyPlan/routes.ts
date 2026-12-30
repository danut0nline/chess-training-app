// Hono wiring for the daily-plan API. Generation, serving and attempt
// handling live in their own modules; this file owns HTTP concerns.

import { Hono } from 'hono';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { requireUser, requireFetchHeader, type Env } from '../middleware.ts';
import { parseHangType, readJsonBody } from '../internal.ts';
import { fetchLichessGamePgn } from '../lichessGame.ts';
import { puzzlesByIds, themesForPuzzles } from '../puzzles.ts';
import { parsePuzzlePayload } from '../lichessPuzzleBatch.ts';
import { flushPendingSubmissions, submissionSummary } from '../submissions.ts';
import { isValidPlanDate, type DailyPlanNext } from '../../shared/dailyPlan.ts';
import type { HangingExercise } from '../../shared/hanging.ts';
import { ensurePlan, isPlanGenerationInFlight, regeneratePlan } from './generation.ts';
import { loadFor, loadPlan, loadSummaryFor, parseKind } from './serving.ts';
import { getPlan, hasGeneratedRepertoire, saveSettings } from './store.ts';
import { validateSettingsUpdate } from './validation.ts';
import { handleHangingAttempt, handlePlanAttempt, type AttemptDeps } from './attempts.ts';
import { getEndgameChallenge } from '../endgameRepository.ts';
import { resetUnattemptedWeeklyEndgame } from './endgame.ts';
import { selectPlanReviews } from './reviews.ts';
import type { PlanError } from './types.ts';
import { dailyPlanSessionRoutes } from './sessions.ts';
import {
  openingPosition,
  openingReference,
  openDailyPlanOpening,
  refreshDailyPlanOpening,
  skipDailyPlanOpening,
} from './openings.ts';
import { StudyError } from '../repertoireRemote.ts';
import { withStudyService } from '../repertoireStudies.ts';
import { hintOpeningTask, submitOpeningTask } from '../repertoireTraining.ts';
import { analyzedMistakes } from '../repertoireTrainingSources.ts';
import { readOpeningOccurrences } from '../repertoireIncremental.ts';
import type { DailyPlanOpeningNext } from '../../shared/dailyPlan.ts';

export function dailyPlanRoutes(deps: { db: Db; config: Config; fetch: typeof fetch }): Hono<Env> {
  const { db, config, fetch: fetchImpl } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));
  app.use('*', async (c, next) => {
    const mutable =
      c.req.method === 'POST' &&
      (['/attempts', '/hanging-attempts', '/settings'].some(path => c.req.path.endsWith(path)) ||
        c.req.path.startsWith('/openings/'));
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
    if (parsed.settings.openingEnabled && !(await hasGeneratedRepertoire(db, userId)))
      return c.json({ error: 'Generate a repertoire before enabling daily opening training.' }, 422);
    // A concurrent load may be generating this plan right now; let that
    // generation finish instead of deleting rows it is about to insert.
    const existingRow = await getPlan(db, userId, parsed.date);
    const existing = isPlanGenerationInFlight(db, userId, parsed.date) ? undefined : existingRow;
    let appliedToCurrentPlan = true;
    let generationError: PlanError | undefined;
    if (existing) {
      const completed = await db.execute({
        sql: `SELECT COUNT(*) AS n FROM daily_plan_items i
              LEFT JOIN daily_plan_openings o
                ON o.user_id=i.user_id AND o.plan_date=i.plan_date AND o.position=i.position
              WHERE i.user_id = ? AND i.plan_date = ?
                AND (i.completed_at IS NOT NULL OR (i.kind='opening' AND o.attempt_id IS NOT NULL))`,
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
            const items = await tx.execute({
              sql: `SELECT i.completed_at, o.attempt_id FROM daily_plan_items i
                    LEFT JOIN daily_plan_openings o
                      ON o.user_id=i.user_id AND o.plan_date=i.plan_date AND o.position=i.position
                    WHERE i.user_id = ? AND i.plan_date = ? FOR UPDATE OF i`,
              args: [userId, parsed.date],
            });
            if (
              items.rows.some(
                item => item.completed_at != null || (item.attempt_id != null && item.attempt_id !== ''),
              )
            ) {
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
                        opening_enabled = ?, opening_count = ?, opening_ready = 0, opening_error = NULL,
                        mistake_explanation = ?, updated_at = ?
                    WHERE user_id = ? AND plan_date = ?`,
                args: [
                  parsed.settings.openingEnabled ? 1 : 0,
                  parsed.settings.openingCount,
                  JSON.stringify(reviews.explanation),
                  now,
                  userId,
                  parsed.date,
                ],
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
    if (kind === 'opening') {
      const task = await loadOpeningTask(userId, date, position, plan.counts.total);
      if ('error' in task && !task.taskId) return c.json({ error: task.error }, 409);
      if ('error' in task)
        return c.json({
          done: false,
          plan,
          openingRecovery: { error: task.error!, taskId: task.taskId! },
        } satisfies DailyPlanNext);
      return c.json({ done: false, plan, opening: task });
    }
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
    const [puzzles, themesMap] = await Promise.all([
      puzzlesByIds(db, [puzzleId]),
      themesForPuzzles(db, [puzzleId]),
    ]);
    const [puzzle] = puzzles;
    if (puzzle) {
      const themes = themesMap.get(puzzleId) ?? payload?.themes ?? [];
      return c.json({
        done: false,
        plan,
        puzzle: {
          ...puzzle,
          themes,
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

  const loadOpeningTask = async (userId: string, date: string, position: number, total: number) => {
    const refResult = await db.execute({
      sql: `SELECT o.*, i.position FROM daily_plan_openings o
            JOIN daily_plan_items i ON i.user_id=o.user_id AND i.plan_date=o.plan_date AND i.position=o.position
            WHERE o.user_id=? AND o.plan_date=? AND o.position=? AND i.kind='opening'`,
      args: [userId, date, position],
    });
    const row = refResult.rows[0];
    if (!row)
      return {
        error: 'Daily opening reference is missing. Refresh the daily plan.',
        status: 409,
      };
    try {
      const task = await withStudyService(db, config, fetchImpl, userId, async service => {
        const opened = await openDailyPlanOpening(
          service,
          userId,
          openingReference(row),
          openingPosition(row),
          total,
        );
        const updated = await service.db.execute({
          sql: `UPDATE daily_plan_openings SET attempt_id=?
              WHERE user_id=? AND plan_date=? AND position=? AND task_id=?
              AND EXISTS (SELECT 1 FROM daily_plan_items i WHERE i.user_id=? AND i.plan_date=?
                          AND i.position=? AND i.completed_at IS NULL)`,
          args: [opened.attemptId, userId, date, position, row.task_id, userId, date, position],
        });
        return updated.rowsAffected ? opened : null;
      });
      if (!task) return { error: 'This opening task changed. Reload the daily plan.', status: 409 };
      return { ...task, taskId: String(row.task_id) };
    } catch (error) {
      if (error instanceof StudyError)
        return { error: error.message, code: error.code, status: error.status, taskId: String(row.task_id) };
      return {
        error: 'Opening training unavailable. Other daily sections remain available.',
        status: 502,
        taskId: String(row.task_id),
      };
    }
  };

  app.get('/openings/next', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const date = c.req.query('date');
    if (!date || !isValidPlanDate(date)) return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const userId = c.get('user').id;
    const plan = await loadSummaryFor(db, config, fetchImpl, userId, date);
    const pending = await db.execute({
      sql: `SELECT position FROM daily_plan_items
            WHERE user_id=? AND plan_date=? AND kind='opening' AND completed_at IS NULL
            ORDER BY position LIMIT 1`,
      args: [userId, date],
    });
    const row = pending.rows[0];
    if (!row) return c.json({ task: null, plan } satisfies DailyPlanOpeningNext);
    const task = await loadOpeningTask(userId, date, Number(row.position), plan.counts.total);
    if ('error' in task && !task.taskId) return c.json({ error: task.error }, 409);
    if ('error' in task)
      return c.json({
        task: null,
        plan,
        openingRecovery: { error: task.error!, taskId: task.taskId! },
      } satisfies DailyPlanOpeningNext);
    return c.json({
      task,
      plan,
      ...(plan.openingError ? { error: plan.openingError } : {}),
    } satisfies DailyPlanOpeningNext);
  });

  app.post('/openings/:attemptId/hint', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const body = json.body as Record<string, unknown> | null;
    const date = body?.date;
    if (typeof date !== 'string' || !isValidPlanDate(date))
      return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const userId = c.get('user').id;
    const row = await db.execute({
      sql: `SELECT i.result FROM daily_plan_openings o
            JOIN daily_plan_items i ON i.user_id=o.user_id AND i.plan_date=o.plan_date AND i.position=o.position
            WHERE o.user_id=? AND o.plan_date=? AND o.attempt_id=?`,
      args: [userId, date, c.req.param('attemptId')],
    });
    if (!row.rows[0]) return c.json({ error: 'Daily opening attempt not found.' }, 404);
    if (row.rows[0].result === 'skipped') return c.json({ error: 'This opening task was skipped.' }, 409);
    try {
      return await withStudyService(db, config, fetchImpl, userId, async service =>
        c.json(await hintOpeningTask(service, c.req.param('attemptId'))),
      );
    } catch (error) {
      if (error instanceof StudyError)
        return c.json({ error: error.message, code: error.code }, error.status);
      return c.json({ error: 'Opening hint unavailable. Other daily sections remain available.' }, 502);
    }
  });

  app.post('/openings/:attemptId/attempt', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const body = json.body as Record<string, unknown> | null;
    const date = body?.date;
    if (typeof date !== 'string' || !isValidPlanDate(date))
      return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    if (typeof body?.uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(body.uci))
      return c.json({ error: 'Choose a legal move.' }, 422);
    const userId = c.get('user').id;
    const attemptId = c.req.param('attemptId');
    const row = await db.execute({
      sql: `SELECT i.position, i.completed_at, i.result, o.attempt_id
            FROM daily_plan_openings o
            JOIN daily_plan_items i ON i.user_id=o.user_id AND i.plan_date=o.plan_date AND i.position=o.position
            WHERE o.user_id=? AND o.plan_date=? AND o.attempt_id=?`,
      args: [userId, date, attemptId],
    });
    const item = row.rows[0];
    if (!item) return c.json({ error: 'Daily opening attempt not found.' }, 404);
    if (item.result === 'skipped') return c.json({ error: 'This opening task was skipped.' }, 409);
    if (item.completed_at != null && item.result == null)
      return c.json({ error: 'Daily opening task is already complete.' }, 409);
    try {
      const result = await withStudyService(db, config, fetchImpl, userId, async service => {
        const attempt = await service.db.execute<{ decision_key: string }>({
          sql: 'SELECT decision_key FROM repertoire_training_attempts WHERE user_id=? AND id=?',
          args: [userId, attemptId],
        });
        const mistakes = await readOpeningOccurrences(service.db, userId);
        const graded = await submitOpeningTask(
          service,
          attemptId,
          body.uci as string,
          Date.now(),
          analyzedMistakes(mistakes, attempt.rows[0]?.decision_key ?? ''),
        );
        const now = Date.now();
        await service.db.execute({
          sql: `UPDATE daily_plan_items SET completed_at=?, result=?
                WHERE user_id=? AND plan_date=? AND position=? AND kind='opening' AND completed_at IS NULL`,
          args: [
            now,
            graded.outcome === 'correct' && !graded.usedHint ? 'solved' : 'failed',
            userId,
            date,
            Number(item.position),
          ],
        });
        await service.db.execute({
          sql: 'UPDATE daily_plans SET updated_at=? WHERE user_id=? AND plan_date=?',
          args: [now, userId, date],
        });
        return graded;
      });
      return c.json({ result, plan: await loadSummaryFor(db, config, fetchImpl, userId, date) });
    } catch (error) {
      if (error instanceof StudyError)
        return c.json({ error: error.message, code: error.code }, error.status);
      return c.json({ error: 'Opening attempt unavailable. Other daily sections remain available.' }, 502);
    }
  });

  app.post('/openings/refresh', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const body = json.body as Record<string, unknown> | null;
    const date = body?.date;
    if (typeof date !== 'string' || !isValidPlanDate(date))
      return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const taskId = body?.taskId;
    if (typeof taskId !== 'string' || !taskId) return c.json({ error: 'taskId is required.' }, 422);
    const userId = c.get('user').id;
    const position = await db.execute({
      sql: `SELECT i.position FROM daily_plan_items i JOIN daily_plan_openings o
            ON i.user_id=o.user_id AND i.plan_date=o.plan_date AND i.position=o.position
            WHERE o.user_id=? AND o.plan_date=? AND o.task_id=? AND i.kind='opening' AND i.completed_at IS NULL`,
      args: [userId, date, taskId],
    });
    if (!position.rows[0]) return c.json({ error: 'No pending daily opening task to refresh.' }, 409);
    try {
      const refreshed = await refreshDailyPlanOpening(
        db,
        config,
        fetchImpl,
        userId,
        date,
        Number(position.rows[0].position),
        taskId,
      );
      if (!refreshed.refreshed && !refreshed.skipped)
        return c.json({ error: refreshed.error ?? 'This opening task changed.' }, 409);
      return c.json({ ...refreshed, plan: await loadFor(db, config, fetchImpl, userId, date) });
    } catch (error) {
      if (error instanceof StudyError)
        return c.json({ error: error.message, code: error.code }, error.status);
      return c.json(
        { error: 'Could not refresh the opening reference. Other daily sections remain available.' },
        502,
      );
    }
  });

  app.post('/openings/skip', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const body = json.body as Record<string, unknown> | null;
    const date = body?.date;
    if (typeof date !== 'string' || !isValidPlanDate(date))
      return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const taskId = body?.taskId;
    if (typeof taskId !== 'string' || !taskId) return c.json({ error: 'taskId is required.' }, 422);
    const userId = c.get('user').id;
    const skipped = await skipDailyPlanOpening(db, userId, date, taskId);
    if (skipped === 'missing') return c.json({ error: 'Daily opening task not found or changed.' }, 409);
    return c.json({ skipped: true, plan: await loadFor(db, config, fetchImpl, userId, date) });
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
