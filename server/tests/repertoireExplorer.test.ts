// @vitest-environment node
import { Chess } from 'chess.js';
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.ts';
import { RepertoireExplorer } from '../repertoireExplorer.ts';

describe('repertoire explorer', () => {
  it('uses the fixed public origin, validates legal statistics, and caches position results', async () => {
    const execute = vi.fn(async () => ({ rows: [{ cooldown_until: 0 }] }));
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://explorer.lichess.org');
      expect(url.pathname).toBe('/lichess');
      expect(url.searchParams.get('fen')).toBe(new Chess().fen());
      return Response.json({
        white: 10,
        draws: 5,
        black: 5,
        moves: [{ uci: 'e2e4', white: 5, draws: 0, black: 0 }],
      });
    });
    const explorer = new RepertoireExplorer(
      { execute } as unknown as Db,
      'token',
      fetch as typeof globalThis.fetch,
    );
    expect(await explorer.lookup(new Chess().fen(), Date.now() + 5000)).toEqual({
      sample: 20,
      moves: [{ uci: 'e2e4', games: 5 }],
    });
    await explorer.lookup(new Chess().fen(), Date.now() + 5000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('persists 429 cooldown and permits explicit retries only after it expires', async () => {
    let cooldown = 0;
    const execute = vi.fn(async (statement: string | { sql: string; args: number[] }) => {
      if (typeof statement !== 'string' && statement.sql.startsWith('UPDATE')) cooldown = statement.args[0]!;
      return { rows: [{ cooldown_until: cooldown }] };
    });
    const fetch = vi.fn(async () => new Response('', { status: 429, headers: { 'Retry-After': '1' } }));
    const board = new Chess();
    board.move('d4');
    const explorer = new RepertoireExplorer(
      { execute } as unknown as Db,
      'token',
      fetch as typeof globalThis.fetch,
    );
    await expect(explorer.lookup(board.fen(), Date.now() + 5000)).rejects.toThrow('rate limit');
    expect(cooldown).toBeGreaterThanOrEqual(Date.now() + 59000);
    await expect(explorer.lookup(board.fen(), Date.now() + 5000)).rejects.toThrow('cooldown');
    expect(fetch).toHaveBeenCalledTimes(1);
    cooldown = 0;
    await expect(explorer.lookup(board.fen(), Date.now() + 5000)).rejects.toThrow('rate limit');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
