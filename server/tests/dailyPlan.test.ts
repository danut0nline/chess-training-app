// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createTestDb, testDbUrl } from './helpers/testDb.ts';
import { closeDb, createDb, type Db } from '../db.ts';
import { createSession } from '../sessions.ts';
import type { DailyPlan, DailyPlanNext, DailyPlanSummary } from '../../shared/dailyPlan.ts';
import type { HangingAnswer, HangingExerciseType } from '../../shared/hanging.ts';
import { rankUserWeaknesses } from '../weaknesses.ts';
import { completeWeeklyEndgame } from '../dailyPlan/endgame.ts';
import { validateSettingsUpdate } from '../dailyPlan/validation.ts';
import { fetchPuzzleBatch } from '../lichessPuzzleBatch.ts';
import { waitForPendingSubmissionFlushes } from '../submissions.ts';
import { selectPlanReviews } from '../dailyPlan/reviews.ts';
import { reconcileMistakePuzzles } from '../gameMistakes.ts';

vi.mock('../hangingExercises.ts', () => {
  let generated = 0;
  const oneMoveByFen: Record<string, { san: string; uci1: string; uci2: string }> = {
    'r7/4k3/1n6/P7/Q7/8/8/4K3 w - - 0 1': { san: 'a6', uci1: 'a5a6', uci2: 'a8b8' },
    '4k3/8/8/8/8/8/8/RN2K3 w - - 0 1': { san: 'Ra2', uci1: 'a1a2', uci2: 'e8f8' },
    '8/8/8/8/8/8/8/K6k w - - 0 1': { san: 'Kb2', uci1: 'a1b2', uci2: 'h1g1' },
  };
  const legalOneMove = (fen: string) => oneMoveByFen[fen] ?? { san: 'Kb2', uci1: 'a1b2', uci2: 'h1g1' };
  return {
    generateExercise: vi.fn(async (..._args: unknown[]) => {
      const type = _args[4] as HangingExerciseType;
      const fen = `8/8/8/8/8/8/8/K6k w - - 0 ${++generated}`;
      const one = legalOneMove(fen);
      return {
        type,
        fen,
        payload:
          type === 'oneMoveBlunder'
            ? { kind: 'oneMoveBlunder', san: one.san }
            : type === 'variationBlunder'
              ? { kind: 'variationBlunder', lineSan: ['1. Kb2'], winningColor: 'white' }
              : { kind: 'loosePieces', color: 'white' },
        answer:
          type === 'oneMoveBlunder'
            ? { kind: 'moves', moves: [one.uci1, one.uci2] }
            : {
                kind: 'squares',
                squares: type === 'variationBlunder' ? ['a1', 'a2'] : ['a1'],
              },
        puzzleRating: 1500,
        puzzleDeviation: 0,
        sourcePuzzleId: `hang-src-${generated}`,
        sourcePuzzlePayload: {
          id: `hang-src-${generated}`,
          fen: '8/8/8/8/8/8/8/K6k w - - 0 1',
          moves: 'a1a2 a8a7',
          rating: 1500,
          ratingDeviation: 0,
          popularity: null,
          plays: null,
          gameUrl: 'https://lichess.org/abc12345',
          openingTags: null,
          themes: ['fork'],
        },
      };
    }),
    generateExerciseFromPuzzles: vi.fn((puzzles: any, type: any) => {
      const src = puzzles[0];
      if (!src) return undefined;
      const fen = 'r7/4k3/1n6/P7/Q7/8/8/4K3 w - - 0 1';
      const one = legalOneMove(fen);
      return {
        type,
        fen,
        payload:
          type === 'oneMoveBlunder'
            ? { kind: 'oneMoveBlunder', san: one.san }
            : type === 'variationBlunder'
              ? { kind: 'variationBlunder', lineSan: ['1. Kb2'], winningColor: 'white' }
              : { kind: 'loosePieces', color: 'white' },
        answer:
          type === 'oneMoveBlunder'
            ? { kind: 'moves', moves: [one.uci1, one.uci2] }
            : {
                kind: 'squares',
                squares: type === 'variationBlunder' ? ['a1', 'a2'] : ['a1'],
              },
        puzzleRating: src.rating ?? 1500,
        puzzleDeviation: src.ratingDeviation ?? 0,
        sourcePuzzleId: src.id,
        sourcePuzzlePayload: src,
      };
    }),
  };
});

vi.mock('../weaknesses.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../weaknesses.ts')>();
  return { ...actual, rankUserWeaknesses: vi.fn(actual.rankUserWeaknesses) };
});

vi.mock('../dailyPlan/reviews.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../dailyPlan/reviews.ts')>();
  return { ...actual, selectPlanReviews: vi.fn(actual.selectPlanReviews) };
});

vi.mock('../lichessPuzzleBatch.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../lichessPuzzleBatch.ts')>();
  return {
    ...actual,
    fetchPuzzleBatch: vi.fn(async (db: any, _config: any, userId: string, _fetch: any, opts: any) => {
      const res = await db.execute({
        sql: `SELECT p.id, p.fen, p.moves, p.rating, p.rating_deviation, p.game_url
              FROM puzzles p
              WHERE NOT EXISTS (
                SELECT 1 FROM daily_plan_items i WHERE i.user_id = ? AND i.puzzle_id = p.id
              )
              ORDER BY p.rating DESC, p.id ASC`,
        args: [userId],
      });
      const rows = res.rows as any[];
      const nb = Math.max(1, Math.min(50, Math.floor(opts.nb)));
      const pick = rows.slice(0, nb);
      const source = pick.length
        ? pick
        : ((
            await db.execute({
              sql: 'SELECT id, fen, moves, rating, rating_deviation, game_url FROM puzzles ORDER BY rating DESC, id ASC',
            })
          ).rows as any[]);
      const HANG_FENS = [
        'r7/4k3/1n6/P7/Q7/8/8/4K3 w - - 0 1', // oneMoveBlunder
        '4k3/8/8/8/8/8/8/RN2K3 w - - 0 1', // loosePieces
        'r7/4k3/1n6/P7/Q7/8/8/4K3 w - - 0 1',
      ];
      return source.slice(0, nb).map((row: any, i: number) => ({
        id: String(row.id),
        fen: HANG_FENS[i % HANG_FENS.length]!,
        moves: String(row.moves),
        rating: Number(row.rating),
        ratingDeviation: Number(row.rating_deviation ?? 0),
        popularity: null,
        plays: null,
        gameUrl: row.game_url == null ? 'https://lichess.org/abc12345' : String(row.game_url),
        openingTags: null,
        themes: ['fork'],
      }));
    }),
  };
});

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
// The user's moves for the synthetic puzzle solution 'a1a2 a8a7'.
const USER_MOVES = ['a8a7'];
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = '2026-12-19';

const jsonOf = <T>(res: Response): Promise<T> => res.json() as Promise<T>;

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve!: () => void;
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return { promise, resolve };
};

const withTimeout = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out waiting for attempt response')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const addPuzzle = async (db: Db, id: string, rating: number, theme = 'fork') => {
  await db.execute({
    sql: 'INSERT INTO puzzles (id, fen, moves, rating, game_url) VALUES (?, ?, ?, ?, ?)',
    args: [id, 'rk6/8/8/8/8/8/8/6K1 w - - 0 1', 'a1a2 a8a7', rating, 'https://lichess.org/abc12345'],
  });
  await db.execute({
    sql: 'INSERT INTO puzzle_themes (puzzle_id, theme) VALUES (?, ?)',
    args: [id, theme],
  });
};

