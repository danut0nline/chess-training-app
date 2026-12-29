// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createSession } from '../sessions.ts';
import { createTestDb } from './helpers/testDb.ts';
import type { ChessComImportResponse, ChessComListResponse } from '../../shared/chesscom.ts';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

const jsonOf = <T>(res: Response): Promise<T> => res.json() as Promise<T>;

const setup = async () => {
  const db = await createTestDb();
  const config = loadConfig({
    APP_URL: 'http://localhost:8080',
    TOKEN_ENCRYPTION_KEY: KEY,
    COOKIE_SECURE: 'false',
  });
  const app = createApp({ db, config, fetch: (async () => Response.json({})) as unknown as typeof fetch });
  return { app, db };
};

const authed = (cookie: string, init: RequestInit = {}): RequestInit => {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  headers.set('X-Requested-With', 'fetch');
  return { ...init, headers };
};

const loginAs = async (db: Awaited<ReturnType<typeof createTestDb>>, userId: string, username: string) => {
  const now = Date.now();
  await db.execute({
    sql: `INSERT INTO users (id, username, access_token, token_expires_at, created_at, updated_at)
          VALUES (?, ?, NULL, NULL, ?, ?)
          ON CONFLICT(id) DO NOTHING`,
    args: [userId, username, now, now],
  });
  const session = await createSession(db, userId, 60 * 60 * 1000);
  return `liu_session=${session}`;
};

const sampleGame = (overrides: Record<string, unknown> = {}) => ({
  gameUrl: 'https://www.chess.com/game/live/123',
  pgn: '[Event \"Live Chess\"]\n1. e4 e5 1-0',
  endTime: 1_700_000_000,
  timeClass: 'rapid',
  rated: true,
  whiteUsername: 'Alice',
  whiteResult: 'win',
  blackUsername: 'Bob',
  blackResult: 'resigned',
  ...overrides,
});

