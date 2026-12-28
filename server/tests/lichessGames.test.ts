// @vitest-environment node
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from './helpers/testDb.ts';
import { createSession } from '../sessions.ts';
import { lichessGamesRoutes } from '../lichessGames.ts';
import type { Config } from '../config.ts';

describe('Lichess games sync', () => {
  it('imports recent standard rapid/classical games and skips unsupported ones', async () => {
    const db = await createTestDb();
    await db.execute({
      sql: `INSERT INTO users (id, username, created_at, updated_at) VALUES ('u1', 'Alice', ?, ?)`,
      args: [Date.now(), Date.now()],
    });
    const token = await createSession(db, 'u1', 60_000 * 60);
    const now = Date.now();
    const lines = [
      {
        id: 'abc123',
        rated: true,
        speed: 'rapid',
        variant: 'standard',
        createdAt: now - 1000,
        lastMoveAt: now - 500,
        winner: 'white',
        pgn: '1. e4 e5 *',
        players: { white: { user: { name: 'Alice' } }, black: { user: { name: 'Bob' } } },
      },
      {
        id: 'bullet1',
        rated: true,
        speed: 'bullet',
        variant: 'standard',
        createdAt: now - 1000,
        lastMoveAt: now - 500,
        winner: 'white',
        pgn: '1. e4 *',
        players: { white: { user: { name: 'Alice' } }, black: { user: { name: 'Bob' } } },
      },
    ]
      .map(line => JSON.stringify(line))
      .join('\n');
    const fetchImpl = vi.fn(async () => new Response(lines, { status: 200 })) as unknown as typeof fetch;
    const app = new Hono();
    app.route(
      '/api/lichess-games',
      lichessGamesRoutes({ db, config: { lichessHost: 'https://lichess.org' } as Config, fetch: fetchImpl }),
    );

    const res = await app.request('http://localhost/api/lichess-games/sync', {
      method: 'POST',
      headers: { Cookie: `liu_session=${token}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ imported: 1, skipped: 1, total: 2 });
    const rows = await db.execute({
      sql: `SELECT game_url, time_class, white_result, black_result FROM chesscom_games WHERE user_id = 'u1'`,
    });
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      game_url: 'https://lichess.org/abc123',
      time_class: 'rapid',
      white_result: 'win',
      black_result: 'loss',
    });
  });
});
