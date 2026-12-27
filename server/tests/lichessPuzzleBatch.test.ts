// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from './helpers/testDb.ts';
import {
  encodePuzzlePayload,
  mapBatchPuzzle,
  parsePuzzlePayload,
  upsertPuzzlePayloads,
  type PuzzlePayload,
} from '../lichessPuzzleBatch.ts';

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

const payload = (
  id: string,
  rating: number,
  themes: string[],
  overrides: Partial<PuzzlePayload> = {},
): PuzzlePayload => ({
  id,
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  moves: 'a2a3 a7a6',
  rating,
  ratingDeviation: 0,
  popularity: null,
  plays: 100,
  gameUrl: `https://lichess.org/${id}`,
  openingTags: null,
  themes,
  ...overrides,
});

describe('upsertPuzzlePayloads', () => {
  it('uses bounded multi-row statements in a single transaction', async () => {
    const db = await createTestDb();
    const statements: Array<{ sql: string; args?: unknown[] }> = [];
    const originalBatch = db.batch.bind(db);
    vi.spyOn(db, 'batch').mockImplementation(async (batchStatements, mode) => {
      statements.push(...batchStatements);
      return originalBatch(batchStatements, mode);
    });

    const payloads = Array.from({ length: 120 }, (_, i) =>
      payload(`bulk${i + 1}`, 1500 + i, ['fork', 'short', 'oneMove']),
    );
    await upsertPuzzlePayloads(db, payloads);

    expect(db.batch).toHaveBeenCalledTimes(1);
    // 120 puzzles => 2 puzzle chunks (100 + 20) and one 360-pair theme chunk.
    expect(statements).toHaveLength(3);
    const puzzleStatements = statements.filter(statement => statement.sql.includes('INSERT INTO puzzles'));
    expect(puzzleStatements).toHaveLength(2);
    expect(puzzleStatements[0]!.sql).toContain('ON CONFLICT (id) DO UPDATE');
    expect(puzzleStatements[0]!.args).toHaveLength(100 * 9);
    const themeStatements = statements.filter(statement =>
      statement.sql.includes('INSERT INTO puzzle_themes'),
    );
    expect(themeStatements).toHaveLength(1);
    expect(themeStatements[0]!.sql).toContain('ON CONFLICT (puzzle_id, theme) DO NOTHING');
    expect(themeStatements[0]!.args).toHaveLength(120 * 3 * 2);

    const puzzleCount = await db.execute('SELECT COUNT(*) AS n FROM puzzles');
    expect(Number(puzzleCount.rows[0]?.n)).toBe(120);
    const themeCount = await db.execute('SELECT COUNT(*) AS n FROM puzzle_themes');
    expect(Number(themeCount.rows[0]?.n)).toBe(360);
  });

  it('stays idempotent, preserves coalesced metadata and merges duplicate ids/themes', async () => {
    const db = await createTestDb();
    await upsertPuzzlePayloads(db, [
      payload('p1', 1500, ['fork', 'pin'], {
        popularity: 42,
        plays: 100,
        gameUrl: 'https://lichess.org/original',
        openingTags: 'opening',
      }),
    ]);
    await upsertPuzzlePayloads(db, [
      payload('p1', 1600, ['fork', 'skewer'], {
        popularity: null,
        plays: null,
        gameUrl: null,
        openingTags: null,
      }),
    ]);

    const p1 = await db.execute(
      'SELECT rating, popularity, plays, game_url, opening_tags FROM puzzles WHERE id = ?',
      ['p1'],
    );
    expect(p1.rows[0]).toMatchObject({
      rating: 1600,
      popularity: 42,
      plays: 100,
      game_url: 'https://lichess.org/original',
      opening_tags: 'opening',
    });
    const p1Themes = await db.execute('SELECT theme FROM puzzle_themes WHERE puzzle_id = ? ORDER BY theme', [
      'p1',
    ]);
    expect(p1Themes.rows.map(row => row.theme)).toEqual(['fork', 'pin', 'skewer']);

    await upsertPuzzlePayloads(db, [
      payload('p2', 1200, ['fork', 'fork'], { popularity: 7 }),
      payload('p2', 1300, ['pin', 'fork'], { popularity: null }),
    ]);
    const p2 = await db.execute('SELECT rating, popularity FROM puzzles WHERE id = ?', ['p2']);
    expect(p2.rows[0]).toMatchObject({ rating: 1300, popularity: 7 });
    const p2Themes = await db.execute('SELECT theme FROM puzzle_themes WHERE puzzle_id = ? ORDER BY theme', [
      'p2',
    ]);
    expect(p2Themes.rows.map(row => row.theme)).toEqual(['fork', 'pin']);
  });
});