const setup = async (opts: { puzzles?: number; inBand?: number } = {}) => {
  const db = await createTestDb();
  await db.execute({
    sql: `INSERT INTO daily_plan_settings (user_id, endgame_enabled) VALUES ('alice', 0)`,
  });
  const puzzleCount = opts.puzzles ?? 24;
  if (opts.inBand !== undefined) {
    for (let i = 1; i <= opts.inBand; i++) await addPuzzle(db, `p${i}`, 1500);
    for (let i = opts.inBand + 1; i <= puzzleCount; i++) await addPuzzle(db, `p${i}`, 1350);
  } else {
    for (let i = 1; i <= puzzleCount; i++) await addPuzzle(db, `p${i}`, 1450 + (i - 1) * 5);
  }
  await db.batch(
    Array.from({ length: 3 }, (_, index) => ({
      sql: `INSERT INTO daily_plan_attempts
            (id, user_id, plan_date, puzzle_id, kind, started_at, duration_ms, result)
            VALUES (?, 'alice', ?, 'p1', 'rating', ?, 1000, 'failed')`,
      args: [`weakness-${index}`, DATE, Date.now() - index],
    })),
    'write',
  );

  const state = {
    puzzleRating: 1500 as number | undefined | null,
    accountStatus: 200,
    submissions: 0,
    submissionGate: undefined as Promise<void> | undefined,
  };
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://tablebase.lichess.ovh/standard')) {
      const fen = new URL(url).searchParams.get('fen')!;
      const moves = new Chess(fen)
        .moves({ verbose: true })
        .slice(0, 4)
        .map(move => ({
          uci: `${move.from}${move.to}${move.promotion ?? ''}`,
          san: move.san,
          category: 'draw',
          dtz: 1,
        }));
      return Response.json({ category: 'draw', dtz: 1, moves });
    }
    if (url.endsWith('/api/token')) {
      if (init?.method === 'DELETE') return Response.json({ ok: true });
      return Response.json({ access_token: 'token-abc', refresh_token: 'refresh-abc', expires_in: 3600 });
    }
    if (url.endsWith('/api/account')) {
      if (state.accountStatus >= 400)
        return Response.json({ error: 'account failed' }, { status: state.accountStatus });
      return Response.json({
        id: 'alice',
        username: 'Alice',
        ...(state.puzzleRating == null ? {} : { perfs: { puzzle: { rating: state.puzzleRating } } }),
      });
    }
    if (url.includes('/game/export/')) return new Response('1. e4 e5 *');
    if (url.includes('/api/puzzle/batch/mix')) {
      if (init?.method === 'POST' && state.submissionGate) await state.submissionGate;
      const body = JSON.parse(String(init?.body ?? '{}')) as { solutions?: { id: string }[] };
      state.submissions++;
      return Response.json({ rounds: (body.solutions ?? []).map(s => ({ id: s.id })) });
    }
    return Response.json({ error: 'unexpected' }, { status: 500 });
  });

  const config = loadConfig({
    APP_URL: 'http://localhost:8080',
    TOKEN_ENCRYPTION_KEY: KEY,
    COOKIE_SECURE: 'false',
  });
  const app = createApp({ db, config, fetch: fetchMock as unknown as typeof fetch });
  const cookieOf = (res: Response): string => (res.headers.get('set-cookie') ?? '').split(';')[0];
  const start = await app.request('http://localhost/api/auth/login');
  const oauthState = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const stateCookie = (start.headers.get('set-cookie') ?? '').split(';')[0];
  const callback = await app.request(`http://localhost/api/auth/callback?code=abc&state=${oauthState}`, {
    headers: { Cookie: stateCookie },
  });
  const cookie = cookieOf(callback);
  return { app, db, state, cookie, config, fetchMock };
};

const authed = (cookie: string, init: RequestInit = {}): RequestInit => {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  headers.set('X-Requested-With', 'fetch');
  return { ...init, headers };
};

const getJson = async <T>(app: ReturnType<typeof createApp>, cookie: string, path: string): Promise<T> =>
  jsonOf<T>(await app.request(`http://localhost${path}`, authed(cookie)));

const postJson = async <T>(
  app: ReturnType<typeof createApp>,
  cookie: string,
  path: string,
  body: unknown,
): Promise<T> =>
  jsonOf<T>(
    await app.request(
      `http://localhost${path}`,
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    ),
  );

const addReviewCard = async (db: Db, userId: string, puzzleId: string, dueAt: number, now = Date.now()) => {
  await db.execute({
    sql: `INSERT INTO review_cards (user_id, puzzle_id, due_at, interval_days, ease, reps, lapses, last_result, created_at)
          VALUES (?, ?, ?, 1, 2.5, 1, 0, 'failed', ?)`,
    args: [userId, puzzleId, dueAt, now],
  });
};

