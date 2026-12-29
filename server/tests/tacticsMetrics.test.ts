// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { aggregateTacticsMetrics, getTacticsMetrics } from '../tacticsMetrics.ts';
import { createTestDb } from './helpers/testDb.ts';

describe('tactics metrics', () => {
  it('matches the in-memory aggregation across attempt sources and scopes rows by user', async () => {
    const db = await createTestDb();
    const userId = 'metrics-user';

    await db.execute({
      sql: `INSERT INTO daily_plan_attempts
              (id, user_id, plan_date, puzzle_id, kind, started_at, duration_ms, result,
               first_move_ms, pre_first_move_ms, hidden_ply, time_limit_violated, solution_length)
            VALUES
              ('daily-normal', ?, '2026-01-01', 'p1', 'rating', 1, 1000, 'solved', 300, NULL, NULL, NULL, NULL),
              ('daily-give-up', ?, '2026-01-01', 'p2', 'review', 2, 4000000, 'abandoned', -2, NULL, NULL, NULL, NULL),
              ('daily-calculation', ?, '2026-01-01', 'p3', 'calculation', 3, 5000, 'timeout', NULL, 2000, NULL, 1, 4),
              ('daily-blind-solved', ?, '2026-01-01', 'p4', 'blind', 4, 1000, 'success', NULL, NULL, 4, NULL, NULL),
              ('daily-blind-wrong', ?, '2026-01-01', 'p5', 'blind', 5, 200, 'wrong', NULL, NULL, 4, NULL, NULL),
              ('other-user', 'another-user', '2026-01-01', 'p6', 'rating', 6, 100, 'solved', 50, NULL, NULL, NULL, NULL)`,
      args: [userId, userId, userId, userId, userId],
    });

    await db.execute({
      sql: `INSERT INTO solve_session_items (session_id, position, kind, puzzle_id)
            VALUES ('metrics-session', 1, 'tactics', 'solve-normal'),
                   ('metrics-session', 2, 'calculation', 'solve-calculation')`,
    });
    await db.execute({
      sql: `INSERT INTO solve_attempts
              (id, session_id, user_id, puzzle_id, started_at, duration_ms, result, first_move_ms, pre_first_move_ms, solution_length)
            VALUES ('solve-normal', 'metrics-session', ?, 'solve-normal', 1, 2000, 'solved', 500, NULL, NULL),
                   ('solve-calculation', 'metrics-session', ?, 'solve-calculation', 2, 3000, 'success', NULL, 1000, 2)`,
      args: [userId, userId],
    });

    await db.execute({
      sql: `INSERT INTO sets (id, user_id, name, themes, puzzle_count, repetitions, created_at, mode)
            VALUES ('metrics-set', ?, 'Metrics', '[]', 2, 1, 1, 'normal'),
                   ('metrics-calc-set', ?, 'Metrics calculation', '[]', 1, 1, 1, 'calculation')`,
      args: [userId, userId],
    });
    await db.execute({
      sql: `INSERT INTO runs (id, set_id, user_id, seed, status, started_at)
            VALUES ('metrics-run', 'metrics-set', ?, 'seed', 'finished', 1),
                   ('metrics-calc-run', 'metrics-calc-set', ?, 'seed', 'finished', 1)`,
      args: [userId, userId],
    });
    await db.execute({
      sql: `INSERT INTO attempts (id, run_id, puzzle_id, round, started_at, duration_ms, result, first_move_ms, pre_first_move_ms)
            VALUES ('wood-normal', 'metrics-run', 'wood-normal', 1, 1, 500, 'wrong', 100, NULL),
                   ('wood-calculation', 'metrics-calc-run', 'wood-calculation', 1, 1, 4000, 'timeout', NULL, 1100)`,
    });
    await db.execute({
      sql: `INSERT INTO review_attempts (id, user_id, puzzle_id, started_at, duration_ms, result, first_move_ms)
            VALUES ('review-normal', ?, 'review-normal', 1, 300, 'solved', 50)`,
      args: [userId],
    });

    const expected = aggregateTacticsMetrics([
      { type: 'normal', result: 'solved', durationMs: 1000, firstMoveMs: 300 },
      { type: 'normal', result: 'abandoned', durationMs: 4000000, firstMoveMs: -2 },
      {
        type: 'calculation',
        result: 'timeout',
        durationMs: 5000,
        preFirstMoveMs: 2000,
        timeLimitViolated: 1,
        solutionLength: 4,
      },
      { type: 'blind', result: 'success', durationMs: 1000, hiddenPly: 4 },
      { type: 'blind', result: 'wrong', durationMs: 200, hiddenPly: 4 },
      { type: 'normal', result: 'solved', durationMs: 2000, firstMoveMs: 500 },
      {
        type: 'calculation',
        result: 'success',
        durationMs: 3000,
        preFirstMoveMs: 1000,
        solutionLength: 2,
      },
      { type: 'normal', result: 'wrong', durationMs: 500, firstMoveMs: 100 },
      { type: 'calculation', result: 'timeout', durationMs: 4000, preFirstMoveMs: 1100 },
      { type: 'normal', result: 'solved', durationMs: 300, firstMoveMs: 50 },
    ]);

    expect(await getTacticsMetrics(db, userId)).toEqual(expected);
  });

  it('returns compact SQL aggregates for large histories', async () => {
    const db = await createTestDb();
    const userId = 'scale-user';
    await db.execute({
      sql: `INSERT INTO daily_plan_attempts
              (id, user_id, plan_date, puzzle_id, kind, started_at, duration_ms, result, first_move_ms)
            SELECT 'scale-' || n, ?, '2026-01-01', 'p-' || n, 'rating', n, 1000 + n, 'solved', n + 1
            FROM generate_series(1, 1000) AS seq(n)`,
      args: [userId],
    });

    const execute = db.execute.bind(db);
    let returnedRows = 0;
    (db as any).execute = async (statement: any, args: any) => {
      const result = await execute(statement, args);
      returnedRows += result.rows.length;
      return result;
    };

    const metrics = await getTacticsMetrics(db, userId);
    expect(metrics.normal.attempts).toBe(1000);
    expect(metrics.normal.solved).toBe(1000);
    expect(returnedRows).toBe(1);
  });
});
