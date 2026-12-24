// API for the "Don't hang your pieces" drill. Exercises are served without
// their answers; the server validates every submission and keeps the score.
import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import type { Row } from '@libsql/client';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import { answersMatch, parseHangType, readJsonBody } from './internal.ts';
import { generateExercise } from './hangingExercises.ts';
import { ratingEventKey, ratingEventStatements, skillTypeForHangingType } from './rating.ts';
import { HANG_PATTERN, HANG_POINTS, HANG_TIME_LIMIT_MS, HANG_WRONG_LIMIT } from '../shared/hanging.ts';
import type {
  HangingAnswer,
  HangingBestEntry,
  HangingExercise,
  HangingExerciseType,
  HangingMode,
  HangingOverview,
  HangingPrompt,
  HangingRun,
  HangingRunState,
  HangingStartResult,
} from '../shared/hanging.ts';

const EXERCISE_TYPES: HangingExerciseType[] = ['oneMoveBlunder', 'variationBlunder', 'loosePieces'];
const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const SQUARE = /^[a-h][1-8]$/;

type ParsedAnswer = { kind: 'moves'; moves: string[] } | { kind: 'squares'; squares: string[] };

const parseMode = (value: unknown): HangingMode | undefined =>
  value === 'timed' || value === 'untimed' ? value : undefined;

const turnColor = (fen: string): 'white' | 'black' => (fen.split(' ')[1] === 'b' ? 'black' : 'white');

const exerciseDto = (row: Row): HangingExercise => ({
  id: String(row.id),
  position: Number(row.position),
  type: parseHangType(row.type),
  fen: String(row.fen),
  orientation: turnColor(String(row.fen)),
  prompt: JSON.parse(String(row.payload)) as HangingPrompt,
  wrongAttempts: Number(row.wrong_attempts ?? 0),
});

const parseAnswer = (value: unknown): ParsedAnswer | { error: string } => {
  if (typeof value !== 'object' || value === null) return { error: 'answer is required' };
  const answer = value as Record<string, unknown>;
  if (answer.kind === 'moves') {
    const moves = answer.moves;
    if (
      !Array.isArray(moves) ||
      moves.length !== 2 ||
      !moves.every(move => typeof move === 'string' && UCI_MOVE.test(move))
    )
      return { error: 'moves must be exactly 2 UCI moves' };
    return { kind: 'moves', moves: moves as string[] };
  }
  if (answer.kind === 'squares') {
    const squares = answer.squares;
    if (
      !Array.isArray(squares) ||
      squares.length < 1 ||
      squares.length > 8 ||
      !squares.every(square => typeof square === 'string' && SQUARE.test(square))
    )
      return { error: 'squares must be 1-8 square strings' };
    if (new Set(squares).size !== squares.length) return { error: 'squares must be unique' };
    return { kind: 'squares', squares: squares as string[] };
  }
  return { error: 'answer must be moves or squares' };
};

