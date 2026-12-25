// Exercise generation for the "Attacked pieces" drill. Positions come from the
// imported Lichess puzzle library; answers stay on the server.
import { Chess, type Square } from 'chess.js';
import type { Db } from './db.ts';
import { shuffle } from './internal.ts';
import { pickPuzzles, puzzlesByIds } from './puzzles.ts';
import type { AttackedColor, AttackedLevelSolution } from '../shared/attackedPieces.ts';

export interface GeneratedAttackedExercise {
  fen: string;
  orientation: AttackedColor;
  /** Non-empty levels, sorted ascending by attack count. */
  solution: AttackedLevelSolution[];
  puzzleRating?: number;
  puzzleDeviation?: number;
}

const CANDIDATE_RATING_MIN = 800;
const CANDIDATE_RATING_MAX = 2400;
const CANDIDATE_COUNT = 40;

const parseFen = (fen: string): Chess | undefined => {
  try {
    return new Chess(fen);
  } catch {
    return undefined;
  }
};

const toColor = (turn: 'w' | 'b'): AttackedColor => (turn === 'w' ? 'white' : 'black');
const opposite = (turn: 'w' | 'b'): 'w' | 'b' => (turn === 'w' ? 'b' : 'w');

export interface AttackCount {
  square: string;
  count: number;
}

/**
 * Counts opponent attackers for every piece of the side to move.
 * Uses chess.js attack maps (standard piece attacks; includes pawns/king).
 */
export const attackedPiecesForSideToMove = (fen: string): AttackCount[] => {
  const game = parseFen(fen);
  if (!game) return [];
  const turn = game.turn();
  const enemy = opposite(turn);
  const result: AttackCount[] = [];
  for (const rank of game.board()) {
    for (const entry of rank) {
      if (!entry || entry.color !== turn) continue;
      const count = game.attackers(entry.square as Square, enemy).length;
      result.push({ square: entry.square, count });
    }
  }
  return result;
};

/** Groups attacked pieces into non-empty ascending levels (1x, 2x, ...). */
export const levelsFromAttackCounts = (counts: AttackCount[]): AttackedLevelSolution[] => {
  const byLevel = new Map<number, string[]>();
  for (const entry of counts) {
    if (entry.count < 1) continue;
    const existing = byLevel.get(entry.count);
    if (existing) existing.push(entry.square);
    else byLevel.set(entry.count, [entry.square]);
  }
  return [...byLevel.keys()]
    .sort((a, b) => a - b)
    .map(level => ({ level, squares: (byLevel.get(level) ?? []).slice().sort() }));
};

export const attackedExerciseFromFen = (fen: string): GeneratedAttackedExercise | undefined => {
  const game = parseFen(fen);
  if (!game) return undefined;
  const solution = levelsFromAttackCounts(attackedPiecesForSideToMove(fen));
  if (solution.length === 0) return undefined;
  return {
    fen: game.fen(),
    orientation: toColor(game.turn()),
    solution,
  };
};

/** Picks a puzzle position that yields a non-empty attacked-pieces exercise. */
export const generateAttackedExercise = async (db: Db): Promise<GeneratedAttackedExercise | undefined> => {
  for (let batch = 0; batch < 4; batch++) {
    const ids = await pickPuzzles(db, {
      themes: [],
      ratingMin: CANDIDATE_RATING_MIN,
      ratingMax: CANDIDATE_RATING_MAX,
      count: CANDIDATE_COUNT,
    });
    if (!ids.length) return undefined;
    const puzzles = shuffle(await puzzlesByIds(db, ids));
    for (const puzzle of puzzles) {
      const exercise = attackedExerciseFromFen(puzzle.fen);
      if (!exercise) continue;
      return {
        ...exercise,
        puzzleRating: puzzle.rating,
        puzzleDeviation: puzzle.ratingDeviation,
      };
    }
  }
  return undefined;
};
