// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildReport, weaknessScore, type Attempt } from '../evaluation.ts';

const attempt = (
  puzzleId: string,
  round: number,
  durationMs: number,
  result: 'solved' | 'failed',
): Attempt => ({
  puzzleId,
  round,
  durationMs,
  result,
});

const themes = new Map([
  ['fork1', ['fork']],
  ['fork2', ['fork']],
  ['fork3', ['fork']],
  ['pin1', ['pin']],
  ['pin2', ['pin']],
  ['pin3', ['pin']],
]);

const report = () =>
  buildReport({
    runId: 'run1',
    setId: 'set1',
    setName: 'Test set',
    attempts: [
      attempt('fork1', 1, 1000, 'solved'),
      attempt('fork2', 1, 2000, 'failed'),
      attempt('fork3', 1, 3000, 'failed'),
      attempt('pin1', 2, 1000, 'solved'),
      attempt('pin2', 2, 1000, 'solved'),
      attempt('pin3', 2, 1000, 'solved'),
    ],
    themesByPuzzle: themes,
    generatedAt: 123,
  });

describe('buildReport', () => {
  it('aggregates overall, round and theme stats', () => {
    const r = report();
    expect(r.attempts).toBe(6);
    expect(r.solved).toBe(4);
    expect(r.failed).toBe(2);
    expect(r.accuracy).toBeCloseTo(4 / 6);
    expect(r.totalMs).toBe(9000);
    expect(r.rounds.map(x => x.round)).toEqual([1, 2]);
    expect(r.rounds[0].accuracy).toBeCloseTo(1 / 3);
    expect(r.rounds[0].totalMs).toBe(6000);
    expect(r.rounds[1].accuracy).toBe(1);
    expect(r.rounds[1].totalMs).toBe(3000);
    const fork = r.themes.find(t => t.theme === 'fork')!;
    expect(fork.attempts).toBe(3);
    expect(fork.accuracy).toBeCloseTo(1 / 3);
    expect(fork.avgMs).toBe(2000);
    expect(fork.avgSolvedMs).toBe(1000);
    const pin = r.themes.find(t => t.theme === 'pin')!;
    expect(pin.accuracy).toBe(1);
  });

  it('ranks weak themes first and drops themes with too few attempts', () => {
    const r = report();
    expect(r.weaknesses.map(w => w.theme)).toEqual(['fork', 'pin']);
    expect(r.weaknesses[0].score).toBeGreaterThan(r.weaknesses[1].score);
  });

  it('handles an empty run', () => {
    const r = buildReport({
      runId: 'run',
      setId: 'set',
      setName: 'Empty',
      attempts: [],
      themesByPuzzle: new Map(),
      generatedAt: 0,
    });
    expect(r.accuracy).toBe(0);
    expect(r.weaknesses).toEqual([]);
    expect(r.rounds).toEqual([]);
  });
});

describe('weaknessScore', () => {
  it('rewards accuracy and punishes slowness', () => {
    expect(weaknessScore(1, 1000, 1000)).toBe(0);
    expect(weaknessScore(0, 1000, 1000)).toBe(100);
    expect(weaknessScore(0.5, 2000, 1000)).toBeGreaterThan(weaknessScore(0.5, 1000, 1000));
    expect(weaknessScore(0.5, 500, 1000)).toBe(weaknessScore(0.5, 1000, 1000));
  });
});
