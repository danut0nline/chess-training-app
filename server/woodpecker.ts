import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import type { Row } from '@libsql/client';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import { buildReport, type Attempt } from './evaluation.ts';
import { ReconnectError, submitPuzzleSolutions } from './lichess.ts';
import { libraryInfo, pickPuzzles, puzzlesByIds, setPuzzleIds, themesForPuzzles } from './puzzles.ts';
import { seededShuffle } from './random.ts';
import { THEMES } from '../shared/woodpecker.ts';
import type { LichessSubmissionSummary } from '../shared/lichess.ts';
import type {
  AttemptInput,
  CreateSetInput,
  NextPuzzle,
  Report,
  Run,
  WoodpeckerMode,
  WoodpeckerSet,
} from '../shared/woodpecker.ts';

const MAX_SET_SIZE = 500;
const MAX_REPETITIONS = 20;
const MAX_ATTEMPT_MS = 60 * 60 * 1000;
// lila validates `solutions.size < 100`, so 99 is the largest valid batch.
const MAX_SUBMISSION_BATCH = 99;

export function woodpeckerRoutes(deps: { db: Db; config: Config; fetch: typeof fetch }): Hono<Env> {
  const { db, config, fetch: fetchImpl } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  const mapSet = (row: Row): WoodpeckerSet => ({
    id: String(row.id),
    name: String(row.name),
    themes: JSON.parse(String(row.themes)) as string[],
    ratingMin: Number(row.rating_min),
    ratingMax: Number(row.rating_max),
    puzzleCount: Number(row.puzzle_count),
    repetitions: Number(row.repetitions),
    mode: parseSetMode(row.mode),
    createdAt: Number(row.created_at),
  });

  const getSet = async (userId: string, setId: string): Promise<Row | undefined> => {
    const res = await db.execute({
      sql: 'SELECT * FROM sets WHERE id = ? AND user_id = ?',
      args: [setId, userId],
    });
    return res.rows[0];
  };

  const getRun = async (userId: string, runId: string): Promise<Row | undefined> => {
    const res = await db.execute({
      sql: 'SELECT * FROM runs WHERE id = ? AND user_id = ?',
      args: [runId, userId],
    });
    return res.rows[0];
  };

  const setSizeOf = async (setId: string): Promise<number> => {
    const res = await db.execute({
      sql: 'SELECT COUNT(*) AS n FROM set_puzzles WHERE set_id = ?',
      args: [setId],
    });
    return Number(res.rows[0]?.n ?? 0);
  };

  const submissionSummary = async (userId: string, runId?: string): Promise<LichessSubmissionSummary> => {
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
  };

  // Submits up to one Lichess batch of pending attempts for a user (optionally scoped
  // to a run) and persists the outcome. Never throws for Lichess failures.
  const flushPendingSubmissions = async (
    userId: string,
    runId?: string,
  ): Promise<LichessSubmissionSummary> => {
    const scope = runId === undefined ? 's.user_id = ?' : 's.user_id = ? AND s.run_id = ?';
    const args = runId === undefined ? [userId] : [userId, runId];
    const pending = await db.execute({
      sql: `SELECT s.attempt_id, s.puzzle_id, a.result
            FROM lichess_submissions s
            JOIN attempts a ON a.id = s.attempt_id
            WHERE ${scope} AND s.status = 'pending'
            ORDER BY s.updated_at, s.attempt_id
            LIMIT ${MAX_SUBMISSION_BATCH}`,
      args,
    });
    if (!pending.rows.length) return submissionSummary(userId, runId);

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
    return submissionSummary(userId, runId);
  };

  const runSummary = async (run: Row, set: Row): Promise<Run> => {
    const counts = await db.execute({
      sql: `SELECT round, COUNT(*) AS n,
              SUM(CASE WHEN result = 'solved' THEN 1 ELSE 0 END) AS solved,
              SUM(CASE WHEN result = 'failed' THEN 1 ELSE 0 END) AS failed
            FROM attempts WHERE run_id = ? GROUP BY round`,
      args: [String(run.id)],
    });
    const perRound = new Map<number, number>();
    let solved = 0;
    let failed = 0;
    for (const row of counts.rows) {
      perRound.set(Number(row.round), Number(row.n));
      solved += Number(row.solved);
      failed += Number(row.failed);
    }
    const rounds = Number(set.repetitions);
    const setSize = await setSizeOf(String(set.id));
    let round = 1;
    while (round <= rounds && (perRound.get(round) ?? 0) >= setSize) round++;
    if (round > rounds) round = rounds;
    return {
      id: String(run.id),
      setId: String(set.id),
      setName: String(set.name),
      mode: parseSetMode(set.mode),
      status: String(run.status) === 'finished' ? 'finished' : 'active',
      startedAt: Number(run.started_at),
      finishedAt: run.finished_at ? Number(run.finished_at) : undefined,
      rounds,
      round,
      solved,
      failed,
      total: solved + failed,
      setSize,
    };
  };

  const computeReport = async (run: Row, set: Row): Promise<Report> => {
    const res = await db.execute({
      sql: 'SELECT puzzle_id, round, duration_ms, result FROM attempts WHERE run_id = ? ORDER BY round, started_at',
      args: [String(run.id)],
    });
    const attempts: Attempt[] = res.rows.map(row => ({
      puzzleId: String(row.puzzle_id),
      round: Number(row.round),
      durationMs: Number(row.duration_ms),
      result: String(row.result) === 'solved' ? 'solved' : 'failed',
    }));
    const themes = await themesForPuzzles(db, [...new Set(attempts.map(a => a.puzzleId))]);
    return buildReport({
      runId: String(run.id),
      setId: String(set.id),
      setName: String(set.name),
      attempts,
      themesByPuzzle: themes,
      generatedAt: Date.now(),
    });
  };

  const finishRun = async (run: Row, set: Row): Promise<void> => {
    const report = await computeReport(run, set);
    await db.execute({
      sql: `UPDATE runs SET status = 'finished', finished_at = ?, report = ? WHERE id = ?`,
      args: [Date.now(), JSON.stringify(report), String(run.id)],
    });
  };

  app.get('/library', async c => c.json(await libraryInfo(db)));

  app.get('/sets', async c => {
    const res = await db.execute({
      sql: 'SELECT * FROM sets WHERE user_id = ? ORDER BY created_at DESC',
      args: [c.get('user').id],
    });
    return c.json(res.rows.map(mapSet));
  });

  app.post('/sets', async c => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = validateCreateSet(body);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const ids = await pickPuzzles(db, {
      themes: parsed.themes,
      ratingMin: parsed.ratingMin,
      ratingMax: parsed.ratingMax,
      count: parsed.puzzleCount,
    });
    if (!ids.length)
      return c.json({ error: 'No puzzles match these filters. Has the puzzle database been imported?' }, 422);

    const id = randomUUID();
    const now = Date.now();
    await db.batch(
      [
        {
          sql: `INSERT INTO sets (id, user_id, name, themes, rating_min, rating_max, puzzle_count, repetitions, mode, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            id,
            c.get('user').id,
            parsed.name,
            JSON.stringify(parsed.themes),
            parsed.ratingMin,
            parsed.ratingMax,
            ids.length,
            parsed.repetitions,
            parsed.mode,
            now,
          ],
        },
        ...ids.map((puzzleId, position) => ({
          sql: 'INSERT INTO set_puzzles (set_id, puzzle_id, position) VALUES (?, ?, ?)',
          args: [id, puzzleId, position],
        })),
      ],
      'write',
    );
    const created = await db.execute({ sql: 'SELECT * FROM sets WHERE id = ?', args: [id] });
    return c.json(mapSet(created.rows[0]), 201);
  });

  app.get('/sets/:id', async c => {
    const set = await getSet(c.get('user').id, c.req.param('id'));
    if (!set) return c.json({ error: 'Not found' }, 404);
    const runs = await db.execute({
      sql: 'SELECT * FROM runs WHERE set_id = ? AND user_id = ? ORDER BY started_at DESC',
      args: [String(set.id), c.get('user').id],
    });
    const summaries: Run[] = [];
    for (const run of runs.rows) summaries.push(await runSummary(run, set));
    return c.json({ set: mapSet(set), runs: summaries });
  });

  app.delete('/sets/:id', async c => {
    const set = await getSet(c.get('user').id, c.req.param('id'));
    if (!set) return c.json({ error: 'Not found' }, 404);
    await db.batch(
      [
        {
          sql: 'DELETE FROM lichess_submissions WHERE run_id IN (SELECT id FROM runs WHERE set_id = ?)',
          args: [String(set.id)],
        },
        {
          sql: 'DELETE FROM attempts WHERE run_id IN (SELECT id FROM runs WHERE set_id = ?)',
          args: [String(set.id)],
        },
        { sql: 'DELETE FROM runs WHERE set_id = ?', args: [String(set.id)] },
        { sql: 'DELETE FROM set_puzzles WHERE set_id = ?', args: [String(set.id)] },
        { sql: 'DELETE FROM sets WHERE id = ? AND user_id = ?', args: [String(set.id), c.get('user').id] },
      ],
      'write',
    );
    return c.json({ ok: true });
  });

  // Starts a run, or resumes the active one.
  app.post('/sets/:id/runs', async c => {
    const set = await getSet(c.get('user').id, c.req.param('id'));
    if (!set) return c.json({ error: 'Not found' }, 404);
    const active = await db.execute({
      sql: `SELECT * FROM runs WHERE set_id = ? AND user_id = ? AND status = 'active' ORDER BY started_at DESC LIMIT 1`,
      args: [String(set.id), c.get('user').id],
    });
    const run =
      active.rows[0] ??
      (await (async () => {
        const id = randomUUID();
        await db.execute({
          sql: `INSERT INTO runs (id, set_id, user_id, seed, status, started_at) VALUES (?, ?, ?, ?, 'active', ?)`,
          args: [id, String(set.id), c.get('user').id, randomUUID(), Date.now()],
        });
        const res = await db.execute({ sql: 'SELECT * FROM runs WHERE id = ?', args: [id] });
        return res.rows[0];
      })());
    return c.json(await runSummary(run, set), 201);
  });

  app.get('/runs/:id', async c => {
    const run = await getRun(c.get('user').id, c.req.param('id'));
    if (!run) return c.json({ error: 'Not found' }, 404);
    const set = await getSet(c.get('user').id, String(run.set_id));
    if (!set) return c.json({ error: 'Not found' }, 404);
    return c.json(await runSummary(run, set));
  });

  app.delete('/runs/:id', async c => {
    const run = await getRun(c.get('user').id, c.req.param('id'));
    if (!run) return c.json({ error: 'Not found' }, 404);
    await db.batch(
      [
        { sql: 'DELETE FROM lichess_submissions WHERE run_id = ?', args: [String(run.id)] },
        { sql: 'DELETE FROM attempts WHERE run_id = ?', args: [String(run.id)] },
        { sql: 'DELETE FROM runs WHERE id = ? AND user_id = ?', args: [String(run.id), c.get('user').id] },
      ],
      'write',
    );
    return c.json({ ok: true });
  });

  app.get('/runs/:id/next', async c => {
    const run = await getRun(c.get('user').id, c.req.param('id'));
    if (!run) return c.json({ error: 'Not found' }, 404);
    const set = await getSet(c.get('user').id, String(run.set_id));
    if (!set) return c.json({ error: 'Not found' }, 404);
    const summary = await runSummary(run, set);
    if (run.status === 'finished' || summary.total >= summary.setSize * summary.rounds)
      return c.json({ done: true, run: summary } satisfies NextPuzzle);

    const round = summary.round;
    const ids = await setPuzzleIds(db, String(set.id));
    const order = seededShuffle(ids, `${String(run.seed)}:${round}`);
    const takenRes = await db.execute({
      sql: 'SELECT puzzle_id FROM attempts WHERE run_id = ? AND round = ?',
      args: [String(run.id), round],
    });
    const taken = new Set(takenRes.rows.map(r => String(r.puzzle_id)));
    const puzzleId = order.find(id => !taken.has(id));
    if (!puzzleId) return c.json({ done: true, run: summary } satisfies NextPuzzle);

    const [puzzle] = await puzzlesByIds(db, [puzzleId]);
    if (!puzzle) return c.json({ error: 'Puzzle missing from library' }, 500);
    const themes = (await themesForPuzzles(db, [puzzleId])).get(puzzleId) ?? [];
    return c.json({
      done: false,
      run: summary,
      puzzle: { ...puzzle, themes, round, index: taken.size + 1, roundTotal: summary.setSize },
    } satisfies NextPuzzle);
  });

  app.post('/runs/:id/attempts', async c => {
    const run = await getRun(c.get('user').id, c.req.param('id'));
    if (!run) return c.json({ error: 'Not found' }, 404);
    if (String(run.status) !== 'active') return c.json({ error: 'Run is finished' }, 409);
    const set = await getSet(c.get('user').id, String(run.set_id));
    if (!set) return c.json({ error: 'Not found' }, 404);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = validateAttempt(body, Number(set.repetitions));
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const belongs = await db.execute({
      sql: 'SELECT 1 AS ok FROM set_puzzles WHERE set_id = ? AND puzzle_id = ?',
      args: [String(set.id), parsed.puzzleId],
    });
    if (!belongs.rows.length) return c.json({ error: 'Puzzle does not belong to this set' }, 422);

    const now = Date.now();
    const attemptId = randomUUID();
    try {
      await db.execute({
        sql: `INSERT INTO attempts (id, run_id, puzzle_id, round, started_at, duration_ms, result, moves_played, failed_at_move)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          attemptId,
          String(run.id),
          parsed.puzzleId,
          parsed.round,
          now - parsed.durationMs,
          parsed.durationMs,
          parsed.result,
          parsed.movesPlayed,
          parsed.failedAtMove ?? null,
        ],
      });
    } catch (err) {
      if (String(err).includes('UNIQUE')) return c.json({ error: 'Attempt already recorded' }, 409);
      throw err;
    }

    // Only the first attempt of a puzzle in a run is sent to Lichess; later
    // repetitions are practice and should not rewrite Lichess history.
    try {
      const firstAttempt = await db.execute({
        sql: 'SELECT COUNT(*) AS n FROM attempts WHERE run_id = ? AND puzzle_id = ?',
        args: [String(run.id), parsed.puzzleId],
      });
      if (Number(firstAttempt.rows[0]?.n ?? 0) === 1) {
        await db.execute({
          sql: `INSERT INTO lichess_submissions (attempt_id, user_id, run_id, puzzle_id, status, updated_at)
                VALUES (?, ?, ?, ?, 'pending', ?)`,
          args: [attemptId, c.get('user').id, String(run.id), parsed.puzzleId, Date.now()],
        });
      }
    } catch (err) {
      console.warn('Failed to queue puzzle result for Lichess', err);
    }

    const summary = await runSummary(run, set);
    if (summary.total >= summary.setSize * summary.rounds && String(run.status) === 'active') {
      await finishRun(run, set);
      summary.status = 'finished';
      summary.finishedAt = Date.now();
    }

    // Best-effort sync: also flushes any results left pending from earlier
    // failures. The local attempt has already succeeded at this point.
    try {
      await flushPendingSubmissions(c.get('user').id);
    } catch (err) {
      console.warn('Failed to sync puzzle results to Lichess', err);
    }
    return c.json(summary);
  });

  app.get('/runs/:id/report', async c => {
    const run = await getRun(c.get('user').id, c.req.param('id'));
    if (!run) return c.json({ error: 'Not found' }, 404);
    if (run.report) return c.json(JSON.parse(String(run.report)) as Report);
    const set = await getSet(c.get('user').id, String(run.set_id));
    if (!set) return c.json({ error: 'Not found' }, 404);
    return c.json(await computeReport(run, set));
  });

  app.get('/runs/:id/submissions', async c => {
    const run = await getRun(c.get('user').id, c.req.param('id'));
    if (!run) return c.json({ error: 'Not found' }, 404);
    return c.json(await submissionSummary(c.get('user').id, String(run.id)));
  });

  app.post('/submissions/retry', async c => {
    let runId: string | undefined;
    try {
      const body: unknown = await c.req.json();
      if (typeof body === 'object' && body !== null) {
        const candidate = (body as Record<string, unknown>).runId;
        if (typeof candidate === 'string' && candidate) runId = candidate;
      }
    } catch {
      // Body is optional.
    }
    if (runId !== undefined) {
      const run = await getRun(c.get('user').id, runId);
      if (!run) return c.json({ error: 'Not found' }, 404);
    }
    return c.json(await flushPendingSubmissions(c.get('user').id, runId));
  });

  return app;
}

