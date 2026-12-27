import { Chess } from 'chess.js';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { LICHESS_BATCH_TIMEOUT_MS, lichessApiFetch } from './lichess.ts';
import { themesForPuzzles } from './puzzles.ts';
import type { PuzzleRow } from './puzzles.ts';
import { recordBatchRefreshHint, type BatchRefreshHint } from './batchRefreshContext.ts';
import { cacheLichessGamePgns, type GamePgnCacheEntry } from './lichessGame.ts';
import type { WoodpeckerDifficulty } from '../shared/woodpecker.ts';

export interface PuzzlePayload extends PuzzleRow {
  popularity: number | null;
  plays: number | null;
  gameUrl: string | null;
  openingTags: string | null;
  themes: string[];
}

export interface BatchPuzzleGame {
  id?: string;
  pgn?: string;
  players?: Array<{ color?: string; rating?: number; name?: string; id?: string }>;
  rated?: boolean;
  clock?: string;
  perf?: { key?: string; name?: string };
}

export interface BatchPuzzlePuzzle {
  id?: string;
  initialPly?: number;
  rating?: number;
  solution?: string[];
  themes?: string[];
  plays?: number;
}

export interface BatchPuzzleAndGame {
  game?: BatchPuzzleGame;
  puzzle?: BatchPuzzlePuzzle;
}

export interface PuzzleBatchResponse {
  puzzles?: BatchPuzzleAndGame[];
  glicko?: { rating?: number; deviation?: number; provisional?: boolean };
}

export type BatchDifficulty = WoodpeckerDifficulty;

export interface PuzzleBatchOptions {
  angle: string;
  nb: number;
  difficulty?: BatchDifficulty;
  excludeIds?: string[];
}

export interface BatchRefreshSummary {
  refreshed: number;
  skipped: number;
  failed: number;
}

interface NormalizedBatchOptions {
  angle: string;
  nb: number;
  difficulty: string;
  requestDifficulty?: BatchDifficulty;
  excludeIds: string[];
}

interface BatchCacheRow {
  id: string;
  fen: string;
  moves: string;
  rating: number;
  rating_deviation: number | null;
  popularity: number | null;
  plays: number | null;
  game_url: string | null;
  opening_tags: string | null;
}

const REFRESH_LOCK_MS = 30_000;
const REFRESH_COOLDOWN_MS = 30_000;
// Lichess returns at most 50 puzzles per batch call; larger requests are split.
const LICHESS_BATCH_MAX_NB = 50;
const MAX_BATCH_NB = 500;

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const asStringArray = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every(v => typeof v === 'string') ? (value as string[]) : undefined;

const uciOf = (move: { from: string; to: string; promotion?: string }): string =>
  move.from + move.to + (move.promotion ?? '');

// Replays a Lichess game PGN to the puzzle start and builds the stored puzzle
// shape (FEN before setup move, moves = setup move + solution).
export function mapBatchPuzzle(entry: unknown): PuzzlePayload | undefined {
  const rec = asRecord(entry);
  const game = asRecord(rec?.game);
  const puzzle = asRecord(rec?.puzzle);
  const id = asString(puzzle?.id);
  const pgn = asString(game?.pgn);
  const initialPly = asNumber(puzzle?.initialPly);
  const solution = asStringArray(puzzle?.solution);
  const rating = asNumber(puzzle?.rating);
  const themes = asStringArray(puzzle?.themes);
  const plays = asNumber(puzzle?.plays);
  const gameId = asString(game?.id);
  if (!id || !pgn || initialPly === undefined || !solution || solution.length === 0 || rating === undefined)
    return undefined;
  if (!Number.isInteger(initialPly) || initialPly < 0) return undefined;

  const chess = new Chess();
  try {
    chess.loadPgn(pgn, { strict: false });
  } catch {
    return undefined;
  }
  const history = chess.history({ verbose: true });
  if (initialPly >= history.length) return undefined;

  const replay = new Chess();
  for (let i = 0; i < initialPly; i++) {
    const m = history[i];
    const played = replay.move({ from: m.from, to: m.to, promotion: m.promotion });
    if (!played) return undefined;
  }
  const fen = replay.fen();
  const setupMove = uciOf(history[initialPly]);
  const moves = [setupMove, ...solution].join(' ');

  return {
    id,
    fen,
    moves,
    rating: Math.round(rating),
    ratingDeviation: 0,
    popularity: null,
    plays: plays === undefined ? null : Math.round(plays),
    gameUrl: gameId ? `https://lichess.org/${gameId}` : null,
    openingTags: null,
    themes: themes ?? [],
  };
}

