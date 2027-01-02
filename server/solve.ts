import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import type { Row } from './db.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { requireUser, requireFetchHeader, type Env } from './middleware.ts';
import { readJsonBody, toInt, topWeakThemes } from './internal.ts';
import { fetchPuzzleActivity, fetchPuzzleRating, ReconnectError } from './lichess.ts';
import { puzzlesByIds, themesForPuzzles } from './puzzles.ts';
import { gameMistakeCommentsByPuzzleIds } from './gameMistakeComment.ts';
import { parsePlayedMoves, validatePlayedMoves } from './puzzleValidation.ts';
import { queueFailedPuzzleStatement, type SqlStatement } from './review.ts';
import {
  flushPendingSubmissions,
  schedulePendingSubmissionFlush,
  shouldSubmitPuzzleToLichess,
  submissionSummary,
} from './submissions.ts';
import { ratingEventKey, ratingEventStatements, skillTypeForSolveKind } from './rating.ts';
import { fetchLichessGamePgn } from './lichessGame.ts';
import {
  encodePuzzlePayload,
  fetchPuzzleBatch,
  parsePuzzlePayload,
  upsertPlayedPuzzle,
  type PuzzlePayload,
} from './lichessPuzzleBatch.ts';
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

interface PendingSolveItem {
  position: number;
  kind: SolveKind;
  puzzleId: string;
}

