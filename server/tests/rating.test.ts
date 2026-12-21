// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createDb, migrate } from '../db.ts';
import { createSession } from '../sessions.ts';
import { initialGlickoState, ratingOverview, updateGlicko2 } from '../rating.ts';
import type { RatingModule } from '../../shared/rating.ts';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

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
});
