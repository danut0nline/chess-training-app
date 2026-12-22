// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { Run, WoodpeckerSet, WoodpeckerSetStats } from '../../../shared/woodpecker';
import { apiGet } from '../../woodpecker/api';
import { WoodpeckerSetPage } from '../woodpeckerSet';

vi.mock('page', () => ({ default: vi.fn() }));
vi.mock('../../woodpecker/api', () => ({ apiDelete: vi.fn(), apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const set: WoodpeckerSet = {
  id: 'set1',
  name: 'Forks',
  themes: ['fork'],
  ratingMin: 1000,
  ratingMax: 2000,
  puzzleCount: 20,
  repetitions: 4,
  mode: 'normal',
  createdAt: 1,
};

const activeRun: Run = {
  id: 'run2',
  setId: 'set1',
  setName: 'Forks',
  mode: 'normal',
  status: 'active',
  startedAt: 1700000000000,
  rounds: 4,
  round: 2,
  solved: 19,
  failed: 6,
  total: 25,
  setSize: 20,
  roundStats: [
    { round: 1, attempts: 20, solved: 16, failed: 4, accuracy: 0.8, avgMs: 12000, totalMs: 240000 },
    { round: 2, attempts: 5, solved: 3, failed: 2, accuracy: 0.6, avgMs: 8000, totalMs: 40000 },
  ],
};

const freshRun: Run = {
  id: 'run3',
  setId: 'set1',
  setName: 'Forks',
  mode: 'normal',
  status: 'active',
  startedAt: 1700000100000,
  rounds: 4,
  round: 1,
  solved: 0,
  failed: 0,
  total: 0,
  setSize: 20,
  roundStats: [],
};

const stats: WoodpeckerSetStats = {
  setId: 'set1',
  runId: 'run2',
  setSize: 20,
  rounds: 4,
  cycles: [
    {
      round: 1,
      attempts: 20,
      solved: 16,
      failed: 4,
      accuracy: 0.8,
      avgMs: 12000,
      totalMs: 240000,
      secPerPuzzle: 12,
      firstTryAttempts: 20,
      firstTrySolved: 16,
    },
    {
      round: 2,
      attempts: 5,
      solved: 3,
      failed: 2,
      accuracy: 0.6,
      accuracyDelta: -0.2,
      avgMs: 8000,
      totalMs: 40000,
      secPerPuzzle: 8,
      speedup: 1.5,
      firstTryAttempts: 0,
      firstTrySolved: 0,
    },
  ],
  firstTryRate: 0.8,
  activeCycle: 2,
  activeCycleAttempts: 5,
  cyclesCompleted: 1,
  speedup: 1.5,
  baselineAccuracy: 0.76,
  themes: [
    { theme: 'pin', attempts: 8, accuracy: 0.5, delta: -0.26 },
    { theme: 'fork', attempts: 25, accuracy: 0.76, delta: 0 },
  ],
  leeches: [
    {
      puzzleId: 'p1',
      rating: 1500,
      themes: ['fork'],
      failedCycles: 2,
      failedAttempts: 2,
      lastFailedAt: 1700000000000,
      dueAt: 1700000000000,
    },
  ],
  overdueReviews: 3,
  activity: { streak: 2, days14: 5, days30: 12 },
};

describe('WoodpeckerSetPage cycles', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };

  const app = () =>
    ({
      auth: { me },
      redraw,
    }) as unknown as App;

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(apiGet).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('lists the last cycle, renders every cycle and shows aggregate stats', async () => {
    vi.mocked(apiGet).mockImplementation((async (path: string) => {
      if (path === '/sets/set1') return { set, runs: [activeRun, freshRun] };
      if (path === '/sets/set1/stats') return stats;
      throw new Error(`unexpected GET ${path}`);
    }) as never);
    new WoodpeckerSetPage(app(), 'set1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Cycles per run'));

    const headers = [...document.querySelectorAll('table.runs-table thead th')].map(th => th.textContent);
    expect(headers).toEqual(['Status', 'Cycle', 'Puzzles', 'Accuracy', 'Time', 'Started']);

    const rows = [...document.querySelectorAll('table.runs-table tbody tr')];
    expect(rows).toHaveLength(2);
    const cellsOf = (row: Element) => [...row.querySelectorAll('td')].map(td => td.textContent);
    expect(cellsOf(rows[0]).slice(0, 5)).toEqual(['Active', '2 / 4', '5 / 20', '60% · 0:08 avg', '4:40']);
    expect(cellsOf(rows[1]).slice(0, 5)).toEqual(['Active', '1 / 4', '0 / 20', '–', '–']);

    const text = document.body.textContent;
    expect(text).toContain('Cycle 1 / 4');
    expect(text).toContain('Cycle 2 / 4');
    expect(text).toContain('80% accuracy · 0:12 avg · 4:00 total');
    expect(text).toContain('60% accuracy · 0:08 avg · 0:40 total');
    expect(text).toContain('20 / 20 puzzles · 16 solved · 4 failed');
    expect(text).toContain('5 / 20 puzzles · 3 solved · 2 failed');
    expect(text).toContain('Current');
    expect(text).toContain('No puzzles attempted in this run yet.');

    expect(text).toContain('Woodpecker statistics');
    expect(text).toContain('First-try rate');
    expect(text).toContain('Speedup vs cycle 1');
    expect(text).toContain('1.50×');
    expect(text).toContain('Cycle breakdown');
    expect(text).toContain('Δ vs prev');
    expect(text).toContain('−20%');
    expect(text).toContain('12.0s');
    expect(text).toContain('Leech puzzles');
    expect(text).toContain('p1');
    expect(text).toContain('2 cycles failed');
    expect(text).toContain('Review due puzzles (3)');
    expect(text).toContain('Theme accuracy vs baseline');
    expect(text).toContain('Set baseline: 76%');
    expect(text).toContain('Active training days: 5 in the last 14 days, 12 in the last 30');
  });
});
