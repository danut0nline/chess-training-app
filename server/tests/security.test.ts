// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createTestDb } from './helpers/testDb.ts';
import { encrypt, isValidEncryptionKey } from '../crypto.ts';
import { createSession } from '../sessions.ts';
import { validatePlayedMoves } from '../puzzleValidation.ts';
import { CSP_HEADER } from '../../shared/csp.ts';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

describe('SEC-02 / SEC-08 - configuration hardening', () => {
  it('throws in production when TOKEN_ENCRYPTION_KEY is missing', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', APP_URL: 'https://app.example' })).toThrow(
      /TOKEN_ENCRYPTION_KEY/,
    );
  });

  it('throws in production when TOKEN_ENCRYPTION_KEY is not 32 bytes of base64', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'production', APP_URL: 'https://app.example', TOKEN_ENCRYPTION_KEY: 'short' }),
    ).toThrow(/32-byte/);
  });

  it('throws in production when APP_URL is not https', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'production', APP_URL: 'http://app.example', TOKEN_ENCRYPTION_KEY: KEY }),
    ).toThrow(/https/);
  });

  it('falls back to the development key outside production', () => {
    const config = loadConfig({ APP_URL: 'http://localhost:8080' });
    expect(isValidEncryptionKey(config.tokenEncryptionKey)).toBe(true);
  });

  it('throws in production when DATABASE_URL is missing', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'production', APP_URL: 'https://app.example', TOKEN_ENCRYPTION_KEY: KEY }),
    ).toThrow(/DATABASE_URL/);
  });

  it('throws in production when DATABASE_URL points at a local file', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        APP_URL: 'https://app.example',
        TOKEN_ENCRYPTION_KEY: KEY,
        DATABASE_URL: 'file:local.db',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('accepts a Postgres database URL in production', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      APP_URL: 'https://app.example',
      TOKEN_ENCRYPTION_KEY: KEY,
      DATABASE_URL: 'postgresql://user:pass@example.neon.tech/db?sslmode=require',
    });
    expect(config.databaseUrl).toBe('postgresql://user:pass@example.neon.tech/db?sslmode=require');
  });
});

describe('SEC-09 - strict key derivation', () => {
  it('rejects a key that is not 32 bytes of base64', () => {
    expect(() => encrypt('secret', 'short-key')).toThrow(/32-byte/);
    expect(isValidEncryptionKey('short-key')).toBe(false);
    expect(isValidEncryptionKey(KEY)).toBe(true);
  });
});

const setup = async () => {
  const db = await createTestDb();
  await db.execute({
    sql: 'INSERT INTO puzzles (id, fen, moves, rating) VALUES (?, ?, ?, ?)',
    args: ['p1', 'rk6/8/8/8/8/8/8/6K1 w - - 0 1', 'a1a2 a8a7', 1200],
  });
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/token'))
      return Response.json({ access_token: 'token-abc', refresh_token: 'refresh-abc', expires_in: 3600 });
    if (url.endsWith('/api/account'))
      return Response.json({
        id: 'alice',
        username: 'Alice',
        perfs: { puzzle: { rating: 1500 } },
      });
    const batch = url.match(/\/api\/puzzle\/batch\/([^?]+)(?:\?|$)/);
    if (batch) {
      if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { solutions?: { id: string }[] };
        return Response.json({ rounds: (body.solutions ?? []).map(s => ({ id: s.id })) });
      }
      const nb = Number(new URL(url).searchParams.get('nb') ?? '1');
      const puzzles = Array.from({ length: Math.max(1, nb) }, (_, i) => ({
        game: { id: `game000${i + 1}`, pgn: '1. a3 a6' },
        puzzle: {
          id: `p${i + 1}`,
          initialPly: 0,
          solution: ['a7a6'],
          rating: 1500,
          themes: ['fork'],
          plays: 100,
        },
      }));
      return Response.json({ puzzles, glicko: { rating: 1500, deviation: 50 } });
    }
    return Response.json({ error: 'unexpected' }, { status: 500 });
  });
  const config = loadConfig({
    APP_URL: 'http://localhost:8080',
    TOKEN_ENCRYPTION_KEY: KEY,
    COOKIE_SECURE: 'false',
  });
  const app = createApp({ db, config, fetch: fetchMock as unknown as typeof fetch });
  return { app, db, config, fetchMock };
};

