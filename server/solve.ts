import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import type { Row } from '@libsql/client';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { requireUser, requireFetchHeader, type Env } from './middleware.ts';
import { fetchPuzzleActivity, fetchPuzzleRating, ReconnectError } from './lichess.ts';
import { pickPuzzlesExcludingReviewCards, puzzlesByIds, themesForPuzzles } from './puzzles.ts';
import { parsePlayedMoves, validatePlayedMoves } from './puzzleValidation.ts';
import { rankUserWeaknesses } from './weaknesses.ts';
import { queueFailedPuzzleStatement, type SqlStatement } from './review.ts';
import { flushPendingSubmissions, submissionSummary } from './submissions.ts';
import { ratingEventStatement } from './rating.ts';
import {
  SOLVE_BAND,
  parseSolveMode,
  parseSolveSelection,
  solveKindForPosition,
  type SolveCounts,
  type SolveCreateInput,
  type SolveItem,
  type SolveKind,
  type SolveNext,
  type SolveOverview,
  type SolvePuzzleGame,
  type SolveResult,
  type SolveSectionCount,
  type SolveSession,
  type SolveSessionSummary,
  type SolveAttemptInput,
} from '../shared/solve.ts';

const MAX_ATTEMPT_MS = 60 * 60 * 1000;
const MAX_RATING = 4000;
const MAX_GAME_PGN_BYTES = 512_000;
// How many of the weakest themes a weakness-training session targets.
const WEAKNESS_THEME_LIMIT = 5;

interface PickedBand {
  ids: string[];
  ratingMin: number;
  ratingMax: number;
}

