import type { Config } from './config.ts';
import { decrypt } from './crypto.ts';
import type { Db } from './db.ts';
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

export async function fetchPuzzleActivity(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
  max = 20,
): Promise<LichessPuzzleActivity[]> {
  const capped = Math.max(1, Math.min(200, Math.floor(max)));
  const res = await lichessApiFetch(db, config, userId, fetchImpl, `/api/puzzle/activity?max=${capped}`, {
    headers: { Accept: 'application/x-ndjson' },
    signal: AbortSignal.timeout(LICHESS_BATCH_TIMEOUT_MS),
  });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Lichess puzzle activity request failed (${res.status})`);
  const text = await res.text();
  return parsePuzzleActivity(text);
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
// load, so a successful read is cached per user for a short time. The token is
// still validated first, so reconnect errors surface exactly as before, and
// failures are never cached. A submitted result invalidates the entry.
const PUZZLE_RATING_TTL_MS = 5 * 60 * 1000;

export async function fetchPuzzleRating(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
): Promise<number | undefined> {
  const token = await getLichessToken(db, config, userId);
  const cached = await db.execute({
    sql: 'SELECT rating, fetched_at FROM lichess_puzzle_rating WHERE user_id = ?',
    args: [userId],
  });
  const cachedRow = cached.rows[0];
  if (cachedRow && Date.now() - Number(cachedRow.fetched_at) < PUZZLE_RATING_TTL_MS)
    return Number(cachedRow.rating);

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
}

// Drops the cached puzzle rating so the next read goes to Lichess. Called after
// a result is accepted, keeping the rating shown after a puzzle fresh.
export async function invalidatePuzzleRating(db: Db, userId: string): Promise<void> {
  await db.execute({ sql: 'DELETE FROM lichess_puzzle_rating WHERE user_id = ?', args: [userId] });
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
