// Recording attempts against plan items: solution validation, review
// scheduling, Lichess submission queueing and hanging-answer checking.

import type { Context } from 'hono';
import { randomUUID } from 'node:crypto';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import type { Env } from '../middleware.ts';
import { answersMatch, readJsonBody } from '../internal.ts';
import { puzzlesByIds } from '../puzzles.ts';
import { parsePuzzlePayload, upsertPlayedPuzzle } from '../lichessPuzzleBatch.ts';
import { validatePlayedMoves } from '../puzzleValidation.ts';
import { prepareReviewAttempt, queueFailedPuzzleStatement, type SqlStatement } from '../review.ts';
import { schedulePendingSubmissionFlush, shouldSubmitPuzzleToLichess } from '../submissions.ts';
import { orphanMistakeCardCleanupStatement } from '../gameMistakes.ts';
import {
  ratingEventKey,
  ratingEventStatements,
  skillTypeForDailyPlanKind,
  skillTypeForHangingType,
} from '../rating.ts';
import type { DailyPlan, DailyPlanAttemptInput } from '../../shared/dailyPlan.ts';
import type { HangingAnswer } from '../../shared/hanging.ts';
import { parseKind, summaryOf } from './serving.ts';
import { validateAttempt, validateHangingAttempt } from './validation.ts';
import type { PlanError } from './types.ts';

export interface AttemptDeps {
  db: Db;
  config: Config;
  fetch: typeof fetch;
  ensurePlan: (userId: string, planDate: string) => Promise<PlanError>;
  loadPlan: (userId: string, planDate: string, error?: PlanError) => Promise<DailyPlan>;
}

const handleMistakeRetry = async (
  c: Context<Env>,
  deps: AttemptDeps,
  parsed: DailyPlanAttemptInput,
  planError: PlanError,
): Promise<Response> => {
  const { db, config, fetch: fetchImpl, loadPlan } = deps;
  const userId = c.get('user').id;
  const retryId = parsed.retryId!;
  const outcome = await db.transaction('write', async tx => {
    const itemRes = await tx.execute({
      sql: `SELECT kind, completed_at, result, puzzle_payload FROM daily_plan_items
            WHERE user_id = ? AND plan_date = ? AND puzzle_id = ? FOR UPDATE`,
      args: [userId, parsed.date, parsed.puzzleId],
    });
    const item = itemRes.rows[0];
    if (!item) return { status: 404 as const, error: 'Plan item not found' };
    if (item.kind !== 'reviewMistake' || item.completed_at == null || item.result !== 'failed')
      return { status: 409 as const, error: 'Only failed game-mistake items can be retried' };

    const existing = await tx.execute({
      sql: 'SELECT user_id, puzzle_id FROM review_attempts WHERE id = ?',
      args: [retryId],
    });
    if (existing.rows[0]) {
      if (existing.rows[0].user_id !== userId || existing.rows[0].puzzle_id !== parsed.puzzleId)
        return { status: 409 as const, error: 'Retry ID already used' };
      return { status: 200 as const };
    }

    const [dbPuzzle] = await puzzlesByIds(tx, [parsed.puzzleId]);
    const payload = parsePuzzlePayload(item.puzzle_payload == null ? undefined : String(item.puzzle_payload));
    const puzzle = dbPuzzle ?? payload;
    if (!puzzle) return { status: 500 as const, error: 'Puzzle missing from library' };
    const moveError = validatePlayedMoves(puzzle.moves, parsed.result, parsed.moves, parsed.failedAtMove);
    if (moveError) return { status: 422 as const, error: moveError };
    const cardRes = await tx.execute({
      sql: 'SELECT * FROM review_cards WHERE user_id = ? AND puzzle_id = ? FOR UPDATE',
      args: [userId, parsed.puzzleId],
    });
    const card = cardRes.rows[0];
    if (!card) return { status: 404 as const, error: 'Review card not found' };
    if (card.last_result !== 'failed')
      return { status: 409 as const, error: 'Only failed review attempts can be retried' };
    const prepared = prepareReviewAttempt(userId, card, parsed, Date.now(), retryId);
    await tx.batch(
      [
        ...prepared.statements,
        ...(parsed.result === 'solved' ? [orphanMistakeCardCleanupStatement(userId, parsed.puzzleId)] : []),
      ],
      'write',
    );
    return { status: 200 as const };
  });
  if (outcome.status !== 200) return c.json({ error: outcome.error }, outcome.status);
  schedulePendingSubmissionFlush(db, config, fetchImpl, userId);
  return c.json(summaryOf(await loadPlan(userId, parsed.date, planError)));
};