const lichessGameId = (gameUrl: string | null): string | undefined => {
  if (!gameUrl) return undefined;
  try {
    const url = new URL(gameUrl);
    if (url.protocol !== 'https:' || !['lichess.org', 'www.lichess.org'].includes(url.hostname))
      return undefined;
    const path = url.pathname.split('/').filter(Boolean);
    const id = path[0] === 'game' ? path[1] : path[0];
    return id && /^[A-Za-z0-9]{8}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
};

const readBoundedText = async (response: Response, maxBytes: number): Promise<string | undefined> => {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : undefined;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
};

export function solveRoutes(deps: { db: Db; config: Config; fetch: typeof fetch }): Hono<Env> {
  const { db, config, fetch: fetchImpl } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  const getSessionRow = async (userId: string, sessionId: string): Promise<Row | undefined> => {
    const res = await db.execute({
      sql: 'SELECT * FROM solve_sessions WHERE id = ? AND user_id = ?',
      args: [sessionId, userId],
    });
    return res.rows[0];
  };

  const pickBand = async (
    userId: string,
    rating: number,
    count: number,
    opts: { themes?: string[]; excludeIds?: string[] } = {},
  ): Promise<PickedBand> => {
    const center = Math.min(MAX_RATING, Math.max(0, rating));
    let picked: PickedBand = {
      ids: [],
      ratingMin: Math.max(0, center - SOLVE_BAND),
      ratingMax: Math.min(MAX_RATING, center + SOLVE_BAND),
    };
    for (let radius = SOLVE_BAND; ; radius += SOLVE_BAND) {
      const ratingMin = Math.max(0, center - radius);
      const ratingMax = Math.min(MAX_RATING, center + radius);
      const ids = await pickPuzzlesExcludingReviewCards(db, {
        ratingMin,
        ratingMax,
        count,
        userId,
        ...opts,
      });
      picked = { ids, ratingMin, ratingMax };
      if (ids.length >= count || (ratingMin === 0 && ratingMax === MAX_RATING)) return picked;
    }
  };

  const weakThemes = async (userId: string): Promise<string[]> =>
    (await rankUserWeaknesses(db, userId)).slice(0, WEAKNESS_THEME_LIMIT).map(weakness => weakness.theme);

  const sessionItems = async (sessionId: string): Promise<SolveItem[]> => {
    const res = await db.execute({
      sql: `SELECT i.position, i.kind, i.puzzle_id, i.completed_at, i.result, p.rating
            FROM solve_session_items i LEFT JOIN puzzles p ON p.id = i.puzzle_id
            WHERE i.session_id = ?
            ORDER BY i.position`,
      args: [sessionId],
    });
    const ids = res.rows.map(row => String(row.puzzle_id));
    const themes = await themesForPuzzles(db, ids);
    return res.rows.map(row => {
      const puzzleId = String(row.puzzle_id);
      return {
        position: Number(row.position),
        kind: parseKind(row.kind),
        puzzleId,
        rating: row.rating == null ? 0 : Number(row.rating),
        themes: themes.get(puzzleId) ?? [],
        completed: row.completed_at != null,
        ...(row.result == null ? {} : { result: parseResult(row.result) }),
        ...(row.completed_at == null ? {} : { completedAt: Number(row.completed_at) }),
      };
    });
  };

  const summaryOfRow = async (row: Row): Promise<SolveSessionSummary> => {
    const items = await sessionItems(String(row.id));
    const focusThemes = parseFocusThemes(row.focus_themes);
    return {
      id: String(row.id),
      selection: parseSolveSelection(row.selection),
      mode: parseSolveMode(row.mode),
      ...(focusThemes.length ? { focusThemes } : {}),
      ...(row.puzzle_rating == null ? {} : { puzzleRating: Number(row.puzzle_rating) }),
      ...(row.rating_min == null ? {} : { ratingMin: Number(row.rating_min) }),
      ...(row.rating_max == null ? {} : { ratingMax: Number(row.rating_max) }),
      createdAt: Number(row.created_at),
      ...(row.finished_at == null ? {} : { finishedAt: Number(row.finished_at) }),
      counts: countItems(items),
    };
  };

  const loadSession = async (userId: string, sessionId: string): Promise<SolveSession | undefined> => {
    const row = await getSessionRow(userId, sessionId);
    if (!row) return undefined;
    const summary = await summaryOfRow(row);
    const items = await sessionItems(sessionId);
    return { ...summary, items };
  };

  app.get('/overview', async c => {
    try {
      const rating = await fetchPuzzleRating(db, config, c.get('user').id, fetchImpl);
      if (rating === undefined)
        return c.json({
          needsReconnect: true,
          error:
            'Your Lichess account has no puzzle rating yet. Solve a rated puzzle to unlock puzzle solving.',
        } satisfies SolveOverview);
      return c.json({
        puzzleRating: rating,
        ratingMin: Math.max(0, rating - SOLVE_BAND),
        ratingMax: Math.min(MAX_RATING, rating + SOLVE_BAND),
        needsReconnect: false,
      } satisfies SolveOverview);
    } catch (err) {
      console.error('Failed to load the solve overview', err);
      return c.json({
        needsReconnect: true,
        error: 'Failed to load your Lichess puzzle rating',
      } satisfies SolveOverview);
    }
  });

  app.get('/sessions', async c => {
    const res = await db.execute({
      sql: 'SELECT * FROM solve_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20',
      args: [c.get('user').id],
    });
    const summaries: SolveSessionSummary[] = [];
    for (const row of res.rows) summaries.push(await summaryOfRow(row));
    return c.json(summaries);
  });

  app.post('/sessions', async c => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = validateCreate(body);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const userId = c.get('user').id;
    let rating: number | undefined;
    try {
      rating = await fetchPuzzleRating(db, config, userId, fetchImpl);
    } catch (err) {
      console.error('Failed to load the Lichess rating for a solve session', err);
      return c.json({ error: 'Failed to load your Lichess puzzle rating', needsReconnect: true }, 409);
    }
    if (rating === undefined)
      return c.json(
        {
          error:
            'Your Lichess account has no puzzle rating yet. Solve a rated puzzle to unlock puzzle solving.',
          needsReconnect: true,
        },
        409,
      );

    const focusThemes = parsed.selection === 'weakness' ? await weakThemes(userId) : [];
    const ratingMin = Math.max(0, rating - SOLVE_BAND);
    const ratingMax = Math.min(MAX_RATING, rating + SOLVE_BAND);

    const id = randomUUID();
    const now = Date.now();
    await db.execute({
      sql: `INSERT INTO solve_sessions
              (id, user_id, selection, mode, puzzle_rating, rating_min, rating_max, focus_themes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        userId,
        parsed.selection,
        parsed.mode,
        rating,
        ratingMin,
        ratingMax,
        JSON.stringify(focusThemes),
        now,
      ],
    });
    const row = await getSessionRow(userId, id);
    return c.json(await summaryOfRow(row!), 201);
  });

  app.get('/sessions/:id', async c => {
    const session = await loadSession(c.get('user').id, c.req.param('id'));
    if (!session) return c.json({ error: 'Not found' }, 404);
    return c.json(session);
  });

  app.get('/sessions/:id/puzzles/:puzzleId/game', async c => {
    const userId = c.get('user').id;
    const sessionId = c.req.param('id');
    const puzzleId = c.req.param('puzzleId');
    if (!(await getSessionRow(userId, sessionId))) return c.json({ error: 'Not found' }, 404);

    const result = await db.execute({
      sql: `SELECT p.game_url FROM solve_session_items i
            JOIN puzzles p ON p.id = i.puzzle_id
            WHERE i.session_id = ? AND i.puzzle_id = ?`,
      args: [sessionId, puzzleId],
    });
    if (!result.rows[0]) return c.json({ error: 'Puzzle does not belong to this session' }, 404);
    const gameId = lichessGameId(result.rows[0].game_url == null ? null : String(result.rows[0].game_url));
    if (!gameId) return c.json({ error: 'The full Lichess game is unavailable for this puzzle' }, 404);

    try {
      const url = new URL(`/game/export/${gameId}`, config.lichessHost);
      url.searchParams.set('clocks', 'false');
      url.searchParams.set('evals', 'false');
      url.searchParams.set('opening', 'false');
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/x-chess-pgn' },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return c.json({ error: 'Could not retrieve the full Lichess game' }, 502);
      const contentLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > MAX_GAME_PGN_BYTES)
        return c.json({ error: 'The Lichess game is too large to load' }, 502);
      const pgn = await readBoundedText(response, MAX_GAME_PGN_BYTES);
      if (pgn === undefined) return c.json({ error: 'The Lichess game is too large to load' }, 502);
      return c.json({ pgn } satisfies SolvePuzzleGame);
    } catch {
      return c.json({ error: 'Could not retrieve the full Lichess game' }, 502);
    }
  });

  app.delete('/sessions/:id', async c => {
    const row = await getSessionRow(c.get('user').id, c.req.param('id'));
    if (!row) return c.json({ error: 'Not found' }, 404);
    await db.batch(
      [
        { sql: 'DELETE FROM solve_attempts WHERE session_id = ?', args: [String(row.id)] },
        { sql: 'DELETE FROM solve_session_items WHERE session_id = ?', args: [String(row.id)] },
        {
          sql: 'DELETE FROM solve_sessions WHERE id = ? AND user_id = ?',
          args: [String(row.id), c.get('user').id],
        },
      ],
      'write',
    );
    return c.json({ ok: true });
  });

  app.get('/sessions/:id/next', async c => {
    const guard = requireFetchHeader(c);
    if (guard) return guard;
    const userId = c.get('user').id;
    const row = await getSessionRow(userId, c.req.param('id'));
    if (!row) return c.json({ error: 'Not found' }, 404);

    const sessionId = String(row.id);
    if (row.finished_at != null) {
      const summary = await summaryOfRow(row);
      return c.json({ done: true, session: summary } satisfies SolveNext);
    }

    const pending = await db.execute({
      sql: `SELECT position, kind, puzzle_id FROM solve_session_items
            WHERE session_id = ? AND completed_at IS NULL
            ORDER BY position LIMIT 1`,
      args: [sessionId],
    });
    let item = pending.rows[0];

    if (!item) {
      const countRes = await db.execute({
        sql: 'SELECT COUNT(*) AS n, COALESCE(MAX(position), -1) AS max_pos FROM solve_session_items WHERE session_id = ?',
        args: [sessionId],
      });
      const position = Number(countRes.rows[0]?.n ?? 0);
      const mode = parseSolveMode(row.mode);
      const kind = solveKindForPosition(mode, position);
      const focusThemes = parseFocusThemes(row.focus_themes);
      const rating = row.puzzle_rating == null ? 1500 : Number(row.puzzle_rating);

      const usedRes = await db.execute({
        sql: 'SELECT puzzle_id FROM solve_session_items WHERE session_id = ?',
        args: [sessionId],
      });
      const excludeIds = usedRes.rows.map(r => String(r.puzzle_id));

      let picked = await pickBand(userId, rating, 1, {
        excludeIds,
        ...(focusThemes.length ? { themes: focusThemes } : {}),
      });
      if (!picked.ids.length && focusThemes.length) {
        picked = await pickBand(userId, rating, 1, { excludeIds });
      }
      const puzzleId = picked.ids[0];
      if (!puzzleId) return c.json({ error: 'No more puzzles available for this session.' }, 422);

      await db.execute({
        sql: `INSERT INTO solve_session_items (session_id, position, kind, puzzle_id)
              VALUES (?, ?, ?, ?)`,
        args: [sessionId, position, kind, puzzleId],
      });
      item = { position, kind, puzzle_id: puzzleId } as unknown as Row;
    }

    const summary = await summaryOfRow(row);
    const puzzleId = String(item.puzzle_id);
    const [puzzle] = await puzzlesByIds(db, [puzzleId]);
    if (!puzzle) return c.json({ error: 'Puzzle missing from library' }, 500);
    const themes = (await themesForPuzzles(db, [puzzleId])).get(puzzleId) ?? [];
    const kind = parseKind(item.kind);
    const position = Number(item.position);
    const total = Math.max(summary.counts.total, position + 1);
    return c.json({
      done: false,
      session: { ...summary, counts: { ...summary.counts, total } },
      puzzle: {
        ...puzzle,
        themes,
        kind,
        mode: kind === 'calculation' ? 'completeCalculation' : 'normal',
        position,
        index: position + 1,
        total,
      },
    } satisfies SolveNext);
  });

  app.post('/sessions/:id/attempts', async c => {
    const row = await getSessionRow(c.get('user').id, c.req.param('id'));
    if (!row) return c.json({ error: 'Not found' }, 404);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = validateAttempt(body);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const userId = c.get('user').id;
    const sessionId = String(row.id);
    const itemRes = await db.execute({
      sql: 'SELECT completed_at FROM solve_session_items WHERE session_id = ? AND puzzle_id = ?',
      args: [sessionId, parsed.puzzleId],
    });
    const item = itemRes.rows[0];
    if (!item) return c.json({ error: 'Puzzle does not belong to this session' }, 422);
    if (item.completed_at != null) return c.json({ error: 'Puzzle already completed' }, 409);

    // SEC-16: verify the played moves match the puzzle solution.
    const [puzzle] = await puzzlesByIds(db, [parsed.puzzleId]);
    if (!puzzle) return c.json({ error: 'Puzzle missing from library' }, 500);
    const moveError = validatePlayedMoves(puzzle.moves, parsed.result, parsed.moves, parsed.failedAtMove);
    if (moveError) return c.json({ error: moveError }, 422);

    const now = Date.now();
    const attemptId = randomUUID();
    const statements: SqlStatement[] = [
      {
        sql: `INSERT INTO solve_attempts
                (id, session_id, user_id, puzzle_id, started_at, duration_ms, result, moves_played, failed_at_move)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          attemptId,
          sessionId,
          userId,
          parsed.puzzleId,
          now - parsed.durationMs,
          parsed.durationMs,
          parsed.result,
          parsed.movesPlayed,
          parsed.failedAtMove ?? null,
        ],
      },
      {
        sql: `INSERT INTO lichess_submissions (attempt_id, user_id, run_id, puzzle_id, status, updated_at)
              VALUES (?, ?, '', ?, 'pending', ?)`,
        args: [attemptId, userId, parsed.puzzleId, now],
      },
      ratingEventStatement(
        attemptId,
        userId,
        'solve',
        puzzle.rating,
        puzzle.ratingDeviation,
        parsed.result === 'solved',
        now,
      ),
      {
        sql: `UPDATE solve_session_items SET completed_at = ?, result = ?
              WHERE session_id = ? AND puzzle_id = ? AND completed_at IS NULL`,
        args: [now, parsed.result, sessionId, parsed.puzzleId],
      },
    ];
    if (parsed.result === 'failed') statements.push(queueFailedPuzzleStatement(userId, parsed.puzzleId, now));
    await db.batch(statements, 'write');

    // Infinite sessions are finished explicitly by the user.

    // Best-effort sync: the local attempt has already been recorded.
    try {
      await flushPendingSubmissions(db, config, fetchImpl, userId);
    } catch (err) {
      console.warn('Failed to sync puzzle result to Lichess', err);
    }

    const updated = await getSessionRow(userId, sessionId);
    return c.json(await summaryOfRow(updated!));
  });

  app.get('/history', async c => {
    try {
      const max = toInt(c.req.query('max'), 1) ?? 30;
      const items = await fetchPuzzleActivity(db, config, c.get('user').id, fetchImpl, Math.min(max, 200));
      return c.json(items);
    } catch (err) {
      console.error('Failed to load the puzzle history', err);
      const needsReconnect = err instanceof ReconnectError;
      const error = needsReconnect ? err.message : 'Failed to load the puzzle history';
      return c.json({ error, needsReconnect }, needsReconnect ? 401 : 502);
    }
  });

  app.post('/sessions/:id/finish', async c => {
    const row = await getSessionRow(c.get('user').id, c.req.param('id'));
    if (!row) return c.json({ error: 'Not found' }, 404);
    const sessionId = String(row.id);
    if (row.finished_at == null) {
      await db.batch(
        [
          {
            sql: 'DELETE FROM solve_session_items WHERE session_id = ? AND completed_at IS NULL',
            args: [sessionId],
          },
          {
            sql: 'UPDATE solve_sessions SET finished_at = ? WHERE id = ? AND user_id = ?',
            args: [Date.now(), sessionId, c.get('user').id],
          },
        ],
        'write',
      );
    }
    const updated = await getSessionRow(c.get('user').id, c.req.param('id'));
    return c.json(await summaryOfRow(updated!));
  });

  app.get('/submissions', async c => c.json(await submissionSummary(db, c.get('user').id)));

  app.post('/submissions/retry', async c =>
    c.json(await flushPendingSubmissions(db, config, fetchImpl, c.get('user').id)),
  );

  return app;
}

