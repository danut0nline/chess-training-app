import { createHash } from 'node:crypto';
import {
  ENDGAME_MAX_ATTEMPT_MOVES,
  type EndgameChallenge,
  type EndgameObjective,
  type EndgameSide,
  type SyzygyWdl,
} from '../shared/endgame.ts';
import type {
  EndgameAttemptSubmission,
  EndgameFamilyProgress,
  EndgamePositionProgress,
  EndgameProgressResponse,
  EndgameRecentAttempt,
} from '../shared/endgame.ts';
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
  moves: string[];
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
export const MAX_ENDGAME_ATTEMPT_MOVES = ENDGAME_MAX_ATTEMPT_MOVES;

export type RecordEndgameAttemptResult =
  | { kind: 'recorded' }
  | { kind: 'duplicate'; result: EndgameAttemptResult }
  | { kind: 'conflict' }
  | { kind: 'missing-challenge' };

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

function attemptRequestHash(submission: EndgameAttemptSubmission): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: submission.id,
        challengeId: submission.challengeId,
        moves: submission.moves,
        durationMs: submission.durationMs,
        abandoned: submission.abandoned,
      }),
    )
    .digest('hex');
}

/** Checks a durable idempotency receipt before replaying or querying Syzygy. */
export async function getEndgameAttemptReceipt(
  db: Db,
  userId: string,
  submission: EndgameAttemptSubmission,
): Promise<{ kind: 'absent' } | { kind: 'duplicate'; result: EndgameAttemptResult } | { kind: 'conflict' }> {
  if (!validId(userId) || !validId(submission.id)) return { kind: 'conflict' };
  const receipt = await db.execute({
    sql: `SELECT request_hash, result FROM endgame_attempt_receipts
          WHERE user_id = ? AND id = ?`,
    args: [userId, submission.id],
  });
  const row = receipt.rows[0];
  if (!row) return { kind: 'absent' };
  if (row.request_hash !== attemptRequestHash(submission) || !isAttemptResult(row.result)) {
    return { kind: 'conflict' };
  }
  return { kind: 'duplicate', result: row.result };
}

/**
 * Records an attempt and updates only that user's aggregate row. Repeated
 * retained attempt IDs are idempotent; progress aggregates are kept for life
 * while only the most recent bounded attempt history is retained. The caller
 * must source userId from the authenticated server session.
 */
export async function recordEndgameAttempt(
  db: Db,
  input: Omit<EndgameAttemptInput, 'moves'> & {
    moves: string[];
    submission: EndgameAttemptSubmission;
  },
): Promise<RecordEndgameAttemptResult> {
  if (
    !validId(input.id) ||
    !validId(input.userId) ||
    !validId(input.challengeId) ||
    !isAttemptResult(input.result) ||
    !Number.isSafeInteger(input.startedAt) ||
    !Number.isSafeInteger(input.durationMs) ||
    input.durationMs < 0 ||
    !Array.isArray(input.moves) ||
    input.moves.length > MAX_ENDGAME_ATTEMPT_MOVES ||
    input.moves.some(move => typeof move !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)) ||
    input.submission.id !== input.id ||
    input.submission.challengeId !== input.challengeId ||
    input.submission.durationMs !== input.durationMs ||
    (input.submission.abandoned !== true && input.submission.abandoned !== false) ||
    JSON.stringify(input.submission.moves) !== JSON.stringify(input.moves) ||
    (input.result === 'abandoned' && !input.submission.abandoned)
  ) {
    throw new Error('Invalid endgame attempt.');
  }

  const requestHash = attemptRequestHash(input.submission);
  const tx = await db.transaction('write');
  try {
    const receipt = await tx.execute({
      sql: `INSERT INTO endgame_attempt_receipts
            (user_id, id, challenge_id, result, request_hash, started_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, id) DO NOTHING`,
      args: [input.userId, input.id, input.challengeId, input.result, requestHash, input.startedAt],
    });
    if (Number(receipt.rowsAffected) === 0) {
      const previous = await tx.execute({
        sql: `SELECT request_hash, result FROM endgame_attempt_receipts
              WHERE user_id = ? AND id = ?`,
        args: [input.userId, input.id],
      });
      await tx.commit();
      return previous.rows[0]?.request_hash === requestHash && isAttemptResult(previous.rows[0]?.result)
        ? { kind: 'duplicate', result: previous.rows[0].result }
        : { kind: 'conflict' };
    }

    const challenge = await tx.execute({
      sql: 'SELECT challenge_id FROM endgame_challenges WHERE challenge_id = ?',
      args: [input.challengeId],
    });
    if (challenge.rows.length === 0) {
      await tx.rollback();
      return { kind: 'missing-challenge' };
    }

    const inserted = await tx.execute({
      sql: `INSERT INTO endgame_attempts
            (id, user_id, challenge_id, result, started_at, duration_ms, moves_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, id) DO NOTHING`,
      args: [
        input.id,
        input.userId,
        input.challengeId,
        input.result,
        input.startedAt,
        input.durationMs,
        JSON.stringify(input.moves),
      ],
    });
    if (Number(inserted.rowsAffected) === 0) {
      throw new Error('Endgame attempt receipt is inconsistent.');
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
    return { kind: 'recorded' };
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
    sql: `SELECT id, user_id, challenge_id, result, started_at, duration_ms, moves_json
          FROM endgame_attempts
          WHERE user_id = ? AND challenge_id = ?
          ORDER BY started_at DESC, id DESC
          LIMIT ?`,
    args: [userId, challengeId, limit],
  });
  return result.rows.flatMap(row => {
    const moves = parseMoves(row.moves_json);
    return isAttemptResult(row.result) && moves
      ? [
          {
            id: String(row.id),
            userId: String(row.user_id),
            challengeId: String(row.challenge_id),
            result: row.result,
            startedAt: Number(row.started_at),
            durationMs: Number(row.duration_ms),
            moves,
          },
        ]
      : [];
  });
}

