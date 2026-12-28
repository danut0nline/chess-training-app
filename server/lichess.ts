import type { Config } from './config.ts';
import { decrypt } from './crypto.ts';
import type { Db } from './db.ts';
import {
  isCacheStale,
  markCacheInvalidated,
  markCacheInvalidatedForPrefix,
  refreshCacheSync,
  triggerBackgroundRefresh,
  type CacheSnapshot,
} from './lichessCache.ts';
import type {
  LichessPuzzleActivity,
  PuzzleDashboard,
  PuzzlePerformance,
  PuzzleThemeDashboard,
} from '../shared/lichess.ts';

type FetchLike = typeof fetch;

// Every outbound Lichess request must be bounded so a stalled upstream cannot
// hold a route or a serverless function until the platform kills it.
export const LICHESS_DEFAULT_TIMEOUT_MS = 5_000;
export const LICHESS_BATCH_TIMEOUT_MS = 10_000;
export const LICHESS_GAME_TIMEOUT_MS = 10_000;
export const LICHESS_OAUTH_TIMEOUT_MS = 10_000;
export const LICHESS_REVOKE_TIMEOUT_MS = 3_000;

export class ReconnectError extends Error {
  constructor(
    message = 'Lichess authorization is missing or expired. Reconnect Lichess to grant puzzle:read and puzzle:write.',
  ) {
    super(message);
    this.name = 'ReconnectError';
  }
}

// Lichess access tokens are long-lived (about a year) and refresh tokens are
// not supported, so an expired or revoked token always requires re-login.
export async function getLichessToken(db: Db, config: Config, userId: string): Promise<string> {
  const res = await db.execute({
    sql: 'SELECT access_token, token_expires_at FROM users WHERE id = ?',
    args: [userId],
  });
  const row = res.rows[0];
  const accessEncrypted = row?.access_token == null ? undefined : String(row.access_token);
  if (!accessEncrypted) throw new ReconnectError();
  const expiresAt = row.token_expires_at == null ? Infinity : Number(row.token_expires_at);
  if (expiresAt <= Date.now()) throw new ReconnectError();
  try {
    return decrypt(accessEncrypted, config.tokenEncryptionKey);
  } catch {
    throw new ReconnectError();
  }
}

const fetchWithToken = async (
  config: Config,
  token: string,
  fetchImpl: FetchLike,
  path: string,
  init: RequestInit = {},
): Promise<Response> => {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  const signal = init.signal ?? AbortSignal.timeout(LICHESS_DEFAULT_TIMEOUT_MS);
  const res = await fetchImpl(`${config.lichessHost}${path}`, { ...init, headers, signal });
  if (res.status === 401 || res.status === 403) throw new ReconnectError();
  return res;
};

export async function lichessApiFetch(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const token = await getLichessToken(db, config, userId);
  return fetchWithToken(config, token, fetchImpl, path, init);
}

export async function fetchPuzzleDashboard(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
  days: number,
): Promise<PuzzleDashboard> {
  const res = await lichessApiFetch(db, config, userId, fetchImpl, `/api/puzzle/dashboard/${days}`);
  // Lichess returns 404 when the user has no puzzle activity in the period.
  if (res.status === 404)
    return {
      days,
      global: { nb: 0, firstWins: 0, replayWins: 0, puzzleRatingAvg: 0, performance: 0 },
      themes: {},
    };
  if (!res.ok) throw new Error(`Lichess dashboard request failed (${res.status})`);
  return parseDashboard(await res.json(), days);
}

const PUZZLE_ACTIVITY_FRESH_MS = 60_000;
const activityResource = (max: number): string => `activity:${max}`;

