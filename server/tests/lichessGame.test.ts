// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.ts';
import { encrypt } from '../crypto.ts';
import { LICHESS_GAME_TIMEOUT_MS } from '../lichess.ts';
import {
  MAX_GAME_PGN_BYTES,
  cacheLichessGamePgns,
  fetchLichessGamePgn,
  isValidGamePgn,
} from '../lichessGame.ts';
import { fetchPuzzleBatch } from '../lichessPuzzleBatch.ts';
import { createTestDb } from './helpers/testDb.ts';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

const config = () =>
  loadConfig({
    APP_URL: 'http://localhost:8080',
    TOKEN_ENCRYPTION_KEY: KEY,
    COOKIE_SECURE: 'false',
  });

const fetchUrl = (input: string | URL | Request): string => String(input);

describe('Lichess game PGN cache', () => {
  it('caches a fetched export and updates last_used_at on repeated requests', async () => {
    const db = await createTestDb();
    const fetchMock = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response('1. e4 e5 2. Nf3 Nc6 *', {
          headers: { 'Content-Type': 'application/x-chess-pgn' },
        }),
    );

    const first = await fetchLichessGamePgn(
      db,
      'https://lichess.org/abcd1234',
      config(),
      fetchMock as unknown as typeof fetch,
    );
    expect(first).toEqual({ pgn: '1. e4 e5 2. Nf3 Nc6 *' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(fetchUrl(url)).toBe(
      'https://lichess.org/game/export/abcd1234?clocks=false&evals=false&opening=false',
    );
    expect(init?.headers).toEqual({ Accept: 'application/x-chess-pgn' });

    const cachedRows = await db.execute(
      'SELECT game_id, pgn, bytes FROM lichess_game_pgn_cache WHERE game_id = ?',
      ['abcd1234'],
    );
    expect(cachedRows.rows[0]).toMatchObject({
      game_id: 'abcd1234',
      pgn: '1. e4 e5 2. Nf3 Nc6 *',
      bytes: new TextEncoder().encode('1. e4 e5 2. Nf3 Nc6 *').byteLength,
    });

    const second = await fetchLichessGamePgn(
      db,
      'https://lichess.org/game/abcd1234',
      config(),
      fetchMock as unknown as typeof fetch,
    );
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const invalid = await fetchLichessGamePgn(
      db,
      'https://evil.example/abcd1234',
      config(),
      fetchMock as unknown as typeof fetch,
    );
    expect(invalid).toEqual({
      error: 'The full Lichess game is unavailable for this puzzle',
      status: 404,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('single-flights concurrent misses for the same game', async () => {
    const db = await createTestDb();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let started!: () => void;
    const fetchStarted = new Promise<void>(resolve => {
      started = resolve;
    });
    const fetchMock = vi.fn(async () => {
      started();
      await gate;
      return new Response('1. e4 e5 *');
    });

    const first = fetchLichessGamePgn(
      db,
      'https://lichess.org/single01',
      config(),
      fetchMock as unknown as typeof fetch,
    );
    const second = fetchLichessGamePgn(
      db,
      'https://lichess.org/single01',
      config(),
      fetchMock as unknown as typeof fetch,
    );
    await fetchStarted;
    release();
    const [one, two] = await Promise.all([first, second]);
    expect(one).toEqual({ pgn: '1. e4 e5 *' });
    expect(two).toEqual(one);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('evicts least recently used entries by count, bytes, and TTL', async () => {
    const db = await createTestDb();
    const now = 1_800_000_000_000;
    const limits = { maxEntries: 2, maxBytes: 1_000_000, ttlMs: 60_000 };

    await cacheLichessGamePgns(db, [{ gameId: 'game0001', pgn: '1. e4 e5 *' }], now - 3000, limits);
    await cacheLichessGamePgns(db, [{ gameId: 'game0002', pgn: '1. d4 d5 *' }], now - 2000, limits);
    await cacheLichessGamePgns(db, [{ gameId: 'game0003', pgn: '1. c4 c5 *' }], now - 1000, limits);
    const byCount = await db.execute('SELECT game_id FROM lichess_game_pgn_cache ORDER BY game_id ASC');
    expect(byCount.rows.map(row => row.game_id)).toEqual(['game0002', 'game0003']);

    await db.execute('DELETE FROM lichess_game_pgn_cache');
    const byteLimits = { maxEntries: 10, maxBytes: 25, ttlMs: 60_000 };
    await cacheLichessGamePgns(db, [{ gameId: 'game0004', pgn: '1. e4 e5 *' }], now, byteLimits);
    await cacheLichessGamePgns(
      db,
      [{ gameId: 'game0005', pgn: '1. d4 d5 2. c4 e6 *' }],
      now + 10,
      byteLimits,
    );
    const byBytes = await db.execute('SELECT game_id FROM lichess_game_pgn_cache ORDER BY game_id ASC');
    expect(byBytes.rows.map(row => row.game_id)).toEqual(['game0005']);

    await db.execute('DELETE FROM lichess_game_pgn_cache');
    const ttlLimits = { maxEntries: 10, maxBytes: 1_000_000, ttlMs: 1000 };
    await cacheLichessGamePgns(db, [{ gameId: 'game0006', pgn: '1. Nf3 Nf6 *' }], now, ttlLimits);
    await cacheLichessGamePgns(db, [{ gameId: 'game0007', pgn: '1. b3 b6 *' }], now + 2000, ttlLimits);
    const byTtl = await db.execute('SELECT game_id FROM lichess_game_pgn_cache ORDER BY game_id ASC');
    expect(byTtl.rows.map(row => row.game_id)).toEqual(['game0007']);
  });

  it('reuses valid batch game PGNs without calling the export endpoint', async () => {
    const db = await createTestDb();
    const now = Date.now();
    await db.execute({
      sql: `INSERT INTO users (id, username, access_token, token_expires_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: ['alice', 'Alice', encrypt('token-abc', KEY), now + 3_600_000, now, now],
    });
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = fetchUrl(input);
      calls.push(url);
      if (url.includes('/api/puzzle/batch/')) {
        return Response.json({
          puzzles: [
            {
              game: { id: 'gameabcd', pgn: '1. e4 e5 2. Nf3 Nc6 *' },
              puzzle: {
                id: 'b1',
                initialPly: 0,
                solution: ['e7e5'],
                rating: 1500,
                themes: ['fork'],
                plays: 100,
              },
            },
          ],
        });
      }
      return Response.json({ error: 'unexpected' }, { status: 500 });
    });

    const batch = await fetchPuzzleBatch(db, config(), 'alice', fetchMock as unknown as typeof fetch, {
      angle: 'mix',
      nb: 1,
      difficulty: 'normal',
    });
    expect(batch.map(puzzle => puzzle.id)).toEqual(['b1']);
    expect(calls.some(url => url.includes('/api/puzzle/batch/'))).toBe(true);
    expect(calls.some(url => url.includes('/game/export/'))).toBe(false);

    const game = await fetchLichessGamePgn(
      db,
      'https://lichess.org/gameabcd',
      config(),
      fetchMock as unknown as typeof fetch,
    );
    expect(game).toEqual({ pgn: '1. e4 e5 2. Nf3 Nc6 *' });
    expect(calls.some(url => url.includes('/game/export/'))).toBe(false);
  });

  it('falls back to export when the cached PGN is invalid and ignores invalid batch PGNs', async () => {
    const db = await createTestDb();
    const now = Date.now();
    await db.execute({
      sql: `INSERT INTO lichess_game_pgn_cache (game_id, pgn, bytes, fetched_at, last_used_at)
            VALUES (?, ?, ?, ?, ?)`,
      args: ['badgame1', 'not a pgn', 9, now, now],
    });
    await cacheLichessGamePgns(db, [{ gameId: 'badgame2', pgn: 'not a pgn' }]);
    const ignored = await db.execute('SELECT COUNT(*) AS n FROM lichess_game_pgn_cache WHERE game_id = ?', [
      'badgame2',
    ]);
    expect(Number(ignored.rows[0]?.n)).toBe(0);
    expect(isValidGamePgn('not a pgn')).toBe(false);

    const fetchMock = vi.fn(async () => new Response('1. d4 d5 *'));
    const result = await fetchLichessGamePgn(
      db,
      'https://lichess.org/badgame1',
      config(),
      fetchMock as unknown as typeof fetch,
    );
    expect(result).toEqual({ pgn: '1. d4 d5 *' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const repaired = await db.execute('SELECT pgn FROM lichess_game_pgn_cache WHERE game_id = ?', [
      'badgame1',
    ]);
    expect(repaired.rows[0]?.pgn).toBe('1. d4 d5 *');
  });

  it('rejects oversized export responses and oversized batch PGNs without caching them', async () => {
    const db = await createTestDb();
    const fetchMock = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(MAX_GAME_PGN_BYTES + 1).fill(101));
              controller.close();
            },
          }),
        ),
    );
    const oversized = await fetchLichessGamePgn(
      db,
      'https://lichess.org/oversz01',
      config(),
      fetchMock as unknown as typeof fetch,
    );
    expect(oversized).toEqual({ error: 'The Lichess game is too large to load', status: 502 });

    const bigPgn = `1. e4 e5 *\n${'x'.repeat(MAX_GAME_PGN_BYTES)}`;
    await cacheLichessGamePgns(db, [{ gameId: 'biggame1', pgn: bigPgn }]);
    const rows = await db.execute('SELECT game_id FROM lichess_game_pgn_cache WHERE game_id IN (?, ?)', [
      'oversz01',
      'biggame1',
    ]);
    expect(rows.rows).toHaveLength(0);
  });

  it('aborts the export fetch with the 10 second timeout', async () => {
    const db = await createTestDb();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutCalls: number[] = [];
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms?: number) => {
      if (typeof ms === 'number') timeoutCalls.push(ms);
      return realTimeout(5);
    });
    try {
      const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const signal = init?.signal;
        return await new Promise<Response>((_, reject) => {
          const abort = () => reject(signal?.reason ?? new Error('aborted'));
          if (signal?.aborted) abort();
          else signal?.addEventListener('abort', abort, { once: true });
        });
      });
      const result = await fetchLichessGamePgn(
        db,
        'https://lichess.org/timeout1',
        config(),
        fetchMock as unknown as typeof fetch,
      );
      expect(result).toEqual({ error: 'Could not retrieve the full Lichess game', status: 502 });
      expect(timeoutCalls).toContain(LICHESS_GAME_TIMEOUT_MS);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const rows = await db.execute('SELECT COUNT(*) AS n FROM lichess_game_pgn_cache WHERE game_id = ?', [
        'timeout1',
      ]);
      expect(Number(rows.rows[0]?.n)).toBe(0);
    } finally {
      timeoutSpy.mockRestore();
    }
  });
});
