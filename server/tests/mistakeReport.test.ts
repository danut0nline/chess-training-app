// @vitest-environment node
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { mistakeRoutes } from '../mistakes.ts';
import { createSession } from '../sessions.ts';
import { createTestDb } from './helpers/testDb.ts';
import type { GameMistakeListResponse, GameMistakeReport } from '../../shared/mistakes.ts';

describe('game mistake report', () => {
  it('limits evidence to the latest 100 analyzed user games, including games without mistakes', async () => {
    const db = await createTestDb();
    await db.execute(
      "INSERT INTO users (id, username, created_at, updated_at) VALUES ('alice', 'Alice', 1, 1), ('bob', 'Bob', 1, 1)",
    );
    const alice = `liu_session=${await createSession(db, 'alice', 60_000)}`;
    const bob = `liu_session=${await createSession(db, 'bob', 60_000)}`;
    const app = new Hono();
    app.route('/api/mistakes', mistakeRoutes({ db }));
    expect((await app.request('/api/mistakes/report')).status).toBe(401);
    expect(await (await app.request('/api/mistakes/report', { headers: { Cookie: alice } })).json()).toEqual({
      total: 0,
      games: 0,
      analyzedGames: 0,
      areas: [],
    });

    await db.execute(`INSERT INTO chesscom_games
      (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
      SELECT 'game' || i, 'alice',
             CASE WHEN i % 2 = 0 THEN 'https://lichess.org/game' || i ELSE 'https://chess.com/game/' || i END,
             '', i, 'rapid', 'Alice', 'win', 'Opponent', 'resigned', i,
             CASE WHEN i = 102 THEN NULL WHEN i = 1 THEN 10000 ELSE i END
      FROM generate_series(1, 103) AS i`);
    await db.execute(`INSERT INTO chesscom_games
      (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
      VALUES ('private', 'bob', 'https://lichess.org/private', '', 10000, 'rapid', 'Bob', 'win', 'Opponent', 'resigned', 10000, 10000)`);
    await db.execute(`INSERT INTO game_mistake_puzzles
      (id, user_id, source, source_game_id, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
      SELECT 'a' || i || '-' || j, 'alice', CASE WHEN i % 2 = 0 THEN 'lichess' ELSE 'chesscom' END,
             'game' || i, 20 + j, 'blunder',
             'e4', 'e2e4', 'd2d4', 'fen', 'p' || i || '-' || j, i
      FROM generate_series(1, 102) AS i CROSS JOIN generate_series(1, 3) AS j`);
    await db.execute(`INSERT INTO game_mistake_puzzles
      (id, user_id, source, source_game_id, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
      VALUES ('b', 'bob', 'lichess', 'private', 1, 'blunder', 'Nf3', 'g1f3', 'e2e4', 'fen', 'pb', 1)`);
    const result = (await (
      await app.request('/api/mistakes/report', { headers: { Cookie: alice } })
    ).json()) as GameMistakeReport;
    expect(result.total).toBe(297);
    expect(result.games).toBe(99);
    expect(result.analyzedGames).toBe(100);
    expect(result.areas).toHaveLength(1);
    expect(result.areas[0]).toMatchObject({
      startMove: 11,
      endMove: 20,
      mistakes: 0,
      blunders: 297,
      games: 99,
      example: { source: 'chesscom', ply: 21, playedSan: 'e4', bestUci: 'd2d4' },
    });
    expect(
      await (await app.request('/api/mistakes/report', { headers: { Cookie: bob } })).json(),
    ).toMatchObject({
      total: 1,
      games: 1,
      analyzedGames: 1,
      areas: [{ startMove: 1, mistakes: 0, blunders: 1 }],
    });
    const list = (await (
      await app.request('/api/mistakes', { headers: { Cookie: alice } })
    ).json()) as GameMistakeListResponse;
    expect(list.items).toHaveLength(200);
  });

  it('reports the analyzed game window even when it contains no saved mistakes', async () => {
    const db = await createTestDb();
    await db.execute(
      "INSERT INTO users (id, username, created_at, updated_at) VALUES ('alice', 'Alice', 1, 1)",
    );
    await db.execute(`INSERT INTO chesscom_games
      (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
      VALUES ('clean', 'alice', 'https://chess.com/game/clean', '', 1, 'rapid', 'Alice', 'win', 'Opponent', 'resigned', 1, 1)`);
    const cookie = `liu_session=${await createSession(db, 'alice', 60_000)}`;
    const app = new Hono();
    app.route('/api/mistakes', mistakeRoutes({ db }));
    expect(await (await app.request('/api/mistakes/report', { headers: { Cookie: cookie } })).json()).toEqual(
      {
        total: 0,
        games: 0,
        analyzedGames: 1,
        areas: [],
      },
    );
  });

  it('counts each game once per range and breaks count ties by blunders then move number', async () => {
    const db = await createTestDb();
    await db.execute(
      "INSERT INTO users (id, username, created_at, updated_at) VALUES ('alice', 'Alice', 1, 1)",
    );
    const cookie = `liu_session=${await createSession(db, 'alice', 60_000)}`;
    await db.execute(`INSERT INTO chesscom_games
      (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
      VALUES ('same', 'alice', 'https://lichess.org/same', '', 1, 'rapid', 'Alice', 'win', 'Opponent', 'resigned', 1, 1)`);
    await db.execute(`INSERT INTO game_mistake_puzzles
      (id, user_id, source, source_game_id, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
      VALUES
      ('1', 'alice', 'lichess', 'same', 1, 'mistake', 'e4', 'e2e4', 'd2d4', 'fen', 'p1', 1),
      ('2', 'alice', 'lichess', 'same', 20, 'mistake', 'e5', 'e7e5', 'd7d5', 'fen', 'p2', 2),
      ('3', 'alice', 'lichess', 'same', 21, 'blunder', 'e4', 'e2e4', 'd2d4', 'fen', 'p3', 3),
      ('4', 'alice', 'lichess', 'same', 40, 'mistake', 'e5', 'e7e5', 'd7d5', 'fen', 'p4', 4),
      ('5', 'alice', 'lichess', 'same', 41, 'blunder', 'e4', 'e2e4', 'd2d4', 'fen', 'p5', 5),
      ('6', 'alice', 'lichess', 'same', 60, 'mistake', 'e5', 'e7e5', 'd7d5', 'fen', 'p6', 6)`);
    const app = new Hono();
    app.route('/api/mistakes', mistakeRoutes({ db }));
    const result = (await (
      await app.request('/api/mistakes/report', { headers: { Cookie: cookie } })
    ).json()) as GameMistakeReport;
    expect(result.games).toBe(1);
    expect(result.areas.map(area => [area.startMove, area.games, area.blunders])).toEqual([
      [11, 1, 1],
      [21, 1, 1],
      [1, 1, 0],
    ]);
  });
});