export function hangingRoutes(deps: { db: Db }): Hono<Env> {
  const { db } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  const getRun = async (userId: string, runId: string): Promise<Row | undefined> => {
    const res = await db.execute({
      sql: 'SELECT * FROM hanging_runs WHERE id = ? AND user_id = ?',
      args: [runId, userId],
    });
    return res.rows[0];
  };

  // Every run lookup is scoped by the owning user in SQL itself, so a helper
  // can never accidentally serve another user's run.
  const reloadRun = async (userId: string, runId: string): Promise<Row> => {
    const res = await db.execute({
      sql: 'SELECT * FROM hanging_runs WHERE id = ? AND user_id = ?',
      args: [runId, userId],
    });
    const row = res.rows[0];
    if (!row) throw new Error('Hanging run not found');
    return row;
  };

  // Timed runs end when the clock runs out, even without an explicit finish.
  const autoFinish = async (userId: string, run: Row): Promise<Row> => {
    if (String(run.status) !== 'active' || String(run.mode) !== 'timed') return run;
    if (Date.now() - Number(run.started_at) < HANG_TIME_LIMIT_MS) return run;
    await db.execute({
      sql: `UPDATE hanging_runs SET status = 'finished', finished_at = ?
            WHERE id = ? AND user_id = ? AND status = 'active'`,
      args: [Date.now(), String(run.id), userId],
    });
    return reloadRun(userId, String(run.id));
  };

  // Per-run solved/wrong counts keyed by exercise type.
  const typeStatsFor = async (
    userId: string,
    runIds: string[],
  ): Promise<Map<string, Map<string, { solved: number; wrong: number }>>> => {
    const byRun = new Map<string, Map<string, { solved: number; wrong: number }>>();
    if (!runIds.length) return byRun;
    const res = await db.execute({
      sql: `SELECT e.run_id, e.type,
              SUM(CASE WHEN e.solved_at IS NOT NULL THEN 1 ELSE 0 END) AS solved,
              SUM(e.wrong_attempts) AS wrong
            FROM hanging_exercises e
            JOIN hanging_runs r ON r.id = e.run_id
            WHERE e.run_id IN (${runIds.map(() => '?').join(', ')}) AND r.user_id = ?
            GROUP BY e.run_id, e.type`,
      args: [...runIds, userId],
    });
    for (const row of res.rows) {
      const runId = String(row.run_id);
      let stats = byRun.get(runId);
      if (!stats) {
        stats = new Map();
        byRun.set(runId, stats);
      }
      stats.set(String(row.type), {
        solved: Number(row.solved ?? 0),
        wrong: Number(row.wrong ?? 0),
      });
    }
    return byRun;
  };

  const mapRunFrom = (
    row: Row,
    stats: Map<string, { solved: number; wrong: number }> | undefined,
  ): HangingRun => {
    const byType = EXERCISE_TYPES.map(type => {
      const found = stats?.get(type);
      return { type, solved: found?.solved ?? 0, wrong: found?.wrong ?? 0 };
    });
    return {
      id: String(row.id),
      mode: String(row.mode) === 'timed' ? 'timed' : 'untimed',
      status: String(row.status) === 'finished' ? 'finished' : 'active',
      score: Number(row.score),
      solved: byType.reduce((sum, stat) => sum + stat.solved, 0),
      byType,
      startedAt: Number(row.started_at),
      ...(row.finished_at == null ? {} : { finishedAt: Number(row.finished_at) }),
    };
  };

  const mapRun = async (userId: string, row: Row): Promise<HangingRun> =>
    mapRunFrom(row, (await typeStatsFor(userId, [String(row.id)])).get(String(row.id)));

  // Creates and persists the next exercise of the run's pattern. Returns
  // undefined when no exercise could be generated from the puzzle library.
  const serveNext = async (userId: string, run: Row): Promise<HangingExercise | undefined> => {
    const runId = String(run.id);
    const countRes = await db.execute({
      sql: `SELECT COUNT(*) AS n FROM hanging_exercises e
            JOIN hanging_runs r ON r.id = e.run_id
            WHERE e.run_id = ? AND r.user_id = ?`,
      args: [runId, userId],
    });
    const position = Number(countRes.rows[0]?.n ?? 0) + 1;
    const type = HANG_PATTERN[(position - 1) % HANG_PATTERN.length];
    let desiredPlies: number | undefined;
    if (type === 'variationBlunder') {
      const solvedRes = await db.execute({
        sql: `SELECT COUNT(*) AS n FROM hanging_exercises e
              JOIN hanging_runs r ON r.id = e.run_id
              WHERE e.run_id = ? AND r.user_id = ?
                AND e.type = 'variationBlunder' AND e.solved_at IS NOT NULL`,
        args: [runId, userId],
      });
      desiredPlies = Math.min(7, 3 + 2 * Math.floor(Number(solvedRes.rows[0]?.n ?? 0) / 3));
    }
    const generated = await generateExercise(db, type, desiredPlies);
    if (!generated) return undefined;
    const id = randomUUID();
    await db.execute({
      sql: `INSERT INTO hanging_exercises
              (id, run_id, position, type, fen, payload, answer, puzzle_rating, puzzle_deviation, served_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        runId,
        position,
        generated.type,
        generated.fen,
        JSON.stringify(generated.payload),
        JSON.stringify(generated.answer),
        generated.puzzleRating ?? 1500,
        generated.puzzleDeviation ?? 0,
        Date.now(),
      ],
    });
    return {
      id,
      position,
      type: generated.type,
      fen: generated.fen,
      orientation: turnColor(generated.fen),
      prompt: generated.payload,
      wrongAttempts: 0,
    };
  };

  const pendingExercise = async (userId: string, runId: string): Promise<HangingExercise | undefined> => {
    const res = await db.execute({
      sql: `SELECT e.* FROM hanging_exercises e
            JOIN hanging_runs r ON r.id = e.run_id
            WHERE e.run_id = ? AND r.user_id = ? AND e.solved_at IS NULL AND e.gave_up_at IS NULL
            ORDER BY e.position DESC LIMIT 1`,
      args: [runId, userId],
    });
    const row = res.rows[0];
    return row ? exerciseDto(row) : undefined;
  };

  app.post('/runs', async c => {
    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const mode = parseMode(
      typeof json.body === 'object' && json.body !== null
        ? (json.body as Record<string, unknown>).mode
        : undefined,
    );
    if (!mode) return c.json({ error: "mode must be 'timed' or 'untimed'" }, 422);

    const userId = c.get('user').id;
    const id = randomUUID();
    await db.execute({
      sql: `INSERT INTO hanging_runs (id, user_id, mode, status, score, started_at)
            VALUES (?, ?, ?, 'active', 0, ?)`,
      args: [id, userId, mode, Date.now()],
    });
    const run = await reloadRun(userId, id);
    const exercise = await serveNext(userId, run);
    if (!exercise) {
      await db.execute({ sql: 'DELETE FROM hanging_exercises WHERE run_id = ?', args: [id] });
      await db.execute({
        sql: 'DELETE FROM hanging_runs WHERE id = ? AND user_id = ?',
        args: [id, userId],
      });
      return c.json({ error: 'No exercise could be generated. Is the puzzle library imported?' }, 503);
    }
    return c.json({ run: await mapRun(userId, run), exercise } satisfies HangingStartResult, 201);
  });

  app.get('/runs', async c => {
    const userId = c.get('user').id;
    const bestRes = await db.execute({
      sql: `SELECT r.id, r.score, r.finished_at,
              (SELECT COUNT(*) FROM hanging_exercises e
               WHERE e.run_id = r.id AND e.solved_at IS NOT NULL) AS solved
            FROM hanging_runs r
            WHERE r.user_id = ? AND r.mode = 'timed' AND r.status = 'finished'
            ORDER BY r.score DESC, r.finished_at ASC
            LIMIT 10`,
      args: [userId],
    });
    const best: HangingBestEntry[] = bestRes.rows.map(row => ({
      runId: String(row.id),
      score: Number(row.score),
      solved: Number(row.solved ?? 0),
      finishedAt: Number(row.finished_at ?? 0),
    }));
    const recentRes = await db.execute({
      sql: 'SELECT * FROM hanging_runs WHERE user_id = ? ORDER BY started_at DESC LIMIT 10',
      args: [userId],
    });
    const recentIds = recentRes.rows.map(row => String(row.id));
    const recentStats = await typeStatsFor(userId, recentIds);
    const recent: HangingRun[] = recentRes.rows.map(row => mapRunFrom(row, recentStats.get(String(row.id))));
    return c.json({ best, recent } satisfies HangingOverview);
  });

  app.get('/runs/:id', async c => {
    const userId = c.get('user').id;
    const found = await getRun(userId, c.req.param('id'));
    if (!found) return c.json({ error: 'Not found' }, 404);
    const runRow = await autoFinish(userId, found);
    const run = await mapRun(userId, runRow);
    if (run.status === 'finished') return c.json({ run } satisfies HangingRunState);
    // Read-only: serve the exercise that is already pending. If none exists the
    // client shows an empty state; creation happens on POST (start/answer).
    const exercise = await pendingExercise(userId, run.id);
    return c.json((exercise ? { run, exercise } : { run }) satisfies HangingRunState);
  });

  app.post('/runs/:id/answers', async c => {
    const userId = c.get('user').id;
    const found = await getRun(userId, c.req.param('id'));
    if (!found) return c.json({ error: 'Not found' }, 404);
    const runRow = await autoFinish(userId, found);
    if (String(runRow.status) !== 'active') return c.json({ error: 'Run is finished' }, 409);

    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const body = json.body;
    if (typeof body !== 'object' || body === null) return c.json({ error: 'Expected an object' }, 422);
    const input = body as Record<string, unknown>;
    const exerciseId = typeof input.exerciseId === 'string' ? input.exerciseId : '';
    if (!exerciseId) return c.json({ error: 'exerciseId is required' }, 422);

    const exerciseRes = await db.execute({
      sql: 'SELECT * FROM hanging_exercises WHERE id = ? AND run_id = ?',
      args: [exerciseId, String(runRow.id)],
    });
    const exercise = exerciseRes.rows[0];
    if (!exercise) return c.json({ error: 'Not found' }, 404);
    if (exercise.solved_at != null || exercise.gave_up_at != null)
      return c.json({ error: 'Exercise already finished' }, 409);
    const skillType = skillTypeForHangingType(String(exercise.type));
    if (!skillType) return c.json({ error: 'Unsupported hanging exercise type' }, 500);

    const parsed = parseAnswer(input.answer);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const stored = JSON.parse(String(exercise.answer)) as HangingAnswer;
    if (!answersMatch(stored, parsed)) {
      const now = Date.now();
      await db.batch(
        [
          {
            sql: `UPDATE hanging_exercises SET wrong_attempts = wrong_attempts + 1
                  WHERE id = ? AND solved_at IS NULL AND gave_up_at IS NULL`,
            args: [exerciseId],
          },
          ...(await ratingEventStatements(
            db,
            exerciseId,
            userId,
            'hanging',
            skillType,
            ratingEventKey('hanging', userId, exerciseId),
            Number(exercise.puzzle_rating),
            Number(exercise.puzzle_deviation),
            false,
            now,
          )),
        ],
        'write',
      );
      const updatedRes = await db.execute({
        sql: 'SELECT wrong_attempts, gave_up_at, solved_at FROM hanging_exercises WHERE id = ?',
        args: [exerciseId],
      });
      const updated = updatedRes.rows[0];
      const wrongAttempts = Number(updated?.wrong_attempts ?? 0);
      const reveal =
        wrongAttempts >= HANG_WRONG_LIMIT && updated?.solved_at == null && updated?.gave_up_at == null;
      if (reveal) {
        const gaveUp = await db.execute({
          sql: `UPDATE hanging_exercises SET gave_up_at = ?
                WHERE id = ? AND solved_at IS NULL AND gave_up_at IS NULL`,
          args: [now, exerciseId],
        });
        if (gaveUp.rowsAffected === 0) return c.json({ error: 'Exercise already finished' }, 409);
        const run = await mapRun(userId, await reloadRun(userId, String(runRow.id)));
        let nextExercise: HangingExercise | undefined;
        try {
          nextExercise = await serveNext(userId, await reloadRun(userId, String(runRow.id)));
        } catch (err) {
          console.warn('Failed to generate the next hanging exercise', err);
        }
        return c.json({
          correct: false,
          reveal: true,
          answer: stored,
          wrongAttempts,
          run,
          ...(nextExercise ? { nextExercise } : {}),
        });
      }
      return c.json({
        correct: false,
        wrongAttempts,
        run: await mapRun(userId, await reloadRun(userId, String(runRow.id))),
      });
    }

    const type = parseHangType(exercise.type);
    // Mark the exercise solved first and score only when that update won the
    // race. A concurrent duplicate submission updates 0 rows, so one exercise
    // can never add points twice.
    const solved = await db.execute({
      sql: 'UPDATE hanging_exercises SET solved_at = ? WHERE id = ? AND solved_at IS NULL AND gave_up_at IS NULL',
      args: [Date.now(), exerciseId],
    });
    if (solved.rowsAffected === 0) return c.json({ error: 'Exercise already finished' }, 409);
    await db.batch(
      [
        {
          sql: 'UPDATE hanging_runs SET score = score + ? WHERE id = ? AND user_id = ?',
          args: [HANG_POINTS[type], String(runRow.id), userId],
        },
        ...(await ratingEventStatements(
          db,
          exerciseId,
          userId,
          'hanging',
          skillType,
          ratingEventKey('hanging', userId, exerciseId),
          Number(exercise.puzzle_rating),
          Number(exercise.puzzle_deviation),
          true,
          Date.now(),
        )),
      ],
      'write',
    );

    const run = await mapRun(userId, await reloadRun(userId, String(runRow.id)));
    let nextExercise: HangingExercise | undefined;
    try {
      nextExercise = await serveNext(userId, await reloadRun(userId, String(runRow.id)));
    } catch (err) {
      console.warn('Failed to generate the next hanging exercise', err);
    }
    return c.json({ correct: true, run, ...(nextExercise ? { nextExercise } : {}) });
  });

  app.post('/runs/:id/finish', async c => {
    const userId = c.get('user').id;
    const found = await getRun(userId, c.req.param('id'));
    if (!found) return c.json({ error: 'Not found' }, 404);
    if (String(found.status) === 'active') {
      await db.execute({
        sql: `UPDATE hanging_runs SET status = 'finished', finished_at = ?
              WHERE id = ? AND user_id = ? AND status = 'active'`,
        args: [Date.now(), String(found.id), userId],
      });
    }
    return c.json(await mapRun(userId, await reloadRun(userId, String(found.id))));
  });

  return app;
}
