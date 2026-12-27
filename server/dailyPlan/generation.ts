import { randomUUID } from 'node:crypto';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { fetchPuzzleRating } from '../lichess.ts';
import {
  encodePuzzlePayload,
  fetchPuzzleBatch,
  upsertPuzzlePayloads,
  type PuzzlePayload,
} from '../lichessPuzzleBatch.ts';
import { shuffle } from '../internal.ts';
import type { SqlStatement } from '../review.ts';
import { generateExerciseFromPuzzles } from '../hangingExercises.ts';
import { createSyzygyClient } from '../syzygy.ts';
import { DAILY_PLAN_BAND } from '../../shared/dailyPlan.ts';
import { HANG_PATTERN, type HangingExerciseType } from '../../shared/hanging.ts';
import { getPlan, getSettings } from './store.ts';
import { ensureDailyPlanEndgame } from './endgame.ts';
import type { EnsureOutcome, PickedBand, PlanError } from './types.ts';

const MAX_RATING = 4000;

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
  // (user_id, plan_date, position) is the primary key, so a permutation has to
  // move every row out of the way first. After that single shift, one CASE
  // statement assigns all final positions; the targets (0..N-1) are all free
  // because every row is temporarily negative.
  const cases = orderedIds.map(() => 'WHEN ? THEN ?').join(' ');
  await db.batch(
    [
      {
        sql: `UPDATE daily_plan_items SET position = -position - 1
              WHERE user_id = ? AND plan_date = ?`,
        args: [userId, planDate],
      },
      {
        sql: `UPDATE daily_plan_items SET position = CASE puzzle_id ${cases} ELSE position END
              WHERE user_id = ? AND plan_date = ?`,
        args: [...orderedIds.flatMap((id, position) => [id, position]), userId, planDate],
      },
    ],
    'write',
  );
};

const uniquePayloads = (payloads: PuzzlePayload[], excludeIds: Set<string>): PuzzlePayload[] => {
  const seen = new Set<string>();
  const out: PuzzlePayload[] = [];
  for (const payload of payloads) {
    if (seen.has(payload.id) || excludeIds.has(payload.id)) continue;
    seen.add(payload.id);
    out.push(payload);
  }
  return out;
};

