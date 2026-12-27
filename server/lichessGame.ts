import { Chess } from 'chess.js';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { LICHESS_GAME_TIMEOUT_MS } from './lichess.ts';

export const MAX_GAME_PGN_BYTES = 512_000;

export interface GamePgnCacheLimits {
  maxEntries: number;
  maxBytes: number;
  ttlMs: number;
}

// Bounded LRU + TTL cache. PGNs are immutable enough to keep for two weeks,
// while the entry/byte caps stop a busy instance from growing the table without
// bound.
export const GAME_PGN_CACHE_LIMITS: GamePgnCacheLimits = {
  maxEntries: 2_000,
  maxBytes: 64 * 1024 * 1024,
  ttlMs: 14 * 24 * 60 * 60 * 1000,
};

const GAME_ID_PATTERN = /^[A-Za-z0-9]{8}$/;
const GAME_PGN_UPSERT_CHUNK_SIZE = 100;
const textEncoder = new TextEncoder();

const utf8ByteLength = (text: string): number => textEncoder.encode(text).byteLength;

const isLichessGameId = (value: unknown): value is string =>
  typeof value === 'string' && GAME_ID_PATTERN.test(value);

const lichessGameId = (gameUrl: unknown): string | undefined => {
  if (typeof gameUrl !== 'string') return undefined;
  try {
    const url = new URL(gameUrl);
    if (url.protocol !== 'https:' || !['lichess.org', 'www.lichess.org'].includes(url.hostname))
      return undefined;
    const path = url.pathname.split('/').filter(Boolean);
    const id = path[0] === 'game' ? path[1] : path[0];
    return isLichessGameId(id) ? id : undefined;
  } catch {
    return undefined;
  }
};

export const isValidGamePgn = (pgn: unknown): pgn is string => {
  if (typeof pgn !== 'string' || pgn.trim().length === 0) return false;
  if (utf8ByteLength(pgn) > MAX_GAME_PGN_BYTES) return false;
  try {
    const chess = new Chess();
    chess.loadPgn(pgn, { strict: false });
    return chess.history().length > 0;
  } catch {
    return false;
  }
};

const readBoundedText = async (response: Response): Promise<string | undefined> => {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return utf8ByteLength(text) <= MAX_GAME_PGN_BYTES ? text : undefined;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_GAME_PGN_BYTES) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
};

export type LichessGamePgnResult = { pgn: string } | { error: string; status: 404 | 502 };

export interface GamePgnCacheEntry {
  gameId: string;
  pgn: string;
}

const resolveLimits = (overrides?: Partial<GamePgnCacheLimits>): GamePgnCacheLimits => {
  const merged = { ...GAME_PGN_CACHE_LIMITS, ...(overrides ?? {}) };
  return {
    maxEntries: Math.max(0, Math.floor(merged.maxEntries)),
    maxBytes: Math.max(0, Math.floor(merged.maxBytes)),
    ttlMs: Math.max(0, Math.floor(merged.ttlMs)),
  };
};

const readCachedGamePgn = async (db: Db, gameId: string, now: number): Promise<string | undefined> => {
  const res = await db.execute({
    sql: 'SELECT pgn, last_used_at FROM lichess_game_pgn_cache WHERE game_id = ?',
    args: [gameId],
  });
  const row = res.rows[0];
  if (!row) return undefined;
  const pgn = row.pgn == null ? undefined : String(row.pgn);
  const lastUsedAt = Number(row.last_used_at);
  if (
    !pgn ||
    !isValidGamePgn(pgn) ||
    !Number.isFinite(lastUsedAt) ||
    lastUsedAt < now - GAME_PGN_CACHE_LIMITS.ttlMs
  ) {
    await db
      .execute({ sql: 'DELETE FROM lichess_game_pgn_cache WHERE game_id = ?', args: [gameId] })
      .catch(() => {});
    return undefined;
  }
  await db
    .execute({
      sql: 'UPDATE lichess_game_pgn_cache SET last_used_at = ? WHERE game_id = ?',
      args: [now, gameId],
    })
    .catch(() => {});
  return pgn;
};

