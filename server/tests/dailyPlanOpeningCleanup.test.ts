// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { DailyPlan, DailyPlanNext, DailyPlanSessionHistory } from '../../shared/dailyPlan.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { parsePgn } from '../repertoirePgn.ts';
import { nextOpeningTask, submitOpeningTask } from '../repertoireTraining.ts';
import type { StudyService } from '../repertoireStudies.ts';
import { createSession } from '../sessions.ts';
import { createTestDb } from './helpers/testDb.ts';

const date = '2026-12-30';

describe('removing daily openings', () => {
  it('cleans active and archived plans while preserving order, attempts, and standalone training', async () => {
    const db = await createTestDb();
    await db.execute(
      "INSERT INTO users (id, username, created_at, updated_at) VALUES ('alice', 'alice', 1, 1)",
    );
    await db.execute(`INSERT INTO daily_plan_settings
      (user_id, review_count, review_mistakes_count, rating_count, calculation_count, blind_count,
       hanging_count, endgame_enabled, opening_enabled, opening_count)
      VALUES ('alice', 0, 0, 0, 0, 0, 0, 0, 1, 10)`);
    await db.execute(`INSERT INTO repertoire_studies (user_id, color, study_id, name)
      VALUES ('alice', 'white', 'study001', 'White')`);
    await db.execute(`INSERT INTO repertoire_generation_receipts (user_id, summary, created_at)
      VALUES ('alice', '{}', 1)`);
    await db.execute(`INSERT INTO daily_plans
      (user_id, plan_date, puzzle_rating, hanging_ready, blind_ready, created_at, updated_at)
      VALUES ('alice', '${date}', 1500, 1, 1, 1, 1)`);
    await db.execute(`INSERT INTO puzzles (id, fen, moves, rating, game_url) VALUES
      ('p1', '6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1', 'g8h8 e1e8', 1500, 'https://lichess.org/abc12345'),
      ('p2', '6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1', 'g8h8 e1e8', 1500, 'https://lichess.org/abc12345')`);
    await db.execute(`INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id, completed_at, result)
      VALUES ('alice', '${date}', 0, 'opening', 'opening:a', 10, 'solved'),
             ('alice', '${date}', 1, 'rating', 'p1', 10, 'solved'),
             ('alice', '${date}', 2, 'opening', 'opening:b', NULL, NULL),
             ('alice', '${date}', 3, 'rating', 'p2', NULL, NULL)`);
    await db.execute(`INSERT INTO repertoire_training_attempts
      (user_id, id, decision_key, color, study_id, study_revision, chapter_id, decision_signature,
       created_at, completed_at, outcome)
      VALUES ('alice', 'old-attempt', 'old', 'white', 'study001', 'rev', 'chapter1', 'sig', 1, 10, 'correct')`);
    await db.execute(`INSERT INTO repertoire_training_attempt_sources
      (user_id, attempt_id, game_id, analysis_version, decision_key, ply, kind)
      VALUES ('alice', 'old-attempt', 'game1', 'v1', 'old', 1, 'mistake')`);
    await db.execute(`INSERT INTO daily_plan_openings
      (user_id, plan_date, position, decision_key, color, study_id, chapter_id, study_revision,
       decision_signature, priority, attempt_id)
      VALUES ('alice', '${date}', 0, 'old', 'white', 'study001', 'chapter1', 'rev', 'sig', 'new', 'old-attempt')`);
    const archived = {
      date,
      openingAvailable: true,
      openingIncluded: true,
      openingError: 'old error',
      settings: { openingEnabled: true, openingCount: 10, rating: 1 },
      counts: {
        total: 3,
        completed: 2,
        solved: 2,
        failed: 0,
        opening: { total: 1, completed: 1, solved: 1, failed: 0 },
        rating: { total: 2, completed: 1, solved: 1, failed: 0 },
      },
      items: [
        { position: 0, kind: 'rating', puzzleId: 'p1', completed: true, result: 'solved' },
        { position: 1, kind: 'opening', puzzleId: 'opening:a', completed: true, result: 'solved' },
        { position: 2, kind: 'rating', puzzleId: 'p2', completed: false },
      ],
    };
    await db.execute({
      sql: `INSERT INTO daily_plan_session_history
        (user_id, plan_date, session_id, plan_json, hanging_json, archived_at)
        VALUES ('alice', ?, 'old-session', ?, '[]', 1)`,
      args: [date, JSON.stringify(archived)],
    });

    const migration = await readFile(
      new URL('../drizzle/0021_remove_daily_openings.sql', import.meta.url),
      'utf8',
    );
    for (const statement of migration.split('--> statement-breakpoint')) await db.execute(statement);
    const items = await db.execute(
      'SELECT position, kind, puzzle_id FROM daily_plan_items ORDER BY position',
    );
    expect(items.rows).toEqual([
      { position: 0, kind: 'rating', puzzle_id: 'p1' },
      { position: 1, kind: 'rating', puzzle_id: 'p2' },
    ]);
    expect((await db.execute('SELECT * FROM daily_plan_openings')).rows).toHaveLength(0);
    expect(
      (await db.execute("SELECT id, outcome FROM repertoire_training_attempts WHERE id='old-attempt'")).rows,
    ).toEqual([{ id: 'old-attempt', outcome: 'correct' }]);
    expect((await db.execute('SELECT attempt_id FROM repertoire_training_attempt_sources')).rows).toEqual([
      { attempt_id: 'old-attempt' },
    ]);

    const config = loadConfig({ COOKIE_SECURE: 'false' });
    let remoteCalls = 0;
    const app = createApp({
      db,
      config,
      fetch: async () => {
        remoteCalls++;
        throw new Error('Unexpected remote request');
      },
    });
    const cookie = `liu_session=${await createSession(db, 'alice', 60_000)}`;
    const request = async (path: string, method = 'GET', body?: unknown) =>
      await app.request(`http://localhost${path}`, {
        method,
        headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const next = (await request(`/api/daily-plan/next?date=${date}`).then(r => r.json())) as DailyPlanNext;
    expect(next).toMatchObject({ done: false, puzzle: { id: 'p2', position: 1, index: 2, total: 2 } });
    expect(next.plan.counts).toMatchObject({ total: 2, completed: 1, solved: 1 });
    expect(next.plan.counts).not.toHaveProperty('opening');
    const history = (await request(`/api/daily-plan/sessions?date=${date}`).then(r =>
      r.json(),
    )) as DailyPlanSessionHistory;
    expect(history.sessions[0].items).toEqual([
      { position: 0, kind: 'rating', puzzleId: 'p1', completed: true, result: 'solved' },
      { position: 1, kind: 'rating', puzzleId: 'p2', completed: false },
    ]);
    expect(history.sessions[0].counts).toMatchObject({ total: 2, completed: 1, solved: 1, failed: 0 });
    expect(history.sessions[0].counts).not.toHaveProperty('opening');
    expect(history.sessions[0].settings).not.toHaveProperty('openingEnabled');

    const attempt = await request('/api/daily-plan/attempts', 'POST', {
      date,
      sessionId: next.plan.sessionId,
      puzzleId: 'p2',
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: ['e1e8'],
    });
    expect(attempt.status).toBe(200);
    expect(await attempt.json()).toMatchObject({ counts: { total: 2, completed: 2 } });
    expect(await request(`/api/daily-plan/next?date=${date}`).then(r => r.json())).toMatchObject({
      done: true,
    });

    await db.execute("UPDATE daily_plan_settings SET review_count=1 WHERE user_id='alice'");
    await db.execute(`INSERT INTO review_cards (user_id, puzzle_id, due_at, created_at)
      VALUES ('alice', 'p1', 1, 1)`);
    const future = (await request('/api/daily-plan/overview?date=2026-12-31').then(r =>
      r.json(),
    )) as DailyPlan;
    expect(future.items).toMatchObject([{ kind: 'review', puzzleId: 'p1', position: 0 }]);
    expect(future.counts.total).toBe(1);
    expect(future.counts).not.toHaveProperty('opening');
    expect(future.settings).not.toHaveProperty('openingEnabled');
    expect(future).not.toHaveProperty('openingError');
    expect(remoteCalls).toBe(0);
    expect((await request('/api/daily-plan/openings/next?date=2026-12-31')).status).toBe(404);

    const chapter = parsePgn('[Event "Test"]\n[Result "*"]\n\n1. e4 e5 *')[0]!;
    const service = {
      db,
      userId: 'alice',
      read: async () => ({
        id: 'study001',
        name: 'Test',
        color: 'white',
        revision: chapter.revision,
        chapters: [{ ...chapter, id: 'chapter1', name: 'Test' }],
      }),
    } as unknown as StudyService;
    const task = (await nextOpeningTask(service, 'white', new Set(), new Set(), 100))!;
    expect((await submitOpeningTask(service, task.attemptId, 'e2e4', 1000)).outcome).toBe('correct');
    expect(
      (await db.execute("SELECT id FROM repertoire_training_attempts WHERE id='old-attempt'")).rows,
    ).toHaveLength(1);
  });
});
