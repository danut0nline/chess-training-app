// @vitest-environment node
import { Chess } from 'chess.js';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REPERTOIRE_SETTINGS } from '../../shared/repertoire.ts';
import { validatedOccurrences, type AnalyzedGame } from '../repertoireEvidence.ts';
import { buildRepertoire, mergeGenerated } from '../repertoireGeneration.ts';
import { parsePgn } from '../repertoirePgn.ts';

function source(id: string, moves: string[], repair?: { ply: number; best: string }): AnalyzedGame {
  const chess = new Chess();
  const analysis = moves.map((san, index) => {
    const before = chess.fen();
    const move = chess.move(san);
    return {
      ply: index + 1,
      san: move.san,
      uci: move.from + move.to + (move.promotion ?? ''),
      fenBefore: before,
      fenAfter: chess.fen(),
      classification: repair?.ply === index + 1 ? 'mistake' : 'good',
      bestUci: repair?.ply === index + 1 ? repair.best : null,
    };
  });
  return {
    id,
    url: `https://lichess.org/${id}`,
    pgn: chess.pgn(),
    endTime: 1,
    white: 'alice',
    black: 'bob',
    analysis: { moves: analysis },
  };
}

describe('repertoire generation', () => {
  it('reports missing grounded notes even when explorer prose exists', async () => {
    const game = source('quiet', ['a3', 'a6']);
    const attackers = vi.spyOn(Chess.prototype, 'attackers').mockReturnValue([]);
    try {
      const generated = await buildRepertoire(
        'white',
        [validatedOccurrences(game, 'white', 1)],
        { ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 },
        async () => ({ sample: 100, moves: [{ uci: 'a7a6', games: 100 }] }),
      );
      expect(generated.root.children[0]!.children[0]!.comments.join(' ')).toContain('Explorer:');
      expect(generated.coverage.unresolved).toContain(
        'No useful grounded explanation is available for 2 moves.',
      );
    } finally {
      attackers.mockRestore();
    }
  });

  it('uses the exact local 5% opponent threshold and reports sample evidence', async () => {
    const game = source('first', ['e4', 'e5']);
    const generated = await buildRepertoire(
      'white',
      [validatedOccurrences(game, 'white', 1)],
      { ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 },
      async () => ({
        sample: 100,
        moves: [
          { uci: 'e7e5', games: 5 },
          { uci: 'c7c5', games: 4 },
        ],
      }),
    );
    const replies = generated.root.children[0]!.children;
    expect(replies.map(move => move.uci)).toEqual(['e7e5']);
    expect(replies[0]!.comments.join(' ')).toContain('5 of 100');
    expect(replies[0]!.ply).toBe(2);
  });

  it('retains independently analyzed alternatives and flags sparse evidence', async () => {
    const games = [source('first', ['e4']), source('second', ['d4'])];
    const generated = await buildRepertoire(
      'white',
      games.map(game => validatedOccurrences(game, 'white', 1)),
      { ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 },
      async () => ({ sample: 3, moves: [{ uci: 'e7e5', games: 1 }] }),
    );
    expect(generated.root.children.map(move => move.uci)).toEqual(['d2d4', 'e2e4']);
    expect(generated.coverage.unresolved.some(message => message.includes('sparse explorer sample 3'))).toBe(
      true,
    );
  });

  it('repairs only validated mistakes and never attaches the old position continuation', async () => {
    const game = source('repair', ['e4', 'c5', 'Nf3'], { ply: 1, best: 'd2d4' });
    const generated = await buildRepertoire(
      'white',
      [validatedOccurrences(game, 'white', 2)],
      { ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 2 },
      async () => {
        throw new Error('unavailable');
      },
    );
    expect(generated.root.children[0]!.uci).toBe('d2d4');
    expect(generated.root.children[0]!.comments.join(' ')).toContain(
      'places a pawn on the central square d4',
    );
    expect(generated.root.children[0]!.children).toEqual([]);
    expect(generated.coverage.repairs).toBe(1);
    expect(generated.coverage.unresolved.some(message => message.includes('unavailable'))).toBe(true);
  });

  it('repairs the player move for Black after an explorer reply', async () => {
    const game = source('black', ['e4', 'e5', 'Nf3'], { ply: 2, best: 'c7c5' });
    const generated = await buildRepertoire(
      'black',
      [validatedOccurrences(game, 'black', 2)],
      { ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 },
      async () => ({ sample: 100, moves: [{ uci: 'e2e4', games: 100 }] }),
    );
    expect(generated.root.children[0]!.uci).toBe('e2e4');
    expect(generated.root.children[0]!.children[0]!.uci).toBe('c7c5');
    expect(generated.coverage.repairs).toBe(1);
  });

  it('shares evidence at transpositions while retaining distinct source occurrences', async () => {
    const games = [
      source('first', ['Nf3', 'Nf6', 'g3', 'g6', 'Bg2']),
      source('second', ['g3', 'g6', 'Nf3', 'Nf6', 'd4']),
    ];
    const occurrences = games.map(game => validatedOccurrences(game, 'white', 3));
    const generated = await buildRepertoire(
      'white',
      occurrences,
      { ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 3 },
      async fen => ({
        sample: 100,
        moves: [
          ...new Set(
            occurrences
              .flat()
              .filter(o => o.positionKey === fen.split(' ').slice(0, 4).join(' '))
              .map(o => o.playedUci),
          ),
        ].map(uci => ({ uci, games: 50 })),
      }),
    );
    const transposed = generated.root.children.map(root => root.children[0]!.children[0]!.children[0]!);
    expect(transposed[0]!.positionKey).toBe(transposed[1]!.positionKey);
    expect(transposed[0]!.children.map(child => child.san).sort()).toEqual(['Bg2', 'd4']);
    expect(transposed[1]!.children.map(child => child.san).sort()).toEqual(['Bg2', 'd4']);
    expect(
      generated.occurrences
        .filter(o => o.positionKey === transposed[0]!.positionKey)
        .map(o => o.gameId)
        .sort(),
    ).toEqual(['first', 'second']);
  });

  it('stops at exactly 30 plies by default', async () => {
    const board = new Chess();
    const sans: string[] = [];
    for (let i = 0; i < 30; i++) {
      const legal = board.moves({ verbose: true });
      const move = legal.find(m => !m.san.includes('+') && !m.san.includes('#')) ?? legal[0]!;
      sans.push(board.move(move).san);
    }
    const game = source('long', sans);
    const occurrences = validatedOccurrences(game, 'white', 15);
    const generated = await buildRepertoire(
      'white',
      [occurrences],
      DEFAULT_REPERTOIRE_SETTINGS,
      async fen => {
        const played = occurrences.find(o => o.fenBefore === fen)!;
        return { sample: 20, moves: [{ uci: played.playedUci, games: 20 }] };
      },
    );
    let node = generated.root;
    for (let ply = 1; ply <= 30; ply++) {
      node = node.children[0]!;
      expect(node.ply).toBe(ply);
    }
    expect(node.children).toEqual([]);
  });

  it('reports exhausted time and lookup budgets without inventing evidence', async () => {
    const game = source('budget', ['e4', 'e5']);
    const evidence = [validatedOccurrences(game, 'white', 1)];
    let lookups = 0;
    const lookup = async () => {
      lookups++;
      return { sample: 100, moves: [{ uci: 'e7e5', games: 100 }] };
    };
    const expired = await buildRepertoire(
      'white',
      evidence,
      DEFAULT_REPERTOIRE_SETTINGS,
      lookup,
      true,
      Date.now() - 1,
    );
    expect(expired.root.children).toEqual([]);
    expect(expired.coverage.unresolved.join(' ')).toContain('time limit');
    const limited = await buildRepertoire(
      'white',
      evidence,
      { ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 },
      lookup,
      true,
      Date.now() + 5000,
      0,
    );
    expect(limited.coverage.unresolved.join(' ')).toContain('lookup limit');
    expect(lookups).toBe(0);
  });

  it('merges additions without deleting manual comments or variations and is idempotent', () => {
    const existing = parsePgn('1. e4 { Human note } (1. d4 d5) e5 *')[0]!.root;
    const generated = parsePgn('1. e4 c5 (1... e5 2. Nf3) *')[0]!.root;
    expect(mergeGenerated(existing, generated)).toBe(true);
    expect(existing.children[0]!.comments).toEqual(['Human note']);
    expect(existing.children.map(child => child.san)).toEqual(['e4', 'd4']);
    expect(existing.children[0]!.children.map(child => child.san)).toEqual(['e5', 'c5']);
    expect(mergeGenerated(existing, generated)).toBe(false);
  });
});