const authed = (cookie: string, init: RequestInit = {}): RequestInit => {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  headers.set('X-Requested-With', 'fetch');
  return { ...init, headers };
};

const postJson = (app: ReturnType<typeof createApp>, cookie: string, path: string, body: unknown) =>
  app.request(
    `http://localhost${path}`,
    authed(cookie, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

const loginCookie = async (app: ReturnType<typeof createApp>): Promise<string> => {
  const start = await startLogin(app);
  const callback = await finishLogin(app, start);
  return (callback.headers.get('set-cookie') ?? '').split(';')[0];
};

const startLogin = async (app: ReturnType<typeof createApp>, redirect?: string) => {
  const path =
    redirect === undefined ? '/api/auth/login' : `/api/auth/login?redirect=${encodeURIComponent(redirect)}`;
  return app.request(`http://localhost${path}`);
};

const finishLogin = async (app: ReturnType<typeof createApp>, start: Response) => {
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const stateCookie = (start.headers.get('set-cookie') ?? '').split(';')[0];
  return app.request(`http://localhost/api/auth/callback?code=abc&state=${state}`, {
    headers: { Cookie: stateCookie },
  });
};

const hangUntilAborted = (init?: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason ?? new DOMException('The operation was aborted', 'AbortError'));
    });
  });

