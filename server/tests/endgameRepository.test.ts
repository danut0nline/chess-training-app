// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { validateEndgameChallenge } from '../../shared/endgame.ts';
import { createDb, migrate } from '../db.ts';
import {
  MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER,
  getEndgameChallenge,
  getEndgameProgress,
  listEndgameAttempts,
  recordEndgameAttempt,
  saveEndgameChallenge,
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

  it('scopes progress and attempts by user and counts duplicate attempt IDs once', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    const challenge = validChallenge();
    await saveEndgameChallenge(db, challenge);

    const first = {
      id: 'attempt-alice-1',
      userId: 'alice',
      challengeId: challenge.challengeId,
      result: 'solved' as const,
      startedAt: 1_000,
      durationMs: 8_000,
    };
    expect(await recordEndgameAttempt(db, first)).toBe(true);
    expect(await recordEndgameAttempt(db, { ...first, result: 'failed', startedAt: 2_000 })).toBe(true);
    expect(
      await recordEndgameAttempt(db, {
        ...first,
        id: 'attempt-alice-2',
        result: 'failed',
        startedAt: 500,
      }),
    ).toBe(true);
    expect(
      await recordEndgameAttempt(db, {
        ...first,
        userId: 'bob',
        result: 'failed',
        startedAt: 1_500,
      }),
    ).toBe(true);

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
    expect(await listEndgameAttempts(db, 'alice', challenge.challengeId)).toEqual([
      first,
      {
        ...first,
        id: 'attempt-alice-2',
        result: 'failed',
        startedAt: 500,
      },
    ]);
    expect(await listEndgameAttempts(db, 'bob', challenge.challengeId)).toHaveLength(1);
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
      }),
    ).resolves.toBe(false);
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

    await recordEndgameAttempt(db, {
      id: 'latest',
      userId: 'alice',
      challengeId: challenge.challengeId,
      result: 'solved',
      startedAt: MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER + 1,
      durationMs: 1,
    });

    const count = await db.execute({
      sql: 'SELECT COUNT(*) AS count FROM endgame_attempts WHERE user_id = ?',
      args: ['alice'],
    });
    expect(Number(count.rows[0].count)).toBe(MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER);
    expect(await listEndgameAttempts(db, 'alice', challenge.challengeId, 1)).toMatchObject([
      { id: 'latest', result: 'solved' },
    ]);
  });
});
