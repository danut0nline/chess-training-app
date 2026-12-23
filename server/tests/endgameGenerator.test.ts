// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ENDGAME_GENERATED_MATERIAL_FAMILIES, validateEndgameChallenge } from '../../shared/endgame.ts';
import {
  ENDGAME_GENERATOR_MAX_CANDIDATES,
  generateEndgameChallenge,
  type GeneratedMaterialFamily,
} from '../endgameGenerator.ts';
import type { SyzygyQueryResult } from '../syzygy.ts';

const supported = (wdl: -2 | -1 | 0 | 1 | 2): SyzygyQueryResult => ({
  kind: 'supported',
  evaluation: { source: 'syzygy', wdl, dtz: 0, bestMove: null, moves: [] },
});

describe('endgame challenge generation', () => {
  it.each([
    ['KPvK', 'white'],
    ['KvKP', 'black'],
    ['KQvK', 'white'],
    ['KvKQ', 'black'],
    ['KQRvKBN', 'white'],
    ['KvKQP', 'black'],
    ['KQRBNPvK', 'white'],
  ] as const)(
    'generates legal, Syzygy-filtered %s challenges for wins and draws',
    async (materialFamily, side) => {
      const calls: string[] = [];
      const probe = vi.fn(async (fen: string) => {
        calls.push(fen);
        return supported(2);
      });

      const win = await generateEndgameChallenge(
        { materialFamily, objective: 'win', seed: 'win-seed' },
        probe,
      );
      expect(win.kind).toBe('found');
      if (win.kind !== 'found') return;
      expect(win.challenge).toMatchObject({
        materialFamily,
        objective: 'win',
        sideToTrain: side,
        tablebase: { source: 'syzygy', wdl: 2 },
      });
      expect(
        validateEndgameChallenge({
          materialFamily,
          fen: win.challenge.normalizedFen,
          objective: 'win',
          sideToTrain: side,
          tablebase: win.challenge.tablebase,
        }).ok,
      ).toBe(true);

      const draw = await generateEndgameChallenge(
        { materialFamily, objective: 'draw', seed: 'draw-seed' },
        async () => supported(0),
      );
      expect(draw.kind).toBe('found');
      if (draw.kind === 'found') {
        expect(draw.challenge.objective).toBe('draw');
        expect(draw.challenge.sideToTrain).toBe(side);
        expect(draw.challenge.tablebase.wdl).toBe(0);
      }

      const defender = side === 'white' ? 'black' : 'white';
      const defensiveDraw = await generateEndgameChallenge(
        { materialFamily, objective: 'draw', sideToTrain: defender, seed: 'defensive-draw' },
        async () => supported(0),
      );
      expect(defensiveDraw.kind).toBe('found');
      if (defensiveDraw.kind === 'found') expect(defensiveDraw.challenge.sideToTrain).toBe(defender);

      expect(calls.length).toBeGreaterThan(0);
      expect(calls.length).toBeLessThanOrEqual(8);
    },
  );

  it('enumerates every non-bare-kings family with 3 to 7 pieces', () => {
    expect(ENDGAME_GENERATED_MATERIAL_FAMILIES).toHaveLength(3_002);
    expect(new Set(ENDGAME_GENERATED_MATERIAL_FAMILIES).size).toBe(3_002);
    expect(ENDGAME_GENERATED_MATERIAL_FAMILIES).toContain('KQvK');
    expect(ENDGAME_GENERATED_MATERIAL_FAMILIES).toContain('KQRBNPvK');
    expect(ENDGAME_GENERATED_MATERIAL_FAMILIES).toContain('KQvKBNP');
    expect(ENDGAME_GENERATED_MATERIAL_FAMILIES).not.toContain('KvK');
    expect(
      ENDGAME_GENERATED_MATERIAL_FAMILIES.every(family => {
        const [white, black] = family.split('v');
        return (
          (white?.length ?? 0) + (black?.length ?? 0) >= 3 && (white?.length ?? 0) + (black?.length ?? 0) <= 7
        );
      }),
    ).toBe(true);
  });

  it('skips unsupported and objective-mismatched probes within the fixed budget', async () => {
    const probe = vi
      .fn<(_: string) => Promise<SyzygyQueryResult>>()
      .mockResolvedValueOnce({ kind: 'unsupported' })
      .mockResolvedValueOnce(supported(0))
      .mockResolvedValueOnce(supported(2));

    const result = await generateEndgameChallenge(
      { materialFamily: 'KPvK', objective: 'win', seed: 'filtering', maxCandidates: 8 },
      probe,
    );

    expect(result.kind).toBe('found');
    expect(probe).toHaveBeenCalledTimes(3);
    if (result.kind === 'found') {
      expect(result.probes).toBe(3);
      expect(result.challenge.tablebase.wdl).toBe(2);
    }
  });

  it('returns a clear no-candidate result when the bounded probe budget is exhausted', async () => {
    const probe = vi.fn(async () => ({ kind: 'unsupported' as const }));
    const result = await generateEndgameChallenge(
      {
        materialFamily: 'KPvK',
        objective: 'draw',
        seed: 'none',
        maxCandidates: 4,
      },
      probe,
    );

    expect(result).toMatchObject({
      kind: 'no-candidate',
      reason: 'budget-exhausted',
      candidatesGenerated: 4,
    });
    expect(result.probes).toBeLessThanOrEqual(4);
    expect(probe).toHaveBeenCalledTimes(result.probes);
  });

  it('distinguishes upstream timeouts and failures from a no-candidate result', async () => {
    const timeout = await generateEndgameChallenge(
      { materialFamily: 'KPvK', objective: 'draw', seed: 'timeout', maxCandidates: 2 },
      async () => ({ kind: 'timeout' }),
    );
    const failure = await generateEndgameChallenge(
      { materialFamily: 'KPvK', objective: 'draw', seed: 'failure', maxCandidates: 2 },
      async () => ({ kind: 'failure' }),
    );

    expect(timeout).toMatchObject({ kind: 'upstream-error', reason: 'timeout' });
    expect(failure).toMatchObject({ kind: 'upstream-error', reason: 'failure' });
    expect(timeout.probes).toBeGreaterThan(0);
    expect(timeout.probes).toBeLessThanOrEqual(2);
    expect(failure.probes).toBeGreaterThan(0);
    expect(failure.probes).toBeLessThanOrEqual(2);
  });

  it('reproduces the same canonical position for a given seed', async () => {
    const options = {
      materialFamily: 'KPvK' as GeneratedMaterialFamily,
      objective: 'draw' as const,
      seed: 'repeatable',
    };
    const first = await generateEndgameChallenge(options, async () => supported(0));
    const second = await generateEndgameChallenge(options, async () => supported(0));

    expect(first.kind).toBe('found');
    expect(second.kind).toBe('found');
    if (first.kind === 'found' && second.kind === 'found') {
      expect(second.challenge.challengeId).toBe(first.challenge.challengeId);
      expect(second.challenge.normalizedFen).toBe(first.challenge.normalizedFen);
    }
  });

  it('rejects unknown families and budgets above the hard maximum without probing', async () => {
    const probe = vi.fn(async () => supported(0));
    const badFamily = await generateEndgameChallenge(
      { materialFamily: 'KXvK' as GeneratedMaterialFamily, objective: 'win', seed: 'bad-family' },
      probe,
    );
    const overBudget = await generateEndgameChallenge(
      {
        materialFamily: 'KPvK',
        objective: 'win',
        seed: 'over-budget',
        maxCandidates: ENDGAME_GENERATOR_MAX_CANDIDATES + 1,
      },
      probe,
    );

    expect(badFamily).toMatchObject({ kind: 'no-candidate', reason: 'invalid-request' });
    expect(overBudget).toMatchObject({ kind: 'no-candidate', reason: 'invalid-request' });
    expect(probe).not.toHaveBeenCalled();
  });
});
