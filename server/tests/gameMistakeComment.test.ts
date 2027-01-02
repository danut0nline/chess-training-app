// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { gameMistakeComment } from '../gameMistakeComment.ts';

describe('gameMistakeComment', () => {
  it('explains the best move using SAN and position plan clues', () => {
    const comment = gameMistakeComment({
      puzzleId: 'gm:lichess:abc:12',
      playedSan: 'Qh5',
      bestUci: 'e1e8',
      fenBefore: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
      classification: 'blunder',
    });
    expect(comment).toContain('Best move: Re8#');
    expect(comment).toContain('You played Qh5, a blunder.');
    expect(comment).toContain('Position plan:');
    expect(comment).toContain('Material:');
    expect(comment).toContain('Re8# fits this plan better than Qh5.');
    expect(comment).not.toContain('improves your position');
  });

  it('falls back to UCI and still gives a position plan fallback when FEN is invalid', () => {
    const comment = gameMistakeComment({
      puzzleId: 'gm:lichess:abc:1',
      playedSan: 'Qh5',
      bestUci: 'a1a1',
      fenBefore: 'not-a-fen',
      classification: 'mistake',
    });
    expect(comment).toContain('Best move: a1a1');
    expect(comment).toContain('a mistake');
    expect(comment).toContain('Position plan:');
    expect(comment).not.toContain('improves your position');
  });
});
