import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { requireUser, requireFetchHeader, type Env } from './middleware.ts';
import { fetchPuzzleRating } from './lichess.ts';
import { pickPuzzlesExcludingReviewCards, puzzlesByIds, themesForPuzzles } from './puzzles.ts';
import { parsePlayedMoves, validatePlayedMoves } from './puzzleValidation.ts';
import { prepareReviewAttempt, queueFailedPuzzleStatement, type SqlStatement } from './review.ts';
import { flushPendingSubmissions, submissionSummary } from './submissions.ts';
import { ratingEventStatement } from './rating.ts';
import { generateExercise } from './hangingExercises.ts';
import { fetchLichessGamePgn } from './lichessGame.ts';
import { rankUserWeaknesses } from './weaknesses.ts';
import {
  DAILY_PLAN_BAND,
  DAILY_PLAN_SETTING_MAX,
  DEFAULT_DAILY_PLAN_SETTINGS,
  isValidPlanDate,
  type DailyPlan,
  type DailyPlanAttemptInput,
  type DailyPlanCounts,
  type DailyPlanItem,
  type DailyPlanKind,
  type DailyPlanNext,
  type DailyPlanResult,
  type DailyPlanSettings,
  type DailyPlanSummary,
} from '../shared/dailyPlan.ts';
import {
  HANG_PATTERN,
  type HangAnswer,
  type HangExercise,
  type HangExerciseType,
} from '../shared/hanging.ts';

const MAX_ATTEMPT_MS = 60 * 60 * 1000;
const MAX_RATING = 4000;
const WEAKNESS_THEME_LIMIT = 5;
const MAX_PLAN_PUZZLES = DAILY_PLAN_SETTING_MAX;

interface PlanError {
  needsReconnect: boolean;
  randomError?: string;
}

interface PickedBand {
  ids: string[];
  ratingMin: number;
  ratingMax: number;
}