const withDeadline = async <T>(promise: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const waitUntil = async (condition: () => boolean, message: string): Promise<void> => {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > 1_000) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

const auditEvents = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map(args => String(args[0]));

describe('SEC-04 - OAuth open redirect', () => {
  it('rejects an absolute redirect target and falls back to the app root', async () => {
    const { app, config } = await setup();
    const start = await startLogin(app, 'https://evil.example/phish');
    const callback = await finishLogin(app, start);
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe(config.appUrl);
  });

  it('rejects a protocol-relative redirect target', async () => {
    const { app, config } = await setup();
    const start = await startLogin(app, '//evil.example/phish');
    const callback = await finishLogin(app, start);
    expect(callback.headers.get('location')).toBe(config.appUrl);
  });

  it('allows a same-origin relative path', async () => {
    const { app } = await setup();
    const start = await startLogin(app, '/endpoint/woodpecker/sets');
    const callback = await finishLogin(app, start);
    expect(callback.headers.get('location')).toBe('/endpoint/woodpecker/sets');
  });
});

describe('SEC-19 - OAuth state bound to the user agent', () => {
  it('rejects a callback that does not present the state cookie', async () => {
    const { app } = await setup();
    const start = await startLogin(app);
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const res = await app.request(`http://localhost/api/auth/callback?code=abc&state=${state}`);
    expect(res.status).toBe(400);
  });
});

describe('SEC-08 - logout is non-blocking and revokes best effort', () => {
  it('returns promptly while Lichess token revocation hangs and clears all sessions immediately', async () => {
    const { app, db, config, fetchMock } = await setup();
    const cookie = await loginCookie(app);
    const secondCookie = `liu_session=${await createSession(db, 'alice', config.sessionTtlMs)}`;

    const controller = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => controller.signal);
    const auditSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const callsBefore = fetchMock.mock.calls.length;
    fetchMock.mockImplementationOnce((_input, init) => {
      expect(init?.method).toBe('DELETE');
      return hangUntilAborted(init);
    });
    try {
      const out = await withDeadline(
        Promise.resolve(app.request('http://localhost/api/auth/logout', authed(cookie, { method: 'POST' }))),
        2_000,
        'logout waited for Lichess token revocation',
      );
      expect(out.status).toBe(200);
      expect(out.headers.get('set-cookie')).toContain('liu_session=');

      const me = await app.request('http://localhost/api/auth/me', authed(cookie));
      expect(me.status).toBe(401);
      const otherMe = await app.request('http://localhost/api/auth/me', authed(secondCookie));
      expect(otherMe.status).toBe(401);

      await waitUntil(
        () => fetchMock.mock.calls.length > callsBefore,
        'logout did not attempt token revocation',
      );
      const deleteCall = fetchMock.mock.calls[callsBefore]!;
      expect(String(deleteCall[0])).toContain('/api/token');
      expect((deleteCall[1] as RequestInit).method).toBe('DELETE');

      controller.abort();
      await waitUntil(
        () => auditEvents(auditSpy).some(line => line.includes('token_revocation_failed')),
        'token revocation failure was not audited',
      );
    } finally {
      timeoutSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });
});

describe('OAuth callback timeouts', () => {
  it('returns 502 when the token exchange times out', async () => {
    const { app, fetchMock } = await setup();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(25));
    const auditSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    fetchMock.mockImplementationOnce((_input, init) => hangUntilAborted(init));
    try {
      const start = await startLogin(app);
      const callback = await finishLogin(app, start);
      expect(callback.status).toBe(502);
      expect(await callback.text()).toBe('Token exchange failed');
      expect(auditEvents(auditSpy).some(line => line.includes('oauth_token_exchange_failed'))).toBe(true);
    } finally {
      timeoutSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it('returns 502 when the account fetch times out', async () => {
    const { app, fetchMock } = await setup();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(25));
    const auditSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    fetchMock
      .mockImplementationOnce(() =>
        Promise.resolve(
          Response.json({ access_token: 'token-abc', refresh_token: 'refresh-abc', expires_in: 3600 }),
        ),
      )
      .mockImplementationOnce((_input, init) => hangUntilAborted(init));
    try {
      const start = await startLogin(app);
      const callback = await finishLogin(app, start);
      expect(callback.status).toBe(502);
      expect(await callback.text()).toBe('Failed to fetch Lichess account');
      expect(auditEvents(auditSpy).some(line => line.includes('oauth_account_failed'))).toBe(true);
    } finally {
      timeoutSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });
});

describe('SEC-18 - refresh token is not persisted', () => {
  it('stores a NULL refresh token', async () => {
    const { app, db } = await setup();
    const start = await startLogin(app);
    await finishLogin(app, start);
    const row = await db.execute({ sql: 'SELECT refresh_token FROM users WHERE id = ?', args: ['alice'] });
    expect(row.rows[0]?.refresh_token).toBeNull();
  });
});

describe('SEC-06 / SEC-15 - security headers and cache control', () => {
  it('sets security headers on every response', async () => {
    const { app } = await setup();
    const res = await app.request('http://localhost/api/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('content-security-policy')).toBe(CSP_HEADER);
    expect(CSP_HEADER).toContain("frame-ancestors 'none'");
  });

  it('marks API responses as no-store', async () => {
    const { app } = await setup();
    const res = await app.request('http://localhost/api/health');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('SEC-11 - state-changing GETs require the CSRF header', () => {
  it('rejects the daily-plan overview without the fetch header', async () => {
    const { app } = await setup();
    const start = await startLogin(app);
    const callback = await finishLogin(app, start);
    const cookie = (callback.headers.get('set-cookie') ?? '').split(';')[0];
    const res = await app.request('http://localhost/api/daily-plan/overview?date=2026-12-19', {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(403);
  });
});

describe('SEC-07 - OAuth endpoints are rate limited', () => {
  it('throttles repeated unauthenticated login requests', async () => {
    const { app } = await setup();
    let lastStatus = 0;
    for (let i = 0; i < 31; i++) {
      lastStatus = (await app.request('http://localhost/api/auth/login')).status;
    }
    expect(lastStatus).toBe(429);
  });
});

describe('SEC-16 - played moves are verified against the solution', () => {
  it('accepts a complete correct solution and rejects forged move lists', () => {
    const solution = 'a1a2 a8a7';
    expect(validatePlayedMoves(solution, 'solved', ['a8a7'])).toBeUndefined();
    expect(validatePlayedMoves(solution, 'solved', [])).toBeDefined();
    expect(validatePlayedMoves(solution, 'solved', ['a1a2'])).toBeDefined();
    expect(validatePlayedMoves(solution, 'solved', ['a8a7', 'a8a7'])).toBeDefined();
  });

  it('accepts a failure only as a strict prefix with a matching failedAtMove', () => {
    const longSolution = 'a1a2 a8a7 b1b2 b8b7';
    expect(validatePlayedMoves(longSolution, 'failed', [])).toBeUndefined();
    expect(validatePlayedMoves(longSolution, 'failed', ['a8a7'], 2)).toBeUndefined();
    expect(validatePlayedMoves(longSolution, 'failed', ['a8a7'], 1)).toBeDefined();
    // A full solution cannot be reported as failed.
    expect(validatePlayedMoves('a1a2 a8a7', 'failed', ['a8a7'])).toBeDefined();
    // A wrong move in the prefix is rejected.
    expect(validatePlayedMoves(longSolution, 'failed', ['h2h4'])).toBeDefined();
  });

  const solveSession = async (app: ReturnType<typeof createApp>, cookie: string) => {
    const created = await postJson(app, cookie, '/api/solve/sessions', {
      selection: 'random',
      mode: 'normal',
    });
    const session = (await created.json()) as { id: string };
    const nextRes = await app.request(
      `http://localhost/api/solve/sessions/${session.id}/next`,
      authed(cookie),
    );
    const next = (await nextRes.json()) as { puzzle: { id: string } };
    return { sessionId: session.id, puzzleId: next.puzzle.id };
  };

  it('rejects a forged solved attempt on the solve API and records the real one', async () => {
    const { app } = await setup();
    const cookie = await loginCookie(app);
    const { sessionId, puzzleId } = await solveSession(app, cookie);

    const forged = await postJson(app, cookie, `/api/solve/sessions/${sessionId}/attempts`, {
      puzzleId,
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: [],
    });
    expect(forged.status).toBe(422);

    const real = await postJson(app, cookie, `/api/solve/sessions/${sessionId}/attempts`, {
      puzzleId,
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: ['a7a6'],
    });
    expect(real.status).toBe(200);
  });

  it('rejects a forged attempt on the woodpecker API', async () => {
    const { app } = await setup();
    const cookie = await loginCookie(app);
    const created = await postJson(app, cookie, '/api/woodpecker/sets', {
      name: 'Validation',
      themes: [],
      ratingMin: 0,
      ratingMax: 4000,
      puzzleCount: 1,
      repetitions: 1,
    });
    const set = (await created.json()) as { id: string };
    const runRes = await app.request(
      `http://localhost/api/woodpecker/sets/${set.id}/runs`,
      authed(cookie, { method: 'POST' }),
    );
    const run = (await runRes.json()) as { id: string };
    const nextRes = await app.request(`http://localhost/api/woodpecker/runs/${run.id}/next`, authed(cookie));
    const next = (await nextRes.json()) as { puzzle: { id: string; round: number } };

    const forged = await postJson(app, cookie, `/api/woodpecker/runs/${run.id}/attempts`, {
      puzzleId: next.puzzle.id,
      round: next.puzzle.round,
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: [],
    });
    expect(forged.status).toBe(422);

    const real = await postJson(app, cookie, `/api/woodpecker/runs/${run.id}/attempts`, {
      puzzleId: next.puzzle.id,
      round: next.puzzle.round,
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: ['a7a6'],
    });
    expect(real.status).toBe(200);
  });

  it('rejects a forged attempt on the review API', async () => {
    const { app, db } = await setup();
    const cookie = await loginCookie(app);
    await db.execute({
      sql: `INSERT INTO review_cards (user_id, puzzle_id, due_at, created_at) VALUES ('alice', 'p1', 0, ?)`,
      args: [Date.now()],
    });

    const forged = await postJson(app, cookie, '/api/review/attempts', {
      puzzleId: 'p1',
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: [],
    });
    expect(forged.status).toBe(422);

    const real = await postJson(app, cookie, '/api/review/attempts', {
      puzzleId: 'p1',
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: ['a8a7'],
    });
    expect(real.status).toBe(200);
  });

  it('rejects a forged attempt on the daily plan API', async () => {
    const { app, db } = await setup();
    const cookie = await loginCookie(app);
    await db.execute({
      sql: `INSERT INTO review_cards (user_id, puzzle_id, due_at, created_at) VALUES ('alice', 'p1', 0, ?)`,
      args: [Date.now()],
    });
    const overview = await app.request(
      'http://localhost/api/daily-plan/overview?date=2026-12-19',
      authed(cookie),
    );
    expect(overview.status).toBe(200);

    const forged = await postJson(app, cookie, '/api/daily-plan/attempts', {
      date: '2026-12-19',
      puzzleId: 'p1',
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: [],
    });
    expect(forged.status).toBe(422);

    const real = await postJson(app, cookie, '/api/daily-plan/attempts', {
      date: '2026-12-19',
      puzzleId: 'p1',
      durationMs: 1000,
      result: 'solved',
      movesPlayed: 1,
      moves: ['a7a6'],
    });
    expect(real.status).toBe(200);
  });
});