const fetchPuzzleActivityFromLichess = async (
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
  capped: number,
): Promise<LichessPuzzleActivity[]> => {
  const res = await lichessApiFetch(db, config, userId, fetchImpl, `/api/puzzle/activity?max=${capped}`, {
    headers: { Accept: 'application/x-ndjson' },
    signal: AbortSignal.timeout(LICHESS_BATCH_TIMEOUT_MS),
  });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Lichess puzzle activity request failed (${res.status})`);
  const text = await res.text();
  return parsePuzzleActivity(text);
};

const readCachedPuzzleActivity = async (
  db: Db,
  userId: string,
  max: number,
): Promise<CacheSnapshot<LichessPuzzleActivity[]>> => {
  const res = await db.execute({
    sql: `SELECT c.payload, c.fetched_at, l.invalidated_at
          FROM lichess_puzzle_activity c
          LEFT JOIN lichess_cache_leases l
            ON l.user_id = c.user_id AND l.resource = ?
          WHERE c.user_id = ? AND c.max = ?`,
    args: [activityResource(max), userId, max],
  });
  const row = res.rows[0];
  if (!row) return {};
  try {
    const parsed: unknown = JSON.parse(String(row.payload));
    if (!Array.isArray(parsed)) return {};
    return {
      value: parsed as LichessPuzzleActivity[],
      fetchedAt: Number(row.fetched_at),
      ...(row.invalidated_at == null ? {} : { invalidatedAt: Number(row.invalidated_at) }),
    };
  } catch {
    return {};
  }
};

// Puzzle activity is cached briefly (stale-while-revalidate) because the solve
// page loads it alongside local session state. Accepted submissions mark it
// stale so the next read serves the old list immediately and refreshes after a
// short debounce.
export async function fetchPuzzleActivity(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
  max = 20,
  options: { refresh?: boolean } = {},
): Promise<LichessPuzzleActivity[]> {
  const capped = Math.max(1, Math.min(200, Math.floor(max)));
  const resource = activityResource(capped);
  const task = async (): Promise<LichessPuzzleActivity[]> => {
    if (!options.refresh) {
      const current = await readCachedPuzzleActivity(db, userId, capped);
      if (current.value !== undefined && !isCacheStale(current, PUZZLE_ACTIVITY_FRESH_MS))
        return current.value;
    }
    const items = await fetchPuzzleActivityFromLichess(db, config, userId, fetchImpl, capped);
    await db.execute({
      sql: `INSERT INTO lichess_puzzle_activity (user_id, max, payload, fetched_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, max) DO UPDATE SET
              payload = excluded.payload,
              fetched_at = excluded.fetched_at`,
      args: [userId, capped, JSON.stringify(items), Date.now()],
    });
    return items;
  };
  const cached = await readCachedPuzzleActivity(db, userId, capped);
  if (cached.value !== undefined && !options.refresh) {
    if (!isCacheStale(cached, PUZZLE_ACTIVITY_FRESH_MS)) return cached.value;
    triggerBackgroundRefresh(db, userId, resource, task, err => {
      if (!(err instanceof ReconnectError)) console.warn('Failed to refresh Lichess puzzle activity', err);
    });
    return cached.value;
  }
  const result = await refreshCacheSync({
    db,
    userId,
    resource,
    force: options.refresh === true,
    readCached: () => readCachedPuzzleActivity(db, userId, capped),
    task,
  });
  return result.value ?? [];
}

export async function invalidatePuzzleActivity(db: Db, userId: string, now = Date.now()): Promise<void> {
  await db.execute({
    sql: `INSERT INTO lichess_cache_leases
            (user_id, resource, in_flight_until, last_refresh_at, invalidated_at)
          SELECT DISTINCT user_id, 'activity:' || max, 0, 0, CAST(? AS BIGINT)
          FROM lichess_puzzle_activity WHERE user_id = ?
          ON CONFLICT (user_id, resource) DO UPDATE SET
            invalidated_at = excluded.invalidated_at`,
    args: [now, userId],
  });
  await markCacheInvalidatedForPrefix(db, userId, 'activity:', now);
}

export const parsePuzzleActivity = (text: string): LichessPuzzleActivity[] => {
  const out: LichessPuzzleActivity[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const r = asRecord(raw);
    if (!r) continue;
    const puzzle = asRecord(r.puzzle);
    if (!puzzle) continue;
    const date = asFiniteNumber(r.date);
    const win = r.win;
    const puzzleId = typeof puzzle.id === 'string' ? puzzle.id : undefined;
    const rating = asFiniteNumber(puzzle.rating);
    const themes = Array.isArray(puzzle.themes)
      ? puzzle.themes.filter((t): t is string => typeof t === 'string')
      : [];
    if (date === undefined || typeof win !== 'boolean' || !puzzleId || rating === undefined) continue;
    out.push({ date, win, puzzleId, rating: Math.round(rating), themes });
  }
  return out;
};

// The puzzle rating moves slowly and the navbar asks for it on every page
// load, so a successful read is cached per user. Fresh entries are served
// directly; stale entries are served immediately while a debounced background
// refresh runs through the cross-instance lease. The token is still validated
// before any Lichess call, and failures are never cached.
const PUZZLE_RATING_FRESH_MS = 60_000;
const PUZZLE_RATING_RESOURCE = 'rating';

const readCachedPuzzleRating = async (db: Db, userId: string): Promise<CacheSnapshot<number>> => {
  const res = await db.execute({
    sql: `SELECT r.rating, r.fetched_at, l.invalidated_at
          FROM lichess_puzzle_rating r
          LEFT JOIN lichess_cache_leases l
            ON l.user_id = r.user_id AND l.resource = ?
          WHERE r.user_id = ?`,
    args: [PUZZLE_RATING_RESOURCE, userId],
  });
  const row = res.rows[0];
  if (!row) return {};
  return {
    value: Number(row.rating),
    fetchedAt: Number(row.fetched_at),
    ...(row.invalidated_at == null ? {} : { invalidatedAt: Number(row.invalidated_at) }),
  };
};

const fetchAndStorePuzzleRating = async (
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
): Promise<number | undefined> => {
  const token = await getLichessToken(db, config, userId);
  const res = await fetchWithToken(config, token, fetchImpl, '/api/account');
  if (!res.ok) throw new Error(`Lichess account request failed (${res.status})`);
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    throw new Error('Unexpected Lichess account response');
  }
  const body = asRecord(raw);
  const perfs = asRecord(body?.perfs);
  const puzzle = asRecord(perfs?.puzzle);
  const rating = asFiniteNumber(puzzle?.rating);
  const value = rating !== undefined && rating > 0 ? Math.round(rating) : undefined;
  // An account without a puzzle rating is not cached: the rating can appear at
  // any time and callers rely on seeing it as soon as it exists.
  if (value !== undefined) {
    await db.execute({
      sql: `INSERT INTO lichess_puzzle_rating (user_id, rating, fetched_at)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              rating = excluded.rating,
              fetched_at = excluded.fetched_at`,
      args: [userId, value, Date.now()],
    });
  }
  return value;
};

export async function fetchPuzzleRating(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
  options: { refresh?: boolean } = {},
): Promise<number | undefined> {
  const task = async (): Promise<number | undefined> => {
    if (!options.refresh) {
      const current = await readCachedPuzzleRating(db, userId);
      if (current.value !== undefined && !isCacheStale(current, PUZZLE_RATING_FRESH_MS)) return current.value;
    }
    return fetchAndStorePuzzleRating(db, config, userId, fetchImpl);
  };
  const cached = await readCachedPuzzleRating(db, userId);
  if (cached.value !== undefined && !options.refresh) {
    if (!isCacheStale(cached, PUZZLE_RATING_FRESH_MS)) return cached.value;
    triggerBackgroundRefresh(db, userId, PUZZLE_RATING_RESOURCE, task, err => {
      if (!(err instanceof ReconnectError)) console.warn('Failed to refresh Lichess puzzle rating', err);
    });
    return cached.value;
  }
  const result = await refreshCacheSync<number | undefined>({
    db,
    userId,
    resource: PUZZLE_RATING_RESOURCE,
    force: options.refresh === true,
    readCached: () => readCachedPuzzleRating(db, userId),
    task,
  });
  return result.value;
}

// Marks the cached puzzle rating stale without dropping the last known value,
// so callers can serve it immediately while the debounced refresh runs.
export async function invalidatePuzzleRating(db: Db, userId: string, now = Date.now()): Promise<void> {
  await markCacheInvalidated(db, userId, [PUZZLE_RATING_RESOURCE], now);
}

export interface LichessSolution {
  id: string;
  win: boolean;
  rated?: boolean;
}

// The attempt is already committed locally before a submission runs, so a hung
// Lichess call must not hold the user's response open. On timeout the pending
// row keeps its error and the retry endpoint (or the next flush) resubmits it.
export const LICHESS_SUBMISSION_TIMEOUT_MS = 5_000;

export async function submitPuzzleSolutions(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
  solutions: LichessSolution[],
): Promise<Set<string>> {
  if (!solutions.length) return new Set();
  const res = await lichessApiFetch(db, config, userId, fetchImpl, '/api/puzzle/batch/mix?nb=0', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      solutions: solutions.map(s => ({ id: s.id, win: s.win, rated: s.rated ?? true })),
    }),
    signal: AbortSignal.timeout(LICHESS_SUBMISSION_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Lichess puzzle submission failed (${res.status})`);
  let body: Record<string, unknown> | undefined;
  try {
    body = asRecord(await res.json());
  } catch {
    body = undefined;
  }
  const accepted = new Set<string>();
  if (Array.isArray(body?.rounds)) {
    for (const round of body.rounds) {
      const entry = asRecord(round);
      if (entry && typeof entry.id === 'string') accepted.add(entry.id);
    }
  }
  return accepted;
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const asFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const parsePerformance = (value: unknown): PuzzlePerformance | undefined => {
  const r = asRecord(value);
  if (!r) return undefined;
  const nb = asFiniteNumber(r.nb);
  const firstWins = asFiniteNumber(r.firstWins);
  const replayWins = asFiniteNumber(r.replayWins);
  const puzzleRatingAvg = asFiniteNumber(r.puzzleRatingAvg);
  const performance = asFiniteNumber(r.performance);
  if (
    nb === undefined ||
    firstWins === undefined ||
    replayWins === undefined ||
    puzzleRatingAvg === undefined ||
    performance === undefined
  )
    return undefined;
  return { nb, firstWins, replayWins, puzzleRatingAvg, performance };
};

export const parseDashboard = (raw: unknown, requestedDays: number): PuzzleDashboard => {
  const body = asRecord(raw);
  if (!body) throw new Error('Unexpected Lichess dashboard response');
  const global = parsePerformance(body.global);
  if (!global) throw new Error('Unexpected Lichess dashboard response');

  const themes: Record<string, PuzzleThemeDashboard> = {};
  const rawThemes = asRecord(body.themes);
  if (rawThemes) {
    for (const [key, value] of Object.entries(rawThemes)) {
      const entry = asRecord(value);
      if (!entry) continue;
      const results = parsePerformance(entry.results);
      if (!results) continue;
      const theme = typeof entry.theme === 'string' && entry.theme ? entry.theme : key;
      themes[key] = { theme, results };
    }
  }

  return {
    days: asFiniteNumber(body.days) ?? requestedDays,
    global,
    themes,
  };
};