function parseMoves(value: unknown): string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(String(value));
    return Array.isArray(parsed) &&
      parsed.length <= MAX_ENDGAME_ATTEMPT_MOVES &&
      parsed.every(move => typeof move === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move))
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

/** `userId` must be sourced from the authenticated server session. */
export async function getEndgameOverview(db: Db, userId: string): Promise<EndgameProgressResponse> {
  if (!validId(userId)) return { families: [], positions: [], recentAttempts: [] };

  const [familyRows, positionRows, recentRows] = await Promise.all([
    db.execute({
      sql: `SELECT c.material_family,
                   SUM(p.attempts) AS attempts,
                   SUM(p.solved) AS solved,
                   COUNT(*) AS positions_attempted,
                   SUM(CASE WHEN p.solved > 0 THEN 1 ELSE 0 END) AS positions_solved
            FROM endgame_progress p
            JOIN endgame_challenges c ON c.challenge_id = p.challenge_id
            WHERE p.user_id = ?
            GROUP BY c.material_family`,
      args: [userId],
    }),
    db.execute({
      sql: `SELECT c.*, p.attempts, p.solved, p.first_attempted_at,
                   p.last_attempted_at, p.last_result
            FROM endgame_progress p
            JOIN endgame_challenges c ON c.challenge_id = p.challenge_id
            WHERE p.user_id = ?
            ORDER BY p.last_attempted_at DESC, p.challenge_id DESC
            LIMIT 100`,
      args: [userId],
    }),
    db.execute({
      sql: `SELECT a.id, a.challenge_id, a.result, a.started_at, a.duration_ms,
                   a.moves_json, c.material_family, c.normalized_fen, c.objective,
                   c.side_to_train, c.wdl, c.dtz
            FROM endgame_attempts a
            JOIN endgame_challenges c ON c.challenge_id = a.challenge_id
            WHERE a.user_id = ?
            ORDER BY a.started_at DESC, a.id DESC
            LIMIT 20`,
      args: [userId],
    }),
  ]);

  const families: EndgameFamilyProgress[] = familyRows.rows.flatMap(row => {
    if (row.material_family !== 'KPvK' && row.material_family !== 'KvKP') return [];
    return [
      {
        materialFamily: row.material_family,
        positionsAttempted: Number(row.positions_attempted),
        positionsSolved: Number(row.positions_solved),
        attempts: Number(row.attempts),
        solved: Number(row.solved),
      },
    ];
  });

  const positions: EndgamePositionProgress[] = positionRows.rows.flatMap(row => {
    const challenge = challengeFromRow(row as Record<string, unknown>);
    if (!challenge || !isAttemptResult(row.last_result)) return [];
    return [
      {
        challenge,
        attempts: Number(row.attempts),
        solved: Number(row.solved),
        firstAttemptedAt: Number(row.first_attempted_at),
        lastAttemptedAt: Number(row.last_attempted_at),
        lastResult: row.last_result,
      },
    ];
  });

  const recentAttempts: EndgameRecentAttempt[] = recentRows.rows.flatMap(row => {
    const challenge = challengeFromRow(row as Record<string, unknown>);
    const moves = parseMoves(row.moves_json);
    if (!challenge || !moves || !isAttemptResult(row.result)) return [];
    return [
      {
        id: String(row.id),
        challenge,
        result: row.result,
        startedAt: Number(row.started_at),
        durationMs: Number(row.duration_ms),
        moves,
      },
    ];
  });

  return { families, positions, recentAttempts };
}
