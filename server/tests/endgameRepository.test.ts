// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { validateEndgameChallenge } from '../../shared/endgame.ts';
import { createDb, migrate } from '../db.ts';
import {
  MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER,
  getEndgameAttemptReceipt,
  getEndgameChallenge,
  getEndgameOptimalMoveCount,
  getEndgameOverview,
  getEndgameProgress,
  listEndgameAttempts,
  recordEndgameAttempt,
  saveEndgameChallenge,
  setEndgameOptimalMoveCount,
  type EndgameAttemptInput,
} from '../endgameRepository.ts';

const validChallenge = () => {
  const result = validateEndgameChallenge({
    materialFamily: 'KPvK',
    fen: '7k/8/5K2/8/4P3/8/8/8 w - - 0 1',
    objective: 'win',
    sideToTrain: 'white',
    tablebase: { source: 'syzygy', wdl: 2, dtz: 1 },
  });
  if (!result.ok) throw new Error('Invalid challenge fixture.');
  return result.value;
};

describe('endgame persistence', () => {
  it('migrates repeatedly and persists canonical challenge data idempotently', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    await migrate(db);
    const challenge = validChallenge();

    await saveEndgameChallenge(db, challenge, 100);
    await saveEndgameChallenge(db, challenge, 200);

    expect(await getEndgameChallenge(db, challenge.challengeId)).toEqual(challenge);
    const stored = await db.execute('SELECT created_at FROM endgame_challenges WHERE challenge_id = ?', [
      challenge.challengeId,
    ]);
    expect(Number(stored.rows[0].created_at)).toBe(100);
  });

  it('stores the Syzygy optimal reference once and never overwrites it', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    const challenge = validChallenge();

    await saveEndgameChallenge(db, challenge, 100, 7);
    expect(await getEndgameOptimalMoveCount(db, challenge.challengeId)).toBe(7);

    await saveEndgameChallenge(db, challenge, 200, 9);
    expect(await getEndgameOptimalMoveCount(db, challenge.challengeId)).toBe(7);

    await setEndgameOptimalMoveCount(db, challenge.challengeId, 11);
    expect(await getEndgameOptimalMoveCount(db, challenge.challengeId)).toBe(7);
  });

  it('backfills durable receipts and move storage for databases with legacy attempt rows', async () => {
    const db = createDb('file::memory:');
    await db.execute(`CREATE TABLE endgame_challenges (
      challenge_id TEXT PRIMARY KEY,
      material_family TEXT NOT NULL,
      normalized_fen TEXT NOT NULL,
      objective TEXT NOT NULL,
      side_to_train TEXT NOT NULL,
      wdl INTEGER NOT NULL,
      dtz INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    await db.execute(`CREATE TABLE endgame_attempts (
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      challenge_id TEXT NOT NULL,
      result TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      PRIMARY KEY (user_id, id)
    )`);
    await db.execute(`CREATE TABLE endgame_attempt_receipts (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      challenge_id TEXT NOT NULL,
      result TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, id)
    )`);
    await db.execute({
      sql: `INSERT INTO endgame_attempts
            (id, user_id, challenge_id, result, started_at, duration_ms)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: ['legacy-attempt', 'alice', 'eg1:legacy', 'failed', 1_000, 500],
    });

    await migrate(db);

    const receipt = await db.execute({
      sql: 'SELECT request_hash, result, training_move_count, optimal FROM endgame_attempt_receipts WHERE user_id = ? AND id = ?',
      args: ['alice', 'legacy-attempt'],
    });
    expect(receipt.rows[0]).toEqual({
      request_hash: '',
      result: 'failed',
      training_move_count: 0,
      optimal: 0,
    });
    const attempt = await db.execute({
      sql: 'SELECT moves_json FROM endgame_attempts WHERE user_id = ? AND id = ?',
      args: ['alice', 'legacy-attempt'],
    });
    expect(attempt.rows[0]?.moves_json).toBe('[]');
    const challengeColumns = await db.execute(`PRAGMA table_info('endgame_challenges')`);
    expect(challengeColumns.rows.some(row => String(row.name) === 'optimal_move_count')).toBe(true);
  });

  it('backfills durable trainee move counts from retained attempt histories', async () => {
    const db = createDb('file::memory:');
    await db.execute(`CREATE TABLE endgame_attempts (
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      challenge_id TEXT NOT NULL,
      result TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      moves_json TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (user_id, id)
    )`);
    await db.execute(`CREATE TABLE endgame_attempt_receipts (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      challenge_id TEXT NOT NULL,
      result TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, id)
    )`);
    await db.execute({
      sql: `INSERT INTO endgame_attempts
            (id, user_id, challenge_id, result, started_at, duration_ms, moves_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: ['legacy-count', 'alice', 'eg1:legacy', 'solved', 1_000, 500, '["e4e5","e5e6","e6e7"]'],
    });

    await migrate(db);

    const receipt = await db.execute({
      sql: 'SELECT training_move_count FROM endgame_attempt_receipts WHERE user_id = ? AND id = ?',
      args: ['alice', 'legacy-count'],
    });
    expect(Number(receipt.rows[0]?.training_move_count)).toBe(2);
    await db.execute({
      sql: 'UPDATE endgame_attempt_receipts SET training_move_count = ? WHERE user_id = ? AND id = ?',
      args: [5, 'alice', 'legacy-count'],
    });
    await migrate(db);
    const migratedAgain = await db.execute({
      sql: 'SELECT training_move_count FROM endgame_attempt_receipts WHERE user_id = ? AND id = ?',
      args: ['alice', 'legacy-count'],
    });
    expect(Number(migratedAgain.rows[0]?.training_move_count)).toBe(5);
  });

  it('scopes progress and attempts by user and counts duplicate attempt IDs once', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    const challenge = validChallenge();
    await saveEndgameChallenge(db, challenge);

    const first: EndgameAttemptInput = {
      id: 'attempt-alice-1',
      userId: 'alice',
      challengeId: challenge.challengeId,
      result: 'solved',
      startedAt: 1_000,
      durationMs: 8_000,
      moves: ['e4e5'],
    };
    const record = (attempt: EndgameAttemptInput) =>
      recordEndgameAttempt(db, {
        ...attempt,
        optimal: attempt.result === 'solved',
        submission: {
          id: attempt.id,
          challengeId: attempt.challengeId,
          moves: attempt.moves,
          durationMs: attempt.durationMs,
          abandoned: false,
        },
      });
    expect(await record(first)).toEqual({ kind: 'recorded' });
    expect(await record({ ...first, result: 'failed', startedAt: 2_000 })).toEqual({
      kind: 'duplicate',
      result: 'solved',
      optimal: true,
    });
    expect(
      await record({
        ...first,
        id: 'attempt-alice-2',
        result: 'failed',
        startedAt: 500,
        moves: [],
      }),
    ).toEqual({ kind: 'recorded' });
    expect(
      await record({
        ...first,
        userId: 'bob',
        result: 'failed',
        startedAt: 1_500,
      }),
    ).toEqual({ kind: 'recorded' });

    expect(await getEndgameProgress(db, 'alice', challenge.challengeId)).toEqual({
      challengeId: challenge.challengeId,
      attempts: 2,
      solved: 1,
      firstAttemptedAt: 500,
      lastAttemptedAt: 1_000,
      lastResult: 'solved',
    });
    expect(await getEndgameProgress(db, 'bob', challenge.challengeId)).toMatchObject({
      attempts: 1,
      solved: 0,
      lastResult: 'failed',
    });
    expect(await getEndgameProgress(db, 'mallory', challenge.challengeId)).toBeUndefined();
    const storedReference = await db.execute({
      sql: 'SELECT optimal_move_count FROM endgame_challenges WHERE challenge_id = ?',
      args: [challenge.challengeId],
    });
    expect(Number(storedReference.rows[0]?.optimal_move_count)).toBe(1);
    expect(await listEndgameAttempts(db, 'alice', challenge.challengeId)).toEqual([
      first,
      {
        ...first,
        id: 'attempt-alice-2',
        result: 'failed',
        startedAt: 500,
        moves: [],
      },
    ]);
    expect(await listEndgameAttempts(db, 'bob', challenge.challengeId)).toHaveLength(1);
    expect((await getEndgameOverview(db, 'alice')).recentAttempts[0]?.trainingMoveCount).toBe(1);
    expect((await getEndgameOverview(db, 'alice')).recentAttempts[0]?.optimalMoveCount).toBe(1);
  });

  it('does not record attempts for unknown challenge identities', async () => {
    const db = createDb('file::memory:');
    await migrate(db);

    await expect(
      recordEndgameAttempt(db, {
        id: 'attempt-unknown',
        userId: 'alice',
        challengeId: 'eg1:missing',
        result: 'failed',
        startedAt: 1_000,
        durationMs: 1,
        moves: [],
        optimal: false,
        submission: {
          id: 'attempt-unknown',
          challengeId: 'eg1:missing',
          moves: [],
          durationMs: 1,
          abandoned: false,
        },
      }),
    ).resolves.toEqual({ kind: 'missing-challenge' });
    expect(await listEndgameAttempts(db, 'alice', 'eg1:missing')).toEqual([]);
  });

  it('retains a bounded recent attempt history per user', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    const challenge = validChallenge();
    await saveEndgameChallenge(db, challenge);
    const statements = Array.from({ length: MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER + 1 }, (_, index) => ({
      sql: `INSERT INTO endgame_attempts (id, user_id, challenge_id, result, started_at, duration_ms)
            VALUES (?, 'alice', ?, 'failed', ?, 1)`,
      args: [`old-${index}`, challenge.challengeId, index],
    }));
    await db.batch(statements, 'write');
    await db.execute({
      sql: `INSERT INTO endgame_attempt_receipts
            (user_id, id, challenge_id, result, request_hash, started_at, training_move_count)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: ['alice', 'old-0', challenge.challengeId, 'failed', '', 0, 4],
    });

    await recordEndgameAttempt(db, {
      id: 'latest',
      userId: 'alice',
      challengeId: challenge.challengeId,
      result: 'solved',
      optimal: true,
      startedAt: MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER + 1,
      durationMs: 1,
      moves: ['e4e5', 'h8h7', 'e5e6'],
      submission: {
        id: 'latest',
        challengeId: challenge.challengeId,
        moves: ['e4e5', 'h8h7', 'e5e6'],
        durationMs: 1,
        abandoned: false,
      },
    });

    const count = await db.execute({
      sql: 'SELECT COUNT(*) AS count FROM endgame_attempts WHERE user_id = ?',
      args: ['alice'],
    });
    expect(Number(count.rows[0].count)).toBe(MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER);
    const prunedAttempt = await db.execute({
      sql: 'SELECT id FROM endgame_attempts WHERE user_id = ? AND id = ?',
      args: ['alice', 'old-0'],
    });
    expect(prunedAttempt.rows).toHaveLength(0);
    const durableMoveCount = await db.execute({
      sql: 'SELECT training_move_count FROM endgame_attempt_receipts WHERE user_id = ? AND id = ?',
      args: ['alice', 'old-0'],
    });
    expect(Number(durableMoveCount.rows[0]?.training_move_count)).toBe(4);
    expect(await listEndgameAttempts(db, 'alice', challenge.challengeId, 1)).toMatchObject([
      { id: 'latest', result: 'solved' },
    ]);
    expect(
      await getEndgameAttemptReceipt(db, 'alice', {
        id: 'latest',
        challengeId: challenge.challengeId,
        moves: ['e4e5', 'h8h7', 'e5e6'],
        durationMs: 1,
        abandoned: false,
      }),
    ).toEqual({ kind: 'duplicate', result: 'solved', optimal: true });
    const receipt = await db.execute({
      sql: 'SELECT training_move_count FROM endgame_attempt_receipts WHERE user_id = ? AND id = ?',
      args: ['alice', 'latest'],
    });
    expect(Number(receipt.rows[0]?.training_move_count)).toBe(2);
    const overview = await getEndgameOverview(db, 'alice');
    expect(overview.families).toEqual([
      { materialFamily: 'KPvK', positionsAttempted: 1, positionsSolved: 1, attempts: 1, solved: 1 },
    ]);
    expect(overview.recentAttempts[0]).toMatchObject({
      id: 'latest',
      result: 'solved',
      trainingMoveCount: 2,
      moves: ['e4e5', 'h8h7', 'e5e6'],
    });
  });
});