export function parsePuzzlePayload(value: unknown): PuzzlePayload | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const id = asString(rec.id);
  const fen = asString(rec.fen);
  const moves = asString(rec.moves);
  const rating = asNumber(rec.rating);
  if (!id || !fen || !moves || rating === undefined) return undefined;
  const themes = asStringArray(rec.themes) ?? [];
  return {
    id,
    fen,
    moves,
    rating: Math.round(rating),
    ratingDeviation: Math.round(asNumber(rec.ratingDeviation) ?? 0),
    popularity: asNumber(rec.popularity) ?? null,
    plays: asNumber(rec.plays) ?? null,
    gameUrl: asString(rec.gameUrl) ?? null,
    openingTags: asString(rec.openingTags) ?? null,
    themes,
  };
}

export function encodePuzzlePayload(payload: PuzzlePayload): string {
  return JSON.stringify(payload);
}

const normalizeOptions = (opts: PuzzleBatchOptions): NormalizedBatchOptions => ({
  angle: (opts.angle || 'mix').trim() || 'mix',
  nb: Math.max(1, Math.min(MAX_BATCH_NB, Math.floor(Number.isFinite(opts.nb) ? opts.nb : 1))),
  difficulty: opts.difficulty ?? 'normal',
  ...(opts.difficulty === undefined ? {} : { requestDifficulty: opts.difficulty }),
  excludeIds: [...new Set((opts.excludeIds ?? []).filter(Boolean))],
});

const chunksOf = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
};

const placeholders = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

const shuffleInPlace = <T>(items: T[]): T[] => {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
};

// Keep multi-row statements bounded well below Postgres' parameter limit while
// avoiding one statement per puzzle or per theme.
const PUZZLE_UPSERT_CHUNK_SIZE = 100;
const THEME_INSERT_CHUNK_SIZE = 500;
const CACHE_UPSERT_CHUNK_SIZE = 200;

type Statement = { sql: string; args: (string | number | null)[] };

// Collapse duplicate ids the same way the old sequential upserts behaved: the
// last row wins for mutable fields, nullable metadata keeps the earlier value
// via COALESCE, and themes from every occurrence are kept.
const uniquePuzzlePayloads = (payloads: PuzzlePayload[]): PuzzlePayload[] => {
  const byId = new Map<string, PuzzlePayload>();
  for (const payload of payloads) {
    const existing = byId.get(payload.id);
    if (existing) {
      byId.set(payload.id, {
        ...payload,
        popularity: payload.popularity ?? existing.popularity,
        plays: payload.plays ?? existing.plays,
        gameUrl: payload.gameUrl ?? existing.gameUrl,
        openingTags: payload.openingTags ?? existing.openingTags,
        themes: [...new Set([...existing.themes, ...payload.themes])],
      });
    } else {
      byId.set(payload.id, { ...payload, themes: [...new Set(payload.themes)] });
    }
  }
  return [...byId.values()];
};