const parseSetMode = (value: unknown): WoodpeckerMode =>
  value === 'completeCalculation' ? 'completeCalculation' : 'normal';

const validateCreateSet = (body: unknown): CreateSetInput | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 100) return { error: 'Name must be 1-100 characters' };
  const themes = Array.isArray(b.themes) ? b.themes.filter((t): t is string => typeof t === 'string') : [];
  const known = new Set(THEMES.map(t => t.id));
  if (themes.some(t => !known.has(t))) return { error: 'Unknown theme' };
  const ratingMin = b.ratingMin === undefined ? 0 : toInt(b.ratingMin, 0);
  const ratingMax = b.ratingMax === undefined ? 4000 : toInt(b.ratingMax, 0);
  if (ratingMin === undefined || ratingMax === undefined || ratingMin > ratingMax)
    return { error: 'Rating range must be 0-4000 with min <= max' };
  const puzzleCount = b.puzzleCount === undefined ? 20 : toInt(b.puzzleCount, 0);
  if (puzzleCount === undefined || puzzleCount < 1 || puzzleCount > MAX_SET_SIZE)
    return { error: `Puzzle count must be 1-${MAX_SET_SIZE}` };
  const repetitions = b.repetitions === undefined ? 4 : toInt(b.repetitions, 0);
  if (repetitions === undefined || repetitions < 1 || repetitions > MAX_REPETITIONS)
    return { error: `Repetitions must be 1-${MAX_REPETITIONS}` };
  let mode: WoodpeckerMode = 'normal';
  if (b.mode !== undefined) {
    if (b.mode !== 'normal' && b.mode !== 'completeCalculation')
      return { error: 'Mode must be normal or completeCalculation' };
    mode = b.mode;
  }
  return {
    name,
    themes: [...new Set(themes)],
    ratingMin,
    ratingMax,
    puzzleCount,
    repetitions,
    mode,
  };
};