export const handlePlanAttempt = async (c: Context<Env>, deps: AttemptDeps): Promise<Response> => {
  const { db, config, fetch: fetchImpl, ensurePlan, loadPlan } = deps;
  const json = await readJsonBody(c);
  if ('response' in json) return json.response;
  const parsed = validateAttempt(json.body);
  if ('error' in parsed) return c.json({ error: parsed.error }, 422);

  const userId = c.get('user').id;
  const planError = await ensurePlan(userId, parsed.date);
  if (parsed.retryId) return handleMistakeRetry(c, deps, parsed, planError);
  const itemRes = await db.execute({
    sql: `SELECT kind, completed_at, puzzle_payload FROM daily_plan_items
          WHERE user_id = ? AND plan_date = ? AND puzzle_id = ?`,
    args: [userId, parsed.date, parsed.puzzleId],
  });
  const item = itemRes.rows[0];
  if (!item) return c.json({ error: 'Plan item not found' }, 404);
  if (item.completed_at != null) return c.json({ error: 'Plan item already completed' }, 409);

  // SEC-16: verify the played moves match the puzzle solution.
  const [dbPuzzle] = await puzzlesByIds(db, [parsed.puzzleId]);
  const payload = parsePuzzlePayload(item.puzzle_payload == null ? undefined : String(item.puzzle_payload));
  const puzzle = dbPuzzle ? { ...dbPuzzle, themes: (payload?.themes ?? []) as string[] } : payload;
  if (!puzzle) return c.json({ error: 'Puzzle missing from library' }, 500);
  const moveError = validatePlayedMoves(puzzle.moves, parsed.result, parsed.moves, parsed.failedAtMove);
  if (moveError) return c.json({ error: moveError }, 422);

  // Idempotent safety upsert (puzzles are also saved on fetch; correction #21).
  if (payload) await upsertPlayedPuzzle(db, payload);
  else if (dbPuzzle)
    await upsertPlayedPuzzle(db, {
      ...dbPuzzle,
      popularity: null,
      plays: null,
      gameUrl: null,
      openingTags: null,
      themes: [],
    });

  const kind = parseKind(item.kind);
  const skillType = skillTypeForDailyPlanKind(String(item.kind));
  if (!skillType) return c.json({ error: 'Unsupported daily plan item type' }, 500);
  const now = Date.now();
  let statements: SqlStatement[];
  if (kind === 'review' || kind === 'reviewMistake') {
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
      ...(await ratingEventStatements(
        db,
        prepared.attemptId,
        userId,
        'dailyPlan',
        skillType,
        ratingEventKey(
          'reviewCard',
          userId,
          `${parsed.puzzleId}:${card.last_reviewed_at ?? card.created_at}`,
        ),
        puzzle.rating,
        puzzle.ratingDeviation,
        parsed.result === 'solved',
        now,
      )),
      {
        sql: `UPDATE daily_plan_items SET completed_at = ?, result = ?
              WHERE user_id = ? AND plan_date = ? AND puzzle_id = ? AND completed_at IS NULL`,
        args: [now, parsed.result, userId, parsed.date, parsed.puzzleId],
      },
      {
        sql: 'UPDATE daily_plans SET updated_at = ? WHERE user_id = ? AND plan_date = ?',
        args: [now, userId, parsed.date],
      },
      ...(kind === 'review' || parsed.result === 'solved'
        ? [orphanMistakeCardCleanupStatement(userId, parsed.puzzleId)]
        : []),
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
      ...(shouldSubmitPuzzleToLichess(parsed.puzzleId)
        ? [
            {
              sql: `INSERT INTO lichess_submissions (attempt_id, user_id, run_id, puzzle_id, status, updated_at)
                    VALUES (?, ?, '', ?, 'pending', ?)`,
              args: [attemptId, userId, parsed.puzzleId, now],
            },
          ]
        : []),
      ...(await ratingEventStatements(
        db,
        attemptId,
        userId,
        'dailyPlan',
        skillType,
        ratingEventKey('dailyPlan', userId, `${parsed.date}:${parsed.puzzleId}`),
        puzzle.rating,
        puzzle.ratingDeviation,
        parsed.result === 'solved',
        now,
      )),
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

  // The local attempt/plan state is committed; sync with Lichess in the
  // background so a slow or hung submission never delays the response.
  schedulePendingSubmissionFlush(db, config, fetchImpl, userId);

  const plan = await loadPlan(userId, parsed.date, planError);
  return c.json(summaryOf(plan));
};

export const handleHangingAttempt = async (c: Context<Env>, deps: AttemptDeps): Promise<Response> => {
  const { db, loadPlan } = deps;
  const json = await readJsonBody(c);
  if ('response' in json) return json.response;
  const parsed = validateHangingAttempt(json.body);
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
  const skillType = skillTypeForHangingType(String(exercise.type));
  if (!skillType) return c.json({ error: 'Unsupported hanging exercise type' }, 500);
  const expected = JSON.parse(String(exercise.answer)) as HangingAnswer;
  const wrongAnswer = !parsed.giveUp && !!parsed.answer && !answersMatch(expected, parsed.answer);
  const analyzedBlunder = String(exercise.type) === 'analyzedBlunder';
  if (wrongAnswer && !analyzedBlunder) return c.json({ correct: false });

  const now = Date.now();
  // Analyzed-game blunders allow one attempt: a wrong answer is final (revealed).
  const solved = !parsed.giveUp && !wrongAnswer;
  const payload = parsePuzzlePayload(
    exercise.source_puzzle_payload == null ? undefined : String(exercise.source_puzzle_payload),
  );
  if (payload) await upsertPlayedPuzzle(db, payload);
  const updated = await db.batch(
    [
      {
        sql: `UPDATE daily_plan_items SET completed_at = ?, result = ?
              WHERE user_id = ? AND plan_date = ? AND puzzle_id = ? AND kind = 'hanging' AND completed_at IS NULL`,
        args: [now, solved ? 'solved' : 'failed', userId, parsed.date, parsed.exerciseId],
      },
      {
        sql: `UPDATE daily_plan_hanging_exercises SET completed_at = ?
              WHERE id = ? AND user_id = ? AND plan_date = ?`,
        args: [now, parsed.exerciseId, userId, parsed.date],
      },
      ...(await ratingEventStatements(
        db,
        parsed.exerciseId,
        userId,
        'dailyPlan',
        skillType,
        ratingEventKey('dailyHanging', userId, `${parsed.date}:${parsed.exerciseId}`),
        Number(exercise.puzzle_rating),
        Number(exercise.puzzle_deviation),
        solved,
        now,
      )),
    ],
    'write',
  );
  if (!updated[0]?.rowsAffected) return c.json({ error: 'Daily hanging exercise already completed' }, 409);
  return c.json({
    correct: solved,
    ...(parsed.giveUp ? { gaveUp: true, answer: expected } : {}),
    ...(wrongAnswer && analyzedBlunder ? { revealed: true, answer: expected } : {}),
    plan: summaryOf(await loadPlan(userId, parsed.date)),
  });
};
