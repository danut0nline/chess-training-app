// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createSession } from '../sessions.ts';
import { createTestDb } from './helpers/testDb.ts';
import type { DailyPlan, DailyPlanSessionHistory } from '../../shared/dailyPlan.ts';

const date = '2026-12-30';

async function setup() {
  const db = await createTestDb();
  await db.execute(
    "INSERT INTO users (id, username, created_at, updated_at) VALUES ('alice', 'Alice', 1, 1), ('bob', 'Bob', 1, 1)",
  );
  await db.execute(`INSERT INTO daily_plan_settings
    (user_id, review_count, review_mistakes_count, rating_count, calculation_count, blind_count, hanging_count, endgame_enabled)
    VALUES ('alice', 2, 0, 0, 0, 0, 0, 0), ('bob', 2, 0, 0, 0, 0, 0, 0)`);
  await db.execute(`INSERT INTO puzzles (id, fen, moves, rating)
    VALUES ('one', '8/8/8/8/8/8/8/K6k w - - 0 1', 'a1a2', 1500),
           ('two', '8/8/8/8/8/8/8/K6k w - - 0 1', 'a1b1', 1500)`);
  await db.execute(
    "INSERT INTO review_cards (user_id, puzzle_id, due_at, created_at) VALUES ('alice', 'one', 1, 1)",
  );
  const app = createApp({
    db,
    config: loadConfig({ NODE_ENV: 'test' }),
    fetch: async () => new Response('{}', { status: 403 }),
  });
  const headers = {
    Cookie: `liu_session=${await createSession(db, 'alice', 60000)}`,
    'X-Requested-With': 'fetch',
  };
  const post = (path: string, body: unknown) =>
    app.request(`/api/daily-plan${path}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const first = (await (
    await app.request(`/api/daily-plan/overview?date=${date}`, { headers })
  ).json()) as DailyPlan;
  return { db, app, headers, post, first };
}

describe('daily plan sessions', () => {
  it('starts a fresh same-day plan, preserves completed history and attempts, and rejects stale runners', async () => {
    const { db, app, headers, post, first } = await setup();
    const attempt = await post('/attempts', {
      date,
      sessionId: first.sessionId,
      puzzleId: 'one',
      result: 'solved',
      moves: ['a1a2'],
      movesPlayed: 1,
      durationMs: 1000,
    });
    expect(attempt.status).toBe(200);
    await db.execute(
      "INSERT INTO review_cards (user_id, puzzle_id, due_at, created_at) VALUES ('alice', 'two', 1, 1)",
    );
    const requestId = randomUUID();
    const body = { date, sessionId: first.sessionId, requestId };
    const result = await post('/sessions', body);
    expect(result.status).toBe(200);
    const fresh = (await result.json()) as DailyPlan;
    expect(fresh.sessionId).toBe(requestId);
    expect(fresh.date).toBe(date);
    expect(fresh.items.map(item => item.puzzleId)).toEqual(['two']);
    expect(fresh.counts.completed).toBe(0);
    expect((await post('/sessions', body)).status).toBe(200);
    const history = (await (
      await app.request(`/api/daily-plan/sessions?date=${date}`, { headers })
    ).json()) as DailyPlanSessionHistory;
    expect(history.sessions).toHaveLength(1);
    expect(history.sessions[0]).toMatchObject({
      sessionId: first.sessionId,
      counts: { completed: 1, solved: 1 },
    });
    expect(history.sessions[0]!.items).toMatchObject([{ puzzleId: 'one', result: 'solved' }]);
    const bobHeaders = { ...headers, Cookie: `liu_session=${await createSession(db, 'bob', 60000)}` };
    expect(
      await (await app.request(`/api/daily-plan/sessions?date=${date}`, { headers: bobHeaders })).json(),
    ).toEqual({
      sessions: [],
      hasMore: false,
    });
    expect((await db.execute("SELECT id FROM review_attempts WHERE user_id = 'alice'")).rows).toHaveLength(1);
    expect(
      (
        await post('/attempts', {
          date,
          sessionId: first.sessionId,
          puzzleId: 'two',
          result: 'solved',
          moves: ['a1b1'],
          movesPlayed: 1,
          durationMs: 1000,
        })
      ).status,
    ).toBe(409);
    expect(
      (await post('/settings', { date, sessionId: first.sessionId, settings: fresh.settings })).status,
    ).toBe(409);
    expect(
      (await post('/hanging-attempts', { date, sessionId: first.sessionId, exerciseId: 'old', giveUp: true }))
        .status,
    ).toBe(409);
    expect((await post('/attempts', { date, puzzleId: 'two' })).status).toBe(409);
    expect(
      (await app.request(`/api/daily-plan/next?date=${date}&sessionId=${first.sessionId}`, { headers }))
        .status,
    ).toBe(409);
    expect(
      (
        await post('/attempts', {
          date,
          sessionId: fresh.sessionId,
          puzzleId: 'two',
          result: 'solved',
          moves: ['a1b1'],
          movesPlayed: 1,
          durationMs: 1000,
        })
      ).status,
    ).toBe(200);
  });

  it('does not replace unfinished sessions and isolates session history', async () => {
    const { db, app, headers, post, first } = await setup();
    expect(
      (await post('/sessions', { date, sessionId: first.sessionId, requestId: randomUUID() })).status,
    ).toBe(409);
    expect((await db.execute('SELECT * FROM daily_plan_session_history')).rows).toHaveLength(0);
    const bob = { ...headers, Cookie: `liu_session=${await createSession(db, 'bob', 60000)}` };
    expect(
      (
        await app.request('/api/daily-plan/sessions', {
          method: 'POST',
          headers: { ...bob, 'Content-Type': 'application/json' },
          body: JSON.stringify({ date, sessionId: first.sessionId, requestId: randomUUID() }),
        })
      ).status,
    ).toBe(409);
    expect((await app.request(`/api/daily-plan/sessions?date=${date}`)).status).toBe(401);
    expect(
      (
        await app.request('/api/daily-plan/sessions', {
          method: 'POST',
          headers: { Cookie: headers.Cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ date, sessionId: first.sessionId, requestId: randomUUID() }),
        })
      ).status,
    ).toBe(403);
  });

  it('allows only one new session when requests compete for the same completed session', async () => {
    const { db, post, first } = await setup();
    await db.execute(
      "UPDATE daily_plan_items SET completed_at = 2, result = 'solved' WHERE user_id = 'alice'",
    );
    const responses = await Promise.all([
      post('/sessions', { date, sessionId: first.sessionId, requestId: randomUUID() }),
      post('/sessions', { date, sessionId: first.sessionId, requestId: randomUUID() }),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    expect((await db.execute('SELECT * FROM daily_plan_session_history')).rows).toHaveLength(1);
  });

  it('paginates archived sessions without losing older history', async () => {
    const { db, app, headers, first } = await setup();
    await db.execute({
      sql: `WITH ids AS (SELECT gen_random_uuid()::text AS id, i FROM generate_series(1, 21) AS i)
            INSERT INTO daily_plan_session_history (user_id, plan_date, session_id, plan_json, hanging_json, archived_at)
            SELECT 'alice', ?, id, jsonb_set(?::jsonb, '{sessionId}', to_jsonb(id))::text, '[]', i FROM ids`,
      args: [date, JSON.stringify(first)],
    });
    const page1 = (await (
      await app.request(`/api/daily-plan/sessions?date=${date}`, { headers })
    ).json()) as DailyPlanSessionHistory;
    const page2 = (await (
      await app.request(`/api/daily-plan/sessions?date=${date}&offset=20`, { headers })
    ).json()) as DailyPlanSessionHistory;
    expect(page1.sessions).toHaveLength(20);
    expect(page1.hasMore).toBe(true);
    expect(page2.sessions).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page1.sessions.map(session => session.sessionId)).not.toContain(page2.sessions[0]!.sessionId);
    expect((await app.request(`/api/daily-plan/sessions?date=${date}&offset=-1`, { headers })).status).toBe(
      422,
    );
  });
});
