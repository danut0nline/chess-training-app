// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { buildPlans } from '../positionPlans.ts';

describe('position plans', () => {
  it('builds legal plans with arrows from MultiPV lines', () => {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
    const plans = buildPlans(
      fen,
      [
        { multipv: 2, score: { cp: -41, mate: null }, pv: ['f8e7', 'e1g1', 'g8f6'] },
        { multipv: 1, score: { cp: -20, mate: null }, pv: ['g8f6', 'd2d3', 'd7d6'] },
      ],
      6,
    );

    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatchObject({
      multipv: 1,
      san: 'Nf6',
      from: 'g8',
      to: 'f6',
      evalCp: -20,
      mate: null,
    });
    expect(plans[0]?.arrows[0]).toEqual({ orig: 'g8', dest: 'f6', brush: 'green' });
    expect(plans[0]?.text).toContain('knight');
    expect(plans[0]?.text).toContain('g8');
    expect(plans[1]?.san).toBe('Be7');
  });

  it('ignores illegal PV first moves', () => {
    const fen = new Chess().fen();
    const plans = buildPlans(fen, [{ multipv: 1, score: { cp: 0, mate: null }, pv: ['e2e5', 'e7e5'] }], 6);
    expect(plans).toEqual([]);
  });

  it('describes captures', () => {
    const fen = 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2';
    const plans = buildPlans(fen, [{ multipv: 1, score: { cp: 30, mate: null }, pv: ['e4d5', 'd8d5'] }], 6);
    expect(plans[0]?.text.toLowerCase()).toContain('captures');
    expect(plans[0]?.arrows[0]).toEqual({ orig: 'e4', dest: 'd5', brush: 'green' });
  });
});