const buildPuzzleUpsertStatements = (payloads: PuzzlePayload[]): Statement[] => {
  const statements: Statement[] = [];
  if (!payloads.length) return statements;
  const deduped = uniquePuzzlePayloads(payloads);

  for (const chunk of chunksOf(deduped, PUZZLE_UPSERT_CHUNK_SIZE)) {
    statements.push({
      sql: `INSERT INTO puzzles (id, fen, moves, rating, rating_deviation, popularity, plays, game_url, opening_tags)
            VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
            ON CONFLICT (id) DO UPDATE SET
              fen = excluded.fen,
              moves = excluded.moves,
              rating = excluded.rating,
              rating_deviation = excluded.rating_deviation,
              popularity = COALESCE(excluded.popularity, puzzles.popularity),
              plays = COALESCE(excluded.plays, puzzles.plays),
              game_url = COALESCE(excluded.game_url, puzzles.game_url),
              opening_tags = COALESCE(excluded.opening_tags, puzzles.opening_tags)`,
      args: chunk.flatMap(payload => [
        payload.id,
        payload.fen,
        payload.moves,
        payload.rating,
        payload.ratingDeviation,
        payload.popularity,
        payload.plays,
        payload.gameUrl,
        payload.openingTags,
      ]),
    });
  }

  const themePairs: [string, string][] = [];
  const seenThemes = new Set<string>();
  for (const payload of deduped) {
    for (const theme of payload.themes) {
      const key = `${payload.id}\u0000${theme}`;
      if (seenThemes.has(key)) continue;
      seenThemes.add(key);
      themePairs.push([payload.id, theme]);
    }
  }
  for (const chunk of chunksOf(themePairs, THEME_INSERT_CHUNK_SIZE)) {
    statements.push({
      sql: `INSERT INTO puzzle_themes (puzzle_id, theme)
            VALUES ${chunk.map(() => '(?, ?)').join(', ')}
            ON CONFLICT (puzzle_id, theme) DO NOTHING`,
      args: chunk.flatMap(([puzzleId, theme]) => [puzzleId, theme]),
    });
  }
  return statements;
};

export async function upsertPlayedPuzzle(db: Db, payload: PuzzlePayload): Promise<void> {
  await upsertPuzzlePayloads(db, [payload]);
}

export async function upsertPuzzlePayloads(db: Db, payloads: PuzzlePayload[]): Promise<void> {
  if (!payloads.length) return;
  await db.batch(buildPuzzleUpsertStatements(payloads), 'write');
}

// Returns the set of puzzle ids the user has already submitted an attempt for
// in any training module. Used to keep played puzzles out of the batch cache.
export async function playedPuzzleIds(db: Db, userId: string, puzzleIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(puzzleIds.filter(Boolean))];
  const played = new Set<string>();
  if (!ids.length) return played;

  for (const chunk of chunksOf(ids, 500)) {
    const ph = placeholders(chunk.length);
    const queries: { sql: string; args: (string | number)[] }[] = [
      {
        sql: `SELECT DISTINCT a.puzzle_id FROM attempts a
              JOIN runs r ON r.id = a.run_id
              WHERE r.user_id = ? AND a.puzzle_id IN (${ph})`,
        args: [userId, ...chunk],
      },
      {
        sql: `SELECT DISTINCT puzzle_id FROM review_attempts WHERE user_id = ? AND puzzle_id IN (${ph})`,
        args: [userId, ...chunk],
      },
      {
        sql: `SELECT DISTINCT puzzle_id FROM daily_plan_attempts WHERE user_id = ? AND puzzle_id IN (${ph})`,
        args: [userId, ...chunk],
      },
      {
        sql: `SELECT DISTINCT puzzle_id FROM solve_attempts WHERE user_id = ? AND puzzle_id IN (${ph})`,
        args: [userId, ...chunk],
      },
      {
        sql: `SELECT DISTINCT e.source_puzzle_id AS puzzle_id
              FROM hanging_exercises e
              JOIN hanging_runs r ON r.id = e.run_id
              LEFT JOIN hanging_attempts a ON a.exercise_id = e.id AND a.user_id = ?
              WHERE r.user_id = ? AND e.source_puzzle_id IN (${ph})
                AND (a.id IS NOT NULL OR e.solved_at IS NOT NULL OR e.gave_up_at IS NOT NULL)`,
        args: [userId, userId, ...chunk],
      },
      {
        sql: `SELECT DISTINCT h.source_puzzle_id AS puzzle_id
              FROM daily_plan_hanging_exercises h
              WHERE h.user_id = ? AND h.source_puzzle_id IN (${ph})
                AND (h.completed_at IS NOT NULL OR h.gave_up_at IS NOT NULL)`,
        args: [userId, ...chunk],
      },
      {
        sql: `SELECT DISTINCT e.source_puzzle_id AS puzzle_id
              FROM attacked_exercises e
              JOIN attacked_runs r ON r.id = e.run_id
              WHERE r.user_id = ? AND e.source_puzzle_id IN (${ph})
                AND (e.solved_at IS NOT NULL OR e.gave_up_at IS NOT NULL)`,
        args: [userId, ...chunk],
      },
    ];
    for (const query of queries) {
      const res = await db.execute(query);
      for (const row of res.rows) {
        if (row.puzzle_id != null) played.add(String(row.puzzle_id));
      }
    }
  }
  return played;
}