const validateAttempt = (body: unknown, rounds: number): AttemptInput | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  if (typeof b.puzzleId !== 'string' || !b.puzzleId) return { error: 'puzzleId is required' };
  const round = toInt(b.round, 0);
  if (round === undefined || round < 1 || round > rounds) return { error: 'Invalid round' };
  const durationMs = toInt(b.durationMs, 0);
  if (durationMs === undefined || durationMs < 0 || durationMs > MAX_ATTEMPT_MS)
    return { error: 'Invalid duration' };
  if (b.result !== 'solved' && b.result !== 'failed') return { error: 'result must be solved or failed' };
  const movesPlayed = toInt(b.movesPlayed, 0);
  if (movesPlayed === undefined || movesPlayed < 0) return { error: 'Invalid movesPlayed' };
  const failedAtMove = b.failedAtMove === undefined ? undefined : toInt(b.failedAtMove, 0);
  return {
    puzzleId: b.puzzleId,
    round,
    durationMs,
    result: b.result,
    movesPlayed,
    failedAtMove,
  };
};

const toInt = (value: unknown, min: number): number | undefined => {
  const n =
    typeof value === 'number' ? Math.floor(value) : typeof value === 'string' ? parseInt(value, 10) : NaN;
  return Number.isFinite(n) && n >= min ? n : undefined;
};
