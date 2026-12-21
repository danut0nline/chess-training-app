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
import {
  DAILY_PLAN_BAND,
  DAILY_PLAN_RANDOM_COUNT,
  isValidPlanDate,
  type DailyPlan,
  type DailyPlanAttemptInput,
  type DailyPlanCounts,
  type DailyPlanItem,
  type DailyPlanKind,
  type DailyPlanNext,
  type DailyPlanResult,
  type DailyPlanSummary,
} from '../shared/dailyPlan.ts';

const MAX_ATTEMPT_MS = 60 * 60 * 1000;
const MAX_RATING = 4000;
const RANDOM_TOTAL = DAILY_PLAN_RANDOM_COUNT * 2;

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

  const pickBand = async (userId: string, rating: number): Promise<PickedBand> => {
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
        count: RANDOM_TOTAL,
        userId,
      });
      picked = { ids, ratingMin, ratingMax };
      if (ids.length >= RANDOM_TOTAL || (ratingMin === 0 && ratingMax === MAX_RATING)) return picked;
    }
  };

  const ensurePlan = async (userId: string, planDate: string): Promise<PlanError> => {
    const now = Date.now();
    const existing = await getPlan(userId, planDate);
    if (!existing) {
      const due = await db.execute({
        sql: `SELECT c.puzzle_id
              FROM review_cards c JOIN puzzles p ON p.id = c.puzzle_id
              WHERE c.user_id = ? AND c.due_at <= ?
              ORDER BY c.due_at, c.puzzle_id`,
        args: [userId, now],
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
    if (plan.puzzle_rating != null) return { needsReconnect: false };

    let rating: number | undefined;
    try {
      rating = await fetchPuzzleRating(db, config, userId, fetchImpl);
    } catch (err) {
      console.error('Failed to fetch the Lichess rating for the daily plan', err);
      return {
        needsReconnect: true,
        randomError: 'Failed to load your Lichess puzzle rating',
      };
    }
    if (rating === undefined)
      return {
        needsReconnect: true,
        randomError:
          'Your Lichess account has no puzzle rating yet. Solve a rated puzzle to unlock the random sections.',
      };

    const picked = await pickBand(userId, rating);
    if (picked.ids.length < RANDOM_TOTAL)
      return {
        needsReconnect: false,
        randomError: `Not enough puzzles in the library to build the random sections (found ${picked.ids.length}, need ${RANDOM_TOTAL}).`,
      };

    const countRes = await db.execute({
      sql: 'SELECT COUNT(*) AS n FROM daily_plan_items WHERE user_id = ? AND plan_date = ?',
      args: [userId, planDate],
    });
    const startPosition = Number(countRes.rows[0]?.n ?? 0);
    const statements: SqlStatement[] = picked.ids.map((puzzleId, i) => ({
      sql: `INSERT OR IGNORE INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
            VALUES (?, ?, ?, ?, ?)`,
      args: [
        userId,
        planDate,
        startPosition + i,
        i < DAILY_PLAN_RANDOM_COUNT ? 'rating' : 'calculation',
        puzzleId,
      ],
    }));
    statements.push({
      sql: `UPDATE daily_plans
            SET puzzle_rating = ?, rating_min = ?, rating_max = ?, updated_at = ?
            WHERE user_id = ? AND plan_date = ? AND puzzle_rating IS NULL`,
      args: [rating, picked.ratingMin, picked.ratingMax, Date.now(), userId, planDate],
    });
    await db.batch(statements, 'write');
    return { needsReconnect: false };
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
      sql: `SELECT i.position, i.kind, i.puzzle_id, i.completed_at, i.result, p.rating
            FROM daily_plan_items i LEFT JOIN puzzles p ON p.id = i.puzzle_id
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
        rating: row.rating == null ? 0 : Number(row.rating),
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
    const [puzzle] = await puzzlesByIds(db, [puzzleId]);
    if (!puzzle) return c.json({ error: 'Puzzle missing from library' }, 500);
    const themes = (await themesForPuzzles(db, [puzzleId])).get(puzzleId) ?? [];
    const kind = parseKind(row.kind);
    const position = Number(row.position);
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

  app.get('/submissions', async c => c.json(await submissionSummary(db, c.get('user').id)));

  app.post('/submissions/retry', async c =>
    c.json(await flushPendingSubmissions(db, config, fetchImpl, c.get('user').id)),
  );

  return app;
}

const parseKind = (value: unknown): DailyPlanKind =>
  value === 'review' ? 'review' : value === 'calculation' ? 'calculation' : 'rating';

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

const toInt = (value: unknown, min: number): number | undefined => {
  const n =
    typeof value === 'number' ? Math.floor(value) : typeof value === 'string' ? parseInt(value, 10) : NaN;
  return Number.isFinite(n) && n >= min ? n : undefined;
};
