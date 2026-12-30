// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  extractMistakePuzzles,
  chessComUserColor,
  mistakePuzzleId,
  saveMistakePuzzles,
  reconcileMistakePuzzles,
} from '../gameMistakes.ts';
import { createTestDb } from './helpers/testDb.ts';
import type { MoveAnalysis } from '../../shared/chesscomAnalysis.ts';

const makeMove = (
  over: Partial<MoveAnalysis> & Pick<MoveAnalysis, 'ply' | 'san' | 'uci' | 'fenBefore' | 'fenAfter'>,
): MoveAnalysis => ({
  evalCp: 0,
  mate: null,
  bestUci: null,
  bestEvalCp: null,
  bestMate: null,
  classification: 'good',
  winLoss: 0,
  keyMoment: false,
  ...over,
});

describe('game mistake extraction', () => {
  it('extracts only user-side mistake/blunder moves', () => {
    const moves: MoveAnalysis[] = [
      makeMove({
        ply: 1,
        san: 'e4',
        uci: 'e2e4',
        fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        classification: 'good',
        bestUci: 'e2e4',
      }),
      makeMove({
        ply: 2,
        san: 'e5',
        uci: 'e7e5',
        fenBefore: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        fenAfter: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
        classification: 'mistake',
        bestUci: 'c7c5',
      }),
      makeMove({
        ply: 3,
        san: 'Qh5',
        uci: 'd1h5',
        fenBefore: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
        fenAfter: 'rnbqkbnr/pppp1ppp/8/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR b KQkq - 1 2',
        classification: 'blunder',
        bestUci: 'g1f3',
      }),
      makeMove({
        ply: 4,
        san: 'Nc6',
        uci: 'b8c6',
        fenBefore: 'rnbqkbnr/pppp1ppp/8/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR b KQkq - 1 2',
        fenAfter: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3',
        classification: 'inaccuracy',
        bestUci: 'g7g6',
      }),
    ];

    const white = extractMistakePuzzles(
      { source: 'chesscom', sourceGameId: 'g1', gameUrl: 'https://chess.com/game/1' },
      moves,
      'white',
    );
    expect(white).toHaveLength(1);
    expect(white[0]).toMatchObject({ ply: 3, classification: 'blunder', playedSan: 'Qh5', bestUci: 'g1f3' });
    expect(white[0]!.puzzleId).toBe(mistakePuzzleId('chesscom', 'g1', 3));
    expect(white[0]!.puzzleFen).toBe(moves[1]!.fenBefore);
    expect(white[0]!.puzzleMoves).toBe('e7e5 g1f3');

    const black = extractMistakePuzzles(
      { source: 'chesscom', sourceGameId: 'g1', gameUrl: null },
      moves,
      'black',
    );
    expect(black).toHaveLength(1);
    expect(black[0]).toMatchObject({ ply: 2, classification: 'mistake' });
  });

  it('handles first-move blunder as player-first puzzle', () => {
    const moves: MoveAnalysis[] = [
      makeMove({
        ply: 1,
        san: 'f3',
        uci: 'f2f3',
        fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        fenAfter: 'rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1',
        classification: 'blunder',
        bestUci: 'e2e4',
      }),
    ];
    const out = extractMistakePuzzles(
      { source: 'chesscom', sourceGameId: 'g2', gameUrl: null },
      moves,
      'white',
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.puzzleFen).toBe(moves[0]!.fenBefore);
    expect(out[0]!.puzzleMoves).toBe('e2e4');
  });

  it('resolves chess.com user color case-insensitively', () => {
    expect(chessComUserColor('MyUser', 'myuser', 'other')).toBe('white');
    expect(chessComUserColor('MyUser', 'other', 'MyUser')).toBe('black');
    expect(chessComUserColor('none', 'a', 'b')).toBeNull();
    expect(chessComUserColor(null, 'a', 'b')).toBeNull();
  });
});

