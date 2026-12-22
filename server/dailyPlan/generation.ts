// Lazy plan generation: review snapshot, weakness-themed puzzle bands, blind
// tactics and hanging-piece exercises.

import { randomUUID } from 'node:crypto';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { fetchPuzzleRating } from '../lichess.ts';
import { pickPuzzlesExcludingReviewCards } from '../puzzles.ts';
import type { SqlStatement } from '../review.ts';
import { generateExercise } from '../hangingExercises.ts';
import { rankUserWeaknesses } from '../weaknesses.ts';
import { DAILY_PLAN_BAND } from '../../shared/dailyPlan.ts';
import { HANG_PATTERN, type HangExerciseType } from '../../shared/hanging.ts';
import { getPlan, getSettings } from './store.ts';
import type { PickedBand, PlanError } from './types.ts';

const MAX_RATING = 4000;
const WEAKNESS_THEME_LIMIT = 5;

const weakThemesFor = async (db: Db, userId: string): Promise<string[]> =>
  (await rankUserWeaknesses(db, userId)).slice(0, WEAKNESS_THEME_LIMIT).map(weakness => weakness.theme);

const shuffle = <T>(items: T[]): T[] => {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

const randomizeHangingPositions = async (db: Db, userId: string, planDate: string) => {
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
  db: Db,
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
    await randomizeHangingPositions(db, userId, planDate);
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
  db: Db,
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
  db: Db,
  userId: string,
  planDate: string,
  themes: string[],
): Promise<string | undefined> => {
  const plan = await getPlan(db, userId, planDate);
  if (!plan) return undefined;
  const settings = await getSettings(db, userId);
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
    const picked = await pickBand(db, userId, center, settings.blind, themes, {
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
    await randomizeHangingPositions(db, userId, planDate);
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

export const ensurePlan = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
): Promise<PlanError> => {
  const now = Date.now();
  const settings = await getSettings(db, userId);
  const themes =
    settings.rating + settings.calculation + settings.blind + settings.hanging > 0
      ? await weakThemesFor(db, userId)
      : [];
  const existing = await getPlan(db, userId, planDate);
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

  const plan = await getPlan(db, userId, planDate);
  if (!plan) return { needsReconnect: false, randomError: 'Failed to create the daily plan' };
  if (plan.puzzle_rating != null) {
    const hangingError = await ensureHangingExercises(db, userId, planDate, settings.hanging, themes);
    const blindError = await ensureBlindPuzzles(db, userId, planDate, themes);
    const errors = [hangingError, blindError].filter(Boolean);
    return { needsReconnect: false, ...(errors.length ? { randomError: errors.join(' ') } : {}) };
  }

  const randomTotal = settings.rating + settings.calculation + settings.blind;
  if (!randomTotal) {
    const hangingError = await ensureHangingExercises(db, userId, planDate, settings.hanging, themes);
    return { needsReconnect: false, ...(hangingError ? { randomError: hangingError } : {}) };
  }

  if (!themes.length) {
    const hangingError = await ensureHangingExercises(db, userId, planDate, settings.hanging, themes);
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
    const hangingError = await ensureHangingExercises(db, userId, planDate, settings.hanging, themes);
    return {
      needsReconnect: true,
      randomError: hangingError
        ? `Failed to load your Lichess puzzle rating. ${hangingError}`
        : 'Failed to load your Lichess puzzle rating',
    };
  }
  if (rating === undefined) {
    const hangingError = await ensureHangingExercises(db, userId, planDate, settings.hanging, themes);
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
    picked = await pickBand(db, userId, rating, regularTotal, themes);
    if (picked.ids.length < regularTotal) {
      const hangingError = await ensureHangingExercises(db, userId, planDate, settings.hanging, themes);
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
  const hangingError = await ensureHangingExercises(db, userId, planDate, settings.hanging, themes);
  const blindError = await ensureBlindPuzzles(db, userId, planDate, themes);
  await randomizeHangingPositions(db, userId, planDate);
  const errors = [hangingError, blindError].filter(Boolean);
  return { needsReconnect: false, ...(errors.length ? { randomError: errors.join(' ') } : {}) };
};
