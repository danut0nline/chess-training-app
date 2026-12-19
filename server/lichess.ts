import type { Config } from './config.ts';
import { decrypt } from './crypto.ts';
import type { Db } from './db.ts';
import type { PuzzleDashboard, PuzzlePerformance, PuzzleThemeDashboard } from '../shared/lichess.ts';

type FetchLike = typeof fetch;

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

export async function lichessApiFetch(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const token = await getLichessToken(db, config, userId);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  const res = await fetchImpl(`${config.lichessHost}${path}`, { ...init, headers });
  if (res.status === 401 || res.status === 403) throw new ReconnectError();
  return res;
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

export async function fetchPuzzleRating(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: FetchLike,
): Promise<number | undefined> {
  const res = await lichessApiFetch(db, config, userId, fetchImpl, '/api/account');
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
  return rating !== undefined && rating > 0 ? Math.round(rating) : undefined;
}

export interface LichessSolution {
  id: string;
  win: boolean;
  rated?: boolean;
}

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
