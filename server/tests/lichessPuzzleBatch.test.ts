import { describe, expect, it } from 'vitest';
import { encodePuzzlePayload, mapBatchPuzzle, parsePuzzlePayload } from '../lichessPuzzleBatch.ts';

describe('mapBatchPuzzle', () => {
  it('maps a batch puzzle into the stored puzzle payload shape', () => {
    const mapped = mapBatchPuzzle({
      game: {
        id: 'abcd1234',
        pgn: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7',
      },
      puzzle: {
        id: 'Puz1',
        initialPly: 4,
        solution: ['c6d4', 'f3d4', 'e5d4'],
        rating: 1633,
        themes: ['middlegame', 'short'],
        plays: 42,
      },
    });

    expect(mapped).toBeDefined();
    expect(mapped?.id).toBe('Puz1');
    // initialPly 4 => after 1.e4 e5 2.Nf3 Nc6, setup move is 3.Bb5 (f1b5)
    expect(mapped?.moves).toBe('f1b5 c6d4 f3d4 e5d4');
    expect(mapped?.rating).toBe(1633);
    expect(mapped?.themes).toEqual(['middlegame', 'short']);
    expect(mapped?.gameUrl).toBe('https://lichess.org/abcd1234');
    expect(mapped?.plays).toBe(42);
    expect(mapped?.fen).toBe('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3');
  });

  it('round-trips through JSON payload', () => {
    const mapped = mapBatchPuzzle({
      game: { id: 'g1', pgn: 'e4 e5 Nf3 Nc6' },
      puzzle: { id: 'P2', initialPly: 2, solution: ['f1c4'], rating: 1200, themes: ['opening'] },
    });
    expect(mapped).toBeDefined();
    const encoded = encodePuzzlePayload(mapped!);
    const parsed = parsePuzzlePayload(JSON.parse(encoded));
    expect(parsed).toMatchObject({ id: 'P2', moves: mapped!.moves, fen: mapped!.fen, rating: 1200 });
  });

  it('returns undefined for invalid entries', () => {
    expect(mapBatchPuzzle({})).toBeUndefined();
    expect(
      mapBatchPuzzle({
        game: { pgn: 'e4 e5' },
        puzzle: { id: 'x', initialPly: 9, solution: ['e2e4'], rating: 1 },
      }),
    ).toBeUndefined();
  });
});