describe('chess.com import', () => {
  it('requires auth for list and import', async () => {
    const { app } = await setup();

    const list = await app.request('http://localhost/api/chesscom/games');
    expect(list.status).toBe(401);

    const imp = await app.request('http://localhost/api/chesscom/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ games: [] }),
    });
    expect(imp.status).toBe(401);
  });

  it('imports games, skips duplicates on re-sync, and lists them scoped to user', async () => {
    const { app, db } = await setup();
    const alice = await loginAs(db, 'alice', 'Alice');
    const other = await loginAs(db, 'other', 'Other');

    const first = await app.request(
      'http://localhost/api/chesscom/import',
      authed(alice, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          games: [
            sampleGame(),
            sampleGame({
              gameUrl: 'https://www.chess.com/game/live/456',
              endTime: 1_700_100_000,
              whiteUsername: 'Carol',
              blackUsername: 'Alice',
              whiteResult: 'checkmated',
              blackResult: 'win',
            }),
          ],
        }),
      }),
    );
    expect(first.status).toBe(200);
    expect(await jsonOf<ChessComImportResponse>(first)).toEqual({ imported: 2, skipped: 0, total: 2 });

    const second = await app.request(
      'http://localhost/api/chesscom/import',
      authed(alice, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          games: [
            sampleGame(),
            sampleGame({ gameUrl: 'https://www.chess.com/game/live/999', endTime: 1_700_200_000 }),
          ],
        }),
      }),
    );
    expect(second.status).toBe(200);
    expect(await jsonOf<ChessComImportResponse>(second)).toEqual({ imported: 1, skipped: 1, total: 2 });

    const listRes = await app.request('http://localhost/api/chesscom/games', authed(alice));
    expect(listRes.status).toBe(200);
    const list = await jsonOf<ChessComListResponse>(listRes);
    expect(list.games).toHaveLength(3);
    expect(list.games[0]?.gameUrl).toBe('https://www.chess.com/game/live/999');
    expect(list.games.map(g => g.gameUrl)).toEqual([
      'https://www.chess.com/game/live/999',
      'https://www.chess.com/game/live/456',
      'https://www.chess.com/game/live/123',
    ]);
    expect(list.games.every(g => g.analyzedAt === null)).toBe(true);
    expect(list.games[2]).toMatchObject({
      timeClass: 'rapid',
      rated: true,
      whiteUsername: 'Alice',
      whiteResult: 'win',
      blackUsername: 'Bob',
      blackResult: 'resigned',
      pgn: '[Event "Live Chess"]\n1. e4 e5 1-0',
    });

    const otherListRes = await app.request('http://localhost/api/chesscom/games', authed(other));
    expect(otherListRes.status).toBe(200);
    const otherList = await jsonOf<ChessComListResponse>(otherListRes);
    expect(otherList.games).toEqual([]);
  });

  it('rejects invalid import payloads', async () => {
    const { app, db } = await setup();
    const cookie = await loginAs(db, 'alice', 'Alice');

    const badShape = await app.request(
      'http://localhost/api/chesscom/import',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ games: {} }),
      }),
    );
    expect(badShape.status).toBe(400);

    const badJson = await app.request(
      'http://localhost/api/chesscom/import',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      }),
    );
    expect(badJson.status).toBe(400);
  });

  it('selects only valid analyzed positions for the signed-in user and checks answers server-side', async () => {
    const { app, db } = await setup();
    const alice = await loginAs(db, 'alice', 'Alice');
    const other = await loginAs(db, 'other', 'Other');
    const insertAnalysis = async (userId: string, gameId: string, moves: unknown[]) => {
      await db.execute({
        sql: `INSERT INTO chesscom_analyses
                (user_id, game_id, analysis_json, accuracy_white, accuracy_black, engine, depth, analyzed_at)
              VALUES (?, ?, ?, 50, 50, 'test', 12, ?)`,
        args: [userId, gameId, JSON.stringify({ moves, summary: {} }), Date.now()],
      });
    };
    const baseMove = {
      ply: 1,
      fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      bestUci: 'e2e4',
    };
    await insertAnalysis('alice', 'eligible', [baseMove]);
    await insertAnalysis('alice', 'bad-fen', [{ ...baseMove, fenBefore: 'not a fen' }]);
    await insertAnalysis('alice', 'no-best', [{ ...baseMove, bestUci: null }]);
    await insertAnalysis('other', 'other-user', [{ ...baseMove, bestUci: 'd2d4' }]);

    const positionRes = await app.request('http://localhost/api/chesscom/trainer/random', {
      ...authed(alice),
    });
    expect(positionRes.status).toBe(200);
    const positionBody = (await positionRes.json()) as {
      position: { gameId: string; ply: number; fen: string; sideToMove: string } | null;
    };
    expect(positionBody.position).toEqual({
      gameId: 'eligible',
      ply: 1,
      fen: baseMove.fenBefore,
      sideToMove: 'w',
    });
    expect(JSON.stringify(positionBody)).not.toContain('e2e4');

    const answer = (move: string) =>
      app.request('http://localhost/api/chesscom/trainer/answer', {
        method: 'POST',
        ...authed(alice, { headers: { 'Content-Type': 'application/json' } }),
        body: JSON.stringify({ gameId: 'eligible', ply: 1, move }),
      });
    const wrongRes = await answer('d2d4');
    expect(await wrongRes.json()).toEqual({ correct: false });
    const correctRes = await answer('e2e4');
    expect(await correctRes.json()).toEqual({ correct: true });

    const revealRes = await app.request('http://localhost/api/chesscom/trainer/reveal', {
      method: 'POST',
      ...authed(alice, { headers: { 'Content-Type': 'application/json' } }),
      body: JSON.stringify({ gameId: 'eligible', ply: 1 }),
    });
    expect(await revealRes.json()).toEqual({ san: 'e4', uci: 'e2e4' });

    const deniedRes = await app.request('http://localhost/api/chesscom/trainer/answer', {
      method: 'POST',
      ...authed(other, { headers: { 'Content-Type': 'application/json' } }),
      body: JSON.stringify({ gameId: 'eligible', ply: 1, move: 'e2e4' }),
    });
    expect(deniedRes.status).toBe(404);
  });

  it('returns an empty trainer position when no analyzed games exist', async () => {
    const { app, db } = await setup();
    const cookie = await loginAs(db, 'alice', 'Alice');
    const res = await app.request('http://localhost/api/chesscom/trainer/random', authed(cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ position: null });
  });
});
