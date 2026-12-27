import { Chess } from 'chess.js';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { LICHESS_BATCH_TIMEOUT_MS, lichessApiFetch } from './lichess.ts';
import type { PuzzleRow } from './puzzles.ts';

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

export type BatchDifficulty = 'easiest' | 'easier' | 'normal' | 'harder' | 'hardest';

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

export async function fetchPuzzleBatch(
  db: Db,
  config: Config,
  userId: string,
  fetchImpl: typeof fetch,
  opts: { angle: string; nb: number; difficulty?: BatchDifficulty },
): Promise<PuzzlePayload[]> {
  const nb = Math.max(1, Math.min(50, Math.floor(opts.nb)));
  const params = new URLSearchParams({ nb: String(nb) });
  if (opts.difficulty) params.set('difficulty', opts.difficulty);
  const angle = encodeURIComponent(opts.angle || 'mix');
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
  for (const entry of puzzles) {
    const mapped = mapBatchPuzzle(entry);
    if (mapped) out.push(mapped);
  }
  return out;
}

export async function upsertPlayedPuzzle(db: Db, payload: PuzzlePayload): Promise<void> {
  await db.execute({
    sql: `INSERT INTO puzzles (id, fen, moves, rating, rating_deviation, popularity, plays, game_url, opening_tags)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET
            fen = excluded.fen,
            moves = excluded.moves,
            rating = excluded.rating,
            rating_deviation = excluded.rating_deviation,
            popularity = COALESCE(excluded.popularity, puzzles.popularity),
            plays = COALESCE(excluded.plays, puzzles.plays),
            game_url = COALESCE(excluded.game_url, puzzles.game_url),
            opening_tags = COALESCE(excluded.opening_tags, puzzles.opening_tags)`,
    args: [
      payload.id,
      payload.fen,
      payload.moves,
      payload.rating,
      payload.ratingDeviation,
      payload.popularity,
      payload.plays,
      payload.gameUrl,
      payload.openingTags,
    ],
  });
  for (const theme of payload.themes) {
    await db.execute({
      sql: 'INSERT INTO puzzle_themes (puzzle_id, theme) VALUES (?, ?) ON CONFLICT (puzzle_id, theme) DO NOTHING',
      args: [payload.id, theme],
    });
  }
}

export async function upsertPuzzlePayloads(db: Db, payloads: PuzzlePayload[]): Promise<void> {
  for (const payload of payloads) await upsertPlayedPuzzle(db, payload);
}
