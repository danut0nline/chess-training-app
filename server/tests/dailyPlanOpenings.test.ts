// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { encrypt } from '../crypto.ts';
import { createSession } from '../sessions.ts';
import type {
  DailyPlan,
  DailyPlanNext,
  DailyPlanOpeningNext,
  DailyPlanSettings,
} from '../../shared/dailyPlan.ts';
import { getSettings } from '../dailyPlan/store.ts';
import { validateSettingsUpdate } from '../dailyPlan/validation.ts';
import { createTestDb } from './helpers/testDb.ts';

const DATE = '2026-12-30';
const chapter = (moves: string) =>
  `[Event "Daily"]\n[Result "*"]\n[ChapterURL "https://lichess.org/study/study001/chapter1"]\n\n${moves}`;

const defaultSettings = (): DailyPlanSettings => ({
  review: 0,
  reviewMistakes: 0,
  rating: 0,
  calculation: 0,
  blind: 0,
  hanging: 0,
  endgameEnabled: false,
  endgameMaterialFamily: 'KPvK',
  endgameSide: 'white',
  endgameObjective: 'win',
  openingEnabled: true,
  openingCount: 10,
});

async function setup(pgn = chapter('1. e4 {A current repertoire note.} e5 *')) {
  let unavailable = false;
  let beforeStudyRead: (() => Promise<void>) | undefined;
  const db = await createTestDb();
  const config = loadConfig({ COOKIE_SECURE: 'false' });
  const token = 'daily-opening-token';
  await db.execute({
    sql: 'INSERT INTO users (id, username, access_token, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
    args: ['alice', 'alice', encrypt(token, config.tokenEncryptionKey)],
  });
  await db.execute({
    sql: `INSERT INTO repertoire_studies (user_id, color, study_id, name) VALUES ('alice', 'white', 'study001', 'White')`,
  });
  await db.execute({
    sql: `INSERT INTO repertoire_generation_receipts (user_id, summary, created_at) VALUES ('alice', '{}', 1)`,
  });
  const fetch = async (input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.pathname === '/api/token/test')
      return Response.json({
        [token]: { userId: 'alice', scopes: 'study:read,study:write' },
      });
    if (url.pathname === '/api/study/study001.pgn') {
      await beforeStudyRead?.();
      return unavailable ? new Response('unavailable', { status: 503 }) : new Response(pgn);
    }
    throw new Error(`Unexpected remote path: ${url.pathname}`);
  };
  const app = createApp({ db, config, fetch: fetch as typeof globalThis.fetch });
  const cookie = `liu_session=${await createSession(db, 'alice', 60_000)}`;
  const request = async (path: string, method = 'GET', body?: unknown) =>
    await app.request(`http://localhost${path}`, {
      method,
      headers: {
        Cookie: cookie,
        'X-Requested-With': 'fetch',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    app,
    db,
    request,
    setPgn: (value: string) => (pgn = value),
    setUnavailable: () => (unavailable = true),
    setStudyReadHook: (hook: () => Promise<void>) => (beforeStudyRead = hook),
  };
}

const settingsRequest = (settings: Partial<DailyPlanSettings> = {}) => ({
  date: DATE,
  settings: { ...defaultSettings(), ...settings },
});

describe('daily opening training', () => {
  it('rejects grading a task after that task was skipped', async () => {
    const { db, request } = await setup();
    await request('/api/daily-plan/settings', 'POST', settingsRequest());
    const next = (await request(`/api/daily-plan/next?date=${DATE}`).then(r => r.json())) as DailyPlanNext;
    expect(
      (
        await request('/api/daily-plan/openings/skip', 'POST', {
          date: DATE,
          taskId: next.opening!.taskId,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(`/api/daily-plan/openings/${next.opening!.attemptId}/attempt`, 'POST', {
          date: DATE,
          uci: 'e2e4',
        })
      ).status,
    ).toBe(409);
    expect((await db.execute('SELECT * FROM repertoire_progress')).rows).toHaveLength(0);
  });

  it('serializes grading and a concurrent skip of the same captured task', async () => {
    const { db, request, setStudyReadHook } = await setup();
    await request('/api/daily-plan/settings', 'POST', settingsRequest());
    const next = (await request(`/api/daily-plan/next?date=${DATE}`).then(r => r.json())) as DailyPlanNext;
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const reading = new Promise<void>(resolve => (entered = resolve));
    setStudyReadHook(async () => {
      entered();
      await gate;
    });
    const grading = request(`/api/daily-plan/openings/${next.opening!.attemptId}/attempt`, 'POST', {
      date: DATE,
      uci: 'e2e4',
    });
    await reading;
    const skipping = request('/api/daily-plan/openings/skip', 'POST', {
      date: DATE,
      taskId: next.opening!.taskId,
    });
    try {
      expect(
        await Promise.race([
          skipping.then(() => 'finished'),
          new Promise(resolve => setTimeout(() => resolve('blocked'), 100)),
        ]),
      ).toBe('blocked');
    } finally {
      release();
    }
    expect((await grading).status).toBe(200);
    expect((await skipping).status).toBe(200);
    expect((await db.execute('SELECT result FROM daily_plan_items WHERE position=0')).rows[0]?.result).toBe(
      'solved',
    );
  });

  it('replays a captured skip without consuming the next opening and rejects mismatched identity', async () => {
    const { app, db, request, setPgn } = await setup(chapter('1. e4 e5 2. Nf3 Nc6 *'));
    await request('/api/daily-plan/settings', 'POST', settingsRequest());
    const rows = (await db.execute('SELECT task_id FROM daily_plan_openings ORDER BY position')).rows;
    expect(rows).toHaveLength(2);
    setPgn(chapter('1. d4 d5 *'));
    const first = (await request(`/api/daily-plan/next?date=${DATE}`).then(r => r.json())) as DailyPlanNext;
    const taskId = first.openingRecovery!.taskId;
    expect(taskId).toBe(rows[0]!.task_id);
    const trainer = (await request(`/api/daily-plan/openings/next?date=${DATE}`).then(r =>
      r.json(),
    )) as DailyPlanOpeningNext;
    expect(trainer.openingRecovery?.taskId).toBe(taskId);
    expect(
      (await request('/api/daily-plan/openings/skip', 'POST', { date: '2026-12-29', taskId })).status,
    ).toBe(409);
    expect((await request('/api/daily-plan/openings/skip', 'POST', { date: DATE })).status).toBe(422);
    await db.execute(
      "INSERT INTO users (id, username, access_token, created_at, updated_at) VALUES ('bob', 'bob', '', 1, 1)",
    );
    const cookie = `liu_session=${await createSession(db, 'bob', 60_000)}`;
    const other = await app.request('http://localhost/api/daily-plan/openings/skip', {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: DATE, taskId }),
    });
    expect(other.status).toBe(409);
    const [skip, replay] = await Promise.all([
      request('/api/daily-plan/openings/skip', 'POST', { date: DATE, taskId }),
      request('/api/daily-plan/openings/skip', 'POST', { date: DATE, taskId }),
    ]);
    expect(skip.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ skipped: true });
    const next = (await request(`/api/daily-plan/next?date=${DATE}`).then(r => r.json())) as DailyPlanNext;
    expect(next.openingRecovery?.taskId).toBe(rows[1]!.task_id);
    expect((await request('/api/daily-plan/openings/skip', 'POST', { date: DATE, taskId })).status).toBe(200);
    const state = (
      await db.execute('SELECT position, completed_at, result FROM daily_plan_items ORDER BY position')
    ).rows;
    expect(state[0]).toMatchObject({ result: 'skipped' });
    expect(state[1]).toMatchObject({ completed_at: null, result: null });
    await db.execute('DELETE FROM daily_plan_openings WHERE task_id=?', [taskId]);
    expect((await request('/api/daily-plan/openings/skip', 'POST', { date: DATE, taskId })).status).toBe(409);
    expect(
      (await db.execute('SELECT completed_at FROM daily_plan_items WHERE position=1')).rows[0]?.completed_at,
    ).toBeNull();
  });

  it.each(['stale', 'unavailable'] as const)(
    'serves explicit recovery for an unstarted %s opening and permits the next unrelated task after skip',
    async failure => {
      const { db, request, setPgn, setUnavailable } = await setup();
      await request('/api/daily-plan/settings', 'POST', settingsRequest());
      await db.execute(
        `INSERT INTO puzzles (id, fen, moves, rating, game_url)
         VALUES ('later','6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1','g8h8 e1e8',1500,'https://lichess.org/abc12345')`,
      );
      await db.execute(
        `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
         VALUES ('alice', ?, 1, 'rating', 'later')`,
        [DATE],
      );
      const before = (await db.execute('SELECT * FROM daily_plan_openings')).rows;
      const taskId = String(before[0]!.task_id);
      if (failure === 'stale') setPgn(chapter('1. d4 d5 *'));
      else setUnavailable();
      for (let retry = 0; retry < 2; retry++) {
        const response = await request(`/api/daily-plan/next?date=${DATE}`);
        expect(response.status).toBe(200);
        const next = (await response.json()) as DailyPlanNext;
        expect(next).toMatchObject({
          done: false,
          openingRecovery: {
            error: expect.stringMatching(failure === 'stale' ? /study changed/ : /request failed \(503\)/),
            taskId,
          },
          plan: { counts: { total: 2, completed: 0 } },
        });
        expect(next.opening).toBeUndefined();
      }
      expect((await db.execute('SELECT * FROM daily_plan_openings')).rows).toEqual(before);
      expect((await db.execute('SELECT * FROM repertoire_training_attempts')).rows).toHaveLength(0);
      expect((await db.execute('SELECT * FROM repertoire_progress')).rows).toHaveLength(0);
      const skip = await request('/api/daily-plan/openings/skip', 'POST', { date: DATE, taskId });
      expect(skip.status).toBe(200);
      expect(await skip.json()).toMatchObject({ skipped: true });
      const next = (await request(`/api/daily-plan/next?date=${DATE}`).then(response =>
        response.json(),
      )) as DailyPlanNext;
      expect(next.puzzle).toMatchObject({ id: 'later', kind: 'rating' });
      expect(next.plan.counts).toMatchObject({ completed: 1, solved: 0, failed: 0 });
      const repeated = await request('/api/daily-plan/openings/skip', 'POST', { date: DATE, taskId });
      expect(repeated.status).toBe(200);
      expect(
        (await db.execute('SELECT completed_at FROM daily_plan_items WHERE position=1')).rows[0]
          ?.completed_at,
      ).toBeNull();
    },
  );

  it('refreshes a stale unstarted reference only on request and hints and grades current study data', async () => {
    const { db, request, setPgn } = await setup();
    await request('/api/daily-plan/settings', 'POST', settingsRequest());
    const before = (await db.execute('SELECT study_revision FROM daily_plan_openings')).rows[0]
      ?.study_revision;
    setPgn(chapter('1. d4 {Current d4 note.} d5 *'));
    const stale = (await request(`/api/daily-plan/next?date=${DATE}`).then(response =>
      response.json(),
    )) as DailyPlanNext;
    expect(stale.openingRecovery?.error).toContain('study changed');
    expect((await db.execute('SELECT study_revision FROM daily_plan_openings')).rows[0]?.study_revision).toBe(
      before,
    );
    const refreshed = await request('/api/daily-plan/openings/refresh', 'POST', {
      date: DATE,
      taskId: stale.openingRecovery!.taskId,
    });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ refreshed: true, skipped: false });
    const current = (await request(`/api/daily-plan/next?date=${DATE}`).then(response =>
      response.json(),
    )) as DailyPlanNext;
    expect(current.openingRecovery).toBeUndefined();
    expect(
      (
        await request('/api/daily-plan/openings/skip', 'POST', {
          date: DATE,
          taskId: stale.openingRecovery!.taskId,
        })
      ).status,
    ).toBe(409);
    expect(
      (await db.execute('SELECT study_revision FROM daily_plan_openings')).rows[0]?.study_revision,
    ).not.toBe(before);
    const hint = await request(`/api/daily-plan/openings/${current.opening!.attemptId}/hint`, 'POST', {
      date: DATE,
    });
    expect(await hint.json()).toMatchObject({ moves: [{ san: 'd4', notes: ['Current d4 note.'] }] });
    const graded = await request(`/api/daily-plan/openings/${current.opening!.attemptId}/attempt`, 'POST', {
      date: DATE,
      uci: 'd2d4',
    });
    expect(graded.status).toBe(200);
    expect(await graded.json()).toMatchObject({ result: { outcome: 'correct' } });
    const replay = await request('/api/daily-plan/openings/skip', 'POST', {
      date: DATE,
      taskId: current.opening!.taskId,
    });
    expect(replay.status).toBe(200);
    expect((await db.execute('SELECT result FROM daily_plan_items WHERE position=0')).rows[0]?.result).toBe(
      'failed',
    );
  });

  it('defaults disabled at ten tasks, bounds the count, and requires a generated repertoire', async () => {
    const db = await createTestDb();
    expect(await getSettings(db, 'alice')).toMatchObject({ openingEnabled: false, openingCount: 10 });
    const legacy = validateSettingsUpdate({
      date: DATE,
      settings: { review: 0, rating: 0, calculation: 0, blind: 0, hanging: 0 },
    });
    expect('error' in legacy ? legacy.error : legacy.settings).toMatchObject({
      openingEnabled: false,
      openingCount: 10,
    });
    expect('error' in validateSettingsUpdate(settingsRequest({ openingCount: 50 }))).toBe(false);
    const bounded = validateSettingsUpdate(settingsRequest({ openingCount: 51 }));
    expect('error' in bounded ? bounded.error : undefined).toContain('between 0 and 50');

    const rig = await setup();
    await rig.db.execute('DELETE FROM repertoire_generation_receipts WHERE user_id = ?', ['alice']);
    const blocked = await rig.request('/api/daily-plan/settings', 'POST', settingsRequest());
    expect(blocked.status).toBe(422);
    expect(await blocked.json()).toMatchObject({
      error: 'Generate a repertoire before enabling daily opening training.',
    });
  });

  it('creates reference-only tasks, resumes and grades them without puzzle side effects', async () => {
    const { db, request } = await setup();
    const saved = await request('/api/daily-plan/settings', 'POST', settingsRequest());
    expect(saved.status).toBe(200);
    const plan = (await saved.json()) as { plan: DailyPlan };
    expect(plan.plan.settings).toMatchObject({ openingEnabled: true, openingCount: 10 });
    expect(plan.plan.openingIncluded).toBe(true);
    expect(plan.plan.openingAvailable).toBe(true);
    expect(plan.plan.counts.opening).toMatchObject({ total: 1, completed: 0 });
    expect(plan.plan.items[0]).toMatchObject({
      kind: 'opening',
      opening: { color: 'white', studyId: 'study001', chapterId: 'chapter1' },
    });
    const reference = await db.execute(
      'SELECT decision_key, study_id, chapter_id, study_revision, decision_signature FROM daily_plan_openings WHERE user_id=? AND plan_date=?',
      ['alice', DATE],
    );
    expect(reference.rows[0]).toMatchObject({ study_id: 'study001', chapter_id: 'chapter1' });
    expect(JSON.stringify(reference.rows[0])).not.toContain('A current repertoire note');

    const first = await request(`/api/daily-plan/next?date=${DATE}`);
    expect(first.status).toBe(200);
    const next = (await first.json()) as DailyPlanNext;
    expect(next.opening).toMatchObject({ decisionKey: reference.rows[0]?.decision_key });
    expect(next.opening).not.toHaveProperty('notes');
    const resumed = await request(`/api/daily-plan/openings/next?date=${DATE}`);
    const opening = (await resumed.json()) as DailyPlanOpeningNext;
    expect(opening.task?.attemptId).toBe(next.opening?.attemptId);

    const hint = await request(
      `/api/daily-plan/openings/${encodeURIComponent(opening.task!.attemptId)}/hint`,
      'POST',
      { date: DATE },
    );
    expect(await hint.json()).toMatchObject({
      moves: [{ san: 'e4', notes: expect.arrayContaining(['A current repertoire note.']) }],
    });
    const attemptPath = `/api/daily-plan/openings/${encodeURIComponent(opening.task!.attemptId)}/attempt`;
    const graded = await request(attemptPath, 'POST', { date: DATE, uci: 'e2e4' });
    const result = await graded.json();
    expect(result).toMatchObject({ result: { outcome: 'correct', usedHint: true } });
    const repeated = await request(attemptPath, 'POST', { date: DATE, uci: 'e2e4' });
    expect(await repeated.json()).toEqual(result);
    const completed = await request(`/api/daily-plan/overview?date=${DATE}`);
    const after = (await completed.json()) as DailyPlan;
    expect(after.counts).toMatchObject({
      total: 1,
      completed: 1,
      failed: 1,
      opening: { total: 1, completed: 1, failed: 1 },
    });
    expect(
      (
        (await request(`/api/daily-plan/next?date=${DATE}`).then(response => response.json())) as {
          done: boolean;
        }
      ).done,
    ).toBe(true);
    for (const table of ['daily_plan_attempts', 'lichess_submissions', 'app_rating_events']) {
      const count = await db.execute(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id='alice'`);
      expect(Number(count.rows[0]?.n ?? 0), table).toBe(0);
    }
    expect(
      (await db.execute('SELECT repetitions FROM repertoire_progress WHERE user_id=?', ['alice'])).rows,
    ).toHaveLength(1);
  });

  it('keeps begun task references stable, rejects edited study content, and refreshes only on request', async () => {
    const { db, request, setPgn } = await setup();
    await request('/api/daily-plan/settings', 'POST', settingsRequest({ openingCount: 2 }));
    const first = (await request(`/api/daily-plan/next?date=${DATE}`).then(response =>
      response.json(),
    )) as DailyPlanNext;
    const oldAttemptId = first.opening!.attemptId;
    const oldReference = await db.execute(
      'SELECT study_revision FROM daily_plan_openings WHERE user_id=? AND plan_date=?',
      ['alice', DATE],
    );
    const settings = { ...defaultSettings(), openingEnabled: false, openingCount: 0 };
    const updated = await request('/api/daily-plan/settings', 'POST', {
      date: DATE,
      sessionId: first.plan.sessionId,
      settings,
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ appliedToCurrentPlan: false });
    expect(
      (
        await db.execute(
          'SELECT opening_enabled, opening_count FROM daily_plans WHERE user_id=? AND plan_date=?',
          ['alice', DATE],
        )
      ).rows[0],
    ).toMatchObject({ opening_enabled: 1, opening_count: 2 });
    const resumed = (await request(`/api/daily-plan/openings/next?date=${DATE}`).then(response =>
      response.json(),
    )) as DailyPlanOpeningNext;
    expect(resumed.task?.attemptId).toBe(oldAttemptId);

    setPgn(chapter('1. d4 {Changed current note.} d5 *'));
    const stale = await request(
      `/api/daily-plan/openings/${encodeURIComponent(oldAttemptId)}/attempt`,
      'POST',
      { date: DATE, uci: 'e2e4' },
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'conflict' });
    const refresh = await request('/api/daily-plan/openings/refresh', 'POST', {
      date: DATE,
      taskId: first.opening!.taskId,
    });
    expect(refresh.status).toBe(200);
    expect(await refresh.json()).toMatchObject({ refreshed: true, skipped: false });
    const current = (await request(`/api/daily-plan/openings/next?date=${DATE}`).then(response =>
      response.json(),
    )) as DailyPlanOpeningNext;
    expect(current.task?.attemptId).not.toBe(oldAttemptId);
    expect(current.task?.decisionKey).toBe(first.opening?.decisionKey);
    const graded = await request(
      `/api/daily-plan/openings/${encodeURIComponent(current.task!.attemptId)}/attempt`,
      'POST',
      { date: DATE, uci: 'd2d4' },
    );
    expect(graded.status).toBe(200);
    expect(((await graded.json()) as { result: { outcome: string } }).result.outcome).toBe('correct');
    expect(
      (
        await db.execute(
          'SELECT decision_key, study_revision FROM daily_plan_openings WHERE user_id=? AND plan_date=?',
          ['alice', DATE],
        )
      ).rows[0]?.study_revision,
    ).not.toBe(oldReference.rows[0]?.study_revision);
  });

  it('leaves other daily sections available when study refresh fails and never invents empty-queue tasks', async () => {
    const failed = await setup();
    await failed.db.execute(
      `INSERT INTO puzzles (id, fen, moves, rating, game_url) VALUES ('p1','rk6/8/8/8/8/8/8/6K1 w - - 0 1','a1a2 a8a7',1500,'https://lichess.org/abc12345')`,
    );
    await failed.db.execute(
      `INSERT INTO review_cards
        (user_id,puzzle_id,due_at,interval_days,ease,reps,lapses,last_result,created_at)
        VALUES ('alice','p1',0,1,2.5,1,0,'failed',1)`,
    );
    const failingFetch = async (input: string | URL | Request): Promise<Response> => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/token/test')
        return Response.json({
          'daily-opening-token': { userId: 'alice', scopes: 'study:read,study:write' },
        });
      if (path === '/api/study/study001.pgn') return new Response('unavailable', { status: 503 });
      throw new Error(`Unexpected remote path: ${path}`);
    };
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    const app = createApp({ db: failed.db, config, fetch: failingFetch as typeof fetch });
    const cookie = `liu_session=${await createSession(failed.db, 'alice', 60_000)}`;
    const post = (path: string, body: unknown) =>
      app.request(`http://localhost${path}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const built = await post('/api/daily-plan/settings', settingsRequest({ review: 1 }));
    const plan = (await built.json()) as { plan: DailyPlan };
    expect(plan.plan.counts.review.total).toBe(1);
    expect(plan.plan.counts.opening.total).toBe(0);
    expect(plan.plan.openingError).toContain('unavailable');
    expect(plan.plan.randomError).toBeUndefined();
    expect(
      (
        (await failed.request(`/api/daily-plan/next?date=${DATE}`).then(response => response.json())) as {
          puzzle?: unknown;
        }
      ).puzzle,
    ).toBeDefined();

    const empty = await setup(chapter('*'));
    const emptyPlan = await empty.request('/api/daily-plan/settings', 'POST', settingsRequest());
    const emptyResult = (await emptyPlan.json()) as { plan: DailyPlan };
    expect(emptyResult.plan.counts.opening.total).toBe(0);
    expect(emptyResult.plan.items).toHaveLength(0);
    expect(emptyResult.plan.openingIncluded).toBe(true);
  });
});