const readCachedBatchPuzzles = async (
  db: Db,
  userId: string,
  opts: NormalizedBatchOptions,
): Promise<PuzzlePayload[]> => {
  const exclude = new Set(opts.excludeIds);
  const res = await db.execute({
    sql: `SELECT p.id, p.fen, p.moves, p.rating, p.rating_deviation, p.popularity, p.plays,
                 p.game_url, p.opening_tags
          FROM lichess_batch_cache c
          JOIN puzzles p ON p.id = c.puzzle_id
          WHERE c.user_id = ? AND c.angle = ? AND c.difficulty = ?
          ORDER BY c.fetched_at DESC, c.puzzle_id`,
    args: [userId, opts.angle, opts.difficulty],
  });
  if (!res.rows.length) return [];

  const rows = res.rows as unknown as BatchCacheRow[];
  const candidateIds = rows.map(row => String(row.id)).filter(id => !exclude.has(id));
  const played = await playedPuzzleIds(db, userId, candidateIds);

  if (played.size) {
    for (const chunk of chunksOf([...played], 500)) {
      await db.execute({
        sql: `DELETE FROM lichess_batch_cache
              WHERE user_id = ? AND angle = ? AND difficulty = ?
                AND puzzle_id IN (${placeholders(chunk.length)})`,
        args: [userId, opts.angle, opts.difficulty, ...chunk],
      });
    }
  }

  const picked = shuffleInPlace(
    rows.filter(row => {
      const id = String(row.id);
      return !exclude.has(id) && !played.has(id);
    }),
  ).slice(0, opts.nb);
  if (!picked.length) return [];

  const themes = await themesForPuzzles(
    db,
    picked.map(row => String(row.id)),
  );
  return picked.map(row => {
    const id = String(row.id);
    return {
      id,
      fen: String(row.fen),
      moves: String(row.moves),
      rating: Number(row.rating),
      ratingDeviation: Number(row.rating_deviation ?? 0),
      popularity: row.popularity == null ? null : Number(row.popularity),
      plays: row.plays == null ? null : Number(row.plays),
      gameUrl: row.game_url == null ? null : String(row.game_url),
      openingTags: row.opening_tags == null ? null : String(row.opening_tags),
      themes: themes.get(id) ?? [],
    };
  });
};

const persistBatchToCache = async (
  db: Db,
  userId: string,
  opts: NormalizedBatchOptions,
  payloads: PuzzlePayload[],
  now: number,
): Promise<void> => {
  if (!payloads.length) return;
  // Persist every returned puzzle to the library, even if it is played,
  // duplicated across calls, or not selected for a set.
  const allPayloads = uniquePuzzlePayloads(payloads);
  const played = await playedPuzzleIds(
    db,
    userId,
    allPayloads.map(payload => payload.id),
  );
  const unplayed = allPayloads.filter(payload => !played.has(payload.id));
  const statements: Statement[] = buildPuzzleUpsertStatements(allPayloads);
  for (const chunk of chunksOf(unplayed, CACHE_UPSERT_CHUNK_SIZE)) {
    statements.push({
      sql: `INSERT INTO lichess_batch_cache (user_id, angle, difficulty, puzzle_id, fetched_at)
            VALUES ${chunk.map(() => '(?, ?, ?, ?, ?)').join(', ')}
            ON CONFLICT (user_id, angle, difficulty, puzzle_id) DO UPDATE SET
              fetched_at = excluded.fetched_at`,
      args: chunk.flatMap(payload => [userId, opts.angle, opts.difficulty, payload.id, now]),
    });
  }
  for (const chunk of chunksOf([...played], 500)) {
    statements.push({
      sql: `DELETE FROM lichess_batch_cache
            WHERE user_id = ? AND angle = ? AND difficulty = ?
              AND puzzle_id IN (${placeholders(chunk.length)})`,
      args: [userId, opts.angle, opts.difficulty, ...chunk],
    });
  }
  if (!statements.length) return;
  await db.batch(statements, 'write');
};

