// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { HangingAnswer } from '../../shared/hanging.ts';
import { answersMatch, parseHangType } from '../internal.ts';

const moves = (...list: string[]): HangingAnswer => ({ kind: 'moves', moves: list });
const squares = (...list: string[]): HangingAnswer => ({ kind: 'squares', squares: list });

describe('answersMatch', () => {
  it('requires the exact move sequence, in order', () => {
    expect(answersMatch(moves('e2e4', 'e7e5'), moves('e2e4', 'e7e5'))).toBe(true);
    expect(answersMatch(moves('e2e4', 'e7e5'), moves('e7e5', 'e2e4'))).toBe(false);
    expect(answersMatch(moves('e2e4', 'e7e5'), moves('e2e4'))).toBe(false);
    expect(answersMatch(moves('e2e4', 'e7e5'), moves('e2e4', 'e7e5', 'g1f3'))).toBe(false);
    expect(answersMatch(moves('e2e4', 'e7e5'), moves('e2e4', 'g1f3'))).toBe(false);
  });

  it('treats squares as an unordered set', () => {
    expect(answersMatch(squares('a1', 'h8'), squares('h8', 'a1'))).toBe(true);
    expect(answersMatch(squares('a1', 'h8'), squares('a1'))).toBe(false);
    expect(answersMatch(squares('a1', 'h8'), squares('a1', 'h8', 'd4'))).toBe(false);
    expect(answersMatch(squares('a1', 'h8'), squares('a1', 'g8'))).toBe(false);
  });

  it('never matches different answer kinds', () => {
    expect(answersMatch(moves('e2e4'), squares('e2', 'e4'))).toBe(false);
    expect(answersMatch(squares('e2'), moves('e2e4'))).toBe(false);
  });
});

describe('parseHangType', () => {
  it('accepts the known types and falls back to oneMoveBlunder', () => {
    expect(parseHangType('variationBlunder')).toBe('variationBlunder');
    expect(parseHangType('loosePieces')).toBe('loosePieces');
    expect(parseHangType('oneMoveBlunder')).toBe('oneMoveBlunder');
    expect(parseHangType('unknown')).toBe('oneMoveBlunder');
    expect(parseHangType(undefined)).toBe('oneMoveBlunder');
  });
});
