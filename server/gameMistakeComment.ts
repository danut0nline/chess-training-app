import { Chess } from 'chess.js';
import type { Db } from './db.ts';
import { positionPlanSummary } from '../shared/positionHint.ts';

export interface GameMistakeCommentRow {
  puzzleId: string;
  playedSan: string;
  bestUci: string;
  fenBefore: string;
  classification: 'mistake' | 'blunder';
}

const uciToSan = (fen: string, uci: string): string | undefined => {
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci.length > 4 ? { promotion: uci[4] } : {}),
    });
    return move?.san;
  } catch {
    return undefined;
  }
};

export const gameMistakeComment = (row: GameMistakeCommentRow): string => {
  const bestSan = uciToSan(row.fenBefore, row.bestUci) ?? row.bestUci;
  const label = row.classification === 'blunder' ? 'blunder' : 'mistake';
  const plan = positionPlanSummary(row.fenBefore);
  const planText = plan
    ? `Position plan: ${plan}`
    : 'Position plan: compare material, king safety, pawn structure, and piece activity before choosing a move.';
  return `Best move: ${bestSan}. You played ${row.playedSan}, a ${label}. ${planText} ${bestSan} fits this plan better than ${row.playedSan}.`;
};

export const gameMistakeCommentsByPuzzleIds = async (db: Db, ids: string[]): Promise<Map<string, string>> => {
  const gmIds = ids.filter(id => id.startsWith('gm:'));
  if (!gmIds.length) return new Map();
  const out = new Map<string, string>();
  const chunks: string[][] = [];
  for (let i = 0; i < gmIds.length; i += 500) chunks.push(gmIds.slice(i, i + 500));
  for (const chunk of chunks) {
    const res = await db.execute({
      sql: `SELECT puzzle_id, played_san, best_uci, fen_before, classification
            FROM game_mistake_puzzles
            WHERE puzzle_id IN (${chunk.map(() => '?').join(',')})`,
      args: chunk,
    });
    for (const row of res.rows) {
      const puzzleId = String(row.puzzle_id);
      const classification = String(row.classification) === 'blunder' ? 'blunder' : 'mistake';
      out.set(
        puzzleId,
        gameMistakeComment({
          puzzleId,
          playedSan: String(row.played_san),
          bestUci: String(row.best_uci),
          fenBefore: String(row.fen_before),
          classification,
        }),
      );
    }
  }
  return out;
};