export async function pruneLichessGamePgnCache(
  db: Db,
  now = Date.now(),
  limits?: Partial<GamePgnCacheLimits>,
): Promise<void> {
  const resolved = resolveLimits(limits);
  await db.execute({
    sql: 'DELETE FROM lichess_game_pgn_cache WHERE last_used_at < ?',
    args: [now - resolved.ttlMs],
  });
  await db.execute({
    sql: `WITH ranked AS (
            SELECT game_id,
                   ROW_NUMBER() OVER (ORDER BY last_used_at DESC, game_id DESC) AS recency,
                   SUM(bytes) OVER (
                     ORDER BY last_used_at DESC, game_id DESC
                     ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                   ) AS kept_bytes
            FROM lichess_game_pgn_cache
          )
          DELETE FROM lichess_game_pgn_cache
          WHERE game_id IN (
            SELECT game_id FROM ranked WHERE recency > ? OR kept_bytes > ?
          )`,
    args: [resolved.maxEntries, resolved.maxBytes],
  });
}

export async function cacheLichessGamePgns(
  db: Db,
  entries: GamePgnCacheEntry[],
  now = Date.now(),
  limits?: Partial<GamePgnCacheLimits>,
): Promise<void> {
  const byId = new Map<string, GamePgnCacheEntry>();
  for (const entry of entries) {
    if (!isLichessGameId(entry.gameId) || !isValidGamePgn(entry.pgn)) continue;
    byId.set(entry.gameId, entry);
  }
  if (!byId.size) return;

  const values = [...byId.values()];
  const statements: { sql: string; args: (string | number)[] }[] = [];
  for (let i = 0; i < values.length; i += GAME_PGN_UPSERT_CHUNK_SIZE) {
    const chunk = values.slice(i, i + GAME_PGN_UPSERT_CHUNK_SIZE);
    statements.push({
      sql: `INSERT INTO lichess_game_pgn_cache (game_id, pgn, bytes, fetched_at, last_used_at)
            VALUES ${chunk.map(() => '(?, ?, ?, ?, ?)').join(', ')}
            ON CONFLICT (game_id) DO UPDATE SET
              pgn = excluded.pgn,
              bytes = excluded.bytes,
              fetched_at = excluded.fetched_at,
              last_used_at = excluded.last_used_at`,
      args: chunk.flatMap(entry => [entry.gameId, entry.pgn, utf8ByteLength(entry.pgn), now, now]),
    });
  }
  if (statements.length === 1) await db.execute(statements[0]!);
  else await db.batch(statements, 'write');
  await pruneLichessGamePgnCache(db, now, limits);
}

const loadGamePgn = async (
  db: Db,
  gameId: string,
  config: Config,
  fetchImpl: typeof fetch,
): Promise<LichessGamePgnResult> => {
  const now = Date.now();
  const cached = await readCachedGamePgn(db, gameId, now).catch(() => undefined);
  if (cached !== undefined) return { pgn: cached };
  try {
    const url = new URL(`/game/export/${gameId}`, config.lichessHost);
    url.searchParams.set('clocks', 'false');
    url.searchParams.set('evals', 'false');
    url.searchParams.set('opening', 'false');
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/x-chess-pgn' },
      redirect: 'error',
      signal: AbortSignal.timeout(LICHESS_GAME_TIMEOUT_MS),
    });
    if (!response.ok) return { error: 'Could not retrieve the full Lichess game', status: 502 };
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_GAME_PGN_BYTES)
      return { error: 'The Lichess game is too large to load', status: 502 };
    const pgn = await readBoundedText(response);
    if (pgn === undefined) return { error: 'The Lichess game is too large to load', status: 502 };
    if (isValidGamePgn(pgn)) {
      await cacheLichessGamePgns(db, [{ gameId, pgn }]).catch(err =>
        console.warn('Failed to cache Lichess game PGN', err),
      );
    }
    return { pgn };
  } catch {
    return { error: 'Could not retrieve the full Lichess game', status: 502 };
  }
};

const gamePgnInFlight = new Map<string, Promise<LichessGamePgnResult>>();

export async function fetchLichessGamePgn(
  db: Db,
  gameUrl: unknown,
  config: Config,
  fetchImpl: typeof fetch,
): Promise<LichessGamePgnResult> {
  const gameId = lichessGameId(gameUrl);
  if (!gameId) return { error: 'The full Lichess game is unavailable for this puzzle', status: 404 };
  const existing = gamePgnInFlight.get(gameId);
  if (existing) return existing;
  let pending: Promise<LichessGamePgnResult>;
  pending = loadGamePgn(db, gameId, config, fetchImpl).finally(() => {
    if (gamePgnInFlight.get(gameId) === pending) gamePgnInFlight.delete(gameId);
  });
  gamePgnInFlight.set(gameId, pending);
  return pending;
}