const fetchPuzzleBatchFromLichess = async (
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  opts: NormalizedBatchOptions,
): Promise<PuzzlePayload[]> => {
  const params = new URLSearchParams({ nb: String(opts.nb) });
  if (opts.requestDifficulty) params.set('difficulty', opts.requestDifficulty);
  const angle = encodeURIComponent(opts.angle);
  const res = await lichessApiFetch(
    db,
    config,
    userId,
    fetchImpl,
    `/api/puzzle/batch/${angle}?${params.toString()}`,
    { signal: AbortSignal.timeout(LICHESS_BATCH_TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`Lichess puzzle batch failed (${res.status})`);
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    throw new Error('Unexpected Lichess puzzle batch response');
  }
  const body = asRecord(raw);
  const puzzles = Array.isArray(body?.puzzles) ? body.puzzles : [];
  const out: PuzzlePayload[] = [];
  const gamePgns: GamePgnCacheEntry[] = [];
  for (const entry of puzzles) {
    const mapped = mapBatchPuzzle(entry);
    if (!mapped) continue;
    out.push(mapped);
    const rec = asRecord(entry);
    const game = asRecord(rec?.game);
    const gameId = asString(game?.id);
    const pgn = asString(game?.pgn);
    if (gameId && pgn) gamePgns.push({ gameId, pgn });
  }
  if (gamePgns.length) {
    await cacheLichessGamePgns(db, gamePgns).catch(err =>
      console.warn('Failed to cache Lichess batch game PGNs', err),
    );
  }
  return out;
};

// Fetches up to opts.nb unplayed, excluded-free puzzles using multiple Lichess
// batch calls when needed. Every mapped puzzle from every response is returned
// for persistence, including played, duplicate, and over-fetched candidates.
const fetchFreshPuzzlePayloads = async (
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  opts: NormalizedBatchOptions,
): Promise<PuzzlePayload[]> => {
  const exclude = new Set(opts.excludeIds);
  const seen = new Set<string>();
  const usefulIds = new Set<string>();
  const allFetched: PuzzlePayload[] = [];
  const maxCalls = Math.max(1, Math.ceil(opts.nb / LICHESS_BATCH_MAX_NB) * 3);
  for (let call = 0; call < maxCalls && usefulIds.size < opts.nb; call++) {
    const requestNb = Math.min(LICHESS_BATCH_MAX_NB, opts.nb - usefulIds.size);
    const fresh = await fetchPuzzleBatchFromLichess(db, config, userId, fetchImpl, {
      ...opts,
      nb: requestNb,
    });
    if (!fresh.length) break;
    allFetched.push(...fresh);

    const newIds: string[] = [];
    for (const payload of fresh) {
      if (seen.has(payload.id)) continue;
      seen.add(payload.id);
      newIds.push(payload.id);
    }
    if (!newIds.length) break;

    const played = await playedPuzzleIds(db, userId, newIds);
    let addedUseful = 0;
    for (const id of newIds) {
      if (exclude.has(id) || played.has(id) || usefulIds.has(id)) continue;
      usefulIds.add(id);
      addedUseful++;
    }
    if (addedUseful === 0 || fresh.length < requestNb) break;
  }
  return allFetched;
};

export async function fetchPuzzleBatch(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  opts: PuzzleBatchOptions,
): Promise<PuzzlePayload[]> {
  const normalized = normalizeOptions(opts);
  const cached = await readCachedBatchPuzzles(db, userId, normalized);
  if (cached.length >= normalized.nb) return cached;

  if (cached.length > 0 && normalized.nb <= LICHESS_BATCH_MAX_NB) {
    recordBatchRefreshHint({
      angle: normalized.angle,
      ...(normalized.requestDifficulty ? { difficulty: normalized.requestDifficulty } : {}),
      nb: normalized.nb,
    });
    return cached;
  }

  // Large requests (e.g. 100-puzzle sets) need their full remaining count now,
  // so top up a partial cache synchronously instead of returning a short set.
  const fetchOpts =
    cached.length > 0
      ? {
          ...normalized,
          nb: normalized.nb - cached.length,
          excludeIds: [...new Set([...normalized.excludeIds, ...cached.map(p => p.id)])],
        }
      : normalized;
  const fresh = await fetchFreshPuzzlePayloads(db, config, userId, fetchImpl, fetchOpts);
  await persistBatchToCache(db, userId, normalized, fresh, Date.now());
  return readCachedBatchPuzzles(db, userId, normalized);
}

const claimBatchRefresh = async (
  db: Db,
  userId: string,
  opts: NormalizedBatchOptions,
  now: number,
): Promise<boolean> => {
  const inFlightUntil = now + REFRESH_LOCK_MS;
  const cooldownStart = now - REFRESH_COOLDOWN_MS;
  const res = await db.execute({
    sql: `INSERT INTO lichess_batch_refresh (user_id, angle, difficulty, in_flight_until, last_refresh_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (user_id, angle, difficulty) DO UPDATE SET
            in_flight_until = excluded.in_flight_until,
            last_refresh_at = excluded.last_refresh_at
          WHERE lichess_batch_refresh.in_flight_until <= excluded.last_refresh_at
            AND lichess_batch_refresh.last_refresh_at <= ?
          RETURNING user_id`,
    args: [userId, opts.angle, opts.difficulty, inFlightUntil, now, cooldownStart],
  });
  return res.rows.length > 0;
};

const releaseBatchRefresh = async (db: Db, userId: string, opts: NormalizedBatchOptions): Promise<void> => {
  await db.execute({
    sql: `UPDATE lichess_batch_refresh
          SET in_flight_until = 0
          WHERE user_id = ? AND angle = ? AND difficulty = ?`,
    args: [userId, opts.angle, opts.difficulty],
  });
};

export async function refreshPuzzleBatchCache(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  hints: BatchRefreshHint[],
): Promise<BatchRefreshSummary> {
  const summary: BatchRefreshSummary = { refreshed: 0, skipped: 0, failed: 0 };
  for (const hint of hints) {
    const normalized = normalizeOptions({
      angle: hint.angle,
      nb: hint.nb,
      ...(hint.difficulty === undefined ? {} : { difficulty: hint.difficulty }),
    });
    const now = Date.now();
    if (!(await claimBatchRefresh(db, userId, normalized, now))) {
      summary.skipped++;
      continue;
    }
    try {
      const cached = await readCachedBatchPuzzles(db, userId, normalized);
      if (cached.length >= normalized.nb) {
        summary.skipped++;
        continue;
      }
      const fresh = await fetchFreshPuzzlePayloads(db, config, userId, fetchImpl, {
        ...normalized,
        nb: normalized.nb - cached.length,
        excludeIds: [...new Set([...normalized.excludeIds, ...cached.map(payload => payload.id)])],
      });
      await persistBatchToCache(db, userId, normalized, fresh, Date.now());
      summary.refreshed++;
    } catch (err) {
      summary.failed++;
      console.warn('Failed to refresh Lichess puzzle batch cache', err);
    } finally {
      await releaseBatchRefresh(db, userId, normalized).catch(() => {});
    }
  }
  return summary;
}