export function dailyPlanRoutes(deps: { db: Db; config: Config; fetch: typeof fetch }): Hono<Env> {
  const { db, config, fetch: fetchImpl } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  const getPlan = async (userId: string, planDate: string) => {
    const res = await db.execute({
      sql: 'SELECT * FROM daily_plans WHERE user_id = ? AND plan_date = ?',
      args: [userId, planDate],
    });
    return res.rows[0];
  };

  const getSettings = async (userId: string): Promise<DailyPlanSettings> => {
    const res = await db.execute({
      sql: `SELECT review_count, rating_count, calculation_count, blind_count, hanging_count
            FROM daily_plan_settings WHERE user_id = ?`,
      args: [userId],
    });
    const row = res.rows[0];
    if (!row) return { ...DEFAULT_DAILY_PLAN_SETTINGS };
    return {
      review: Number(row.review_count),
      rating: Number(row.rating_count),
      calculation: Number(row.calculation_count),
      blind: Number(row.blind_count),
      hanging: Number(row.hanging_count),
    };
  };

  const weakThemesFor = async (userId: string): Promise<string[]> =>
    (await rankUserWeaknesses(db, userId)).slice(0, WEAKNESS_THEME_LIMIT).map(weakness => weakness.theme);

  const shuffle = <T>(items: T[]): T[] => {
    const result = items.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  };

  const randomizeHangingPositions = async (userId: string, planDate: string) => {
    const res = await db.execute({
      sql: `SELECT position, kind, puzzle_id FROM daily_plan_items
            WHERE user_id = ? AND plan_date = ? ORDER BY position`,
      args: [userId, planDate],
    });
    const reviews = res.rows.filter(row => row.kind === 'review');
    const regular = res.rows.filter(row => row.kind !== 'review' && row.kind !== 'hanging');
    const hanging = shuffle(res.rows.filter(row => row.kind === 'hanging'));
    if (!hanging.length) return;

    const total = regular.length + hanging.length;
    const hangingPositions = new Set(
      shuffle(Array.from({ length: total }, (_, index) => index)).slice(0, hanging.length),
    );
    const mixed: typeof res.rows = [];
    let regularIndex = 0;
    let hangingIndex = 0;
    for (let position = 0; position < total; position++) {
      mixed.push(hangingPositions.has(position) ? hanging[hangingIndex++] : regular[regularIndex++]);
    }

    const orderedIds = [...reviews, ...mixed].map(row => String(row.puzzle_id));
    await db.batch(
      [
        {
          sql: `UPDATE daily_plan_items SET position = -position - 1
                WHERE user_id = ? AND plan_date = ?`,
          args: [userId, planDate],
        },
        ...orderedIds.map((id, position) => ({
          sql: `UPDATE daily_plan_items SET position = ?
                WHERE user_id = ? AND plan_date = ? AND puzzle_id = ?`,
          args: [position, userId, planDate, id],
        })),
      ],
      'write',
    );
  };

  const ensureHangingExercises = async (
    userId: string,
    planDate: string,
    count: number,
    themes: string[],
  ): Promise<string | undefined> => {
    const claimed = await db.execute({
      sql: `UPDATE daily_plans SET hanging_ready = -1
            WHERE user_id = ? AND plan_date = ? AND hanging_ready = 0`,
      args: [userId, planDate],
    });
    if (!claimed.rowsAffected) return undefined;

    try {
      if (count > 0 && !themes.length) {
        await db.execute({
          sql: `UPDATE daily_plans SET hanging_ready = 0 WHERE user_id = ? AND plan_date = ? AND hanging_ready = -1`,
          args: [userId, planDate],
        });
        return 'Complete at least three puzzles in a theme to build weakness-based hanging-piece exercises.';
      }
      const typeOrder = shuffle(
        Array.from({ length: count }, (_, index) => HANG_PATTERN[index % HANG_PATTERN.length]),
      );
      const generated: {
        id: string;
        type: HangExerciseType;
        exercise: NonNullable<Awaited<ReturnType<typeof generateExercise>>>;
      }[] = [];
      const usedFens = new Set<string>();
      for (const type of typeOrder) {
        let exercise: (typeof generated)[number]['exercise'] | undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          const candidate = await generateExercise(db, type, undefined, themes);
          if (!candidate) break;
          if (!usedFens.has(candidate.fen)) {
            exercise = candidate;
            break;
          }
        }
        if (!exercise) throw new Error('Not enough suitable puzzles to build the hanging-piece section.');
        usedFens.add(exercise.fen);
        generated.push({ id: randomUUID(), type, exercise });
      }

      const itemCount = await db.execute({
        sql: `SELECT COUNT(*) AS n FROM daily_plan_items WHERE user_id = ? AND plan_date = ?`,
        args: [userId, planDate],
      });
      const startPosition = Number(itemCount.rows[0]?.n ?? 0);
      const statements: SqlStatement[] = [];
      for (const [index, item] of generated.entries()) {
        statements.push(
          {
            sql: `INSERT INTO daily_plan_hanging_exercises
                  (id, user_id, plan_date, type, fen, payload, answer, puzzle_rating, puzzle_deviation)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [
              item.id,
              userId,
              planDate,
              item.type,
              item.exercise.fen,
              JSON.stringify(item.exercise.payload),
              JSON.stringify(item.exercise.answer),
              item.exercise.puzzleRating ?? 1500,
              item.exercise.puzzleDeviation ?? 0,
            ],
          },
          {
            sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
                  VALUES (?, ?, ?, 'hanging', ?)`,
            args: [userId, planDate, startPosition + index, item.id],
          },
        );
      }
      statements.push({
        sql: `UPDATE daily_plans SET hanging_ready = 1, updated_at = ?
              WHERE user_id = ? AND plan_date = ? AND hanging_ready = -1`,
        args: [Date.now(), userId, planDate],
      });
      await db.batch(statements, 'write');
      await randomizeHangingPositions(userId, planDate);
      return undefined;
    } catch (err) {
      await db.execute({
        sql: `UPDATE daily_plans SET hanging_ready = 0 WHERE user_id = ? AND plan_date = ? AND hanging_ready = -1`,
        args: [userId, planDate],
      });
      console.warn('Failed to build daily hanging-piece exercises', err);
      return err instanceof Error ? err.message : 'Failed to build hanging-piece exercises';
    }
  };

  const pickBand = async (
    userId: string,
    rating: number,
    count: number,
    themes: string[],
    options: { excludeIds?: string[]; requireGameUrl?: boolean } = {},
  ): Promise<PickedBand> => {
    const center = Math.min(MAX_RATING, Math.max(0, rating));
    let picked: PickedBand = {
      ids: [],
      ratingMin: Math.max(0, center - DAILY_PLAN_BAND),
      ratingMax: Math.min(MAX_RATING, center + DAILY_PLAN_BAND),
    };
    for (let radius = DAILY_PLAN_BAND; ; radius += DAILY_PLAN_BAND) {
      const ratingMin = Math.max(0, center - radius);
      const ratingMax = Math.min(MAX_RATING, center + radius);
      const ids = await pickPuzzlesExcludingReviewCards(db, {
        ratingMin,
        ratingMax,
        count,
        userId,
        themes,
        ...options,
      });
      picked = { ids, ratingMin, ratingMax };
      if (ids.length >= count || (ratingMin === 0 && ratingMax === MAX_RATING)) return picked;
    }
  };

  const ensureBlindPuzzles = async (
    userId: string,
    planDate: string,
    themes: string[],
  ): Promise<string | undefined> => {
    const plan = await getPlan(userId, planDate);
    if (!plan) return undefined;
    const settings = await getSettings(userId);
    if (settings.blind === 0) {
      await db.execute({
        sql: `UPDATE daily_plans SET blind_ready = 1 WHERE user_id = ? AND plan_date = ? AND blind_ready = 0`,
        args: [userId, planDate],
      });
      return undefined;
    }
    if (plan.puzzle_rating == null) return undefined;
    const claimed = await db.execute({
      sql: `UPDATE daily_plans SET blind_ready = -1
            WHERE user_id = ? AND plan_date = ? AND blind_ready = 0`,
      args: [userId, planDate],
    });
    if (!claimed.rowsAffected) return undefined;

    try {
      const existing = await db.execute({
        sql: `SELECT puzzle_id FROM daily_plan_items WHERE user_id = ? AND plan_date = ?`,
        args: [userId, planDate],
      });
      const excludeIds = existing.rows.map(row => String(row.puzzle_id));
      const center = Math.min(MAX_RATING, Math.max(0, Number(plan.puzzle_rating)));
      if (!themes.length) {
        await db.execute({
          sql: `UPDATE daily_plans SET blind_ready = 0 WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
          args: [userId, planDate],
        });
        return 'Complete at least three puzzles in a theme to build weakness-based blind tactics.';
      }
      const picked = await pickBand(userId, center, settings.blind, themes, {
        excludeIds,
        requireGameUrl: true,
      });
      if (picked.ids.length < settings.blind) {
        await db.execute({
          sql: `UPDATE daily_plans SET blind_ready = 0 WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
          args: [userId, planDate],
        });
        return `Not enough weakness-list Lichess game-backed puzzles to build the blind-tactics section (found ${picked.ids.length}, need ${settings.blind}).`;
      }

      const count = await db.execute({
        sql: `SELECT COUNT(*) AS n FROM daily_plan_items WHERE user_id = ? AND plan_date = ?`,
        args: [userId, planDate],
      });
      const startPosition = Number(count.rows[0]?.n ?? 0);
      await db.batch(
        [
          ...picked.ids.map((puzzleId, index) => ({
            sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
                  VALUES (?, ?, ?, 'blind', ?)`,
            args: [userId, planDate, startPosition + index, puzzleId],
          })),
          {
            sql: `UPDATE daily_plans
                  SET blind_ready = 1, rating_min = MIN(rating_min, ?), rating_max = MAX(rating_max, ?),
                      updated_at = ?
                  WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
            args: [picked.ratingMin, picked.ratingMax, Date.now(), userId, planDate],
          },
        ],
        'write',
      );
      await randomizeHangingPositions(userId, planDate);
      return undefined;
    } catch (err) {
      await db.execute({
        sql: `UPDATE daily_plans SET blind_ready = 0 WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
        args: [userId, planDate],
      });
      console.warn('Failed to build daily blind-tactics puzzles', err);
      return err instanceof Error ? err.message : 'Failed to build blind-tactics puzzles';
    }
  };

  const ensurePlan = async (userId: string, planDate: string): Promise<PlanError> => {
    const now = Date.now();
    const settings = await getSettings(userId);
    const themes =
      settings.rating + settings.calculation + settings.blind + settings.hanging > 0
        ? await weakThemesFor(userId)
        : [];
    const existing = await getPlan(userId, planDate);
    if (!existing) {
      const due = await db.execute({
        sql: `SELECT c.puzzle_id
              FROM review_cards c JOIN puzzles p ON p.id = c.puzzle_id
              WHERE c.user_id = ? AND c.due_at <= ?
              ORDER BY c.due_at, c.puzzle_id LIMIT ?`,
        args: [userId, now, settings.review],
      });
      const inserted = await db.execute({
        sql: `INSERT OR IGNORE INTO daily_plans (user_id, plan_date, created_at, updated_at)
              VALUES (?, ?, ?, ?)`,
        args: [userId, planDate, now, now],
      });
      if (inserted.rowsAffected > 0) {
        const dueIds = due.rows.map(row => String(row.puzzle_id));
        if (dueIds.length)
          await db.batch(
            dueIds.map((puzzleId, position) => ({
              sql: `INSERT OR IGNORE INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
                    VALUES (?, ?, ?, 'review', ?)`,
              args: [userId, planDate, position, puzzleId],
            })),
            'write',
          );
      }
    }

    const plan = await getPlan(userId, planDate);
    if (!plan) return { needsReconnect: false, randomError: 'Failed to create the daily plan' };
    if (plan.puzzle_rating != null) {
      const hangingError = await ensureHangingExercises(userId, planDate, settings.hanging, themes);
      const blindError = await ensureBlindPuzzles(userId, planDate, themes);
      const errors = [hangingError, blindError].filter(Boolean);
      return { needsReconnect: false, ...(errors.length ? { randomError: errors.join(' ') } : {}) };
    }

    const randomTotal = settings.rating + settings.calculation + settings.blind;
    if (!randomTotal) {
      const hangingError = await ensureHangingExercises(userId, planDate, settings.hanging, themes);
      return { needsReconnect: false, ...(hangingError ? { randomError: hangingError } : {}) };
    }

    if (!themes.length) {
      const hangingError = await ensureHangingExercises(userId, planDate, settings.hanging, themes);
      return {
        needsReconnect: false,
        randomError: [
          'No weakness themes are available yet. Complete at least three puzzles in a theme to build the daily plan.',
          hangingError,
        ]
          .filter(Boolean)
          .join(' '),
      };
    }

    let rating: number | undefined;
    try {
      rating = await fetchPuzzleRating(db, config, userId, fetchImpl);
    } catch (err) {
      console.error('Failed to fetch the Lichess rating for the daily plan', err);
      const hangingError = await ensureHangingExercises(userId, planDate, settings.hanging, themes);
      return {
        needsReconnect: true,
        randomError: hangingError
          ? `Failed to load your Lichess puzzle rating. ${hangingError}`
          : 'Failed to load your Lichess puzzle rating',
      };
    }
    if (rating === undefined) {
      const hangingError = await ensureHangingExercises(userId, planDate, settings.hanging, themes);
      return {
        needsReconnect: true,
        randomError: hangingError
          ? `Your Lichess account has no puzzle rating yet. ${hangingError}`
          : 'Your Lichess account has no puzzle rating yet. Solve a rated puzzle to unlock the random sections.',
      };
    }

    const regularTotal = settings.rating + settings.calculation;
    let picked: PickedBand = {
      ids: [],
      ratingMin: Math.max(0, rating - DAILY_PLAN_BAND),
      ratingMax: Math.min(MAX_RATING, rating + DAILY_PLAN_BAND),
    };
    if (regularTotal) {
      picked = await pickBand(userId, rating, regularTotal, themes);
      if (picked.ids.length < regularTotal) {
        const hangingError = await ensureHangingExercises(userId, planDate, settings.hanging, themes);
        return {
          needsReconnect: false,
          randomError: [
            `Not enough puzzles in your weakness themes to build the daily plan (found ${picked.ids.length}, need ${regularTotal}).`,
            hangingError,
          ]
            .filter(Boolean)
            .join(' '),
        };
      }
    }

    const countRes = await db.execute({
      sql: 'SELECT COUNT(*) AS n FROM daily_plan_items WHERE user_id = ? AND plan_date = ?',
      args: [userId, planDate],
    });
    const startPosition = Number(countRes.rows[0]?.n ?? 0);
    const statements: SqlStatement[] = picked.ids.map((puzzleId, i) => ({
      sql: `INSERT OR IGNORE INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
            VALUES (?, ?, ?, ?, ?)`,
      args: [userId, planDate, startPosition + i, i < settings.rating ? 'rating' : 'calculation', puzzleId],
    }));
    statements.push({
      sql: `UPDATE daily_plans
            SET puzzle_rating = ?, rating_min = ?, rating_max = ?, updated_at = ?
            WHERE user_id = ? AND plan_date = ? AND puzzle_rating IS NULL`,
      args: [rating, picked.ratingMin, picked.ratingMax, Date.now(), userId, planDate],
    });
    await db.batch(statements, 'write');
    const hangingError = await ensureHangingExercises(userId, planDate, settings.hanging, themes);
    const blindError = await ensureBlindPuzzles(userId, planDate, themes);
    await randomizeHangingPositions(userId, planDate);
    const errors = [hangingError, blindError].filter(Boolean);
    return { needsReconnect: false, ...(errors.length ? { randomError: errors.join(' ') } : {}) };
  };

  const loadPlan = async (
    userId: string,
    planDate: string,
    error: PlanError = { needsReconnect: false },
  ): Promise<DailyPlan> => {
    const plan = await getPlan(userId, planDate);
    if (!plan) throw new Error('Daily plan missing');
    const createdAt = Number(plan.created_at);

    // If a review card was answered on the regular review page after the plan
    // snapshot was taken, reflect that completion here instead of asking for a
    // second review the same day.
    await db.execute({
      sql: `UPDATE daily_plan_items
            SET completed_at = (
                  SELECT rc.last_reviewed_at FROM review_cards rc
                  WHERE rc.user_id = daily_plan_items.user_id AND rc.puzzle_id = daily_plan_items.puzzle_id
                ),
                result = (
                  SELECT rc.last_result FROM review_cards rc
                  WHERE rc.user_id = daily_plan_items.user_id AND rc.puzzle_id = daily_plan_items.puzzle_id
                )
            WHERE user_id = ? AND plan_date = ? AND kind = 'review' AND completed_at IS NULL
              AND EXISTS (
                SELECT 1 FROM review_cards rc
                WHERE rc.user_id = daily_plan_items.user_id AND rc.puzzle_id = daily_plan_items.puzzle_id
                  AND rc.last_reviewed_at IS NOT NULL AND rc.last_reviewed_at >= ?
              )`,
      args: [userId, planDate, createdAt],
    });

    const res = await db.execute({
      sql: `SELECT i.position, i.kind, i.puzzle_id, i.completed_at, i.result,
                   COALESCE(p.rating, h.puzzle_rating) AS item_rating, h.type AS hanging_type
            FROM daily_plan_items i LEFT JOIN puzzles p ON p.id = i.puzzle_id
            LEFT JOIN daily_plan_hanging_exercises h
              ON h.id = i.puzzle_id AND h.user_id = i.user_id AND h.plan_date = i.plan_date
            WHERE i.user_id = ? AND i.plan_date = ?
            ORDER BY i.position`,
      args: [userId, planDate],
    });
    const ids = res.rows.map(row => String(row.puzzle_id));
    const themes = await themesForPuzzles(db, ids);
    const items: DailyPlanItem[] = res.rows.map(row => {
      const puzzleId = String(row.puzzle_id);
      return {
        position: Number(row.position),
        kind: parseKind(row.kind),
        puzzleId,
        ...(row.hanging_type == null ? {} : { hangingType: parseHangType(row.hanging_type) }),
        rating: row.item_rating == null ? 0 : Number(row.item_rating),
        themes: themes.get(puzzleId) ?? [],
        completed: row.completed_at != null,
        ...(row.result == null ? {} : { result: parseResult(row.result) }),
        ...(row.completed_at == null ? {} : { completedAt: Number(row.completed_at) }),
      };
    });
    const counts = countItems(items);
    return {
      date: planDate,
      createdAt,
      settings: await getSettings(userId),
      settingsAppliedToCurrentPlan: Number(plan.settings_applied ?? 1) !== 0,
      ...(plan.puzzle_rating == null ? {} : { puzzleRating: Number(plan.puzzle_rating) }),
      ...(plan.rating_min == null ? {} : { ratingMin: Number(plan.rating_min) }),
      ...(plan.rating_max == null ? {} : { ratingMax: Number(plan.rating_max) }),
      ...(error.randomError === undefined ? {} : { randomError: error.randomError }),
      needsReconnect: error.needsReconnect,
      counts,
      items,
    };
  };

  const loadFor = async (userId: string, planDate: string): Promise<DailyPlan> => {
    const error = await ensurePlan(userId, planDate);
    return loadPlan(userId, planDate, error);
  };

  app.get('/overview', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const date = c.req.query('date');
    if (!date || !isValidPlanDate(date)) return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    return c.json(await loadFor(c.get('user').id, date));
  });

  app.post('/settings', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = validateSettingsUpdate(body);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const userId = c.get('user').id;
    await db.execute({
      sql: `INSERT INTO daily_plan_settings
              (user_id, review_count, rating_count, calculation_count, blind_count, hanging_count)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              review_count = excluded.review_count,
              rating_count = excluded.rating_count,
              calculation_count = excluded.calculation_count,
              blind_count = excluded.blind_count,
              hanging_count = excluded.hanging_count`,
      args: [
        userId,
        parsed.settings.review,
        parsed.settings.rating,
        parsed.settings.calculation,
        parsed.settings.blind,
        parsed.settings.hanging,
      ],
    });

    const existing = await getPlan(userId, parsed.date);
    let appliedToCurrentPlan = true;
    if (existing) {
      const completed = await db.execute({
        sql: `SELECT COUNT(*) AS n FROM daily_plan_items
              WHERE user_id = ? AND plan_date = ? AND completed_at IS NOT NULL`,
        args: [userId, parsed.date],
      });
      appliedToCurrentPlan = Number(completed.rows[0]?.n ?? 0) === 0;
      if (appliedToCurrentPlan) {
        await db.batch(
          [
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
                        hanging_ready = 0, blind_ready = 0, settings_applied = 1, updated_at = ?
                    WHERE user_id = ? AND plan_date = ?`,
              args: [Date.now(), userId, parsed.date],
            },
          ],
          'write',
        );
      } else {
        await db.execute({
          sql: 'UPDATE daily_plans SET settings_applied = 0, updated_at = ? WHERE user_id = ? AND plan_date = ?',
          args: [Date.now(), userId, parsed.date],
        });
      }
    }

    return c.json({ plan: await loadFor(userId, parsed.date), appliedToCurrentPlan });
  });

  app.get('/next', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const date = c.req.query('date');
    if (!date || !isValidPlanDate(date)) return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const userId = c.get('user').id;
    const plan = await loadFor(userId, date);
    const pending = await db.execute({
      sql: `SELECT position, kind, puzzle_id FROM daily_plan_items
            WHERE user_id = ? AND plan_date = ? AND completed_at IS NULL
            ORDER BY position LIMIT 1`,
      args: [userId, date],
    });
    const row = pending.rows[0];
    if (!row) return c.json({ done: true, plan: summaryOf(plan) } satisfies DailyPlanNext);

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
      const hanging: HangExercise = {
        id: puzzleId,
        position: position + 1,
        type: parseHangType(exerciseRow.type),
        fen: String(exerciseRow.fen),
        orientation: String(exerciseRow.fen).split(' ')[1] === 'b' ? 'black' : 'white',
        prompt: JSON.parse(String(exerciseRow.payload)),
      };
      return c.json({
        done: false,
        plan: summaryOf(plan),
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
    const [puzzle] = await puzzlesByIds(db, [puzzleId]);
    if (!puzzle) return c.json({ error: 'Puzzle missing from library' }, 500);
    const themes = (await themesForPuzzles(db, [puzzleId])).get(puzzleId) ?? [];
    return c.json({
      done: false,
      plan: summaryOf(plan),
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
  });

  app.get('/puzzles/:puzzleId/game', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const date = c.req.query('date');
    if (!date || !isValidPlanDate(date)) return c.json({ error: 'date must be YYYY-MM-DD' }, 422);
    const result = await db.execute({
      sql: `SELECT p.game_url FROM daily_plan_items i
            JOIN puzzles p ON p.id = i.puzzle_id
            WHERE i.user_id = ? AND i.plan_date = ? AND i.puzzle_id = ? AND i.kind = 'blind'`,
      args: [c.get('user').id, date, c.req.param('puzzleId')],
    });
    if (!result.rows[0]) return c.json({ error: 'Blind puzzle not found in this daily plan' }, 404);
    const game = await fetchLichessGamePgn(result.rows[0].game_url, config, fetchImpl);
    if ('error' in game) return c.json({ error: game.error }, game.status);
    return c.json(game);
  });

  app.post('/attempts', async c => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = validateAttempt(body);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const userId = c.get('user').id;
    const planError = await ensurePlan(userId, parsed.date);
    const itemRes = await db.execute({
      sql: `SELECT kind, completed_at FROM daily_plan_items
            WHERE user_id = ? AND plan_date = ? AND puzzle_id = ?`,
      args: [userId, parsed.date, parsed.puzzleId],
    });
    const item = itemRes.rows[0];
    if (!item) return c.json({ error: 'Plan item not found' }, 404);
    if (item.completed_at != null) return c.json({ error: 'Plan item already completed' }, 409);

    // SEC-16: verify the played moves match the puzzle solution.
    const [puzzle] = await puzzlesByIds(db, [parsed.puzzleId]);
    if (!puzzle) return c.json({ error: 'Puzzle missing from library' }, 500);
    const moveError = validatePlayedMoves(puzzle.moves, parsed.result, parsed.moves, parsed.failedAtMove);
    if (moveError) return c.json({ error: moveError }, 422);

    const kind = parseKind(item.kind);
    const now = Date.now();
    let statements: SqlStatement[];
    if (kind === 'review') {
      const cardRes = await db.execute({
        sql: 'SELECT * FROM review_cards WHERE user_id = ? AND puzzle_id = ?',
        args: [userId, parsed.puzzleId],
      });
      const card = cardRes.rows[0];
      if (!card) return c.json({ error: 'Review card not found' }, 404);
      if (Number(card.due_at) > now) return c.json({ error: 'Review card is no longer due' }, 409);
      const prepared = prepareReviewAttempt(
        userId,
        card,
        {
          puzzleId: parsed.puzzleId,
          durationMs: parsed.durationMs,
          result: parsed.result,
          movesPlayed: parsed.movesPlayed,
          moves: parsed.moves,
          ...(parsed.failedAtMove === undefined ? {} : { failedAtMove: parsed.failedAtMove }),
        },
        now,
      );
      statements = [
        ...prepared.statements,
        ratingEventStatement(
          prepared.attemptId,
          userId,
          'dailyPlan',
          puzzle.rating,
          puzzle.ratingDeviation,
          parsed.result === 'solved',
          now,
        ),
        {
          sql: `UPDATE daily_plan_items SET completed_at = ?, result = ?
                WHERE user_id = ? AND plan_date = ? AND puzzle_id = ? AND completed_at IS NULL`,
          args: [now, parsed.result, userId, parsed.date, parsed.puzzleId],
        },
        {
          sql: 'UPDATE daily_plans SET updated_at = ? WHERE user_id = ? AND plan_date = ?',
          args: [now, userId, parsed.date],
        },
      ];
    } else {
      const attemptId = randomUUID();
      statements = [
        {
          sql: `INSERT INTO daily_plan_attempts (id, user_id, plan_date, puzzle_id, kind, started_at, duration_ms, result, moves_played, failed_at_move)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            attemptId,
            userId,
            parsed.date,
            parsed.puzzleId,
            kind,
            now - parsed.durationMs,
            parsed.durationMs,
            parsed.result,
            parsed.movesPlayed,
            parsed.failedAtMove ?? null,
          ],
        },
        ...(parsed.result === 'failed' ? [queueFailedPuzzleStatement(userId, parsed.puzzleId, now)] : []),
        {
          sql: `INSERT INTO lichess_submissions (attempt_id, user_id, run_id, puzzle_id, status, updated_at)
                VALUES (?, ?, '', ?, 'pending', ?)`,
          args: [attemptId, userId, parsed.puzzleId, now],
        },
        ratingEventStatement(
          attemptId,
          userId,
          'dailyPlan',
          puzzle.rating,
          puzzle.ratingDeviation,
          parsed.result === 'solved',
          now,
        ),
        {
          sql: `UPDATE daily_plan_items SET completed_at = ?, result = ?
                WHERE user_id = ? AND plan_date = ? AND puzzle_id = ? AND completed_at IS NULL`,
          args: [now, parsed.result, userId, parsed.date, parsed.puzzleId],
        },
        {
          sql: 'UPDATE daily_plans SET updated_at = ? WHERE user_id = ? AND plan_date = ?',
          args: [now, userId, parsed.date],
        },
      ];
    }
    await db.batch(statements, 'write');

    try {
      await flushPendingSubmissions(db, config, fetchImpl, userId);
    } catch (err) {
      console.warn('Failed to sync daily plan result to Lichess', err);
    }

    const plan = await loadPlan(userId, parsed.date, planError);
    return c.json(summaryOf(plan));
  });

  app.post('/hanging-attempts', async c => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = validateHangingAttempt(body);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);
    const userId = c.get('user').id;
    const itemRes = await db.execute({
      sql: `SELECT completed_at FROM daily_plan_items
            WHERE user_id = ? AND plan_date = ? AND puzzle_id = ? AND kind = 'hanging'`,
      args: [userId, parsed.date, parsed.exerciseId],
    });
    const item = itemRes.rows[0];
    if (!item) return c.json({ error: 'Daily hanging exercise not found' }, 404);
    if (item.completed_at != null) return c.json({ error: 'Daily hanging exercise already completed' }, 409);
    const exerciseRes = await db.execute({
      sql: `SELECT * FROM daily_plan_hanging_exercises
            WHERE id = ? AND user_id = ? AND plan_date = ?`,
      args: [parsed.exerciseId, userId, parsed.date],
    });
    const exercise = exerciseRes.rows[0];
    if (!exercise) return c.json({ error: 'Daily hanging exercise not found' }, 404);
    const expected = JSON.parse(String(exercise.answer)) as HangAnswer;
    if (!hangAnswersMatch(expected, parsed.answer)) return c.json({ correct: false });

    const now = Date.now();
    const updated = await db.batch(
      [
        {
          sql: `UPDATE daily_plan_items SET completed_at = ?, result = 'solved'
                WHERE user_id = ? AND plan_date = ? AND puzzle_id = ? AND kind = 'hanging' AND completed_at IS NULL`,
          args: [now, userId, parsed.date, parsed.exerciseId],
        },
        {
          sql: `UPDATE daily_plan_hanging_exercises SET completed_at = ?
                WHERE id = ? AND user_id = ? AND plan_date = ?`,
          args: [now, parsed.exerciseId, userId, parsed.date],
        },
        ratingEventStatement(
          parsed.exerciseId,
          userId,
          'dailyPlan',
          Number(exercise.puzzle_rating),
          Number(exercise.puzzle_deviation),
          true,
          now,
        ),
      ],
      'write',
    );
    if (!updated[0]?.rowsAffected) return c.json({ error: 'Daily hanging exercise already completed' }, 409);
    return c.json({ correct: true, plan: summaryOf(await loadPlan(userId, parsed.date)) });
  });

  app.get('/submissions', async c => c.json(await submissionSummary(db, c.get('user').id)));

  app.post('/submissions/retry', async c =>
    c.json(await flushPendingSubmissions(db, config, fetchImpl, c.get('user').id)),
  );

  return app;
}

const parseKind = (value: unknown): DailyPlanKind =>
  value === 'review'
    ? 'review'
    : value === 'calculation'
      ? 'calculation'
      : value === 'blind'
        ? 'blind'
        : value === 'hanging'
          ? 'hanging'
          : 'rating';

const parseHangType = (value: unknown): HangExerciseType =>
  value === 'variationBlunder' || value === 'loosePieces' ? value : 'oneMoveBlunder';

const parseResult = (value: unknown): DailyPlanResult => (value === 'solved' ? 'solved' : 'failed');

const sectionCount = (items: DailyPlanItem[], kind: DailyPlanKind) => {
  const matching = items.filter(item => item.kind === kind);
  return {
    total: matching.length,
    completed: matching.filter(item => item.completed).length,
    solved: matching.filter(item => item.result === 'solved').length,
    failed: matching.filter(item => item.result === 'failed').length,
  };
};

const countItems = (items: DailyPlanItem[]): DailyPlanCounts => ({
  total: items.length,
  completed: items.filter(item => item.completed).length,
  solved: items.filter(item => item.result === 'solved').length,
  failed: items.filter(item => item.result === 'failed').length,
  review: sectionCount(items, 'review'),
  rating: sectionCount(items, 'rating'),
  calculation: sectionCount(items, 'calculation'),
  blind: sectionCount(items, 'blind'),
  hanging: sectionCount(items, 'hanging'),
});

const summaryOf = (plan: DailyPlan): DailyPlanSummary => ({
  date: plan.date,
  createdAt: plan.createdAt,
  ...(plan.puzzleRating === undefined ? {} : { puzzleRating: plan.puzzleRating }),
  ...(plan.ratingMin === undefined ? {} : { ratingMin: plan.ratingMin }),
  ...(plan.ratingMax === undefined ? {} : { ratingMax: plan.ratingMax }),
  ...(plan.randomError === undefined ? {} : { randomError: plan.randomError }),
  needsReconnect: plan.needsReconnect,
  counts: plan.counts,
});

interface DailyPlanSettingsUpdate {
  date: string;
  settings: DailyPlanSettings;
}

const validateSettingsUpdate = (body: unknown): DailyPlanSettingsUpdate | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  if (typeof b.date !== 'string' || !isValidPlanDate(b.date)) return { error: 'date must be YYYY-MM-DD' };
  if (typeof b.settings !== 'object' || b.settings === null) return { error: 'settings are required' };
  const raw = b.settings as Record<string, unknown>;
  const values = {
    review: toInt(raw.review, 0),
    rating: toInt(raw.rating, 0),
    calculation: toInt(raw.calculation, 0),
    blind: toInt(raw.blind, 0),
    hanging: toInt(raw.hanging, 0),
  };
  if (Object.values(values).some(value => value === undefined || value > MAX_PLAN_PUZZLES))
    return { error: `Puzzle counts must be between 0 and ${MAX_PLAN_PUZZLES}` };
  return {
    date: b.date,
    settings: values as DailyPlanSettings,
  };
};

const validateAttempt = (body: unknown): DailyPlanAttemptInput | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  const date = typeof b.date === 'string' ? b.date : '';
  if (!isValidPlanDate(date)) return { error: 'date must be YYYY-MM-DD' };
  if (typeof b.puzzleId !== 'string' || !b.puzzleId) return { error: 'puzzleId is required' };
  const durationMs = toInt(b.durationMs, 0);
  if (durationMs === undefined || durationMs > MAX_ATTEMPT_MS) return { error: 'Invalid duration' };
  if (b.result !== 'solved' && b.result !== 'failed') return { error: 'result must be solved or failed' };
  const movesPlayed = toInt(b.movesPlayed, 0);
  if (movesPlayed === undefined) return { error: 'Invalid movesPlayed' };
  let failedAtMove: number | undefined;
  if (b.failedAtMove !== undefined) {
    failedAtMove = toInt(b.failedAtMove, 0);
    if (failedAtMove === undefined) return { error: 'Invalid failedAtMove' };
  }
  const moves = parsePlayedMoves(b.moves);
  if (moves === undefined) return { error: 'moves must be a list of UCI moves' };
  return {
    date,
    puzzleId: b.puzzleId,
    durationMs,
    result: b.result,
    movesPlayed,
    ...(failedAtMove === undefined ? {} : { failedAtMove }),
    moves,
  };
};

interface DailyHangingAttemptInput {
  date: string;
  exerciseId: string;
  answer: HangAnswer;
}

const validateHangingAttempt = (body: unknown): DailyHangingAttemptInput | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  if (typeof b.date !== 'string' || !isValidPlanDate(b.date)) return { error: 'date must be YYYY-MM-DD' };
  if (typeof b.exerciseId !== 'string' || !b.exerciseId) return { error: 'exerciseId is required' };
  if (typeof b.answer !== 'object' || b.answer === null) return { error: 'answer is required' };
  const answer = b.answer as Record<string, unknown>;
  if (answer.kind === 'moves') {
    if (
      !Array.isArray(answer.moves) ||
      answer.moves.length !== 2 ||
      !answer.moves.every(move => typeof move === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move))
    )
      return { error: 'moves must be exactly 2 UCI moves' };
    return {
      date: b.date,
      exerciseId: b.exerciseId,
      answer: { kind: 'moves', moves: answer.moves as string[] },
    };
  }
  if (answer.kind === 'squares') {
    if (
      !Array.isArray(answer.squares) ||
      answer.squares.length < 1 ||
      answer.squares.length > 8 ||
      !answer.squares.every(square => typeof square === 'string' && /^[a-h][1-8]$/.test(square))
    )
      return { error: 'squares must be 1-8 square strings' };
    if (new Set(answer.squares).size !== answer.squares.length) return { error: 'squares must be unique' };
    return {
      date: b.date,
      exerciseId: b.exerciseId,
      answer: { kind: 'squares', squares: answer.squares as string[] },
    };
  }
  return { error: 'answer must be moves or squares' };
};

const hangAnswersMatch = (expected: HangAnswer, actual: HangAnswer): boolean => {
  if (expected.kind !== actual.kind) return false;
  if (expected.kind === 'moves' && actual.kind === 'moves')
    return (
      expected.moves.length === actual.moves.length &&
      expected.moves.every((move, i) => move === actual.moves[i])
    );
  if (expected.kind === 'squares' && actual.kind === 'squares') {
    const left = [...expected.squares].sort();
    const right = [...actual.squares].sort();
    return left.length === right.length && left.every((square, i) => square === right[i]);
  }
  return false;
};

const toInt = (value: unknown, min: number): number | undefined => {
  const n =
    typeof value === 'number' ? Math.floor(value) : typeof value === 'string' ? parseInt(value, 10) : NaN;
  return Number.isFinite(n) && n >= min ? n : undefined;
};