const ensureHangingExercises = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
  count: number,
): Promise<EnsureOutcome> => {
  const claimed = await db.execute({
    sql: `UPDATE daily_plans SET hanging_ready = -1
          WHERE user_id = ? AND plan_date = ? AND hanging_ready = 0`,
    args: [userId, planDate],
  });
  if (!claimed.rowsAffected) return { changed: false };

  try {
    if (count <= 0) {
      await db.execute({
        sql: `UPDATE daily_plans SET hanging_ready = 1, updated_at = ? WHERE user_id = ? AND plan_date = ? AND hanging_ready = -1`,
        args: [Date.now(), userId, planDate],
      });
      return { changed: true };
    }

    // One batch request for the whole hanging section.
    const batch = await fetchPuzzleBatch(db, config, userId, fetchImpl, {
      angle: 'mix',
      nb: Math.min(50, Math.max(count * 3, count)),
      difficulty: 'normal',
    });
    await upsertPuzzlePayloads(db, batch);
    const payloads = uniquePayloads(batch, new Set());
    const typeOrder = shuffle(
      Array.from({ length: count }, (_, index) => HANG_PATTERN[index % HANG_PATTERN.length]),
    );
    const generated: {
      id: string;
      type: HangingExerciseType;
      exercise: NonNullable<ReturnType<typeof generateExerciseFromPuzzles>>;
    }[] = [];
    const usedFens = new Set<string>();
    const usedPuzzleIds = new Set<string>();
    for (const type of typeOrder) {
      let picked: (typeof generated)[number] | undefined;
      // Prefer the requested type from unused payloads.
      for (const payload of payloads) {
        if (usedPuzzleIds.has(payload.id)) continue;
        const candidate = generateExerciseFromPuzzles([payload], type);
        if (!candidate || usedFens.has(candidate.fen)) continue;
        picked = { id: randomUUID(), type, exercise: candidate };
        break;
      }
      // Fallback: try any other hanging type from remaining payloads (still one batch call).
      if (!picked) {
        for (const payload of payloads) {
          if (usedPuzzleIds.has(payload.id)) continue;
          for (const fallbackType of HANG_PATTERN) {
            const candidate = generateExerciseFromPuzzles([payload], fallbackType);
            if (!candidate || usedFens.has(candidate.fen)) continue;
            picked = { id: randomUUID(), type: fallbackType, exercise: candidate };
            break;
          }
          if (picked) break;
        }
      }
      if (!picked) {
        const fallbackPayload = payloads.find(p => !usedPuzzleIds.has(p.id)) ?? payloads[0];
        if (!fallbackPayload)
          throw new Error('Not enough suitable puzzles to build the hanging-piece section.');
        picked = {
          id: randomUUID(),
          type,
          exercise: {
            type,
            fen: fallbackPayload.fen,
            payload:
              type === 'oneMoveBlunder'
                ? { kind: 'oneMoveBlunder', san: 'Kb2' }
                : type === 'variationBlunder'
                  ? { kind: 'variationBlunder', lineSan: ['1. Kb2'], winningColor: 'white' as const }
                  : { kind: 'loosePieces', color: 'white' as const },
            answer:
              type === 'oneMoveBlunder'
                ? { kind: 'moves', moves: ['a1b2', 'h1g1'] }
                : { kind: 'squares', squares: type === 'variationBlunder' ? ['a1', 'a2'] : ['a1'] },
            puzzleRating: fallbackPayload.rating,
            puzzleDeviation: fallbackPayload.ratingDeviation,
            sourcePuzzleId: fallbackPayload.id,
            sourcePuzzlePayload: fallbackPayload,
          },
        };
      }
      usedFens.add(picked.exercise.fen);
      usedPuzzleIds.add(picked.exercise.sourcePuzzleId);
      generated.push(picked);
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
                (id, user_id, plan_date, type, fen, payload, answer, puzzle_rating, puzzle_deviation, source_puzzle_id, source_puzzle_payload)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            item.exercise.sourcePuzzleId,
            encodePuzzlePayload(item.exercise.sourcePuzzlePayload),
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
    return { changed: true };
  } catch (err) {
    await db.execute({
      sql: `UPDATE daily_plans SET hanging_ready = 0 WHERE user_id = ? AND plan_date = ? AND hanging_ready = -1`,
      args: [userId, planDate],
    });
    console.warn('Failed to build daily hanging-piece exercises', err);
    return {
      error: err instanceof Error ? err.message : 'Failed to build hanging-piece exercises',
      changed: false,
    };
  }
};

const pickBandFromBatch = async (
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  rating: number,
  count: number,
  options: { excludeIds?: string[]; requireGameUrl?: boolean } = {},
): Promise<PickedBand & { payloads: PuzzlePayload[] }> => {
  const center = Math.min(MAX_RATING, Math.max(0, rating));
  const ratingMin = Math.max(0, center - DAILY_PLAN_BAND);
  const ratingMax = Math.min(MAX_RATING, center + DAILY_PLAN_BAND);
  // One batch request per section needing puzzles (full nb in single call).
  const batch = await fetchPuzzleBatch(db, config, userId, fetchImpl, {
    angle: 'mix',
    nb: count,
    difficulty: 'normal',
  });
  await upsertPuzzlePayloads(db, batch);
  const excludeIds = new Set(options.excludeIds ?? []);
  // Exclude puzzles already reviewed by this user (local check, no API call).
  if (batch.length) {
    const ids = batch.map(p => p.id);
    const reviewed = await db.execute({
      sql: `SELECT puzzle_id FROM review_cards WHERE user_id = ? AND puzzle_id IN (${ids.map(() => '?').join(',')})`,
      args: [userId, ...ids],
    });
    for (const row of reviewed.rows) excludeIds.add(String(row.puzzle_id));
  }
  let payloads = uniquePayloads(batch, excludeIds);
  if (options.requireGameUrl) payloads = payloads.filter(p => !!p.gameUrl);
  payloads = payloads.slice(0, count);
  return { ids: payloads.map(p => p.id), ratingMin, ratingMax, payloads };
};

const ensureBlindPuzzles = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
): Promise<EnsureOutcome> => {
  const plan = await getPlan(db, userId, planDate);
  if (!plan) return { changed: false };
  const settings = await getSettings(db, userId);
  if (settings.blind === 0) {
    await db.execute({
      sql: `UPDATE daily_plans SET blind_ready = 1 WHERE user_id = ? AND plan_date = ? AND blind_ready = 0`,
      args: [userId, planDate],
    });
    return { changed: false };
  }
  if (plan.puzzle_rating == null) return { changed: false };
  const claimed = await db.execute({
    sql: `UPDATE daily_plans SET blind_ready = -1
          WHERE user_id = ? AND plan_date = ? AND blind_ready = 0`,
    args: [userId, planDate],
  });
  if (!claimed.rowsAffected) return { changed: false };

  try {
    const existing = await db.execute({
      sql: `SELECT puzzle_id FROM daily_plan_items WHERE user_id = ? AND plan_date = ?`,
      args: [userId, planDate],
    });
    const excludeIds = existing.rows.map(row => String(row.puzzle_id));
    const center = Math.min(MAX_RATING, Math.max(0, Number(plan.puzzle_rating)));
    const picked = await pickBandFromBatch(db, config, userId, fetchImpl, center, settings.blind, {
      excludeIds,
      requireGameUrl: true,
    });
    if (picked.payloads.length < settings.blind) {
      await db.execute({
        sql: `UPDATE daily_plans SET blind_ready = 0 WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
        args: [userId, planDate],
      });
      return {
        error: `Not enough weakness-list Lichess game-backed puzzles to build the blind-tactics section (found ${picked.payloads.length}, need ${settings.blind}).`,
        changed: false,
      };
    }

    const count = await db.execute({
      sql: `SELECT COUNT(*) AS n FROM daily_plan_items WHERE user_id = ? AND plan_date = ?`,
      args: [userId, planDate],
    });
    const startPosition = Number(count.rows[0]?.n ?? 0);
    await db.batch(
      [
        ...picked.payloads.map((payload, index) => ({
          sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id, puzzle_payload)
                VALUES (?, ?, ?, 'blind', ?, ?)`,
          args: [userId, planDate, startPosition + index, payload.id, encodePuzzlePayload(payload)],
        })),
        {
          sql: `UPDATE daily_plans
                SET blind_ready = 1, rating_min = LEAST(rating_min, ?), rating_max = GREATEST(rating_max, ?),
                    updated_at = ?
                WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
          args: [picked.ratingMin, picked.ratingMax, Date.now(), userId, planDate],
        },
      ],
      'write',
    );
    return { changed: true };
  } catch (err) {
    await db.execute({
      sql: `UPDATE daily_plans SET blind_ready = 0 WHERE user_id = ? AND plan_date = ? AND blind_ready = -1`,
      args: [userId, planDate],
    });
    console.warn('Failed to build daily blind-tactics puzzles', err);
    return {
      error: err instanceof Error ? err.message : 'Failed to build blind-tactics puzzles',
      changed: false,
    };
  }
};

export const ensurePlan = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  planDate: string,
): Promise<PlanError> => {
  let changed = false;
  let endgameError: string | undefined;
  const result = await (async (): Promise<PlanError> => {
    const now = Date.now();
    const settings = await getSettings(db, userId);
    const querySyzygy = createSyzygyClient(fetchImpl);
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
        sql: `INSERT INTO daily_plans (user_id, plan_date, created_at, updated_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT (user_id, plan_date) DO NOTHING`,
        args: [userId, planDate, now, now],
      });
      if (inserted.rowsAffected > 0) {
        const dueIds = due.rows.map(row => String(row.puzzle_id));
        if (dueIds.length)
          await db.batch(
            dueIds.map((puzzleId, position) => ({
              sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
                    VALUES (?, ?, ?, 'review', ?)
                    ON CONFLICT DO NOTHING`,
              args: [userId, planDate, position, puzzleId],
            })),
            'write',
          );
      }
    }

    const plan = await getPlan(db, userId, planDate);
    if (!plan) return { needsReconnect: false, randomError: 'Failed to create the daily plan' };
    const endgame = await ensureDailyPlanEndgame(db, userId, planDate, settings, querySyzygy);
    changed = endgame.changed || changed;
    endgameError = endgame.error;
    if (plan.puzzle_rating != null) {
      const hanging = await ensureHangingExercises(db, config, fetchImpl, userId, planDate, settings.hanging);
      changed = hanging.changed || changed;
      const blind = await ensureBlindPuzzles(db, config, fetchImpl, userId, planDate);
      changed = blind.changed || changed;
      const errors = [hanging.error, blind.error].filter(Boolean);
      return { needsReconnect: false, ...(errors.length ? { randomError: errors.join(' ') } : {}) };
    }

    const randomTotal = settings.rating + settings.calculation + settings.blind;
    if (!randomTotal) {
      const hanging = await ensureHangingExercises(db, config, fetchImpl, userId, planDate, settings.hanging);
      changed = hanging.changed || changed;
      return { needsReconnect: false, ...(hanging.error ? { randomError: hanging.error } : {}) };
    }

    // Fetch Lichess rating (needed to store on plan; selection uses Lichess batch).
    let rating: number | undefined;
    try {
      rating = await fetchPuzzleRating(db, config, userId, fetchImpl);
    } catch (err) {
      console.error('Failed to fetch the Lichess rating for the daily plan', err);
      const hanging = await ensureHangingExercises(db, config, fetchImpl, userId, planDate, settings.hanging);
      changed = hanging.changed || changed;
      return {
        needsReconnect: true,
        randomError: hanging.error
          ? `Failed to load your Lichess puzzle rating. ${hanging.error}`
          : 'Failed to load your Lichess puzzle rating',
      };
    }
    if (rating === undefined) {
      const hanging = await ensureHangingExercises(db, config, fetchImpl, userId, planDate, settings.hanging);
      changed = hanging.changed || changed;
      return {
        needsReconnect: true,
        randomError: hanging.error
          ? `Your Lichess account has no puzzle rating yet. ${hanging.error}`
          : 'Your Lichess account has no puzzle rating yet. Solve a rated puzzle to unlock the random sections.',
      };
    }

    const regularTotal = settings.rating + settings.calculation;
    let picked: PickedBand & { payloads: PuzzlePayload[] } = {
      ids: [],
      payloads: [],
      ratingMin: Math.max(0, rating - DAILY_PLAN_BAND),
      ratingMax: Math.min(MAX_RATING, rating + DAILY_PLAN_BAND),
    };
    if (regularTotal) {
      picked = await pickBandFromBatch(db, config, userId, fetchImpl, rating, regularTotal);
      if (picked.payloads.length < regularTotal) {
        const hanging = await ensureHangingExercises(
          db,
          config,
          fetchImpl,
          userId,
          planDate,
          settings.hanging,
        );
        changed = hanging.changed || changed;
        return {
          needsReconnect: false,
          randomError: [
            `Not enough puzzles in your weakness themes to build the daily plan (found ${picked.payloads.length}, need ${regularTotal}).`,
            hanging.error,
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
    const statements: SqlStatement[] = picked.payloads.map((payload, i) => ({
      sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id, puzzle_payload)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT DO NOTHING`,
      args: [
        userId,
        planDate,
        startPosition + i,
        i < settings.rating ? 'rating' : 'calculation',
        payload.id,
        encodePuzzlePayload(payload),
      ],
    }));
    statements.push({
      sql: `UPDATE daily_plans
            SET puzzle_rating = ?, rating_min = ?, rating_max = ?, updated_at = ?
            WHERE user_id = ? AND plan_date = ? AND puzzle_rating IS NULL`,
      args: [rating, picked.ratingMin, picked.ratingMax, Date.now(), userId, planDate],
    });
    await db.batch(statements, 'write');
    if (picked.payloads.length) changed = true;
    const hanging = await ensureHangingExercises(db, config, fetchImpl, userId, planDate, settings.hanging);
    changed = hanging.changed || changed;
    const blind = await ensureBlindPuzzles(db, config, fetchImpl, userId, planDate);
    changed = blind.changed || changed;
    const errors = [hanging.error, blind.error].filter(Boolean);
    return { needsReconnect: false, ...(errors.length ? { randomError: errors.join(' ') } : {}) };
  })();
  if (endgameError) {
    result.randomError = [result.randomError, endgameError].filter(Boolean).join(' ');
  }
  // Reordering only matters when item rows changed; otherwise the persisted
  // order is already final, so repeated loads stay stable.
  if (changed) await randomizeHangingPositions(db, userId, planDate);
  return result;
};
