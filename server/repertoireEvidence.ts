import { Chess } from 'chess.js';
import type { MoveAnalysis } from '../shared/chesscomAnalysis.ts';
import type { RepertoireColor, RepertoireOccurrence } from '../shared/repertoire.ts';
import type { Db } from './db.ts';
import { positionKey } from './repertoirePgn.ts';

export interface AnalyzedGame {
  id: string;
  url: string;
  pgn: string;
  endTime: number;
  white: string;
  black: string;
  analysis: unknown;
}

export interface ValidatedOccurrence extends RepertoireOccurrence {
  fenBefore: string;
  fenAfter: string;
  san: string;
  bestUci: string | null;
  classification: MoveAnalysis['classification'];
}

/** Source games and their analysis must both belong to the authenticated user. */
export async function latestAnalyzedGames(db: Db, userId: string): Promise<AnalyzedGame[]> {
  const rows = await db.execute<{
    id: string;
    game_url: string;
    pgn: string;
    end_time: string | number;
    white_username: string;
    black_username: string;
    analysis_json: string;
  }>({
    sql: `SELECT g.id, g.game_url, g.pgn, g.end_time, g.white_username, g.black_username, a.analysis_json
          FROM chesscom_games g
          JOIN chesscom_analyses a ON a.user_id = g.user_id AND a.game_id = g.id
          WHERE g.user_id = ? AND g.analyzed_at IS NOT NULL
          ORDER BY g.end_time DESC, g.id ASC LIMIT 100`,
    args: [userId],
  });
  return rows.rows.map(row => {
    let analysis: unknown;
    try {
      analysis = JSON.parse(row.analysis_json);
    } catch {
      analysis = null;
    }
    return {
      id: row.id,
      url: row.game_url,
      pgn: row.pgn,
      endTime: Number(row.end_time),
      white: row.white_username,
      black: row.black_username,
      analysis,
    };
  });
}

export function gameColor(
  game: Pick<AnalyzedGame, 'url' | 'white' | 'black'>,
  lichessUsername: string,
  chessComUsername: string | null,
): RepertoireColor | null {
  let host: string;
  try {
    host = new URL(game.url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const username =
    host === 'lichess.org'
      ? lichessUsername
      : host === 'chess.com' || host === 'www.chess.com'
        ? chessComUsername
        : null;
  if (!username?.trim()) return null;
  const me = username.trim().toLowerCase();
  const white = game.white.trim().toLowerCase() === me;
  const black = game.black.trim().toLowerCase() === me;
  return white === black ? null : white ? 'white' : 'black';
}

function legalUci(fen: string, value: unknown): string | null {
  if (typeof value !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(value)) return null;
  try {
    const board = new Chess(fen);
    const move = board.move({ from: value.slice(0, 2), to: value.slice(2, 4), promotion: value[4] });
    return move.from + move.to + (move.promotion ?? '');
  } catch {
    return null;
  }
}

/**
 * Validate analysis against the mainline before it can become repair evidence.
 * Invalid or missing entries are omitted rather than interpreted as sound.
 */
export function validatedOccurrences(
  game: AnalyzedGame,
  color: RepertoireColor,
  depthFullMoves: number,
): ValidatedOccurrence[] {
  const chess = new Chess();
  try {
    chess.loadPgn(game.pgn);
  } catch {
    return [];
  }
  const start = new Chess();
  const headers = chess.getHeaders();
  if (headers.FEN || (headers.Variant && headers.Variant.toLowerCase() !== 'standard')) return [];
  const history = chess.history({ verbose: true });
  const raw = game.analysis;
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { moves?: unknown }).moves)) return [];
  const moves = (raw as { moves: unknown[] }).moves;
  const result: ValidatedOccurrence[] = [];
  const classes = new Set(['brilliant', 'sharp', 'best', 'good', 'inaccuracy', 'mistake', 'blunder']);
  const limit = Math.min(history.length, Math.max(0, Math.floor(depthFullMoves)) * 2);
  for (let i = 0; i < limit; i++) {
    const played = history[i]!;
    const before = start.fen();
    const actual = start.move({ from: played.from, to: played.to, promotion: played.promotion });
    const after = start.fen();
    const uci = actual.from + actual.to + (actual.promotion ?? '');
    const value = moves[i];
    if (!value || typeof value !== 'object') continue;
    const entry = value as Partial<MoveAnalysis>;
    if (
      entry.ply !== i + 1 ||
      entry.uci !== uci ||
      entry.san !== actual.san ||
      typeof entry.fenBefore !== 'string' ||
      typeof entry.fenAfter !== 'string' ||
      positionKey(entry.fenBefore) !== positionKey(before) ||
      positionKey(entry.fenAfter) !== positionKey(after) ||
      typeof entry.classification !== 'string' ||
      !classes.has(entry.classification)
    )
      continue;
    result.push({
      gameId: game.id,
      gameUrl: game.url,
      color,
      ply: i + 1,
      positionKey: positionKey(before),
      playedUci: uci,
      fenBefore: before,
      fenAfter: after,
      san: actual.san,
      classification: entry.classification as MoveAnalysis['classification'],
      bestUci: legalUci(before, entry.bestUci),
    });
  }
  return result;
}

export function verifiedRepair(occurrence: ValidatedOccurrence): string | null {
  if (
    (occurrence.color === 'white' ? occurrence.ply % 2 !== 1 : occurrence.ply % 2 !== 0) ||
    (occurrence.classification !== 'mistake' && occurrence.classification !== 'blunder') ||
    !occurrence.bestUci ||
    occurrence.bestUci === occurrence.playedUci
  )
    return null;
  return legalUci(occurrence.fenBefore, occurrence.bestUci);
}
