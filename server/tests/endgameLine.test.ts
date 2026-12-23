// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { optimalTraineeMoveCount } from '../endgameLine.ts';
import type { SyzygyQueryResult } from '../syzygy.ts';

const challenge = (fen: string, objective: 'win' | 'draw' = 'win') => ({
  normalizedFen: fen,
  sideToTrain: (new Chess(fen).turn() === 'w' ? 'white' : 'black') as 'white' | 'black',
  objective,
});

const probeFor = (line: Record<string, string>) => {
  const calls: string[] = [];
  const probe = async (fen: string): Promise<SyzygyQueryResult> => {
    calls.push(fen);
    const uci = line[fen.split(' ').slice(0, 2).join(' ')];
    const game = new Chess(fen);
    const move = uci
      ? game
          .moves({ verbose: true })
          .find(candidate => `${candidate.from}${candidate.to}${candidate.promotion ?? ''}` === uci)
      : undefined;
    if (!move) return { kind: 'failure' };
    return {
      kind: 'supported',
      evaluation: {
        source: 'syzygy',
        wdl: 2,
        dtz: 1,
        bestMove: { uci, san: move.san, wdl: 2, dtz: 1 },
        moves: [{ uci, san: move.san, wdl: 2, dtz: 1 }],
      },
    };
  };
  return { probe, calls };
};

describe('optimal endgame line reference', () => {
  it('counts the trainee moves in the canonical best-move line', async () => {
    const { probe, calls } = probeFor({
      'k7/8/1K6/8/8/8/8/Q7 w': 'a1h1',
      'k7/8/1K6/8/8/8/8/7Q b': 'a8b8',
      '1k6/8/1K6/8/8/8/8/7Q w': 'h1h8',
    });

    expect(await optimalTraineeMoveCount(challenge('k7/8/1K6/8/8/8/8/Q7 w - - 0 1'), probe)).toBe(2);
    expect(calls).toHaveLength(3);
  });

  it('stops at the mating move of the trainee', async () => {
    const { probe, calls } = probeFor({ 'k7/2P5/1K6/8/8/8/8/8 w': 'c7c8q' });

    expect(await optimalTraineeMoveCount(challenge('k7/2P5/1K6/8/8/8/8/8 w - - 0 1'), probe)).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it('records a zero-move reference for an already solved position', async () => {
    const { probe, calls } = probeFor({});

    expect(await optimalTraineeMoveCount(challenge('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', 'draw'), probe)).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('returns undefined when the tablebase cannot supply the whole line', async () => {
    const unsupported = async (): Promise<SyzygyQueryResult> => ({ kind: 'unsupported' });
    const noBestMove = async (): Promise<SyzygyQueryResult> => ({
      kind: 'supported',
      evaluation: { source: 'syzygy', wdl: 2, dtz: 1, bestMove: null, moves: [] },
    });

    expect(
      await optimalTraineeMoveCount(challenge('k7/2P5/1K6/8/8/8/8/8 w - - 0 1'), unsupported),
    ).toBeUndefined();
    expect(
      await optimalTraineeMoveCount(challenge('k7/2P5/1K6/8/8/8/8/8 w - - 0 1'), noBestMove),
    ).toBeUndefined();
  });
});