describe('daily plan api', () => {
  it('defaults the weekly endgame on for older settings payloads', () => {
    const parsed = validateSettingsUpdate({
      date: DATE,
      settings: { review: 0, rating: 0, calculation: 0, blind: 0, hanging: 0 },
    });
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) expect(parsed.settings.endgameEnabled).toBe(true);
  });

  it('keeps the configured weekly endgame across daily plans and rolls over next week', async () => {
    const { app, cookie, db } = await setup();
    const initialSettings = {
      review: 0,
      reviewMistakes: 0,
      rating: 0,
      calculation: 0,
      blind: 0,
      hanging: 0,
      analyzedBlunders: 0,
      endgameEnabled: true,
      endgameMaterialFamily: 'KPvK' as const,
      endgameSide: 'white' as const,
      endgameObjective: 'win' as const,
    };
    const settings = {
      review: 0,
      reviewMistakes: 0,
      rating: 0,
      calculation: 0,
      blind: 0,
      hanging: 0,
      analyzedBlunders: 5,
      endgameEnabled: true,
      endgameMaterialFamily: 'KQvK' as const,
      endgameSide: 'black' as const,
      endgameObjective: 'draw' as const,
    };
    const initial = await postJson<{ plan: DailyPlan }>(app, cookie, '/api/daily-plan/settings', {
      date: DATE,
      settings: initialSettings,
    });
    const initialChallengeId = initial.plan.items.find(item => item.kind === 'endgame')?.puzzleId;
    const configured = await postJson<{ plan: DailyPlan }>(app, cookie, '/api/daily-plan/settings', {
      date: DATE,
      settings,
    });
    expect(configured.plan.settings).toEqual(settings);
    expect(configured.plan.counts.endgame.total).toBe(1);
    const firstItem = configured.plan.items.find(item => item.kind === 'endgame');
    expect(firstItem).toBeDefined();
    expect(firstItem?.puzzleId).not.toBe(initialChallengeId);

    const firstDay = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    expect(firstDay.endgame?.challengeId).toBe(firstItem?.puzzleId);
    const sameWeek = await getJson<DailyPlanNext>(app, cookie, '/api/daily-plan/next?date=2026-12-20');
    expect(sameWeek.endgame?.challengeId).toBe(firstDay.endgame?.challengeId);

    const followingWeek = await getJson<DailyPlanNext>(app, cookie, '/api/daily-plan/next?date=2026-12-21');
    expect(followingWeek.endgame?.challengeId).toBe(firstDay.endgame?.challengeId);
    expect(
      await completeWeeklyEndgame(
        db,
        'alice',
        DATE,
        firstDay.endgame!.challengeId,
        Date.parse('2026-12-22T12:00:00Z'),
      ),
    ).toBe(true);
    const restOfWeek = await getJson<DailyPlanNext>(app, cookie, '/api/daily-plan/next?date=2026-12-22');
    expect(restOfWeek.done).toBe(true);
    const afterCompletion = await getJson<DailyPlanNext>(app, cookie, '/api/daily-plan/next?date=2026-12-28');
    expect(afterCompletion.endgame?.challengeId).not.toBe(firstDay.endgame?.challengeId);
    const challenge = await getJson<{
      challenge: { materialFamily: string; sideToTrain: string; objective: string };
    }>(app, cookie, `/api/endgame/challenges/${encodeURIComponent(afterCompletion.endgame!.challengeId)}`);
    expect(challenge.challenge).toMatchObject({
      materialFamily: 'KQvK',
      sideToTrain: 'black',
      objective: 'draw',
    });
  });

  it('resets hanging and blind claim flags when batch fetches time out', async () => {
    const { app, db, cookie } = await setup();
    vi.mocked(fetchPuzzleBatch).mockClear();
    vi.mocked(fetchPuzzleBatch).mockRejectedValueOnce(new Error('Lichess batch timed out'));
    const settings = { review: 0, rating: 0, calculation: 0, blind: 1, hanging: 1 };
    const res = await app.request(
      'http://localhost/api/daily-plan/settings',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: DATE, settings }),
      }),
    );
    expect(res.status).toBe(200);
    const plan = await db.execute({
      sql: 'SELECT hanging_ready, blind_ready FROM daily_plans WHERE user_id = ? AND plan_date = ?',
      args: ['alice', DATE],
    });
    expect(Number(plan.rows[0]?.hanging_ready)).toBe(0);
    expect(Number(plan.rows[0]?.blind_ready)).toBe(0);
    expect(vi.mocked(fetchPuzzleBatch)).toHaveBeenCalledTimes(1);
  });

  it('requires a session and validates the date', async () => {
    const { app, cookie } = await setup();
    const res = await app.request(`http://localhost/api/daily-plan/overview?date=${DATE}`);
    expect(res.status).toBe(401);
    const invalid = await app.request(
      'http://localhost/api/daily-plan/overview?date=2026-02-30',
      authed(cookie),
    );
    expect(invalid.status).toBe(422);
  });

  it('saves daily counts and restricts random puzzles to ranked weakness themes', async () => {
    const { app, db, cookie } = await setup();
    for (let i = 0; i < 10; i++) await addPuzzle(db, `pin-${i}`, 1500, 'pin');
    await addReviewCard(db, 'alice', 'p1', Date.now() - 1000);
    const settings = { review: 1, rating: 2, calculation: 1, blind: 1, hanging: 2 };
    const first = await postJson<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>(
      app,
      cookie,
      '/api/daily-plan/settings',
      { date: DATE, settings },
    );
    expect(first.appliedToCurrentPlan).toBe(true);
    expect(first.plan.settings).toMatchObject(settings);
    expect(first.plan.counts).toMatchObject({
      total: 7,
      review: { total: 1 },
      rating: { total: 2 },
      calculation: { total: 1 },
      blind: { total: 1 },
      hanging: { total: 2 },
    });
    // Selection comes from Lichess batch (mocked) and is stored as payload on items.
    expect(
      first.plan.items.filter(
        item => item.kind === 'rating' || item.kind === 'calculation' || item.kind === 'blind',
      ).length,
    ).toBe(4);
    expect(first.plan.items.every(item => item.puzzleId.length > 0)).toBe(true);

    const changed = await postJson<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>(
      app,
      cookie,
      '/api/daily-plan/settings',
      {
        date: DATE,
        settings: { review: 0, rating: 1, calculation: 0, blind: 0, hanging: 0 },
      },
    );
    expect(changed.appliedToCurrentPlan).toBe(true);
    expect(changed.plan.counts.total).toBe(1);
    expect(changed.plan.counts.rating.total).toBe(1);

    await db.execute({
      sql: `UPDATE daily_plan_items SET completed_at = ?, result = 'solved'
            WHERE user_id = 'alice' AND plan_date = ? AND kind = 'rating'`,
      args: [Date.now(), DATE],
    });
    const deferred = await postJson<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>(
      app,
      cookie,
      '/api/daily-plan/settings',
      {
        date: DATE,
        settings: { review: 0, rating: 3, calculation: 0, blind: 0, hanging: 0 },
      },
    );
    expect(deferred.appliedToCurrentPlan).toBe(false);
    expect(deferred.plan.settingsAppliedToCurrentPlan).toBe(false);
    expect(deferred.plan.settings.rating).toBe(3);
    expect(deferred.plan.counts.rating.total).toBe(1);
  });

  it('rebuilds both review sections and the explanation when unstarted settings change', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    for (const [index, puzzleId] of ['mistake-a', 'mistake-b'].entries()) {
      await addPuzzle(db, puzzleId, 1500);
      await db.execute({
        sql: `INSERT INTO chesscom_games
                (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
              VALUES (?, 'alice', ?, '', ?, 'rapid', 'alice', 'win', 'Opponent', 'resigned', ?, ?)`,
        args: [`game-${index}`, `https://lichess.org/game-${index}`, now, now, now],
      });
      await db.execute({
        sql: `INSERT INTO game_mistake_puzzles
                (id, user_id, source, source_game_id, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
              VALUES (?, 'alice', 'lichess', ?, ?, 'blunder', 'e4', 'e2e4', 'd2d4', 'fen', ?, ?)`,
        args: [`gmp-${index}`, `game-${index}`, 21 + index, puzzleId, now],
      });
      await addReviewCard(db, 'alice', puzzleId, now - 1000 + index);
    }
    await addReviewCard(db, 'alice', 'p1', now - 1000);
    await addReviewCard(db, 'alice', 'p2', now - 999);
    const settings = {
      review: 1,
      reviewMistakes: 1,
      rating: 0,
      calculation: 0,
      blind: 0,
      hanging: 0,
      analyzedBlunders: 0,
      endgameEnabled: false,
    };
    const first = await postJson<{ plan: DailyPlan }>(app, cookie, '/api/daily-plan/settings', {
      date: DATE,
      settings,
    });
    expect(first.plan.counts).toMatchObject({ review: { total: 1 }, reviewMistakes: { total: 1 } });
    const updated = await postJson<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>(
      app,
      cookie,
      '/api/daily-plan/settings',
      { date: DATE, settings: { ...settings, review: 2, reviewMistakes: 2 } },
    );
    expect(updated.appliedToCurrentPlan).toBe(true);
    expect(updated.plan.counts).toMatchObject({ review: { total: 2 }, reviewMistakes: { total: 2 } });
    expect(updated.plan.items.map(item => item.puzzleId)).toEqual(['mistake-a', 'mistake-b', 'p1', 'p2']);
    expect(updated.plan.mistakeExplanation).toMatchObject({
      status: 'prioritized',
      limit: 2,
      selected: 2,
      prioritized: 2,
      areas: [{ startMove: 11, games: 2, selected: 2 }],
    });
    const reloaded = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(reloaded.items).toEqual(updated.plan.items);
    expect(reloaded.mistakeExplanation).toEqual(updated.plan.mistakeExplanation);

    const disabled = await postJson<{ plan: DailyPlan }>(app, cookie, '/api/daily-plan/settings', {
      date: DATE,
      settings: { ...settings, review: 1, reviewMistakes: 0 },
    });
    expect(disabled.plan.items.map(item => item.puzzleId)).toEqual(['p1']);
    expect(disabled.plan.mistakeExplanation).toMatchObject({ status: 'disabled', selected: 0 });

    await db.execute({
      sql: `UPDATE daily_plan_items SET completed_at = ?, result = 'solved'
            WHERE user_id = 'alice' AND plan_date = ? AND puzzle_id = 'p1'`,
      args: [now + 1, DATE],
    });
    const completed = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    const deferred = await postJson<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>(
      app,
      cookie,
      '/api/daily-plan/settings',
      { date: DATE, settings: { ...settings, review: 0, reviewMistakes: 0 } },
    );
    expect(deferred.appliedToCurrentPlan).toBe(false);
    expect(deferred.plan.items).toEqual(completed.items);
    expect(deferred.plan.mistakeExplanation).toEqual(completed.mistakeExplanation);
  });

  it('shares an in-progress settings reset with concurrent plan loads', async () => {
    const { app, db, cookie } = await setup();
    await addReviewCard(db, 'alice', 'p1', Date.now() - 1000);
    const settings = {
      review: 1,
      reviewMistakes: 0,
      rating: 0,
      calculation: 0,
      blind: 0,
      hanging: 0,
      analyzedBlunders: 0,
      endgameEnabled: false,
    };
    await postJson(app, cookie, '/api/daily-plan/settings', { date: DATE, settings });
    const gate = deferred();
    const entered = deferred();
    const select = vi.mocked(selectPlanReviews).getMockImplementation()!;
    vi.mocked(selectPlanReviews).mockImplementationOnce(async (...args) => {
      entered.resolve();
      await gate.promise;
      return select(...args);
    });
    const update = postJson<{ plan: DailyPlan }>(app, cookie, '/api/daily-plan/settings', {
      date: DATE,
      settings: { ...settings, review: 0 },
    });
    await withTimeout(entered.promise, 5000);
    let overviewFinished = false;
    const overview = getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`).then(plan => {
      overviewFinished = true;
      return plan;
    });
    try {
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(overviewFinished).toBe(false);
    } finally {
      gate.resolve();
    }
    const [updated, loaded] = await Promise.all([update, overview]);
    expect(updated.plan.items).toEqual([]);
    expect(loaded.items).toEqual([]);
    expect(loaded.mistakeExplanation).toEqual(updated.plan.mistakeExplanation);
  });

  it('preserves a legacy plan completed while its settings reset is being prepared', async () => {
    const { app, db, cookie } = await setup();
    await addReviewCard(db, 'alice', 'p1', Date.now() - 1000);
    const settings = {
      review: 1,
      reviewMistakes: 0,
      rating: 0,
      calculation: 0,
      blind: 0,
      hanging: 0,
      analyzedBlunders: 0,
      endgameEnabled: false,
    };
    await postJson(app, cookie, '/api/daily-plan/settings', { date: DATE, settings });
    await db.execute({
      sql: 'UPDATE daily_plans SET mistake_explanation = NULL WHERE user_id = ? AND plan_date = ?',
      args: ['alice', DATE],
    });
    const gate = deferred();
    const entered = deferred();
    const select = vi.mocked(selectPlanReviews).getMockImplementation()!;
    vi.mocked(selectPlanReviews).mockImplementationOnce(async (...args) => {
      entered.resolve();
      await gate.promise;
      return select(...args);
    });
    const update = postJson<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>(
      app,
      cookie,
      '/api/daily-plan/settings',
      { date: DATE, settings: { ...settings, review: 0 } },
    );
    try {
      await withTimeout(entered.promise, 5000);
      await db.execute({
        sql: `UPDATE daily_plan_items SET completed_at = ?, result = 'solved'
              WHERE user_id = ? AND plan_date = ? AND puzzle_id = ?`,
        args: [Date.now(), 'alice', DATE, 'p1'],
      });
    } finally {
      gate.resolve();
    }
    const result = await update;
    expect(result.appliedToCurrentPlan).toBe(false);
    expect(result.plan.items).toMatchObject([{ puzzleId: 'p1', completed: true, result: 'solved' }]);
    expect(result.plan.mistakeExplanation).toBeUndefined();
  });

  it('rejects invalid daily plan counts', async () => {
    const { app, cookie } = await setup();
    const invalid = await app.request(
      'http://localhost/api/daily-plan/settings',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: DATE,
          settings: { review: 0, rating: 51, calculation: 0, blind: 0, hanging: 0 },
        }),
      }),
    );
    expect(invalid.status).toBe(422);
  });

  it('builds a stable daily plan with due reviews, random puzzles and interleaved exercises', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    await addReviewCard(db, 'alice', 'p1', now - 2000, now);
    await addReviewCard(db, 'alice', 'p2', now - 1000, now);
    await addReviewCard(db, 'alice', 'p3', now + DAY_MS, now); // not due, but still excluded from random

    const shuffleRandom = vi.spyOn(Math, 'random').mockReturnValue(0);
    let plan: DailyPlan;
    try {
      plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    } finally {
      shuffleRandom.mockRestore();
    }
    expect(plan.date).toBe(DATE);
    expect(plan.puzzleRating).toBe(1500);
    expect(plan.ratingMin).toBe(1400);
    expect(plan.ratingMax).toBe(1600);
    expect(plan.needsReconnect).toBe(false);
    expect(plan.randomError).toBeUndefined();

    expect(plan.counts.review.total).toBe(2);
    expect(plan.items.slice(0, 2).map(item => [item.kind, item.puzzleId])).toEqual([
      ['review', 'p1'],
      ['review', 'p2'],
    ]);
    expect(plan.counts.rating.total).toBe(5);
    expect(plan.counts.calculation.total).toBe(5);
    expect(plan.counts.total).toBe(22);
    expect(plan.counts.hanging.total).toBe(5);
    expect(plan.counts.blind.total).toBe(5);

    const random = plan.items.filter(item => ['rating', 'calculation', 'blind'].includes(item.kind));
    expect(random.every(item => item.rating >= 1400 && item.rating <= 1600)).toBe(true);
    expect(new Set(random.map(item => item.puzzleId)).size).toBe(15);
    expect(random.some(item => ['p1', 'p2', 'p3'].includes(item.puzzleId))).toBe(false);
    const regular = plan.items.filter(item => item.kind !== 'hanging');
    expect(regular.slice(0, 2).every(item => item.kind === 'review')).toBe(true);
    expect(regular.slice(2, 7).every(item => item.kind === 'rating')).toBe(true);
    expect(regular.slice(7, 12).every(item => item.kind === 'calculation')).toBe(true);
    expect(regular.slice(12).every(item => item.kind === 'blind')).toBe(true);
    const hanging = plan.items.filter(item => item.kind === 'hanging');
    expect(hanging).toHaveLength(5);
    expect(new Set(hanging.map(item => item.puzzleId)).size).toBe(5);
    expect(plan.items.slice(2, 12).some(item => item.kind === 'hanging')).toBe(true);
    expect(plan.items.slice(2, 12).some(item => item.kind !== 'hanging')).toBe(true);

    const again = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(again.createdAt).toBe(plan.createdAt);
    expect(again.items).toEqual(plan.items);

    const next = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    expect(next.done).toBe(false);
    expect(next.puzzle?.id).toBe('p1');
    expect(next.puzzle?.kind).toBe('review');
    expect(next.puzzle?.mode).toBe('normal');
    expect(next.puzzle?.index).toBe(1);
    expect(next.puzzle?.total).toBe(22);

    const blindItem = plan.items.find(item => item.kind === 'blind')!;
    const game = await getJson<{ pgn: string }>(
      app,
      cookie,
      `/api/daily-plan/puzzles/${blindItem.puzzleId}/game?date=${DATE}`,
    );
    expect(game.pgn).toBe('1. e4 e5 *');
    const unrelated = await app.request(
      `http://localhost/api/daily-plan/puzzles/${blindItem.puzzleId}/game?date=2026-12-20`,
      authed(cookie),
    );
    expect(unrelated.status).toBe(404);
  });

  it('skips weakness ranking when the plan is already complete', async () => {
    const { app, cookie } = await setup();
    await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    const ranked = vi.mocked(rankUserWeaknesses);
    ranked.mockClear();

    await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(ranked).not.toHaveBeenCalled();
  });

  it('builds random sections from one pooled Lichess batch when they fit the cap', async () => {
    const { app, cookie } = await setup({ puzzles: 20, inBand: 3 });
    vi.mocked(fetchPuzzleBatch).mockClear();
    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.puzzleRating).toBe(1500);
    expect(plan.ratingMin).toBe(1400);
    expect(plan.ratingMax).toBe(1600);
    expect(plan.counts.rating.total).toBe(5);
    expect(plan.counts.calculation.total).toBe(5);
    expect(plan.counts.blind.total).toBe(5);
    expect(new Set(plan.items.filter(item => item.kind !== 'hanging').map(item => item.puzzleId)).size).toBe(
      15,
    );
    expect(plan.counts.hanging.total).toBe(5);
    expect(vi.mocked(fetchPuzzleBatch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchPuzzleBatch).mock.calls[0]?.[4]).toMatchObject({
      angle: 'mix',
      nb: 20,
      difficulty: 'normal',
    });
  });

  it('parallelizes section batches with bounded concurrency above the cap', async () => {
    const { app, cookie } = await setup({ puzzles: 80 });
    const baseImpl = vi.mocked(fetchPuzzleBatch).getMockImplementation()!;
    let active = 0;
    let maxActive = 0;
    vi.mocked(fetchPuzzleBatch).mockClear();
    vi.mocked(fetchPuzzleBatch).mockImplementation(async (...args) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise(resolve => setTimeout(resolve, 20));
        const opts = args[4];
        const count = opts.nb;
        const prefix = count === 40 ? 'r' : count === 10 ? 'b' : 'h';
        return Array.from({ length: count }, (_, index) => ({
          id: `${prefix}${index + 1}`,
          fen: '8/8/8/8/8/8/8/K6k w - - 0 1',
          moves: 'a1a2 a8a7',
          rating: 1500,
          ratingDeviation: 0,
          popularity: null,
          plays: null,
          gameUrl: 'https://lichess.org/abc12345',
          openingTags: null,
          themes: ['fork'],
        }));
      } finally {
        active--;
      }
    });
    try {
      const response = await postJson<{ plan: DailyPlan }>(app, cookie, '/api/daily-plan/settings', {
        date: DATE,
        settings: {
          review: 0,
          rating: 20,
          calculation: 20,
          blind: 10,
          hanging: 10,
          endgameEnabled: false,
        },
      });
      expect(response.plan.counts.rating.total).toBe(20);
      expect(response.plan.counts.calculation.total).toBe(20);
      expect(response.plan.counts.blind.total).toBe(10);
      expect(response.plan.counts.hanging.total).toBe(10);
      expect(maxActive).toBeGreaterThan(1);
      expect(maxActive).toBeLessThanOrEqual(2);
      const requested = vi
        .mocked(fetchPuzzleBatch)
        .mock.calls.map(call => call[4].nb)
        .sort((a, b) => a - b);
      expect(requested).toEqual([10, 30, 40]);
    } finally {
      vi.mocked(fetchPuzzleBatch).mockImplementation(baseImpl);
    }
  });

  it('handles a partial pooled batch without failing the hanging section', async () => {
    const { app, cookie } = await setup({ puzzles: 6 });
    const baseImpl = vi.mocked(fetchPuzzleBatch).getMockImplementation()!;
    vi.mocked(fetchPuzzleBatch).mockClear();
    vi.mocked(fetchPuzzleBatch).mockImplementation(async (db, config, userId, _fetch, opts) => {
      const rows = await baseImpl(db, config, userId, _fetch, opts);
      return rows.slice(0, 5);
    });
    try {
      const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
      expect(plan.counts.hanging.total).toBe(5);
      expect(plan.randomError).toContain('Not enough puzzles');
      expect(plan.randomError).toContain('found 5, need 10');
    } finally {
      vi.mocked(fetchPuzzleBatch).mockImplementation(baseImpl);
    }
  });

  it('shares one generation across concurrent overview, next and settings requests', async () => {
    const { app, cookie } = await setup();
    const baseImpl = vi.mocked(fetchPuzzleBatch).getMockImplementation()!;
    let calls = 0;
    vi.mocked(fetchPuzzleBatch).mockClear();
    vi.mocked(fetchPuzzleBatch).mockImplementation(async (...args) => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 150));
      return baseImpl(...args);
    });
    try {
      const [overview, next, settings] = await Promise.all([
        getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`),
        getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`),
        postJson<{ plan: DailyPlan }>(app, cookie, '/api/daily-plan/settings', {
          date: DATE,
          settings: {
            review: 0,
            rating: 5,
            calculation: 5,
            blind: 5,
            hanging: 5,
            endgameEnabled: false,
          },
        }),
      ]);
      expect(calls).toBe(1);
      expect(overview.counts.total).toBe(20);
      expect(next.plan.counts.total).toBe(20);
      expect(settings.plan.counts.total).toBe(20);
    } finally {
      vi.mocked(fetchPuzzleBatch).mockImplementation(baseImpl);
    }
  });

  it('backfills blind-tactics items into an existing persisted daily plan', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    await db.execute({
      sql: `INSERT INTO daily_plans
            (user_id, plan_date, puzzle_rating, rating_min, rating_max, created_at, updated_at)
            VALUES ('alice', ?, 1500, 1400, 1600, ?, ?)`,
      args: [DATE, now, now],
    });
    await db.batch(
      Array.from({ length: 10 }, (_, index) => ({
        sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
              VALUES ('alice', ?, ?, ?, ?)`,
        args: [DATE, index, index < 5 ? 'rating' : 'calculation', `p${index + 1}`],
      })),
      'write',
    );

    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.counts.rating.total).toBe(5);
    expect(plan.counts.calculation.total).toBe(5);
    expect(plan.counts.blind.total).toBe(5);
    expect(plan.counts.hanging.total).toBe(5);
    expect(new Set(plan.items.filter(item => item.kind === 'blind').map(item => item.puzzleId)).size).toBe(5);
    expect(
      plan.items.filter(item => item.kind === 'blind').every(item => !/^p([1-9]|10)$/.test(item.puzzleId)),
    ).toBe(true);
  });

  it('appends plan sections after position gaps without colliding', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    await db.execute({
      sql: `UPDATE daily_plan_settings
            SET review_count = 0, review_mistakes_count = 0, rating_count = 0,
                calculation_count = 0, blind_count = 1, hanging_count = 1
            WHERE user_id = 'alice'`,
    });
    await db.execute({
      sql: `INSERT INTO daily_plans
            (user_id, plan_date, puzzle_rating, rating_min, rating_max, created_at, updated_at)
            VALUES ('alice', ?, 1500, 1400, 1600, ?, ?)`,
      args: [DATE, now, now],
    });
    await db.batch(
      [
        {
          sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
                VALUES ('alice', ?, 0, 'rating', 'p1')`,
          args: [DATE],
        },
        {
          sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
                VALUES ('alice', ?, 2, 'calculation', 'p2')`,
          args: [DATE],
        },
      ],
      'write',
    );

    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.randomError).toBeUndefined();
    expect(plan.counts).toMatchObject({
      total: 4,
      rating: { total: 1 },
      calculation: { total: 1 },
      blind: { total: 1 },
      hanging: { total: 1 },
    });
    expect(plan.items.map(item => item.position)).toEqual([0, 1, 2, 3]);
  });

  it('serializes concurrent plan generation across separate database connections', async () => {
    const { app, db, config, fetchMock, cookie } = await setup();
    const secondDb = createDb(testDbUrl(db));
    const secondApp = createApp({ db: secondDb, config, fetch: fetchMock as unknown as typeof fetch });
    const baseImpl = vi.mocked(fetchPuzzleBatch).getMockImplementation()!;
    const gate = deferred();
    const bothFetching = deferred();
    let batchCalls = 0;
    vi.mocked(fetchPuzzleBatch).mockImplementation(async (...args) => {
      batchCalls++;
      if (batchCalls === 2) bothFetching.resolve();
      await gate.promise;
      return baseImpl(...args);
    });
    try {
      const firstPromise = getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
      const secondPromise = getJson<DailyPlan>(secondApp, cookie, `/api/daily-plan/overview?date=${DATE}`);
      await withTimeout(bothFetching.promise, 5000);
      gate.resolve();
      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      for (const plan of [first, second]) {
        expect(plan.randomError).toBeUndefined();
        expect(plan.needsReconnect).toBe(false);
      }
      const stored = await db.execute({
        sql: `SELECT position FROM daily_plan_items
              WHERE user_id = 'alice' AND plan_date = ? ORDER BY position`,
        args: [DATE],
      });
      expect(stored.rows.map(row => Number(row.position))).toEqual(
        Array.from({ length: 20 }, (_, index) => index),
      );
      const [reloadedFirst, reloadedSecond] = await Promise.all([
        getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`),
        getJson<DailyPlan>(secondApp, cookie, `/api/daily-plan/overview?date=${DATE}`),
      ]);
      for (const plan of [reloadedFirst, reloadedSecond]) {
        expect(plan.counts).toMatchObject({
          total: 20,
          rating: { total: 5 },
          calculation: { total: 5 },
          blind: { total: 5 },
          hanging: { total: 5 },
        });
      }
    } finally {
      gate.resolve();
      vi.mocked(fetchPuzzleBatch).mockImplementation(baseImpl);
      await closeDb(secondDb);
    }
  });

  it('reports an error when too few random puzzles exist in the library', async () => {
    const { app, cookie } = await setup({ puzzles: 6 });
    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.counts.total).toBe(5);
    expect(plan.counts.hanging.total).toBe(5);
    expect(plan.randomError).toContain('Not enough puzzles');
    expect(plan.needsReconnect).toBe(false);
  });

  it('keeps reviews available when Lichess rating fails and fills random sections after reconnect', async () => {
    const { app, db, state, cookie } = await setup();
    const now = Date.now();
    await addReviewCard(db, 'alice', 'p1', now - 1000, now);
    state.accountStatus = 401;

    const partial = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(partial.needsReconnect).toBe(true);
    expect(partial.randomError).toBeTruthy();
    expect(partial.counts.review.total).toBe(1);
    expect(partial.counts.rating.total).toBe(0);
    expect(partial.counts.calculation.total).toBe(0);
    expect(partial.counts.hanging.total).toBe(5);
    expect(partial.items[0].puzzleId).toBe('p1');

    const reviewed = await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
      date: DATE,
      puzzleId: 'p1',
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: USER_MOVES,
    });
    expect(reviewed.counts.review.completed).toBe(1);
    expect(reviewed.needsReconnect).toBe(true);

    state.accountStatus = 200;
    const full = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(full.needsReconnect).toBe(false);
    expect(full.randomError).toBeUndefined();
    expect(full.counts.review.total).toBe(1);
    expect(full.counts.review.completed).toBe(1);
    expect(full.counts.rating.total).toBe(5);
    expect(full.counts.calculation.total).toBe(5);
    expect(full.counts.blind.total).toBe(5);
    expect(full.counts.hanging.total).toBe(5);
    expect(full.counts.total).toBe(21);
    expect(full.items[0]).toMatchObject({ puzzleId: 'p1', completed: true, result: 'solved' });
    expect(full.items.slice(1).some(item => item.puzzleId === 'p1')).toBe(false);
  });

  it('marks a review done when it was answered on the regular review page', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    await addReviewCard(db, 'alice', 'p1', now - 1000, now);
    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.counts.review.total).toBe(1);

    await postJson<unknown>(app, cookie, '/api/review/attempts', {
      puzzleId: 'p1',
      durationMs: 500,
      result: 'solved',
      movesPlayed: 1,
      moves: USER_MOVES,
    });

    // /next has to apply the same review sync even though it only builds the summary.
    const next = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    expect(['rating', 'calculation', 'blind', 'hanging']).toContain(next.puzzle?.kind);
    expect(next.plan.counts.review.completed).toBe(1);

    const refreshed = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(refreshed.counts.review.completed).toBe(1);
    expect(refreshed.items[0]).toMatchObject({ puzzleId: 'p1', completed: true, result: 'solved' });
    expect(next.plan).toMatchObject({
      date: refreshed.date,
      createdAt: refreshed.createdAt,
      needsReconnect: refreshed.needsReconnect,
      counts: refreshed.counts,
    });
  });

  it('includes due review-mistake puzzles in daily plan and schedules repetition on attempt', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    await addPuzzle(db, 'mistake-p1', 1500, 'fork');
    await db.execute({
      sql: `INSERT INTO game_mistake_puzzles
              (id, user_id, source, source_game_id, game_url, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
            VALUES (?, 'alice', 'chesscom', 'game-1', 'https://chess.com/game/live/1', 12, 'blunder', 'Qh5', 'd1h5', 'a1a2', 'rk6/8/8/8/8/8/8/6K1 w - - 0 1', 'mistake-p1', ?)`,
      args: ['gmp-1', now],
    });
    await addReviewCard(db, 'alice', 'mistake-p1', now - 1000, now);
    await addReviewCard(db, 'alice', 'p1', now - 1000, now);

    const invalid = await app.request(
      'http://localhost/api/daily-plan/settings',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: DATE,
          settings: { review: 1, reviewMistakes: 51, rating: 0, calculation: 0, blind: 0, hanging: 0 },
        }),
      }),
    );
    expect(invalid.status).toBe(422);

    const saved = await postJson<{ plan: DailyPlan; appliedToCurrentPlan: boolean }>(
      app,
      cookie,
      '/api/daily-plan/settings',
      {
        date: DATE,
        settings: {
          review: 1,
          reviewMistakes: 1,
          rating: 0,
          calculation: 0,
          blind: 0,
          hanging: 0,
          analyzedBlunders: 0,
          endgameEnabled: false,
        },
      },
    );
    expect(saved.plan.settings.reviewMistakes).toBe(1);
    expect(saved.plan.counts.reviewMistakes).toMatchObject({ total: 1, completed: 0 });
    expect(saved.plan.counts.review).toMatchObject({ total: 1, completed: 0 });
    expect(saved.plan.items.map(item => ({ kind: item.kind, puzzleId: item.puzzleId }))).toEqual([
      { kind: 'reviewMistake', puzzleId: 'mistake-p1' },
      { kind: 'review', puzzleId: 'p1' },
    ]);

    const next = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    expect(next.puzzle).toMatchObject({ id: 'mistake-p1', kind: 'reviewMistake' });

    const retry = {
      date: DATE,
      puzzleId: 'mistake-p1',
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: USER_MOVES,
      retryId: '44f9d152-278e-4ab8-bde8-23b91c62332a',
    };
    const sendRetry = (body: unknown, asCookie = cookie) =>
      app.request(
        'http://localhost/api/daily-plan/attempts',
        authed(asCookie, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    expect((await sendRetry(retry)).status).toBe(409);
    expect((await sendRetry({ ...retry, puzzleId: 'p1' })).status).toBe(409);
    expect((await sendRetry({ ...retry, puzzleId: 'not-in-plan' })).status).toBe(404);
    expect((await sendRetry({ ...retry, retryId: 'bad' })).status).toBe(422);

    const summary = await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
      date: DATE,
      puzzleId: 'mistake-p1',
      durationMs: 1000,
      result: 'failed',
      movesPlayed: 0,
      failedAtMove: 1,
      moves: [],
    });
    expect(summary.counts.reviewMistakes).toMatchObject({ total: 1, completed: 1, failed: 1 });
    const failedCard = await db.execute(
      `SELECT * FROM review_cards WHERE user_id = 'alice' AND puzzle_id = 'mistake-p1'`,
    );
    expect(Number(failedCard.rows[0].reps)).toBe(0);
    expect(Number(failedCard.rows[0].lapses)).toBe(1);

    await db.execute({
      sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: ['bob', 'Bob', now, now],
    });
    const bobCookie = `liu_session=${await createSession(db, 'bob', 60_000)}`;
    expect((await sendRetry(retry, bobCookie)).status).toBe(404);
    expect((await sendRetry({ ...retry, moves: ['a8b8'] })).status).toBe(422);

    const failedRetry = {
      ...retry,
      retryId: '44f9d152-278e-4ab8-bde8-23b91c62332b',
      result: 'failed',
      movesPlayed: 0,
      moves: [],
      failedAtMove: 1,
    };
    expect((await sendRetry(failedRetry)).status).toBe(200);
    const failedRetryCard = await db.execute(
      `SELECT * FROM review_cards WHERE user_id = 'alice' AND puzzle_id = 'mistake-p1'`,
    );
    expect(Number(failedRetryCard.rows[0].lapses)).toBe(2);
    const responses = await Promise.all([sendRetry(retry), sendRetry(retry)]);
    expect(responses.map(response => response.status)).toEqual([200, 200]);
    for (const response of responses) {
      const retried = await jsonOf<DailyPlanSummary>(response);
      expect(retried.counts).toEqual(summary.counts);
    }

    const card = await db.execute(
      `SELECT * FROM review_cards WHERE user_id = 'alice' AND puzzle_id = 'mistake-p1'`,
    );
    expect(Number(card.rows[0].due_at)).toBeGreaterThan(now + DAY_MS - 5000);
    expect(Number(card.rows[0].reps)).toBe(1);
    expect(Number(card.rows[0].lapses)).toBe(2);
    expect(card.rows[0].last_result).toBe('solved');
    expect((await sendRetry({ ...retry, retryId: '44f9d152-278e-4ab8-bde8-23b91c62332c' })).status).toBe(409);
    const attempts = await db.execute(
      `SELECT id, result FROM review_attempts WHERE user_id = 'alice' AND puzzle_id = 'mistake-p1'`,
    );
    expect(attempts.rows).toHaveLength(3);
    expect(attempts.rows.map(row => row.result).sort()).toEqual(['failed', 'failed', 'solved']);
    expect(attempts.rows.filter(row => row.id === retry.retryId)).toHaveLength(1);
    const records = await db.execute({
      sql: `SELECT (SELECT COUNT(*) FROM puzzles WHERE id = ?) AS puzzles,
                   (SELECT COUNT(*) FROM review_cards WHERE user_id = ? AND puzzle_id = ?) AS cards`,
      args: ['mistake-p1', 'alice', 'mistake-p1'],
    });
    expect(Number(records.rows[0].puzzles)).toBe(1);
    expect(Number(records.rows[0].cards)).toBe(1);

    const refreshed = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(refreshed.counts).toEqual(summary.counts);
    expect(refreshed.items[0]).toMatchObject({
      puzzleId: 'mistake-p1',
      kind: 'reviewMistake',
      completed: true,
      result: 'failed',
    });
    await db.execute({
      sql: `UPDATE daily_plan_items SET completed_at = ?, result = 'failed'
            WHERE user_id = ? AND plan_date = ? AND puzzle_id = ?`,
      args: [now, 'alice', DATE, 'p1'],
    });
    expect((await sendRetry({ ...retry, puzzleId: 'p1' })).status).toBe(409);
  });

  it('keeps planned stale game-mistake cards completable after reanalysis removes them', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    const source = { source: 'chesscom' as const, sourceGameId: 'game-1', gameUrl: null };
    const planned = 'gm:chesscom:game-1:12';
    const plannedReview = 'gm:chesscom:game-1:14';
    const unplanned = 'gm:chesscom:game-1:16';
    for (const [i, id] of [planned, plannedReview, unplanned].entries()) {
      await addPuzzle(db, id, 1500, 'fork');
      await db.execute({
        sql: `INSERT INTO game_mistake_puzzles
                (id, user_id, source, source_game_id, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
              VALUES (?, ?, 'chesscom', 'game-1', ?, 'blunder', 'Qh5', 'd1h5', 'a1a2', 'fen', ?, ?)`,
        args: [`gmp-${i}`, 'alice', 12 + i * 2, id, now],
      });
      await addReviewCard(db, 'alice', id, now - 1000, now);
    }
    await db.execute({
      sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: ['bob', 'Bob', now, now],
    });
    await addReviewCard(db, 'bob', unplanned, now - 1000, now);
    await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    await db.execute({
      sql: 'DELETE FROM daily_plan_items WHERE user_id = ? AND plan_date = ?',
      args: ['alice', DATE],
    });
    await db.execute({
      sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
            VALUES (?, ?, 0, 'reviewMistake', ?), (?, ?, 1, 'review', ?)`,
      args: ['alice', DATE, planned, 'alice', DATE, plannedReview],
    });
    const reanalyze = () => db.transaction(tx => reconcileMistakePuzzles(tx, 'alice', source, [], now));
    await reanalyze();
    const cards = async (userId = 'alice') =>
      (
        await db.execute({
          sql: 'SELECT puzzle_id FROM review_cards WHERE user_id = ? ORDER BY puzzle_id',
          args: [userId],
        })
      ).rows.map(row => row.puzzle_id);
    expect(await cards()).toEqual([planned, plannedReview]);
    expect(await cards('bob')).toEqual([unplanned]);
    expect(
      (await db.execute(`SELECT 1 FROM game_mistake_puzzles WHERE user_id = 'alice'`)).rows,
    ).toHaveLength(0);

    const attempt = { date: DATE, durationMs: 1000, movesPlayed: 1, moves: USER_MOVES };
    await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
      ...attempt,
      puzzleId: planned,
      result: 'failed',
      movesPlayed: 0,
      failedAtMove: 1,
      moves: [],
    });
    await db.execute({
      sql: 'INSERT INTO daily_plans (user_id, plan_date, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: ['alice', '2099-01-01', now, now],
    });
    await reanalyze();
    expect(await cards()).toEqual([planned, plannedReview]);
    const retried = await app.request(
      'http://localhost/api/daily-plan/attempts',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...attempt,
          puzzleId: planned,
          result: 'solved',
          retryId: '44f9d152-278e-4ab8-bde8-23b91c62332d',
        }),
      }),
    );
    expect(retried.status).toBe(200);
    const review = await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
      ...attempt,
      puzzleId: plannedReview,
      result: 'solved',
    });
    expect(review.counts.review).toMatchObject({ completed: 1 });
    expect(await cards()).toEqual([]);
    expect(await cards('bob')).toEqual([unplanned]);
  });

  it('keeps a stale game-mistake card until its last pending plan use is solved', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    const puzzleId = 'gm:chesscom:game-2:12';
    const dates = [DATE, '2026-12-20'];
    await addPuzzle(db, puzzleId, 1500, 'fork');
    await addReviewCard(db, 'alice', puzzleId, now - 1000, now);
    for (const date of dates) {
      await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${date}`);
      await db.execute({
        sql: 'DELETE FROM daily_plan_items WHERE user_id = ? AND plan_date = ?',
        args: ['alice', date],
      });
      await db.execute({
        sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
              VALUES (?, ?, 0, 'reviewMistake', ?)`,
        args: ['alice', date, puzzleId],
      });
    }
    const card = () =>
      db.execute({
        sql: 'SELECT 1 FROM review_cards WHERE user_id = ? AND puzzle_id = ?',
        args: ['alice', puzzleId],
      });
    const solve = async (date: string) => {
      await db.execute({
        sql: 'UPDATE review_cards SET due_at = ? WHERE user_id = ? AND puzzle_id = ?',
        args: [now - 1000, 'alice', puzzleId],
      });
      await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
        date,
        puzzleId,
        result: 'solved',
        durationMs: 1000,
        movesPlayed: 1,
        moves: USER_MOVES,
      });
    };
    await solve(dates[0]!);
    expect((await card()).rows).toHaveLength(1);
    await solve(dates[1]!);
    expect((await card()).rows).toHaveLength(0);
  });

  it('cleans a stale game-mistake card answered on the regular review page after plan sync', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    const puzzleId = 'gm:chesscom:game-3:12';
    const live = 'gm:chesscom:game-3:14';
    await addPuzzle(db, puzzleId, 1500, 'fork');
    await addPuzzle(db, live, 1500, 'fork');
    await addReviewCard(db, 'alice', puzzleId, now - 1000, now);
    await addReviewCard(db, 'alice', live, now - 1000, now);
    await db.execute({
      sql: `INSERT INTO game_mistake_puzzles
              (id, user_id, source, source_game_id, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
            VALUES ('gmp-live', 'alice', 'chesscom', 'game-3', 14, 'blunder', 'Qh5', 'd1h5', 'a1a2', 'fen', ?, ?)`,
      args: [live, now],
    });
    await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    await db.execute({
      sql: 'DELETE FROM daily_plan_items WHERE user_id = ? AND plan_date = ?',
      args: ['alice', DATE],
    });
    await db.execute({
      sql: `INSERT INTO daily_plan_items (user_id, plan_date, position, kind, puzzle_id)
            VALUES (?, ?, 0, 'reviewMistake', ?), (?, ?, 1, 'reviewMistake', ?)`,
      args: ['alice', DATE, puzzleId, 'alice', DATE, live],
    });
    const cards = async () =>
      (
        await db.execute({
          sql: 'SELECT puzzle_id FROM review_cards WHERE user_id = ? ORDER BY puzzle_id',
          args: ['alice'],
        })
      ).rows.map(row => row.puzzle_id);
    for (const id of [puzzleId, live])
      await postJson<unknown>(app, cookie, '/api/review/attempts', {
        puzzleId: id,
        durationMs: 500,
        result: 'solved',
        movesPlayed: 1,
        moves: USER_MOVES,
      });
    expect(await cards()).toEqual([puzzleId, live]);

    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.items.filter(item => item.completed).map(item => item.puzzleId)).toEqual([puzzleId, live]);
    expect(await cards()).toEqual([live]);
  });

  it('validates daily hanging answers, records completion once, and keeps answers server-side', async () => {
    const { app, db, cookie } = await setup();
    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    const item = plan.items.find(candidate => candidate.kind === 'hanging')!;
    await db.execute({
      sql: `UPDATE daily_plan_items SET completed_at = ?, result = 'solved'
            WHERE user_id = 'alice' AND plan_date = ? AND kind != 'hanging'`,
      args: [Date.now(), DATE],
    });
    const wrongAnswer: HangingAnswer =
      item.hangingType === 'oneMoveBlunder'
        ? { kind: 'moves', moves: ['a1a2', 'h1g1'] }
        : { kind: 'moves', moves: ['a1b2', 'h1g1'] };
    const next = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    expect(next.puzzle?.kind).toBe('hanging');
    expect(next.puzzle?.hanging?.id).toBe(item.puzzleId);
    expect(next.puzzle?.hanging).not.toHaveProperty('answer');

    const exerciseRes = await app.request(
      `http://localhost/api/daily-plan/hanging-attempts`,
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: DATE,
          exerciseId: item.puzzleId,
          answer: wrongAnswer,
        }),
      }),
    );
    expect(exerciseRes.status).toBe(200);
    expect(await jsonOf<{ correct: boolean }>(exerciseRes)).toEqual({ correct: false });

    const correct = await postJson<{ correct: boolean; plan: DailyPlanSummary }>(
      app,
      cookie,
      '/api/daily-plan/hanging-attempts',
      { date: DATE, exerciseId: item.puzzleId, answer: answerFor(item.hangingType!) },
    );
    expect(correct.correct).toBe(true);
    expect(correct.plan.counts.hanging.completed).toBe(1);

    const duplicate = await app.request(
      'http://localhost/api/daily-plan/hanging-attempts',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: DATE,
          exerciseId: item.puzzleId,
          answer: answerFor(item.hangingType!),
        }),
      }),
    );
    expect(duplicate.status).toBe(409);
  });

  it('allows giving up a daily hanging exercise, reveals the answer, and records a failed result once', async () => {
    const { app, db, cookie } = await setup();
    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    const item = plan.items.find(candidate => candidate.kind === 'hanging')!;
    await db.execute({
      sql: `UPDATE daily_plan_items SET completed_at = ?, result = 'solved'
            WHERE user_id = 'alice' AND plan_date = ? AND kind != 'hanging'`,
      args: [Date.now(), DATE],
    });

    const givenUp = await postJson<{
      correct: boolean;
      gaveUp?: boolean;
      answer?: HangingAnswer;
      plan: DailyPlanSummary;
    }>(app, cookie, '/api/daily-plan/hanging-attempts', {
      date: DATE,
      exerciseId: item.puzzleId,
      giveUp: true,
    });
    expect(givenUp.correct).toBe(false);
    expect(givenUp.gaveUp).toBe(true);
    expect(givenUp.answer).toEqual(answerFor(item.hangingType!));
    expect(givenUp.plan.counts.hanging).toMatchObject({ total: 5, completed: 1, solved: 0, failed: 1 });

    const rows = await db.execute({
      sql: `SELECT completed_at, result FROM daily_plan_items
            WHERE user_id = 'alice' AND plan_date = ? AND puzzle_id = ? AND kind = 'hanging'`,
      args: [DATE, item.puzzleId],
    });
    expect(String(rows.rows[0].result)).toBe('failed');
    expect(Number(rows.rows[0].completed_at)).toBeGreaterThan(0);

    const duplicate = await app.request(
      'http://localhost/api/daily-plan/hanging-attempts',
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: DATE, exerciseId: item.puzzleId, giveUp: true }),
      }),
    );
    expect(duplicate.status).toBe(409);
  });

  it('records one attempt per item, queues failures, syncs to Lichess and completes the plan', async () => {
    const { app, db, state, cookie } = await setup();
    const now = Date.now();
    await addReviewCard(db, 'alice', 'p1', now - 1000, now);

    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.counts.total).toBe(21);

    // Review item: solved, advances the review schedule and marks the plan done.
    const reviewNext = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    expect(reviewNext.puzzle?.id).toBe('p1');
    await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
      date: DATE,
      puzzleId: 'p1',
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: USER_MOVES,
    });
    const card = await db.execute(`SELECT * FROM review_cards WHERE user_id = 'alice' AND puzzle_id = 'p1'`);
    expect(Number(card.rows[0].due_at)).toBeGreaterThan(now + DAY_MS - 5000);
    expect(Number(card.rows[0].reps)).toBe(2);
    const reviewAttempts = await db.execute('SELECT COUNT(*) AS n FROM review_attempts');
    expect(Number(reviewAttempts.rows[0].n)).toBe(1);

    // First random rating puzzle: failed, becomes due for review immediately.
    let ratingNext = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    while (!ratingNext.done && ratingNext.puzzle?.kind !== 'rating') {
      if (ratingNext.puzzle?.kind === 'hanging') {
        await postJson<{ correct: boolean }>(app, cookie, '/api/daily-plan/hanging-attempts', {
          date: DATE,
          exerciseId: ratingNext.puzzle.id,
          answer: answerFor(ratingNext.puzzle.hanging!.type, ratingNext.puzzle.hanging!.fen),
        });
      } else {
        await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
          date: DATE,
          puzzleId: ratingNext.puzzle!.id,
          durationMs: 1200,
          result: 'solved',
          movesPlayed: 1,
          moves: USER_MOVES,
        });
      }
      ratingNext = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    }
    expect(ratingNext.puzzle?.kind).toBe('rating');
    expect(ratingNext.puzzle?.mode).toBe('normal');
    const failedPuzzleId = ratingNext.puzzle!.id;
    const failedSummary = await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
      date: DATE,
      puzzleId: failedPuzzleId,
      durationMs: 1500,
      result: 'failed',
      movesPlayed: 0,
      failedAtMove: 1,
      moves: [],
    });
    expect(failedSummary.counts.completed).toBeGreaterThanOrEqual(2);
    expect(failedSummary.counts.rating.failed).toBe(1);

    const queued = await db.execute({
      sql: 'SELECT * FROM review_cards WHERE user_id = ? AND puzzle_id = ?',
      args: ['alice', failedPuzzleId],
    });
    expect(queued.rows).toHaveLength(1);
    expect(String(queued.rows[0].last_result)).toBe('failed');
    expect(Number(queued.rows[0].due_at)).toBeLessThanOrEqual(Date.now());
    const dailyAttempt = await db.execute({
      sql: 'SELECT * FROM daily_plan_attempts WHERE user_id = ? AND puzzle_id = ?',
      args: ['alice', failedPuzzleId],
    });
    expect(dailyAttempt.rows).toHaveLength(1);
    expect(String(dailyAttempt.rows[0].kind)).toBe('rating');

    const duplicate = await app.request(
      `http://localhost/api/daily-plan/attempts`,
      authed(cookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: DATE,
          puzzleId: failedPuzzleId,
          durationMs: 1000,
          result: 'solved',
          movesPlayed: 1,
          moves: USER_MOVES,
        }),
      }),
    );
    expect(duplicate.status).toBe(409);

    // Exhaust the remaining items; hanging exercises are answered through their
    // own endpoint and do not submit results to Lichess.
    let calculationChecked = false;
    let blindChecked = false;
    for (let guard = 0; guard < 20; guard++) {
      const next = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
      if (next.done) break;
      if (next.puzzle!.kind === 'calculation') {
        calculationChecked = true;
        expect(next.puzzle!.mode).toBe('completeCalculation');
      }
      if (next.puzzle!.kind === 'blind') blindChecked = true;
      if (next.puzzle!.kind === 'hanging') {
        await postJson<{ correct: boolean }>(app, cookie, '/api/daily-plan/hanging-attempts', {
          date: DATE,
          exerciseId: next.puzzle!.id,
          answer: answerFor(next.puzzle!.hanging!.type, next.puzzle!.hanging!.fen),
        });
      } else {
        await postJson<DailyPlanSummary>(app, cookie, '/api/daily-plan/attempts', {
          date: DATE,
          puzzleId: next.puzzle!.id,
          durationMs: 1200,
          result: 'solved',
          movesPlayed: 1,
          moves: USER_MOVES,
        });
      }
    }
    expect(calculationChecked).toBe(true);
    expect(blindChecked).toBe(true);

    const finished = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    expect(finished.done).toBe(true);
    expect(finished.plan.counts).toMatchObject({
      total: 21,
      completed: 21,
      solved: 20,
      failed: 1,
      review: { total: 1, completed: 1, solved: 1, failed: 0 },
      rating: { total: 5, completed: 5, solved: 4, failed: 1 },
      calculation: { total: 5, completed: 5, solved: 5, failed: 0 },
      blind: { total: 5, completed: 5, solved: 5, failed: 0 },
      hanging: { total: 5, completed: 5, solved: 5, failed: 0 },
    });

    const skillTotals = await db.execute({
      sql: `SELECT module, skill_type, COUNT(*) AS games FROM app_rating_events
            WHERE user_id = 'alice' GROUP BY module, skill_type ORDER BY skill_type`,
    });
    expect(
      skillTotals.rows.map(row => [String(row.module), String(row.skill_type), Number(row.games)]),
    ).toEqual([
      ['dailyPlan', 'blindTactics', 5],
      ['dailyPlan', 'fullCalculation', 5],
      ['dailyPlan', 'hangingAfterMove', 2],
      ['dailyPlan', 'hangingAfterVariation', 2],
      ['dailyPlan', 'normalTactics', 6],
      ['dailyPlan', 'undefendedPieces', 1],
    ]);

    await waitForPendingSubmissionFlushes(db, 'alice');
    const submissions = await db.execute('SELECT status FROM lichess_submissions WHERE user_id = ?', [
      'alice',
    ]);
    expect(submissions.rows).toHaveLength(16);
    expect(submissions.rows.every(row => String(row.status) === 'sent')).toBe(true);
    expect(state.submissions).toBeGreaterThan(0);
  });

  it('returns deterministic plan state before a slow Lichess submission completes', async () => {
    const { app, db, state, cookie } = await setup();
    const now = Date.now();
    await addReviewCard(db, 'alice', 'p1', now - 1000, now);
    await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    const next = await getJson<DailyPlanNext>(app, cookie, `/api/daily-plan/next?date=${DATE}`);
    expect(next.puzzle?.id).toBe('p1');
    const gate = deferred();
    state.submissionGate = gate.promise;
    try {
      const response = await withTimeout(
        Promise.resolve(
          app.request(
            'http://localhost/api/daily-plan/attempts',
            authed(cookie, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                date: DATE,
                puzzleId: 'p1',
                durationMs: 1000,
                result: 'solved',
                movesPlayed: 1,
                moves: USER_MOVES,
              }),
            }),
          ),
        ),
        1500,
      );
      expect(response.status).toBe(200);
      const summary = await jsonOf<DailyPlanSummary>(response);
      expect(summary.counts).toMatchObject({ total: 21, completed: 1, solved: 1, failed: 0 });
      expect(summary.counts.review).toMatchObject({ total: 1, completed: 1, solved: 1, failed: 0 });

      const rows = await db.execute('SELECT status FROM lichess_submissions WHERE user_id = ?', ['alice']);
      expect(rows.rows.map(row => String(row.status))).toEqual(['pending']);

      gate.resolve();
      await waitForPendingSubmissionFlushes(db, 'alice');
      const sent = await db.execute('SELECT status FROM lichess_submissions WHERE user_id = ?', ['alice']);
      expect(sent.rows.map(row => String(row.status))).toEqual(['sent']);
      expect(state.submissions).toBe(1);
    } finally {
      gate.resolve();
      await waitForPendingSubmissionFlushes(db, 'alice');
    }
  });

  it('does not let another user attempt or see the plan', async () => {
    const { app, db, cookie } = await setup();
    const now = Date.now();
    await addReviewCard(db, 'alice', 'p1', now - 1000, now);
    const plan = await getJson<DailyPlan>(app, cookie, `/api/daily-plan/overview?date=${DATE}`);
    expect(plan.items[0].puzzleId).toBe('p1');

    await db.execute({
      sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: ['bob', 'Bob', now, now],
    });
    const bobCookie = `liu_session=${await createSession(db, 'bob', 60_000)}`;
    const res = await app.request(
      'http://localhost/api/daily-plan/attempts',
      authed(bobCookie, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: DATE,
          puzzleId: 'p1',
          durationMs: 1000,
          result: 'solved',
          movesPlayed: 1,
          moves: USER_MOVES,
        }),
      }),
    );
    expect(res.status).toBe(404);
  });
});

const answerFor = (type: HangingExerciseType, fen?: string): HangingAnswer => {
  if (type === 'oneMoveBlunder') {
    const g = new Chess(fen ?? 'r7/4k3/1n6/P7/Q7/8/8/4K3 w - - 0 1');
    const m = g.moves({ verbose: true })[0];
    g.move(m.san);
    const r = g.moves({ verbose: true })[0];
    return {
      kind: 'moves',
      moves: [m.from + m.to + (m.promotion ?? ''), r.from + r.to + (r.promotion ?? '')],
    };
  }
  return { kind: 'squares', squares: type === 'variationBlunder' ? ['a1', 'a2'] : ['a1'] };
};
