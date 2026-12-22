import { describe, expect, it } from 'vitest';
import { blindPositionFromPgn } from '../blindPosition';

const initialFen = '7k/8/8/8/8/8/8/KR6 b - - 0 1';
const puzzleFen = '7k/8/8/8/8/8/8/KR6 b - - 4 3';
const pgn = `[SetUp "1"]
[FEN "${initialFen}"]

1... Kg8 2. Kb2 Kh8 3. Ka1 Kg8 4. Rb8+`;

describe('blindPositionFromPgn', () => {
  it('backs up the configured number of plies from the puzzle position', () => {
    const position = blindPositionFromPgn(pgn, puzzleFen, 'h8g8', 2);

    expect(position.history).toEqual(['Ka1', 'Kg8']);
    expect(position.turn).toBe('w');
    expect(position.moveNumber).toBe(3);
    expect(position.fen.split(' ')[0]).toBe('7k/8/8/8/8/8/1K6/1R6');
  });

  it('shows the puzzle position and no history when zero plies are hidden', () => {
    const position = blindPositionFromPgn(pgn, puzzleFen, 'h8g8', 0);

    expect(position.history).toEqual([]);
    expect(position.turn).toBe('w');
    expect(position.fen.split(' ')[0]).toBe('6k1/8/8/8/8/8/8/KR6');
  });

  it('clamps the hidden plies to available game history', () => {
    const position = blindPositionFromPgn(pgn, puzzleFen, 'h8g8', 100);

    expect(position.history).toEqual(['Kg8', 'Kb2', 'Kh8', 'Ka1', 'Kg8']);
    expect(position.fen.split(' ')[0]).toBe(puzzleFen.split(' ')[0]);
  });

  it('rejects a puzzle position that is not in the PGN', () => {
    expect(() => blindPositionFromPgn(pgn, '8/8/8/8/8/8/8/K6k w - - 0 1', 'h8g8', 4)).toThrow(
      'The puzzle position was not found',
    );
  });
});