const parseKind = (value: unknown): SolveKind => (value === 'calculation' ? 'calculation' : 'normal');

const parseResult = (value: unknown): SolveResult => (value === 'solved' ? 'solved' : 'failed');

const parseFocusThemes = (value: unknown): string[] => {
  if (value == null) return [];
  try {
    const parsed: unknown = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed.filter((theme): theme is string => typeof theme === 'string') : [];
  } catch {
    return [];
  }
};

const sectionCount = (items: SolveItem[], kind: SolveKind): SolveSectionCount => {
  const matching = items.filter(item => item.kind === kind);
  return {
    total: matching.length,
    completed: matching.filter(item => item.completed).length,
    solved: matching.filter(item => item.result === 'solved').length,
    failed: matching.filter(item => item.result === 'failed').length,
  };
};

const countItems = (items: SolveItem[]): SolveCounts => ({
  total: items.length,
  completed: items.filter(item => item.completed).length,
  solved: items.filter(item => item.result === 'solved').length,
  failed: items.filter(item => item.result === 'failed').length,
  normal: sectionCount(items, 'normal'),
  calculation: sectionCount(items, 'calculation'),
});

const validateCreate = (body: unknown): SolveCreateInput | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  return {
    selection: parseSolveSelection(b.selection),
    mode: parseSolveMode(b.mode),
  };
};

