import { randomUUID } from 'node:crypto';
import type { Db, Tx } from './db.ts';
import type { MoveAnalysis } from '../shared/chesscomAnalysis.ts';

export type MistakeSource = 'chesscom' | 'lichess';

export interface GameMistakeSource {
  source: MistakeSource;
  sourceGameId: string;
  gameUrl?: string | null;
}

export interface ExtractedMistakePuzzle {
  source: MistakeSource;
  sourceGameId: string;
  gameUrl: string | null;
  ply: number;
  classification: 'mistake' | 'blunder';
  playedSan: string;
  playedUci: string;
  bestUci: string;
  fenBefore: string;
  puzzleFen: string;
  puzzleMoves: string;
  puzzleId: string;
}

const isMistake = (c: string): c is 'mistake' | 'blunder' => c === 'mistake' || c === 'blunder';

export const mistakePuzzleId = (source: MistakeSource, sourceGameId: string, ply: number): string =>
  `gm:${source}:${sourceGameId}:${ply}`;

export const chessComUserColor = (
  chessComUsername: string | null | undefined,
  whiteUsername: string,
  blackUsername: string,
): 'white' | 'black' | null => {
  if (!chessComUsername) return null;
  const me = chessComUsername.trim().toLowerCase();
  if (!me) return null;
  if (whiteUsername.trim().toLowerCase() === me) return 'white';
  if (blackUsername.trim().toLowerCase() === me) return 'black';
  return null;
};

export const extractMistakePuzzles = (
  source: GameMistakeSource,
  moves: MoveAnalysis[],
  userColor: 'white' | 'black',
): ExtractedMistakePuzzle[] => {
  const out: ExtractedMistakePuzzle[] = [];
  for (let i = 0; i < moves.length; i++) {
    const move = moves[i]!;
    const isWhiteMove = move.ply % 2 === 1;
    const isUserMove = userColor === 'white' ? isWhiteMove : !isWhiteMove;
    if (!isUserMove) continue;
    if (!isMistake(move.classification)) continue;
    if (!move.bestUci) continue;
    // Build a Lichess-compatible puzzle: setup move (opponent previous move) + best response.
    let puzzleFen: string;
    let puzzleMoves: string;
    if (i > 0) {
      const prev = moves[i - 1]!;
      puzzleFen = prev.fenBefore;
      puzzleMoves = `${prev.uci} ${move.bestUci}`;
    } else {
      // Player moves first (no setup move) - single-move puzzle.
      puzzleFen = move.fenBefore;
      puzzleMoves = move.bestUci;
    }
    out.push({
      source: source.source,
      sourceGameId: source.sourceGameId,
      gameUrl: source.gameUrl ?? null,
      ply: move.ply,
      classification: move.classification,
      playedSan: move.san,
      playedUci: move.uci,
      bestUci: move.bestUci,
      fenBefore: move.fenBefore,
      puzzleFen,
      puzzleMoves,
      puzzleId: mistakePuzzleId(source.source, source.sourceGameId, move.ply),
    });
  }
  return out;
};

export const saveMistakePuzzles = async (
  db: Pick<Db | Tx, 'batch'>,
  userId: string,
  puzzles: ExtractedMistakePuzzle[],
  now = Date.now(),
): Promise<{ inserted: number }> => {
  if (!puzzles.length) return { inserted: 0 };
  const statements = [];
  for (const p of puzzles) {
    statements.push({
      sql: `INSERT INTO puzzles (id, fen, moves, rating, rating_deviation, popularity, plays, game_url, opening_tags)
            VALUES (?, ?, ?, 1500, 0, NULL, NULL, ?, NULL)
            ON CONFLICT(id) DO UPDATE SET fen = excluded.fen, moves = excluded.moves, game_url = COALESCE(excluded.game_url, puzzles.game_url)`,
      args: [p.puzzleId, p.puzzleFen, p.puzzleMoves, p.gameUrl],
    });
    statements.push({
      sql: `INSERT INTO puzzle_themes (puzzle_id, theme) VALUES (?, ?) ON CONFLICT DO NOTHING`,
      args: [p.puzzleId, 'gameMistake'],
    });
    statements.push({
      sql: `DELETE FROM puzzle_themes WHERE puzzle_id = ? AND theme IN ('mistake', 'blunder')`,
      args: [p.puzzleId],
    });
    statements.push({
      sql: `INSERT INTO puzzle_themes (puzzle_id, theme) VALUES (?, ?) ON CONFLICT DO NOTHING`,
      args: [p.puzzleId, p.classification],
    });
    statements.push({
      sql: `INSERT INTO game_mistake_puzzles
              (id, user_id, source, source_game_id, game_url, ply, classification, played_san, played_uci, best_uci, fen_before, puzzle_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, source, source_game_id, ply) DO UPDATE SET
              game_url = excluded.game_url, classification = excluded.classification,
              played_san = excluded.played_san, played_uci = excluded.played_uci,
              best_uci = excluded.best_uci, fen_before = excluded.fen_before,
              puzzle_id = excluded.puzzle_id`,
      args: [
        randomUUID(),
        userId,
        p.source,
        p.sourceGameId,
        p.gameUrl,
        p.ply,
        p.classification,
        p.playedSan,
        p.playedUci,
        p.bestUci,
        p.fenBefore,
        p.puzzleId,
        now,
      ],
    });
    statements.push({
      sql: `INSERT INTO review_cards (user_id, puzzle_id, due_at, interval_days, ease, reps, lapses, last_result, created_at)
            VALUES (?, ?, ?, 0, 2.5, 0, 0, NULL, ?)
            ON CONFLICT(user_id, puzzle_id) DO NOTHING`,
      args: [userId, p.puzzleId, now, now],
    });
  }
  // libsql batches have limits; chunk conservatively.
  const CHUNK = 80;
  let inserted = 0;
  for (let i = 0; i < statements.length; i += CHUNK) {
    const chunk = statements.slice(i, i + CHUNK);
    await db.batch(chunk, 'write');
    inserted += chunk.length;
  }
  return { inserted: puzzles.length };
};

export const reconcileMistakePuzzles = async (
  tx: Tx,
  userId: string,
  source: GameMistakeSource,
  puzzles: ExtractedMistakePuzzle[],
  now: number,
): Promise<void> => {
  const ids = puzzles.map(p => p.puzzleId);
  const retained = ids.length ? ` AND puzzle_id NOT IN (${ids.map(() => '?').join(', ')})` : '';
  const args = [userId, source.source, source.sourceGameId, ...ids];
  await tx.execute({
    sql: `DELETE FROM review_cards WHERE user_id = ? AND puzzle_id IN (
            SELECT puzzle_id FROM game_mistake_puzzles
            WHERE user_id = ? AND source = ? AND source_game_id = ?${retained}
          )`,
    args: [userId, ...args],
  });
  await tx.execute({
    sql: `DELETE FROM game_mistake_puzzles
          WHERE user_id = ? AND source = ? AND source_game_id = ?${retained}`,
    args,
  });
  await saveMistakePuzzles(tx, userId, puzzles, now);
};
