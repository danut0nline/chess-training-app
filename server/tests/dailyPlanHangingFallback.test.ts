// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createTestDb } from './helpers/testDb.ts';
import { createSession } from '../sessions.ts';
import type { DailyPlan } from '../../shared/dailyPlan.ts';

vi.mock('../hangingExercises.ts', () => ({
  generateExercise: vi.fn(),
  generateExerciseFromPuzzles: vi.fn(() => undefined),
}));

vi.mock('../lichessPuzzleBatch.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../lichessPuzzleBatch.ts')>();
  return {
    ...actual,
    fetchPuzzleBatch: vi.fn(async () => [
      {
        id: 'p1',
        fen: '8/p2Q3k/1p6/3P3p/2q5/8/5K2/8 b - - 0 1',
        moves: 'a1a2 a8a7',
        rating: 1500,
        ratingDeviation: 0,
        popularity: null,
        plays: null,
        gameUrl: 'https://lichess.org/abc12345',
        openingTags: null,
        themes: ['fork'],
      },
    ]),
  };
});

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
const DATE = '2026-12-19';

const authed = (cookie: string, init: RequestInit = {}): RequestInit => {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  headers.set('X-Requested-With', 'fetch');
  return { ...init, headers };
};

const jsonOf = <T>(res: Response): Promise<T> => res.json() as Promise<T>;
const getJson = async <T>(app: ReturnType<typeof createApp>, cookie: string, path: string): Promise<T> => {
  const res = await app.request(`http://localhost${path}`, authed(cookie));
  expect(res.status).toBe(200);
  return jsonOf<T>(res);
};

describe('daily plan hanging fallback', () => {
  it('does not fabricate an illegal prompt/answer when no valid exercise exists', async () => {
    const fen = '8/p2Q3k/1p6/3P3p/2q5/8/5K2/8 b - - 0 1';
    const game = new Chess(fen);
    expect(game.moves().sort()).toEqual(['Kg6', 'Kg8', 'Kh6', 'Kh8']);
    expect(() => game.move('Kb2')).toThrow();

    const db = await createTestDb();
    await db.execute({
      sql: `INSERT INTO daily_plan_settings (user_id, review_count, rating_count, calculation_count, blind_count, hanging_count, endgame_enabled)
            VALUES ('alice', 0, 0, 0, 0, 1, 0)`,
    });
    await db.execute({
      sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: ['alice', 'Alice', Date.now(), Date.now()],
    });
    const app = createApp({
      db,
      config: loadConfig({ NODE_ENV: 'test', TOKEN_ENCRYPTION_KEY: KEY }),
      fetch: (async () => new Response('not used')) as unknown as typeof fetch,
    });
    const token = await createSession(db, 'alice', 60_000);
    const cookie = `liu_session=${token}`;

    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.randomError).toContain('Not enough suitable puzzles to build the hanging-piece section.');

    const rows = await db.execute(
      "SELECT payload, answer FROM daily_plan_hanging_exercises WHERE user_id = 'alice'",
    );
    expect(rows.rows).toHaveLength(0);
  });
});