const validateAttempt = (body: unknown): SolveAttemptInput | { error: string } => {
  if (typeof body !== 'object' || body === null) return { error: 'Expected an object' };
  const b = body as Record<string, unknown>;
  if (typeof b.puzzleId !== 'string' || !b.puzzleId) return { error: 'puzzleId is required' };
  const durationMs = toInt(b.durationMs, 0);
  if (durationMs === undefined || durationMs > MAX_ATTEMPT_MS) return { error: 'Invalid duration' };
  if (b.result !== 'solved' && b.result !== 'failed') return { error: 'result must be solved or failed' };
  const movesPlayed = toInt(b.movesPlayed, 0);
  if (movesPlayed === undefined) return { error: 'Invalid movesPlayed' };
  let failedAtMove: number | undefined;
  if (b.failedAtMove !== undefined) {
    failedAtMove = toInt(b.failedAtMove, 0);
    if (failedAtMove === undefined) return { error: 'Invalid failedAtMove' };
  }
  const moves = parsePlayedMoves(b.moves);
  if (moves === undefined) return { error: 'moves must be a list of UCI moves' };
  return {
    puzzleId: b.puzzleId,
    durationMs,
    result: b.result,
    movesPlayed,
    ...(failedAtMove === undefined ? {} : { failedAtMove }),
    moves,
  };
};

const toInt = (value: unknown, min: number): number | undefined => {
  const n =
    typeof value === 'number' ? Math.floor(value) : typeof value === 'string' ? parseInt(value, 10) : NaN;
  return Number.isFinite(n) && n >= min ? n : undefined;
};
