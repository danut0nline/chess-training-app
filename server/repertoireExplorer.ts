import { Chess } from 'chess.js';
import type { Db } from './db.ts';
import { STUDY_USER_AGENT } from './repertoireRemote.ts';
import { positionKey } from './repertoirePgn.ts';

export interface ExplorerMove {
  uci: string;
  games: number;
}

export interface ExplorerPosition {
  sample: number;
  moves: ExplorerMove[];
}

const cache = new Map<string, { expires: number; value: ExplorerPosition }>();
const MAX_CACHE = 256;
const MAX_BYTES = 64 * 1024;
const EXPLORER = 'https://explorer.lichess.org/lichess';

/** Explorer results contain only public, position-local aggregate statistics. */
export class RepertoireExplorer {
  readonly db: Db;
  readonly token: string;
  readonly fetchImpl: typeof fetch;
  constructor(db: Db, token: string, fetchImpl: typeof fetch) {
    this.db = db;
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  async lookup(fen: string, deadline: number): Promise<ExplorerPosition> {
    const key = positionKey(new Chess(fen).fen());
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    await this.db.execute('SELECT pg_advisory_lock(197, 0)');
    try {
      const state = await this.db.execute('SELECT cooldown_until FROM repertoire_remote_state WHERE id = 1');
      if (Number(state.rows[0]?.cooldown_until) > Date.now()) throw new Error('Lichess cooldown active');
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Explorer time limit reached');
      const url = new URL(EXPLORER);
      url.searchParams.set('fen', fen);
      url.searchParams.set('moves', '20');
      url.searchParams.set('variant', 'standard');
      url.searchParams.set('topGames', '0');
      url.searchParams.set('recentGames', '0');
      url.searchParams.set('speeds', 'rapid,classical');
      url.searchParams.set('ratings', '1600,1800,2000,2200,2500');
      const response = await this.fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${this.token}`,
          'User-Agent': STUDY_USER_AGENT,
          Accept: 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(remaining, 5000)),
      });
      if (response.status === 429) {
        const retry = response.headers.get('Retry-After');
        const delay =
          retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? '') - Date.now();
        await this.db.execute({
          sql: 'UPDATE repertoire_remote_state SET cooldown_until = ? WHERE id = 1',
          args: [Date.now() + Math.max(60000, Number.isFinite(delay) ? delay : 60000)],
        });
        await response.body?.cancel();
        throw new Error('Lichess rate limit; retry after cooldown');
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Explorer request failed (${response.status})`);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Empty explorer response');
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > MAX_BYTES) throw new Error('Explorer response exceeds limit');
          chunks.push(next.value);
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }
      const json: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!json || typeof json !== 'object') throw new Error('Invalid explorer response');
      const data = json as Record<string, unknown>;
      const count = (v: unknown): number => {
        if (!Number.isSafeInteger(v) || (v as number) < 0) throw new Error('Invalid explorer count');
        return v as number;
      };
      const sample = count(data.white) + count(data.draws) + count(data.black);
      if (!Number.isSafeInteger(sample) || !Array.isArray(data.moves) || data.moves.length > 20)
        throw new Error('Invalid explorer response');
      const moves: ExplorerMove[] = [];
      for (const raw of data.moves) {
        if (!raw || typeof raw !== 'object') throw new Error('Invalid explorer move');
        const item = raw as Record<string, unknown>;
        if (typeof item.uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(item.uci))
          throw new Error('Invalid explorer move');
        const board = new Chess(fen);
        try {
          board.move({ from: item.uci.slice(0, 2), to: item.uci.slice(2, 4), promotion: item.uci[4] });
        } catch {
          throw new Error('Illegal explorer move');
        }
        const games = count(item.white) + count(item.draws) + count(item.black);
        if (!Number.isSafeInteger(games) || games > sample || moves.some(m => m.uci === item.uci))
          throw new Error('Invalid explorer move count');
        moves.push({ uci: item.uci, games });
      }
      const value = { sample, moves };
      if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
      cache.set(key, { value, expires: Date.now() + 15 * 60 * 1000 });
      return value;
    } finally {
      await this.db.execute('SELECT pg_advisory_unlock(197, 0)');
    }
  }
}
