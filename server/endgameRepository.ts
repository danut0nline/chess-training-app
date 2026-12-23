import type { EndgameChallenge, EndgameObjective, EndgameSide, SyzygyWdl } from '../shared/endgame.ts';
import { validateEndgameChallenge } from '../shared/endgame.ts';
import type { Db } from './db.ts';

export type EndgameAttemptResult = 'solved' | 'failed' | 'abandoned';

export interface EndgameAttemptInput {
  id: string;
  userId: string;
  challengeId: string;
  result: EndgameAttemptResult;
  startedAt: number;
  durationMs: number;
}

export interface EndgameProgress {
  challengeId: string;
  attempts: number;
  solved: number;
  firstAttemptedAt: number;
  lastAttemptedAt: number;
  lastResult: EndgameAttemptResult;
}

const MAX_ID_LENGTH = 512;
export const MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER = 1_000;

function validId(value: string): boolean {
  return value.length > 0 && value.length <= MAX_ID_LENGTH;
}

function isAttemptResult(value: unknown): value is EndgameAttemptResult {
  return value === 'solved' || value === 'failed' || value === 'abandoned';
}

function isGeneratedMaterialPosition(family: unknown, fen: unknown, side: unknown): boolean {
  if (
    typeof family !== 'string' ||
    typeof fen !== 'string' ||
    (family !== 'KPvK' && family !== 'KvKP') ||
    (side !== 'white' && side !== 'black')
  ) {
    return false;
  }
  const fields = fen.split(' ');
  return (
    fields.length === 6 && fields[2] === '-' && fields[3] === '-' && fields[4] === '0' && fields[5] === '1'
  );
}

function challengeFromRow(row: Record<string, unknown>): EndgameChallenge | undefined {
  const objective = row.objective;
  const sideToTrain = row.side_to_train;
  const wdl = Number(row.wdl);
  const dtz = Number(row.dtz);
  if (
    typeof row.material_family !== 'string' ||
    typeof row.normalized_fen !== 'string' ||
    (objective !== 'win' && objective !== 'draw') ||
    (sideToTrain !== 'white' && sideToTrain !== 'black') ||
    !Number.isSafeInteger(wdl) ||
    !Number.isSafeInteger(dtz)
  ) {
    return undefined;
  }
  if (!isGeneratedMaterialPosition(row.material_family, row.normalized_fen, sideToTrain)) return undefined;
  const result = validateEndgameChallenge({
    materialFamily: row.material_family,
    fen: row.normalized_fen,
    objective: objective as EndgameObjective,
    sideToTrain: sideToTrain as EndgameSide,
    tablebase: { source: 'syzygy', wdl: wdl as SyzygyWdl, dtz },
  });
  if (!result.ok || result.value.challengeId !== row.challenge_id) return undefined;
  return result.value;
}

export async function saveEndgameChallenge(
  db: Db,
  challenge: EndgameChallenge,
  createdAt = Date.now(),
): Promise<void> {
  if (!validId(challenge.challengeId) || !Number.isSafeInteger(createdAt)) {
    throw new Error('Invalid endgame challenge.');
  }
  if (
    !isGeneratedMaterialPosition(challenge.materialFamily, challenge.normalizedFen, challenge.sideToTrain)
  ) {
    throw new Error('Invalid endgame challenge.');
  }
  const validated = validateEndgameChallenge({
    materialFamily: challenge.materialFamily,
    fen: challenge.normalizedFen,
    objective: challenge.objective,
    sideToTrain: challenge.sideToTrain,
    tablebase: challenge.tablebase,
  });
  if (!validated.ok || validated.value.challengeId !== challenge.challengeId) {
    throw new Error('Invalid endgame challenge.');
  }

  await db.execute({
    sql: `INSERT INTO endgame_challenges
          (challenge_id, material_family, normalized_fen, objective, side_to_train, wdl, dtz, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(challenge_id) DO NOTHING`,
    args: [
      validated.value.challengeId,
      validated.value.materialFamily,
      validated.value.normalizedFen,
      validated.value.objective,
      validated.value.sideToTrain,
      validated.value.tablebase.wdl,
      validated.value.tablebase.dtz,
      createdAt,
    ],
  });
}

export async function getEndgameChallenge(
  db: Db,
  challengeId: string,
): Promise<EndgameChallenge | undefined> {
  if (!validId(challengeId)) return undefined;
  const result = await db.execute({
    sql: 'SELECT * FROM endgame_challenges WHERE challenge_id = ?',
    args: [challengeId],
  });
  const row = result.rows[0];
  return row ? challengeFromRow(row as Record<string, unknown>) : undefined;
}

