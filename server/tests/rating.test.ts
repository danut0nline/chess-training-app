// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createDb, migrate } from '../db.ts';
import { createSession } from '../sessions.ts';
import { initialGlickoState, ratingEventStatements, ratingOverview, updateGlicko2 } from '../rating.ts';
import type { RatingModule } from '../../shared/rating.ts';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

type TestDb = ReturnType<typeof createDb>;

// Independent oracle: replay the append-only ledger with the public Glicko
// update and compare it to whatever the server persisted.
const replayLedger = async (db: TestDb, userId: string) => {
  const res = await db.execute({
    sql: `SELECT puzzle_rating, puzzle_deviation, score FROM app_rating_events
          WHERE user_id = ? ORDER BY played_at, id`,
    args: [userId],
  });
  let state = initialGlickoState();
  let games = 0;
  let wins = 0;
  for (const row of res.rows) {
    const score = Number(row.score) >= 0.5 ? 1 : 0;
    state = updateGlicko2(state, {
      rating: Number(row.puzzle_rating),
      deviation: Number(row.puzzle_deviation),
      score,
    });
    games++;
    wins += score;
  }
  return { ...state, games, wins };
};

const persistedState = async (db: TestDb, userId: string) => {
  const res = await db.execute({
    sql: `SELECT rating, deviation, volatility, games, wins
          FROM app_rating_state WHERE user_id = ?`,
    args: [userId],
  });
  const row = res.rows[0];
  return {
    rating: Number(row.rating),
    deviation: Number(row.deviation),
    volatility: Number(row.volatility),
    games: Number(row.games),
    wins: Number(row.wins),
  };
};

const insertUser = (db: TestDb, id: string) =>
  db.execute({
    sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
    args: [id, id, Date.now(), Date.now()],
  });

describe('app puzzle rating', () => {
  it('updates with Glicko-2 and lowers uncertainty after a rated puzzle', () => {
    const initial = initialGlickoState();
    const win = updateGlicko2(initial, { rating: 1500, deviation: 0, score: 1 });
    const loss = updateGlicko2(initial, { rating: 1500, deviation: 0, score: 0 });

    expect(win.rating).toBeGreaterThan(initial.rating);
    expect(loss.rating).toBeLessThan(initial.rating);
    expect(win.deviation).toBeLessThan(initial.deviation);
    expect(win.volatility).toBeGreaterThan(0);
    expect(Number.isFinite(win.rating)).toBe(true);
  });

  it('returns a user-scoped pooled rating with per-module totals', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    const now = Date.now();
    await db.execute({
      sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: ['alice', 'Alice', now, now],
    });
    const modules: RatingModule[] = ['dailyPlan', 'solve', 'woodpecker', 'review', 'hanging'];
    for (let i = 0; i < modules.length; i++) {
      await db.execute({
        sql: `INSERT INTO app_rating_events
                (id, user_id, module, puzzle_rating, puzzle_deviation, score, played_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: [`event-${i}`, 'alice', modules[i], 1500 + i * 100, 50, i % 2, now + i],
      });
    }
    await db.execute({
      sql: `INSERT INTO app_rating_events
              (id, user_id, module, puzzle_rating, puzzle_deviation, score, played_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: ['other-user-event', 'bob', 'solve', 4000, 0, 1, now],
    });

    const overview = await ratingOverview(db, 'alice');
    expect(overview.games).toBe(5);
    expect(overview.wins).toBe(2);
    expect(overview.losses).toBe(3);
    expect(overview.modules.map(module => module.games)).toEqual([1, 1, 1, 1, 1]);
    expect(overview.modules.map(module => module.wins)).toEqual([0, 1, 0, 1, 0]);
    expect(overview.updatedAt).toBe(now + 4);
  });

  it('protects the rating API and returns an initial rating for a new user', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    const now = Date.now();
    await db.execute({
      sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: ['alice', 'Alice', now, now],
    });
    const cookie = `liu_session=${await createSession(db, 'alice', 60_000)}`;
    const app = createApp({
      db,
      config: loadConfig({
        APP_URL: 'http://localhost:8080',
        TOKEN_ENCRYPTION_KEY: KEY,
        COOKIE_SECURE: 'false',
      }),
    });

    expect((await app.request('http://localhost/api/rating/overview')).status).toBe(401);
    const response = await app.request('http://localhost/api/rating/overview', {
      headers: { Cookie: cookie },
    });
    expect(response.status).toBe(200);
    const overview = (await response.json()) as Awaited<ReturnType<typeof ratingOverview>>;
    expect(overview.rating).toBe(1500);
    expect(overview.ratingDeviation).toBe(350);
    expect(overview.games).toBe(0);
  });

  it('persists the running state for each event and matches a full ledger replay', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    await insertUser(db, 'alice');
    const now = Date.now();
    const events: [RatingModule, number, number, boolean][] = [
      ['solve', 1500, 60, true],
      ['dailyPlan', 1700, 70, false],
      ['woodpecker', 1200, 40, true],
      ['review', 900, 100, false],
      ['hanging', 2000, 50, true],
    ];
    for (let i = 0; i < events.length; i++) {
      const [module, rating, deviation, solved] = events[i];
      await db.batch(
        await ratingEventStatements(db, `event-${i}`, 'alice', module, rating, deviation, solved, now + i),
        'write',
      );
    }

    const replay = await replayLedger(db, 'alice');
    expect(await persistedState(db, 'alice')).toEqual(replay);

    const overview = await ratingOverview(db, 'alice');
    expect(overview.rating).toBe(Math.round(replay.rating));
    expect(overview.ratingDeviation).toBe(Math.round(replay.deviation));
    expect(overview.games).toBe(5);
    expect(overview.wins).toBe(3);
    expect(overview.updatedAt).toBe(now + 4);
  });

  it('backfills a missing state row from the ledger', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    await insertUser(db, 'alice');
    const now = Date.now();
    for (let i = 0; i < 3; i++) {
      await db.execute({
        sql: `INSERT INTO app_rating_events
                (id, user_id, module, puzzle_rating, puzzle_deviation, score, played_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: [`event-${i}`, 'alice', 'solve', 1600 - i * 150, 80, i % 2, now + i],
      });
    }
    const missing = await db.execute({
      sql: 'SELECT COUNT(*) AS n FROM app_rating_state WHERE user_id = ?',
      args: ['alice'],
    });
    expect(Number(missing.rows[0].n)).toBe(0);

    const overview = await ratingOverview(db, 'alice');
    const replay = await replayLedger(db, 'alice');
    expect(await persistedState(db, 'alice')).toEqual(replay);
    expect(overview.rating).toBe(Math.round(replay.rating));
    expect(overview.games).toBe(3);
  });

  it('does not apply a duplicated rating event twice', async () => {
    const db = createDb('file::memory:');
    await migrate(db);
    await insertUser(db, 'alice');
    const now = Date.now();
    const first = await ratingEventStatements(db, 'event-0', 'alice', 'solve', 1800, 60, true, now);
    await db.batch(first, 'write');
    const duplicate = await ratingEventStatements(db, 'event-0', 'alice', 'solve', 1800, 60, true, now);
    await db.batch(duplicate, 'write');

    const state = await persistedState(db, 'alice');
    expect(state.games).toBe(1);
    expect(state).toEqual(await replayLedger(db, 'alice'));
  });
});
