import { afterEach, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { PuzzleSession, parseUci } from '../session';

describe('parseUci', () => {
  it('parses plain and promotion moves', () => {
    expect(parseUci('e2e4')).toEqual({ from: 'e2', to: 'e4' });
    expect(parseUci('g7g8q')).toEqual({ from: 'g7', to: 'g8', promotion: 'q' });
  });
});

describe('PuzzleSession', () => {
  // Black to move: opponent plays Kh8, then the user mates with Re8#.
  const mateIn1 = () => new PuzzleSession('6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1', 'g8h8 e1e8');

  afterEach(() => vi.restoreAllMocks());

  it('applies the opponent setup move and flips orientation to the user', () => {
    const session = mateIn1();
    expect(session.initialFen).toBe('6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1');
    expect(session.setupMove).toEqual({ orig: 'g8', dest: 'h8', capture: false });
    expect(session.orientation()).toBe('white');
    expect(session.lastMove).toEqual({ orig: 'g8', dest: 'h8', capture: false });
  });

  it('solves the puzzle with the expected move', () => {
    expect(mateIn1().play('e1', 'e8')).toBe('solved');
  });

  it('returns the final solution position without changing the played position', () => {
    const session = mateIn1();
    const frozen = session.fen();
    const finalPosition = session.solutionFen();

    expect(finalPosition).not.toBe(frozen);
    expect(session.fen()).toBe(frozen);
    expect(finalPosition).toContain('4R2k');
  });

  it('rejects a wrong move and leaves the position unchanged', () => {
    const session = mateIn1();
    const before = session.fen();
    expect(session.play('e1', 'e7')).toBe('wrong');
    expect(session.lastWrongMove).toEqual({ orig: 'e1', dest: 'e7', capture: false });
    expect(session.lastWrongFen).not.toBe(before);
    expect(session.fen()).toBe(before);
    expect(session.userMovesPlayed).toBe(0);
  });

  it('rejects illegal moves', () => {
    const session = mateIn1();
    expect(session.play('a1', 'a2')).toBe('illegal');
  });

  it('continues after a correct move with the opponent reply', () => {
    // Opponent Kd8, user Rh8+, opponent Kc7, user Rh7.
    const session = new PuzzleSession('4k3/8/8/8/8/8/8/4K2R b - - 0 1', 'e8d8 h1h8 d8c7 h8h7');
    expect(session.nextUserMove()).toEqual({ from: 'h1', to: 'h8' });
    expect(session.play('h1', 'h8')).toBe('correct');
    expect(session.lastUserFen).toContain('3k3R');
    expect(session.lastOpponentMove).toEqual({ orig: 'd8', dest: 'c7', capture: false });
    expect(session.lastOpponentFen).toContain('7R/2k5');
    expect(session.lastMove).toEqual({ orig: 'd8', dest: 'c7', capture: false });
    expect(session.play('h8', 'h7')).toBe('solved');
    expect(session.userMovesPlayed).toBe(2);
  });

  it('requires the correct promotion piece', () => {
    // Opponent Kh7, user g8=Q.
    const session = new PuzzleSession('7k/6P1/8/8/8/8/8/6K1 b - - 0 1', 'h8h7 g7g8q');
    expect(session.needsPromotion('g7', 'g8')).toBe(true);
    expect(session.play('g7', 'g8', 'n')).toBe('wrong');
    expect(session.play('g7', 'g8', 'q')).toBe('solved');
  });

  it('only offers legal destinations', () => {
    const session = mateIn1();
    const dests = session.dests();
    expect(dests.get('e1')).toEqual(expect.arrayContaining(['e8']));
    expect(dests.has('h8')).toBe(false); // it is the user's turn: no black from-squares
  });

  it('tracks captures for setup, user, and reply moves', () => {
    // Black queen captures rook on d1, white king recaptures on d1.
    const session = new PuzzleSession('4k3/8/8/8/3q4/8/8/3RK3 b - - 0 1', 'd4d1 e1d1');
    expect(session.lastMove).toEqual({ orig: 'd4', dest: 'd1', capture: true });
    expect(session.play('e1', 'd1')).toBe('solved');
    expect(session.lastUserMove).toEqual({ orig: 'e1', dest: 'd1', capture: true });
  });

  it('memoizes the legal move list until the position changes', () => {
    const session = mateIn1();
    const moves = vi.spyOn(session.game, 'moves');

    const first = session.legalMoves();
    expect(session.legalMoves()).toBe(first);
    expect(moves).toHaveBeenCalledTimes(1);

    expect(session.play('e1', 'e8')).toBe('solved');
    session.legalMoves();
    expect(moves).toHaveBeenCalledTimes(2);
  });

  it('replays the solution once and returns the FEN at a given move index', () => {
    const session = mateIn1();
    const moves = vi.spyOn(Chess.prototype, 'move');

    expect(session.solutionFen(0)).toContain('4R1K1');
    expect(session.solutionSan()).toEqual(['Re8#']);
    expect(session.solutionFen(1)).not.toBe(session.solutionFen(0));
    expect(session.solutionFen()).toContain('4R2k');
    // Two plies: the replay is cached across all four calls above.
    expect(moves).toHaveBeenCalledTimes(2);
  });

  it('returns every solution ply with SAN, position, color, and FEN-based move number', () => {
    const session = new PuzzleSession('4k3/8/8/8/8/8/8/4K2R b - - 0 4', 'e8d8 h1h8 d8c7 h8h7');

    expect(session.solutionStartFen()).toContain('3k4');
    expect(session.solutionLine()).toEqual([
      expect.objectContaining({ color: 'w', san: 'Rh8+', moveNumber: 5, from: 'h1', to: 'h8' }),
      expect.objectContaining({ color: 'b', san: 'Kc7', moveNumber: 5, from: 'd8', to: 'c7' }),
      expect.objectContaining({ color: 'w', san: 'Rh7+', moveNumber: 6, from: 'h8', to: 'h7' }),
    ]);
    expect(session.solutionLine().every(ply => ply.fen.length > 0)).toBe(true);
  });
});
