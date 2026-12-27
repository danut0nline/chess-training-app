// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createTestDb } from './helpers/testDb.ts';
import { fetchPuzzleBatch, playedPuzzleIds } from '../lichessPuzzleBatch.ts';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

const jsonOf = <T>(res: Response): Promise<T> => res.json() as Promise<T>;

const authed = (cookie: string, init: RequestInit = {}): RequestInit => {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  headers.set('X-Requested-With', 'fetch');
  return { ...init, headers };
};

const batchEntry = (id: string) => ({
  game: { id: `game${id}`, pgn: '1. a3 a6' },
  puzzle: {
    id,
    initialPly: 0,
    solution: ['a7a6'],
    rating: 1500,
    themes: ['fork'],
    plays: 100,
  },
});

const setup = async () => {
  const db = await createTestDb();
  const state = {
    batchCalls: [] as string[],
    responses: [['b1', 'b2'], ['b1', 'b3'], ['f1'], ['s1', 's2']] as string[][],
  };
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/token')) {
      if (init?.method === 'DELETE') return Response.json({ ok: true });
      return Response.json({ access_token: 'token-abc', refresh_token: 'refresh-abc', expires_in: 3600 });
    }
    if (url.endsWith('/api/account')) {
      return Response.json({ id: 'alice', username: 'Alice', perfs: { puzzle: { rating: 1500 } } });
    }
    const batchMatch = url.match(/\/api\/puzzle\/batch\/([^?]+)(?:\?|$)/);
    if (batchMatch) {
      if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { solutions?: { id: string }[] };
        return Response.json({ rounds: (body.solutions ?? []).map(s => ({ id: s.id })) });
      }
      state.batchCalls.push(url);
      const ids = state.responses[state.batchCalls.length - 1] ?? [];
      return Response.json({ puzzles: ids.map(batchEntry) });
    }
    return Response.json({ error: 'unexpected' }, { status: 500 });
  });

  const config = loadConfig({
    APP_URL: 'http://localhost:8080',
    TOKEN_ENCRYPTION_KEY: KEY,
    COOKIE_SECURE: 'false',
  });
  const app = createApp({ db, config, fetch: fetchMock as unknown as typeof fetch });
  const start = await app.request('http://localhost/api/auth/login');
  const oauthState = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const stateCookie = (start.headers.get('set-cookie') ?? '').split(';')[0];
  const callback = await app.request(`http://localhost/api/auth/callback?code=abc&state=${oauthState}`, {
    headers: { Cookie: stateCookie },
  });
  const cookie = (callback.headers.get('set-cookie') ?? '').split(';')[0];
  return { app, db, config, state, cookie, fetchMock };
};