/**
 * Records an attempt and updates only that user's aggregate row. Repeated
 * retained attempt IDs are idempotent; progress aggregates are kept for life
 * while only the most recent bounded attempt history is retained. The caller
 * must source userId from the authenticated server session.
 */
export async function recordEndgameAttempt(db: Db, input: EndgameAttemptInput): Promise<boolean> {
  if (
    !validId(input.id) ||
    !validId(input.userId) ||
    !validId(input.challengeId) ||
    !isAttemptResult(input.result) ||
    !Number.isSafeInteger(input.startedAt) ||
    !Number.isSafeInteger(input.durationMs) ||
    input.durationMs < 0
  ) {
    throw new Error('Invalid endgame attempt.');
  }

  const tx = await db.transaction('write');
  try {
    const challenge = await tx.execute({
      sql: 'SELECT challenge_id FROM endgame_challenges WHERE challenge_id = ?',
      args: [input.challengeId],
    });
    if (challenge.rows.length === 0) {
      await tx.rollback();
      return false;
    }

    const inserted = await tx.execute({
      sql: `INSERT INTO endgame_attempts (id, user_id, challenge_id, result, started_at, duration_ms)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, id) DO NOTHING`,
      args: [input.id, input.userId, input.challengeId, input.result, input.startedAt, input.durationMs],
    });
    if (Number(inserted.rowsAffected) === 0) {
      await tx.commit();
      return true;
    }

    await tx.execute({
      sql: `INSERT INTO endgame_progress
            (user_id, challenge_id, attempts, solved, first_attempted_at, last_attempted_at, last_result)
            VALUES (?, ?, 1, ?, ?, ?, ?)
            ON CONFLICT(user_id, challenge_id) DO UPDATE SET
              attempts = endgame_progress.attempts + 1,
              solved = endgame_progress.solved + excluded.solved,
              first_attempted_at = MIN(endgame_progress.first_attempted_at, excluded.first_attempted_at),
              last_attempted_at = MAX(endgame_progress.last_attempted_at, excluded.last_attempted_at),
              last_result = CASE
                WHEN excluded.last_attempted_at >= endgame_progress.last_attempted_at
                THEN excluded.last_result
                ELSE endgame_progress.last_result
              END`,
      args: [
        input.userId,
        input.challengeId,
        input.result === 'solved' ? 1 : 0,
        input.startedAt,
        input.startedAt,
        input.result,
      ],
    });
    await tx.execute({
      sql: `DELETE FROM endgame_attempts
            WHERE user_id = ? AND id IN (
              SELECT id FROM endgame_attempts
              WHERE user_id = ?
              ORDER BY started_at DESC, id DESC
              LIMIT -1 OFFSET ?
            )`,
      args: [input.userId, input.userId, MAX_RETAINED_ENDGAME_ATTEMPTS_PER_USER],
    });
    await tx.commit();
    return true;
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}

/** `userId` must be sourced from the authenticated server session. */
export async function getEndgameProgress(
  db: Db,
  userId: string,
  challengeId: string,
): Promise<EndgameProgress | undefined> {
  if (!validId(userId) || !validId(challengeId)) return undefined;
  const result = await db.execute({
    sql: `SELECT challenge_id, attempts, solved, first_attempted_at, last_attempted_at, last_result
          FROM endgame_progress WHERE user_id = ? AND challenge_id = ?`,
    args: [userId, challengeId],
  });
  const row = result.rows[0];
  if (!row || !isAttemptResult(row.last_result)) return undefined;
  return {
    challengeId: String(row.challenge_id),
    attempts: Number(row.attempts),
    solved: Number(row.solved),
    firstAttemptedAt: Number(row.first_attempted_at),
    lastAttemptedAt: Number(row.last_attempted_at),
    lastResult: row.last_result,
  };
}

/** `userId` must be sourced from the authenticated server session. */
export async function listEndgameAttempts(
  db: Db,
  userId: string,
  challengeId: string,
  limit = 50,
): Promise<EndgameAttemptInput[]> {
  if (!validId(userId) || !validId(challengeId) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    return [];
  }
  const result = await db.execute({
    sql: `SELECT id, user_id, challenge_id, result, started_at, duration_ms
          FROM endgame_attempts
          WHERE user_id = ? AND challenge_id = ?
          ORDER BY started_at DESC, id DESC
          LIMIT ?`,
    args: [userId, challengeId, limit],
  });
  return result.rows.flatMap(row =>
    isAttemptResult(row.result)
      ? [
          {
            id: String(row.id),
            userId: String(row.user_id),
            challengeId: String(row.challenge_id),
            result: row.result,
            startedAt: Number(row.started_at),
            durationMs: Number(row.duration_ms),
          },
        ]
      : [],
  );
}