export function solveRoutes(deps: { db: Db; config: Config; fetch: typeof fetch }): Hono<Env> {
  const { db, config, fetch: fetchImpl } = deps;
  const app = new Hono<Env>();
  app.use('*', requireUser(db));

  const servePriority = (lastResult: unknown): number => {
    if (lastResult === 'failed' || lastResult === 'gave_up') return 0; // missed
    if (lastResult === 'solved') return 2;
    return 1; // new
  };

  const pickByServePriority = async (
    userId: string,
    candidates: PuzzlePayload[],
  ): Promise<PuzzlePayload | undefined> => {
    if (!candidates.length) return undefined;
    const ids = [...new Set(candidates.map(p => p.id))];
    const placeholders = ids.map(() => '?').join(', ');
    const [cards, attempts] = await Promise.all([
      db.execute({
        sql: `SELECT puzzle_id, last_result FROM review_cards WHERE user_id = ? AND puzzle_id IN (${placeholders})`,
        args: [userId, ...ids],
      }),
      db.execute({
        sql: `SELECT puzzle_id, result FROM (
                SELECT ssi.puzzle_id, ssi.result,
                       ROW_NUMBER() OVER (PARTITION BY ssi.puzzle_id ORDER BY ssi.completed_at DESC) AS rn
                FROM solve_session_items ssi
                JOIN solve_sessions ss ON ss.id = ssi.session_id
                WHERE ss.user_id = ? AND ssi.completed_at IS NOT NULL AND ssi.puzzle_id IN (${placeholders})
              ) WHERE rn = 1`,
        args: [userId, ...ids],
      }),
    ]);
    const priority = new Map<string, number>();
    for (const row of attempts.rows) priority.set(String(row.puzzle_id), servePriority(row.result));
    for (const row of cards.rows) {
      if (!priority.has(String(row.puzzle_id)))
        priority.set(String(row.puzzle_id), servePriority(row.last_result));
    }
    let best = candidates[0]!;
    let bestPriority = priority.get(best.id) ?? 1;
    for (const candidate of candidates) {
      const p = priority.get(candidate.id) ?? 1;
      if (p < bestPriority) {
        best = candidate;
        bestPriority = p;
      }
    }
    return best;
  };

  const getSessionRow = async (userId: string, sessionId: string): Promise<Row | undefined> => {
    const res = await db.execute({
      sql: 'SELECT * FROM solve_sessions WHERE id = ? AND user_id = ?',
      args: [sessionId, userId],
    });
    return res.rows[0];
  };

  const payloadOf = (row: Row): PuzzlePayload | undefined => {
    const raw = row.puzzle_payload == null ? undefined : String(row.puzzle_payload);
    if (!raw) return undefined;
    try {
      return parsePuzzlePayload(JSON.parse(raw));
    } catch {
      return undefined;
    }
  };

  const itemOf = (row: Row, themes: Map<string, string[]>): SolveItem => {
    const puzzleId = String(row.puzzle_id);
    const payload = payloadOf(row);
    return {
      position: Number(row.position),
      kind: parseKind(row.kind),
      puzzleId,
      rating: payload?.rating ?? (row.rating == null ? 0 : Number(row.rating)),
      themes: payload?.themes ?? themes.get(puzzleId) ?? [],
      completed: row.completed_at != null,
      ...(row.result == null ? {} : { result: parseResult(row.result) }),
      ...(row.completed_at == null ? {} : { completedAt: Number(row.completed_at) }),
    };
  };

  // Counts come from one aggregate query so summaries never materialize every
  // item (and its themes) of a session just to count them.
  const countsForSession = async (sessionId: string): Promise<SolveCounts> => {
    const res = await db.execute({
      sql: `SELECT kind, result,
                   COUNT(*) AS total,
                   SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS completed
            FROM solve_session_items
            WHERE session_id = ?
            GROUP BY kind, result`,
      args: [sessionId],
    });
    const counts: SolveCounts = {
      total: 0,
      completed: 0,
      solved: 0,
      failed: 0,
      normal: emptySectionCount(),
      calculation: emptySectionCount(),
    };
    for (const row of res.rows) {
      const total = Number(row.total ?? 0);
      const completed = Number(row.completed ?? 0);
      const solved = row.result === 'solved' ? total : 0;
      const failed = row.result === 'failed' ? total : 0;
      const section = parseKind(row.kind) === 'calculation' ? counts.calculation : counts.normal;
      counts.total += total;
      counts.completed += completed;
      counts.solved += solved;
      counts.failed += failed;
      section.total += total;
      section.completed += completed;
      section.solved += solved;
      section.failed += failed;
    }
    return counts;
  };

  // Loads the items (and their themes) for many sessions with one items query
  // and one themes query instead of two queries per session.
  const sessionItemsFor = async (sessionIds: string[]): Promise<Map<string, SolveItem[]>> => {
    const bySession = new Map<string, SolveItem[]>();
    if (!sessionIds.length) return bySession;
    const res = await db.execute({
      sql: `SELECT i.session_id, i.position, i.kind, i.puzzle_id, i.puzzle_payload, i.completed_at, i.result, p.rating
            FROM solve_session_items i LEFT JOIN puzzles p ON p.id = i.puzzle_id
            WHERE i.session_id IN (${sessionIds.map(() => '?').join(', ')})
            ORDER BY i.session_id, i.position`,
      args: sessionIds,
    });
    const missingThemeIds = res.rows
      .filter(row => row.puzzle_payload == null)
      .map(row => String(row.puzzle_id));
    const themes = missingThemeIds.length
      ? await themesForPuzzles(db, missingThemeIds)
      : new Map<string, string[]>();
    for (const row of res.rows) {
      const sessionId = String(row.session_id);
      const item = itemOf(row, themes);
      const items = bySession.get(sessionId);
      if (items) items.push(item);
      else bySession.set(sessionId, [item]);
    }
    return bySession;
  };

  const sessionItems = async (sessionId: string): Promise<SolveItem[]> =>
    (await sessionItemsFor([sessionId])).get(sessionId) ?? [];

  const summaryFromRow = (
    row: Row,
    items: SolveItem[],
    counts: SolveCounts = countItems(items),
  ): SolveSessionSummary => {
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
      counts,
    };
  };

  const summaryOfRow = async (row: Row, counts?: SolveCounts): Promise<SolveSessionSummary> =>
    summaryFromRow(row, [], counts ?? (await countsForSession(String(row.id))));

  const loadSession = async (userId: string, sessionId: string): Promise<SolveSession | undefined> => {
    const row = await getSessionRow(userId, sessionId);
    if (!row) return undefined;
    const items = await sessionItems(sessionId);
    return { ...summaryFromRow(row, items), items };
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
    const itemsBySession = await sessionItemsFor(res.rows.map(row => String(row.id)));
    const summaries = res.rows.map(row => summaryFromRow(row, itemsBySession.get(String(row.id)) ?? []));
    return c.json(summaries);
  });

  app.post('/sessions', async c => {
    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const parsed = validateCreate(json.body);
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

    const focusThemes = parsed.selection === 'weakness' ? await topWeakThemes(db, userId) : [];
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
    if (!row) {
      console.error('Solve session row missing right after insert', id);
      return c.json({ error: 'Failed to create the solve session' }, 500);
    }
    return c.json(await summaryOfRow(row), 201);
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
      sql: `SELECT i.puzzle_payload, p.game_url FROM solve_session_items i
            LEFT JOIN puzzles p ON p.id = i.puzzle_id
            WHERE i.session_id = ? AND i.puzzle_id = ?`,
      args: [sessionId, puzzleId],
    });
    const row = result.rows[0];
    if (!row) return c.json({ error: 'Puzzle does not belong to this session' }, 404);
    const payload = payloadOf(row);
    const gameUrl = payload?.gameUrl ?? row.game_url;
    const game = await fetchLichessGamePgn(db, gameUrl, config, fetchImpl);
    if ('error' in game) return c.json({ error: game.error }, game.status);
    return c.json(game satisfies SolvePuzzleGame);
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

    // Materialize the items (with their themes) once: they drive the pending
    // puzzle, the summary counts and the served puzzle payload below.
    const items = await sessionItems(sessionId);
    const pending = items.find(entry => !entry.completed);
    let item: PendingSolveItem | undefined = pending
      ? { position: pending.position, kind: pending.kind, puzzleId: pending.puzzleId }
      : undefined;
    let payload: PuzzlePayload | undefined;
    let themes: string[] | undefined = pending?.themes;

    // Pending path: the payload query, the DB puzzle lookup and its themes are
    // independent once we know the pending position/puzzleId, so fetch them in
    // parallel instead of serially.
    let dbPuzzle: Awaited<ReturnType<typeof puzzlesByIds>>[number] | undefined;
    let dbThemesMap: Map<string, string[]> | undefined;
    if (pending) {
      const [payloadRes, puzzles, themesMap] = await Promise.all([
        db.execute({
          sql: 'SELECT puzzle_payload FROM solve_session_items WHERE session_id = ? AND position = ?',
          args: [sessionId, pending.position],
        }),
        puzzlesByIds(db, [pending.puzzleId]),
        themesForPuzzles(db, [pending.puzzleId]),
      ]);
      payload = payloadOf(payloadRes.rows[0] ?? {});
      dbPuzzle = puzzles[0];
      dbThemesMap = themesMap;
    }

    if (!item) {
      const position = items.length;
      const mode = parseSolveMode(row.mode);
      const kind = solveKindForPosition(mode, position);
      const focusThemes = parseFocusThemes(row.focus_themes);
      const excludeIds = new Set(items.map(entry => entry.puzzleId));
      const angle = focusThemes.length ? focusThemes[0] : 'mix';

      let batch: PuzzlePayload[];
      try {
        batch = await fetchPuzzleBatch(db, config, userId, fetchImpl, {
          angle,
          nb: 5,
          difficulty: 'normal',
          excludeIds: [...excludeIds],
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to fetch puzzle from Lichess';
        return c.json({ error: message }, 502);
      }
      // fetchPuzzleBatch persists all fetched puzzles to DB before serving.
      const candidates = batch.filter(p => !excludeIds.has(p.id));
      const picked = await pickByServePriority(userId, candidates);
      if (!picked) return c.json({ error: 'No more puzzles available for this session.' }, 422);

      await db.execute({
        sql: `INSERT INTO solve_session_items (session_id, position, kind, puzzle_id, puzzle_payload)
              VALUES (?, ?, ?, ?, ?)`,
        args: [sessionId, position, kind, picked.id, encodePuzzlePayload(picked)],
      });
      item = { position, kind, puzzleId: picked.id };
      payload = picked;
      themes = picked.themes;
      // Keep the in-memory view in sync so the counts include the new item.
      items.push({
        position,
        kind,
        puzzleId: picked.id,
        rating: picked.rating,
        themes: picked.themes,
        completed: false,
      });
    }

    const summary = await summaryOfRow(row, countItems(items));
    const puzzleId = item.puzzleId;
    // Reuse the pending-path lookups when available; otherwise fetch both
    // independent queries in parallel.
    if (dbPuzzle === undefined && dbThemesMap === undefined) {
      const [puzzles, themesMap] = await Promise.all([
        puzzlesByIds(db, [puzzleId]),
        themesForPuzzles(db, [puzzleId]),
      ]);
      dbPuzzle = puzzles[0];
      dbThemesMap = themesMap;
    }
    if (dbPuzzle) {
      const dbThemes = dbThemesMap?.get(puzzleId) ?? themes ?? payload?.themes ?? [];
      payload = {
        ...dbPuzzle,
        popularity: payload?.popularity ?? null,
        plays: payload?.plays ?? null,
        gameUrl: payload?.gameUrl ?? null,
        openingTags: payload?.openingTags ?? null,
        themes: dbThemes,
      };
      themes = dbThemes;
    } else if (!payload) {
      return c.json({ error: 'Puzzle missing from library' }, 500);
    }
    const comments = await gameMistakeCommentsByPuzzleIds(db, [puzzleId]);
    const comment = comments.get(puzzleId);
    const kind = item.kind;
    const position = item.position;
    const total = Math.max(summary.counts.total, position + 1);
    return c.json({
      done: false,
      session: { ...summary, counts: { ...summary.counts, total } },
      puzzle: {
        id: payload.id,
        fen: payload.fen,
        moves: payload.moves,
        rating: payload.rating,
        themes: payload.themes ?? themes ?? [],
        ...(comment ? { comment } : {}),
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

    const json = await readJsonBody(c);
    if ('response' in json) return json.response;
    const parsed = validateAttempt(json.body);
    if ('error' in parsed) return c.json({ error: parsed.error }, 422);

    const userId = c.get('user').id;
    const sessionId = String(row.id);
    const itemRes = await db.execute({
      sql: 'SELECT kind, completed_at FROM solve_session_items WHERE session_id = ? AND puzzle_id = ?',
      args: [sessionId, parsed.puzzleId],
    });
    const item = itemRes.rows[0];
    if (!item) return c.json({ error: 'Puzzle does not belong to this session' }, 422);
    if (item.completed_at != null) return c.json({ error: 'Puzzle already completed' }, 409);
    const skillType = skillTypeForSolveKind(String(item.kind));
    if (!skillType) return c.json({ error: 'Unsupported solve item type' }, 500);

    // SEC-16: verify the played moves match the puzzle solution.
    const [dbPuzzle] = await puzzlesByIds(db, [parsed.puzzleId]);
    let puzzle: PuzzlePayload | undefined;
    if (dbPuzzle) {
      const themes = (await themesForPuzzles(db, [parsed.puzzleId])).get(parsed.puzzleId) ?? [];
      puzzle = { ...dbPuzzle, popularity: null, plays: null, gameUrl: null, openingTags: null, themes };
    } else {
      const payloadRes = await db.execute({
        sql: 'SELECT puzzle_payload FROM solve_session_items WHERE session_id = ? AND puzzle_id = ?',
        args: [sessionId, parsed.puzzleId],
      });
      puzzle = payloadOf(payloadRes.rows[0] ?? {});
    }
    if (!puzzle) return c.json({ error: 'Puzzle missing from library' }, 500);
    const moveError = validatePlayedMoves(puzzle.moves, parsed.result, parsed.moves, parsed.failedAtMove);
    if (moveError) return c.json({ error: moveError }, 422);

    // Idempotent upsert (already saved on fetch; kept for safety/backward compat).
    try {
      await upsertPlayedPuzzle(db, puzzle);
    } catch (err) {
      console.warn('Failed to upsert played solve puzzle', err);
    }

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
      ...(shouldSubmitPuzzleToLichess(parsed.puzzleId)
        ? [
            {
              sql: `INSERT INTO lichess_submissions (attempt_id, user_id, run_id, puzzle_id, status, updated_at)
                    VALUES (?, ?, '', ?, 'pending', ?)`,
              args: [attemptId, userId, parsed.puzzleId, now],
            },
          ]
        : []),
      ...(await ratingEventStatements(
        db,
        attemptId,
        userId,
        'solve',
        skillType,
        ratingEventKey('solve', userId, `${sessionId}:${parsed.puzzleId}`),
        puzzle.rating,
        puzzle.ratingDeviation,
        parsed.result === 'solved',
        now,
      )),
      {
        sql: `UPDATE solve_session_items SET completed_at = ?, result = ?
              WHERE session_id = ? AND puzzle_id = ? AND completed_at IS NULL`,
        args: [now, parsed.result, sessionId, parsed.puzzleId],
      },
    ];
    if (parsed.result === 'failed') statements.push(queueFailedPuzzleStatement(userId, parsed.puzzleId, now));
    await db.batch(statements, 'write');

    // Infinite sessions are finished explicitly by the user.

    // Best-effort background sync: the local attempt has already been recorded,
    // so a slow or hung Lichess call must not delay the response.
    schedulePendingSubmissionFlush(db, config, fetchImpl, userId);

    const updated = await getSessionRow(userId, sessionId);
    if (!updated) return c.json({ error: 'Not found' }, 404);
    return c.json(await summaryOfRow(updated));
  });

  app.get('/history', async c => {
    try {
      const max = toInt(c.req.query('max'), 1) ?? 30;
      const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
      const items = await fetchPuzzleActivity(db, config, c.get('user').id, fetchImpl, max, {
        refresh,
      });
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
    const updated = await getSessionRow(c.get('user').id, sessionId);
    if (!updated) return c.json({ error: 'Not found' }, 404);
    return c.json(await summaryOfRow(updated));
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

const emptySectionCount = (): SolveSectionCount => ({
  total: 0,
  completed: 0,
  solved: 0,
  failed: 0,
});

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