describe('Lichess batch DB cache', () => {
  it('fetches synchronously only when no unplayed cached puzzles exist', async () => {
    const { db, config, state, fetchMock } = await setup();

    const first = await fetchPuzzleBatch(db, config, 'alice', fetchMock as unknown as typeof fetch, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
    });
    expect(first.map(p => p.id).sort()).toEqual(['b1', 'b2']);
    expect(state.batchCalls).toHaveLength(1);

    const persisted = await db.execute('SELECT COUNT(*) AS n FROM lichess_batch_cache WHERE user_id = ?', [
      'alice',
    ]);
    expect(Number(persisted.rows[0]?.n)).toBe(2);

    const second = await fetchPuzzleBatch(db, config, 'alice', fetchMock as unknown as typeof fetch, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
    });
    expect(second.map(p => p.id).sort()).toEqual(['b1', 'b2']);
    expect(state.batchCalls).toHaveLength(1);
  });

  it('applies excludeIds without calling Lichess when a partial cache exists', async () => {
    const { db, config, state, fetchMock } = await setup();
    await fetchPuzzleBatch(db, config, 'alice', fetchMock as unknown as typeof fetch, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
    });

    const excluded = await fetchPuzzleBatch(db, config, 'alice', fetchMock as unknown as typeof fetch, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
      excludeIds: ['b1'],
    });
    expect(excluded.map(p => p.id)).toEqual(['b2']);
    expect(state.batchCalls).toHaveLength(1);
  });

  it('returns partial cache with a refresh header and refreshes in the background endpoint', async () => {
    const { app, db, config, state, cookie, fetchMock } = await setup();
    await fetchPuzzleBatch(db, config, 'alice', fetchMock as unknown as typeof fetch, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
    });
    // Mark b1 played via another module's attempt row.
    await db.execute({
      sql: `INSERT INTO review_attempts (id, user_id, puzzle_id, started_at, duration_ms, result, moves_played)
            VALUES ('ra1', 'alice', 'b1', ?, 1000, 'solved', 1)`,
      args: [Date.now()],
    });

    const setRes = await app.request(
      'http://localhost/api/woodpecker/sets',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Cache test',
          themes: [],
          difficulty: 'normal',
          puzzleCount: 2,
          repetitions: 1,
          mode: 'normal',
        }),
      }),
    );
    expect(setRes.status).toBe(201);
    expect(state.batchCalls).toHaveLength(1);
    const refreshHint = setRes.headers.get('X-Lichess-Batch-Refresh');
    expect(refreshHint).toBeTruthy();

    const refreshRes = await app.request(
      'http://localhost/api/lichess-batch/refresh',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: refreshHint }),
      }),
    );
    expect(refreshRes.status).toBe(200);
    expect(await jsonOf<{ refreshed: number; skipped: number; failed: number }>(refreshRes)).toEqual({
      refreshed: 1,
      skipped: 0,
      failed: 0,
    });
    expect(state.batchCalls).toHaveLength(2);

    // Refresh returned played b1 + new b3: b1 is filtered, b2+b3 are served locally.
    const afterRefresh = await fetchPuzzleBatch(db, config, 'alice', fetchMock as unknown as typeof fetch, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
    });
    expect(afterRefresh.map(p => p.id).sort()).toEqual(['b2', 'b3']);
    expect(state.batchCalls).toHaveLength(2);

    const throttled = await app.request(
      'http://localhost/api/lichess-batch/refresh',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: refreshHint }),
      }),
    );
    expect(await jsonOf<{ refreshed: number; skipped: number; failed: number }>(throttled)).toEqual({
      refreshed: 0,
      skipped: 1,
      failed: 0,
    });
    expect(state.batchCalls).toHaveLength(2);
  });

  it('scopes cache keys by user, angle, and difficulty and refetches when all cached puzzles are played', async () => {
    const { db, config, state, fetchMock } = await setup();
    state.responses = [['b1', 'b2'], ['f1'], ['s1', 's2']];
    const fetchImpl = fetchMock as unknown as typeof fetch;
    await fetchPuzzleBatch(db, config, 'alice', fetchImpl, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
    });

    const otherAngle = await fetchPuzzleBatch(db, config, 'alice', fetchImpl, {
      angle: 'fork',
      nb: 1,
      difficulty: 'normal',
    });
    expect(otherAngle.map(p => p.id)).toEqual(['f1']);
    expect(state.batchCalls).toHaveLength(2);

    await db.execute({
      sql: `INSERT INTO solve_attempts
            (id, session_id, user_id, puzzle_id, started_at, duration_ms, result, moves_played)
            VALUES ('sa1', 'sess1', 'alice', 'b1', ?, 1000, 'solved', 1)`,
      args: [Date.now()],
    });
    await db.execute({
      sql: `INSERT INTO daily_plan_attempts
            (id, user_id, plan_date, puzzle_id, kind, started_at, duration_ms, result)
            VALUES ('dp1', 'alice', '2026-12-27', 'b2', 'rating', ?, 1000, 'solved')`,
      args: [Date.now()],
    });
    expect([...(await playedPuzzleIds(db, 'alice', ['b1', 'b2', 'b3']))].sort()).toEqual(['b1', 'b2']);

    const exhausted = await fetchPuzzleBatch(db, config, 'alice', fetchImpl, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
    });
    expect(exhausted.map(p => p.id).sort()).toEqual(['s1', 's2']);
    expect(state.batchCalls).toHaveLength(3);
  });

  it('fetches more than 50 puzzles with multiple Lichess calls and deduplicates', async () => {
    const { db, config, state, fetchMock } = await setup();
    const firstIds = Array.from({ length: 50 }, (_, i) => `m${i + 1}`);
    const secondIds = [...Array.from({ length: 25 }, (_, i) => `m${i + 26}`), 'm101', 'm102'];
    state.responses = [firstIds, secondIds];
    const fetchImpl = fetchMock as unknown as typeof fetch;

    const batch = await fetchPuzzleBatch(db, config, 'alice', fetchImpl, {
      angle: 'mix',
      nb: 100,
      difficulty: 'normal',
    });
    expect(batch).toHaveLength(52);
    expect(new Set(batch.map(p => p.id)).size).toBe(52);
    expect(state.batchCalls).toHaveLength(2);
    expect(state.batchCalls.map(url => new URL(url).searchParams.get('nb'))).toEqual(['50', '50']);

    const puzzleCount = await db.execute('SELECT COUNT(*) AS n FROM puzzles');
    expect(Number(puzzleCount.rows[0]?.n)).toBe(52);
    const cacheCount = await db.execute('SELECT COUNT(*) AS n FROM lichess_batch_cache');
    expect(Number(cacheCount.rows[0]?.n)).toBe(52);
  });

  it('creates a set larger than 50 puzzles using multiple Lichess batch calls', async () => {
    const { app, db, state, cookie } = await setup();
    state.responses = [
      Array.from({ length: 50 }, (_, i) => `s${i + 1}`),
      Array.from({ length: 50 }, (_, i) => `s${i + 51}`),
    ];

    const res = await app.request(
      'http://localhost/api/woodpecker/sets',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Large set',
          themes: ['fork'],
          difficulty: 'harder',
          puzzleCount: 100,
          repetitions: 1,
          mode: 'normal',
        }),
      }),
    );
    expect(res.status).toBe(201);
    const set = await jsonOf<{ puzzleCount: number }>(res);
    expect(set.puzzleCount).toBe(100);
    expect(state.batchCalls).toHaveLength(2);
    expect(state.batchCalls.map(url => new URL(url).searchParams.get('nb'))).toEqual(['50', '50']);
    expect(state.batchCalls.map(url => new URL(url).searchParams.get('difficulty'))).toEqual([
      'harder',
      'harder',
    ]);
    const setPuzzles = await db.execute('SELECT COUNT(*) AS n FROM set_puzzles');
    expect(Number(setPuzzles.rows[0]?.n)).toBe(100);
    const puzzles = await db.execute('SELECT COUNT(*) AS n FROM puzzles');
    expect(Number(puzzles.rows[0]?.n)).toBe(100);
  });

  it('persists all returned puzzles including played candidates', async () => {
    const { db, config, state, fetchMock } = await setup();
    await db.execute({
      sql: `INSERT INTO review_attempts (id, user_id, puzzle_id, started_at, duration_ms, result, moves_played)
            VALUES ('ra-played', 'alice', 'b1', ?, 1000, 'solved', 1)`,
      args: [Date.now()],
    });
    state.responses = [['b1', 'b2']];

    const batch = await fetchPuzzleBatch(db, config, 'alice', fetchMock as unknown as typeof fetch, {
      angle: 'mix',
      nb: 2,
      difficulty: 'normal',
    });
    expect(batch.map(p => p.id)).toEqual(['b2']);

    const puzzles = await db.execute('SELECT id FROM puzzles ORDER BY id');
    expect(puzzles.rows.map(row => String(row.id))).toEqual(['b1', 'b2']);
    const themes = await db.execute('SELECT DISTINCT puzzle_id FROM puzzle_themes ORDER BY puzzle_id');
    expect(themes.rows.map(row => String(row.puzzle_id))).toEqual(['b1', 'b2']);
    const cached = await db.execute('SELECT puzzle_id FROM lichess_batch_cache');
    expect(cached.rows.map(row => String(row.puzzle_id))).toEqual(['b2']);
  });

  it('refreshes more than 50 hinted puzzles with multiple Lichess calls', async () => {
    const { app, db, state, cookie } = await setup();
    state.responses = [
      Array.from({ length: 50 }, (_, i) => `r${i + 1}`),
      Array.from({ length: 50 }, (_, i) => `r${i + 51}`),
    ];
    const hint = Buffer.from(JSON.stringify([{ angle: 'mix', nb: 100 }])).toString('base64url');

    const res = await app.request(
      'http://localhost/api/lichess-batch/refresh',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: hint }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await jsonOf<{ refreshed: number; skipped: number; failed: number }>(res)).toEqual({
      refreshed: 1,
      skipped: 0,
      failed: 0,
    });
    expect(state.batchCalls).toHaveLength(2);
    const cacheCount = await db.execute('SELECT COUNT(*) AS n FROM lichess_batch_cache');
    expect(Number(cacheCount.rows[0]?.n)).toBe(100);
  });

  it('marks puzzles from hanging and attacked-pieces exercises as played', async () => {
    const { db } = await setup();
    const now = Date.now();
    await db.execute({
      sql: `INSERT INTO hanging_runs (id, user_id, mode, status, score, started_at)
            VALUES ('hr1', 'alice', 'untimed', 'active', 0, ?)`,
      args: [now],
    });
    await db.execute({
      sql: `INSERT INTO hanging_exercises
            (id, run_id, position, type, fen, payload, answer, source_puzzle_id, served_at, solved_at)
            VALUES ('he1', 'hr1', 1, 'loosePieces', 'fen', '{}', '{}', 'hp1', ?, ?)`,
      args: [now, now],
    });
    await db.execute({
      sql: `INSERT INTO attacked_runs (id, user_id, mode, status, score, started_at)
            VALUES ('ar1', 'alice', 'untimed', 'active', 0, ?)`,
      args: [now],
    });
    await db.execute({
      sql: `INSERT INTO attacked_exercises
            (id, run_id, position, fen, orientation, answer, source_puzzle_id, served_at, gave_up_at)
            VALUES ('ae1', 'ar1', 1, 'fen', 'white', '[]', 'ap1', ?, ?)`,
      args: [now, now],
    });
    expect([...(await playedPuzzleIds(db, 'alice', ['hp1', 'ap1', 'other']))].sort()).toEqual(['ap1', 'hp1']);
  });

  it('requires authentication and a valid refresh hint', async () => {
    const { app, cookie } = await setup();
    const unauth = await app.request('http://localhost/api/lichess-batch/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ refresh: 'bad' }),
    });
    expect(unauth.status).toBe(401);

    const invalid = await app.request(
      'http://localhost/api/lichess-batch/refresh',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: 'not-a-valid-hint' }),
      }),
    );
    expect(invalid.status).toBe(422);
  });
});
