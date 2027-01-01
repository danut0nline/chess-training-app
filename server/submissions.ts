import type { Config } from './config.ts';
import type { Db } from './db.ts';
import {
  ReconnectError,
  invalidatePuzzleActivity,
  invalidatePuzzleRating,
  submitPuzzleSolutions,
} from './lichess.ts';
import type { LichessSubmissionSummary } from '../shared/lichess.ts';

// lila validates `solutions.size < 100`, so 99 is the largest valid batch.
const MAX_SUBMISSION_BATCH = 99;

// Game-mistake puzzles use app-generated IDs, not IDs understood by Lichess.
export const shouldSubmitPuzzleToLichess = (puzzleId: string): boolean => !puzzleId.startsWith('gm:');

export async function submissionSummary(
  db: Db,
  userId: string,
  runId?: string,
): Promise<LichessSubmissionSummary> {
  const scope = runId === undefined ? 'user_id = ?' : 'user_id = ? AND run_id = ?';
  const args = runId === undefined ? [userId] : [userId, runId];
  const counts = await db.execute({
    sql: `SELECT status, COUNT(*) AS n FROM lichess_submissions
          WHERE ${scope} AND (status <> 'pending' OR puzzle_id NOT LIKE 'gm:%')
          GROUP BY status`,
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
            WHERE ${scope} AND status = 'pending' AND puzzle_id NOT LIKE 'gm:%' AND error IS NOT NULL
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
              WHERE ${scope} AND status = 'pending' AND puzzle_id NOT LIKE 'gm:%'
                AND needs_reconnect = 1 LIMIT 1`,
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

// Submits up to one Lichess batch of pending attempts for a user and persists
// the outcome. Never throws for Lichess failures.
async function flushUserSubmissions(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
): Promise<LichessSubmissionSummary> {
  // Retire generated puzzles queued by older versions. They are not Lichess
  // IDs and would otherwise remain pending after every retry.
  await db.execute({
    sql: `UPDATE lichess_submissions
          SET status = 'skipped', error = NULL, needs_reconnect = 0, updated_at = ?
          WHERE user_id = ? AND status = 'pending' AND puzzle_id LIKE 'gm:%'`,
    args: [Date.now(), userId],
  });
  // Attempts come from Woodpecker runs, review sessions, daily plans or the
  // standalone puzzle-solving section.
  const pending = await db.execute({
    sql: `SELECT s.attempt_id, s.puzzle_id, COALESCE(a.result, r.result, d.result, v.result) AS result
          FROM lichess_submissions s
          LEFT JOIN attempts a ON a.id = s.attempt_id
          LEFT JOIN review_attempts r ON r.id = s.attempt_id
          LEFT JOIN daily_plan_attempts d ON d.id = s.attempt_id
          LEFT JOIN solve_attempts v ON v.id = s.attempt_id
          WHERE s.user_id = ? AND s.status = 'pending'
            AND s.puzzle_id NOT LIKE 'gm:%'
            AND (a.result IS NOT NULL OR r.result IS NOT NULL OR d.result IS NOT NULL OR v.result IS NOT NULL)
          ORDER BY s.updated_at, s.attempt_id
          LIMIT ${MAX_SUBMISSION_BATCH}`,
    args: [userId],
  });
  if (!pending.rows.length) return submissionSummary(db, userId);

  const attemptIds = pending.rows.map(row => String(row.attempt_id));

  // Lichess scores a puzzle once, so a puzzle that is pending more than once
  // (repeated in a run or queued by several modules) is submitted only once.
  // The single verdict then resolves every pending row for that puzzle.
  const groups = new Map<string, { puzzleId: string; win: boolean; attemptIds: string[] }>();
  for (const row of pending.rows) {
    const puzzleId = String(row.puzzle_id);
    const attemptId = String(row.attempt_id);
    const group = groups.get(puzzleId);
    if (group) {
      group.attemptIds.push(attemptId);
      // Lichess accepts one verdict per puzzle. If any queued attempt solved
      // it, report the successful outcome regardless of row ordering.
      group.win ||= String(row.result) === 'solved';
    } else groups.set(puzzleId, { puzzleId, win: String(row.result) === 'solved', attemptIds: [attemptId] });
  }
  const solutions = [...groups.values()].map(group => ({
    id: group.puzzleId,
    win: group.win,
    rated: true,
  }));

  try {
    const accepted = await submitPuzzleSolutions(db, config, userId, fetchImpl, solutions);
    const now = Date.now();
    const acceptedIds: string[] = [];
    const rejected: { puzzleId: string; attemptIds: string[] }[] = [];
    for (const group of groups.values()) {
      if (accepted.has(group.puzzleId)) acceptedIds.push(...group.attemptIds);
      else rejected.push(group);
    }
    if (acceptedIds.length) {
      const placeholders = acceptedIds.map(() => '?').join(', ');
      await db.execute({
        sql: `UPDATE lichess_submissions
              SET status = 'sent', error = NULL, needs_reconnect = 0, submitted_at = ?, updated_at = ?
              WHERE attempt_id IN (${placeholders})`,
        args: [now, now, ...acceptedIds],
      });
      // Accepted results mark the rating and activity caches stale instead of
      // deleting them, so reads keep serving the last known data immediately
      // while a debounced background refresh runs. The dashboard keeps its
      // age-based SWR window rather than being dropped on every submission.
      await invalidatePuzzleRating(db, userId);
      await invalidatePuzzleActivity(db, userId);
    }
    for (const group of rejected) {
      const placeholders = group.attemptIds.map(() => '?').join(', ');
      await db.execute({
        sql: `UPDATE lichess_submissions
              SET error = ?, needs_reconnect = 0, updated_at = ?
              WHERE attempt_id IN (${placeholders})`,
        args: [
          `Lichess did not accept puzzle ${group.puzzleId} (attempt ${group.attemptIds.join(', ')})`,
          now,
          ...group.attemptIds,
        ],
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
  return submissionSummary(db, userId);
}

interface FlushState {
  promise: Promise<LichessSubmissionSummary>;
  rerun: boolean;
}

// Per-(db, user) single-flight state: a second flush never runs concurrently
// with an in-flight one, so pending rows cannot be submitted twice. A
// background request that arrives while a flush is running marks it for one
// follow-up pass to pick up rows queued after that pass read the table.
const flushStates = new WeakMap<Db, Map<string, FlushState>>();

const statesFor = (db: Db): Map<string, FlushState> => {
  let states = flushStates.get(db);
  if (!states) {
    states = new Map();
    flushStates.set(db, states);
  }
  return states;
};

const runFlushLoop = async (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  state: FlushState,
): Promise<LichessSubmissionSummary> => {
  let summary = await flushUserSubmissions(db, config, fetchImpl, userId);
  while (state.rerun) {
    state.rerun = false;
    summary = await flushUserSubmissions(db, config, fetchImpl, userId);
  }
  return summary;
};

const startFlush = (
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  rerunIfBusy: boolean,
): Promise<LichessSubmissionSummary> => {
  const states = statesFor(db);
  const existing = states.get(userId);
  if (existing) {
    if (rerunIfBusy) existing.rerun = true;
    return existing.promise;
  }
  const state = { rerun: false } as FlushState;
  state.promise = runFlushLoop(db, config, fetchImpl, userId, state).finally(() => {
    if (states.get(userId) === state) states.delete(userId);
  });
  states.set(userId, state);
  return state.promise;
};

// Awaited flush used by explicit retry endpoints. Joins an in-flight flush
// for the same user instead of running a duplicate submission.
export async function flushPendingSubmissions(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
  runId?: string,
): Promise<LichessSubmissionSummary> {
  await startFlush(db, config, fetchImpl, userId, false);
  return submissionSummary(db, userId, runId);
}

// Fire-and-forget flush scheduled after local attempt state is committed.
// Pending rows are already durable, so if the background work is aborted (for
// example when a serverless invocation freezes) the next attempt or retry
// endpoint submits them.
export function schedulePendingSubmissionFlush(
  db: Db,
  config: Config,
  fetchImpl: typeof fetch,
  userId: string,
): void {
  try {
    void startFlush(db, config, fetchImpl, userId, true).catch(err => {
      console.warn('Failed to sync puzzle results to Lichess', err);
    });
  } catch (err) {
    console.warn('Failed to schedule Lichess submission sync', err);
  }
}

// Waits for any in-flight background flush (optionally for one user). Used by
// tests and shutdown paths that need deterministic completion.
export async function waitForPendingSubmissionFlushes(db: Db, userId?: string): Promise<void> {
  for (;;) {
    const states = flushStates.get(db);
    if (!states) return;
    const pending =
      userId === undefined ? [...states.values()] : states.get(userId) ? [states.get(userId)!] : [];
    if (!pending.length) return;
    await Promise.allSettled(pending.map(state => state.promise));
    if (userId === undefined && !flushStates.get(db)?.size) return;
  }
}
