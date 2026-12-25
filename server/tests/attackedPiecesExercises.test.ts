// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  attackedExerciseFromFen,
  attackedPiecesForSideToMove,
  levelsFromAttackCounts,
} from '../attackedPiecesExercises.ts';

describe('attackedPiecesForSideToMove', () => {
  it('counts opponent attackers for side-to-move pieces', () => {
    // White to move: e4 pawn is attacked by black d5 pawn; others safe.
    const counts = attackedPiecesForSideToMove('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1');
    const bySquare = new Map(counts.map(entry => [entry.square, entry.count]));
    expect(bySquare.get('e4')).toBe(1);
    expect(bySquare.get('e1')).toBe(0);
    expect(bySquare.get('d5')).toBeUndefined(); // black piece, not evaluated
  });

  it('includes pawn, knight, bishop, rook, queen, and king attackers', () => {
    // White to move. Black pieces attack d4 from multiple directions.
    // Position: black king g8, black queen d8, black rooks a4/h4, black bishops b2/f2,
    // black knights c6/e6, black pawns c5/e5, white pawn d4, white king a1.
    const fen = '3q2k1/8/2n1n3/2p1p3/r2P3r/8/1b3b2/K7 w - - 0 1';
    const counts = attackedPiecesForSideToMove(fen);
    const d4 = counts.find(entry => entry.square === 'd4');
    // attacked by c5 pawn, e5 pawn, c6 knight, e6 knight, b2 bishop, f2 bishop, a4 rook, h4 rook, d8 queen = 9
    expect(d4?.count).toBe(9);
  });

  it('counts a piece attacked twice by two different enemy pieces', () => {
    // White to move: f3 is attacked by black g4 pawn and black h3 rook.
    const fen = '6k1/8/8/8/6p1/5P1r/8/6K1 w - - 0 1';
    const counts = attackedPiecesForSideToMove(fen);
    const f3 = counts.find(entry => entry.square === 'f3');
    expect(f3?.count).toBe(2);
  });
});

describe('levelsFromAttackCounts', () => {
  it('groups into sorted non-empty levels and skips zeros', () => {
    const levels = levelsFromAttackCounts([
      { square: 'e4', count: 1 },
      { square: 'd4', count: 2 },
      { square: 'a1', count: 0 },
      { square: 'h1', count: 1 },
    ]);
    expect(levels).toEqual([
      { level: 1, squares: ['e4', 'h1'] },
      { level: 2, squares: ['d4'] },
    ]);
  });

  it('returns empty when nothing is attacked', () => {
    expect(levelsFromAttackCounts([{ square: 'e1', count: 0 }])).toEqual([]);
  });
});

describe('attackedExerciseFromFen', () => {
  it('returns undefined for positions with no attacked side-to-move pieces', () => {
    expect(attackedExerciseFromFen('4k3/8/8/8/8/8/8/4K3 w - - 0 1')).toBeUndefined();
  });

  it('builds an exercise with orientation and sorted non-empty levels', () => {
    const exercise = attackedExerciseFromFen('6k1/8/8/8/6p1/5P1r/8/6K1 w - - 0 1');
    expect(exercise).toBeDefined();
    expect(exercise?.orientation).toBe('white');
    expect(exercise?.solution).toEqual([{ level: 2, squares: ['f3'] }]);
  });
});