describe('saveMistakePuzzles', () => {
  it('reconciles one user without removing another user’s shared Lichess puzzle', async () => {
    const db = await createTestDb();
    const source = { source: 'lichess' as const, sourceGameId: 'same', gameUrl: 'https://lichess.org/same' };
    const puzzles = extractMistakePuzzles(
      source,
      [
        makeMove({
          ply: 1,
          san: 'e4',
          uci: 'e2e4',
          fenBefore: 'fen',
          fenAfter: 'fen',
          classification: 'mistake',
          bestUci: 'd2d4',
        }),
      ],
      'white',
    );
    await saveMistakePuzzles(db, 'u1', puzzles);
    await saveMistakePuzzles(db, 'u2', puzzles);
    await db.transaction(tx => reconcileMistakePuzzles(tx, 'u1', source, [], Date.now()));
    const mistakes = await db.execute('SELECT user_id FROM game_mistake_puzzles');
    const cards = await db.execute('SELECT user_id FROM review_cards');
    expect(mistakes.rows).toEqual([{ user_id: 'u2' }]);
    expect(cards.rows).toEqual([{ user_id: 'u2' }]);
    expect((await db.execute('SELECT id FROM puzzles')).rows).toHaveLength(1);
  });

  it('keeps shared classification themes still used by another user', async () => {
    const db = await createTestDb();
    const source = { source: 'lichess' as const, sourceGameId: 'same', gameUrl: null };
    const extract = (classification: 'mistake' | 'blunder') =>
      extractMistakePuzzles(
        source,
        [
          makeMove({
            ply: 1,
            san: 'e4',
            uci: 'e2e4',
            fenBefore: 'fen',
            fenAfter: 'fen',
            classification,
            bestUci: 'd2d4',
          }),
        ],
        'white',
      );
    const themes = async () =>
      (
        await db.execute({
          sql: `SELECT theme FROM puzzle_themes WHERE puzzle_id = ? AND theme IN ('mistake', 'blunder') ORDER BY theme`,
          args: [extract('mistake')[0]!.puzzleId],
        })
      ).rows.map(row => row.theme);
    await saveMistakePuzzles(db, 'u1', extract('mistake'));
    await saveMistakePuzzles(db, 'u2', extract('blunder'));
    expect(await themes()).toEqual(['blunder', 'mistake']);
    await saveMistakePuzzles(db, 'u2', extract('mistake'));
    expect(await themes()).toEqual(['mistake']);
  });

  it('removes generated themes from stale puzzles once no user references them', async () => {
    const db = await createTestDb();
    const source = { source: 'chesscom' as const, sourceGameId: 'shared', gameUrl: null };
    const puzzles = extractMistakePuzzles(
      source,
      [
        makeMove({
          ply: 1,
          san: 'e4',
          uci: 'e2e4',
          fenBefore: 'fen',
          fenAfter: 'fen',
          classification: 'blunder',
          bestUci: 'd2d4',
        }),
      ],
      'white',
    );
    const puzzleId = puzzles[0]!.puzzleId;
    await saveMistakePuzzles(db, 'u1', puzzles);
    await saveMistakePuzzles(db, 'u2', puzzles);
    const themes = async () =>
      (
        await db.execute({
          sql: 'SELECT theme FROM puzzle_themes WHERE puzzle_id = ? ORDER BY theme',
          args: [puzzleId],
        })
      ).rows.map(row => row.theme);
    await db.transaction(tx => reconcileMistakePuzzles(tx, 'u1', source, [], Date.now()));
    expect(await themes()).toEqual(['blunder', 'gameMistake']);
    await db.transaction(tx => reconcileMistakePuzzles(tx, 'u2', source, [], Date.now()));
    expect(await themes()).toEqual([]);
    expect(
      (await db.execute({ sql: 'SELECT id FROM puzzles WHERE id = ?', args: [puzzleId] })).rows,
    ).toHaveLength(1);
  });

  it('inserts puzzle + review card idempotently', async () => {
    const db = await createTestDb();
    const moves: MoveAnalysis[] = [
      makeMove({
        ply: 1,
        san: 'e4',
        uci: 'e2e4',
        fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        classification: 'good',
        bestUci: 'e2e4',
      }),
      makeMove({
        ply: 2,
        san: 'f6',
        uci: 'f7f6',
        fenBefore: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        fenAfter: 'rnbqkbnr/ppppp1pp/5p2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
        classification: 'blunder',
        bestUci: 'e7e5',
      }),
    ];
    const extracted = extractMistakePuzzles(
      { source: 'chesscom', sourceGameId: 'g9', gameUrl: 'https://chess.com/g/9' },
      moves,
      'black',
    );
    await saveMistakePuzzles(db, 'u1', extracted, 1000);
    await saveMistakePuzzles(db, 'u1', extracted, 2000);

    const puzzles = await db.execute({
      sql: 'SELECT * FROM puzzles WHERE id = ?',
      args: [extracted[0]!.puzzleId],
    });
    expect(puzzles.rows).toHaveLength(1);
    const cards = await db.execute({
      sql: 'SELECT * FROM review_cards WHERE user_id = ? AND puzzle_id = ?',
      args: ['u1', extracted[0]!.puzzleId],
    });
    expect(cards.rows).toHaveLength(1);
    expect(Number(cards.rows[0]!.due_at)).toBe(1000);
    const src = await db.execute({
      sql: 'SELECT * FROM game_mistake_puzzles WHERE user_id = ?',
      args: ['u1'],
    });
    expect(src.rows).toHaveLength(1);
  });
});
