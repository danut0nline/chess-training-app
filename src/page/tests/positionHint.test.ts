import { describe, expect, it } from 'vitest';
import { positionHint } from '../../puzzle/positionHint';

describe('positionHint', () => {
  it('returns position-specific details without giving a solution move', () => {
    // Starting position.
    const start = positionHint('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    expect(start).toContain('White to move.');
    expect(start).toContain('Material is equal.');
    expect(start).not.toMatch(/\b(O-O(?:-O)?|[NBRQK][a-h1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8])\b/);

    // Middlegame position.
    const positional = positionHint('r2q1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2P1PN2/PP1NBPPP/R2Q1RK1 w - - 0 1');
    expect(positional).toContain('White to move.');
    expect(positional).toContain('Material:');
    expect(positional.toLowerCase()).toMatch(/bishop|pawn|king|file|material/);
    expect(positional).not.toContain('Best move');
    expect(positional).not.toMatch(/\b(O-O(?:-O)?|[NBRQK][a-h1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8])\b/);
  });

  it('includes objective context for generated endgame training', () => {
    const msg = positionHint('8/8/8/8/8/6k1/6P1/6K1 w - - 0 1', {
      objective: 'win',
      sideToTrain: 'white',
    });
    expect(msg).toContain('White to move.');
    expect(msg).toContain('You are training White');
    expect(msg).toContain('convert the advantage');
    expect(msg).toContain('passed pawn');
  });

  it('handles invalid FEN gracefully', () => {
    expect(positionHint('not a fen')).toContain('Inspect the position');
  });
});
