import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { ReconnectError, invalidatePuzzleRating, submitPuzzleSolutions } from './lichess.ts';
import type { LichessSubmissionSummary } from '../shared/lichess.ts';

// lila validates `solutions.size < 100`, so 99 is the largest valid batch.
const MAX_SUBMISSION_BATCH = 99;

export async function submissionSummary(
  db: Db,
  userId: string,
  runId?: string,
): Promise<LichessSubmissionSummary> {
  const scope = runId === undefined ? 'user_id = ?' : 'user_id = ? AND run_id = ?';
  const args = runId === undefined ? [userId] : [userId, runId];
  const counts = await db.execute({
    sql: `SELECT status, COUNT(*) AS n FROM lichess_submissions WHERE ${scope} GROUP BY status`,
    args,
  });
  let sent = 0;
  let pending = 0;
  for (const row of counts.rows) {
    if (String(row.status) === 'sent') sent = Number(row.n);
    else if (String(row.status) === 'pending') pending = Number(row.n);
  }
  let lastError: string | undefined;
  let needsReconnect = false;
  if (pending > 0) {
    const latest = await db.execute({
      sql: `SELECT error, needs_reconnect FROM lichess_submissions
            WHERE ${scope} AND status = 'pending' AND error IS NOT NULL
            ORDER BY updated_at DESC LIMIT 1`,
      args,
    });
    const row = latest.rows[0];
    if (row) {
      lastError = String(row.error);
      needsReconnect = Number(row.needs_reconnect) === 1;
    }
    if (!needsReconnect) {
      const reconnect = await db.execute({
        sql: `SELECT 1 AS ok FROM lichess_submissions
              WHERE ${scope} AND status = 'pending' AND needs_reconnect = 1 LIMIT 1`,
        args,
      });
      needsReconnect = reconnect.rows.length > 0;
    }
  }
  return {
    sent,
    pending,
    ...(lastError === undefined ? {} : { lastError }),
    needsReconnect,
  };
}

// Submits up to one Lichess batch of pending attempts for a user (optionally
// scoped to a run) and persists the outcome. Never throws for Lichess failures.
export async function flushPendingSubmissions(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  runId?: string,
): Promise<LichessSubmissionSummary> {
  const scope = runId === undefined ? 's.user_id = ?' : 's.user_id = ? AND s.run_id = ?';
  const args = runId === undefined ? [userId] : [userId, runId];
  // Attempts come from Woodpecker runs, review sessions, daily plans or the
  // standalone puzzle-solving section.
  const pending = await db.execute({
    sql: `SELECT s.attempt_id, s.puzzle_id, COALESCE(a.result, r.result, d.result, v.result) AS result
          FROM lichess_submissions s
          LEFT JOIN attempts a ON a.id = s.attempt_id
          LEFT JOIN review_attempts r ON r.id = s.attempt_id
          LEFT JOIN daily_plan_attempts d ON d.id = s.attempt_id
          LEFT JOIN solve_attempts v ON v.id = s.attempt_id
          WHERE ${scope} AND s.status = 'pending'
            AND (a.result IS NOT NULL OR r.result IS NOT NULL OR d.result IS NOT NULL OR v.result IS NOT NULL)
          ORDER BY s.updated_at, s.attempt_id
          LIMIT ${MAX_SUBMISSION_BATCH}`,
    args,
  });
  if (!pending.rows.length) return submissionSummary(db, userId, runId);

  const attemptIds = pending.rows.map(row => String(row.attempt_id));
  const solutions = pending.rows.map(row => ({
    id: String(row.puzzle_id),
    win: String(row.result) === 'solved',
    rated: true,
  }));

  try {
    const accepted = await submitPuzzleSolutions(db, config, userId, fetchImpl, solutions);
    const now = Date.now();
    const acceptedAttempts = pending.rows.filter(row => accepted.has(String(row.puzzle_id)));
    const rejectedAttempts = pending.rows.filter(row => !accepted.has(String(row.puzzle_id)));
    if (acceptedAttempts.length) {
      const acceptedIds = acceptedAttempts.map(row => String(row.attempt_id));
      const placeholders = acceptedIds.map(() => '?').join(', ');
      await db.execute({
        sql: `UPDATE lichess_submissions
              SET status = 'sent', error = NULL, needs_reconnect = 0, submitted_at = ?, updated_at = ?
              WHERE attempt_id IN (${placeholders})`,
        args: [now, now, ...acceptedIds],
      });
      await db.execute({ sql: 'DELETE FROM lichess_dashboard WHERE user_id = ?', args: [userId] });
      await invalidatePuzzleRating(db, userId);
    }
    if (rejectedAttempts.length) {
      const rejectedIds = rejectedAttempts.map(row => String(row.attempt_id));
      const rejectedPuzzles = [...new Set(rejectedAttempts.map(row => String(row.puzzle_id)))];
      const placeholders = rejectedIds.map(() => '?').join(', ');
      await db.execute({
        sql: `UPDATE lichess_submissions
              SET error = ?, needs_reconnect = 0, updated_at = ?
              WHERE attempt_id IN (${placeholders})`,
        args: [`Lichess did not accept puzzle ${rejectedPuzzles.join(', ')}`, now, ...rejectedIds],
      });
    }
  } catch (err) {
    const now = Date.now();
    const message = err instanceof Error ? err.message : String(err);
    const needsReconnect = err instanceof ReconnectError ? 1 : 0;
    const placeholders = attemptIds.map(() => '?').join(', ');
    await db.execute({
      sql: `UPDATE lichess_submissions
            SET error = ?, needs_reconnect = ?, updated_at = ?
            WHERE attempt_id IN (${placeholders})`,
      args: [message, needsReconnect, now, ...attemptIds],
    });
  }
  return submissionSummary(db, userId, runId);
}
