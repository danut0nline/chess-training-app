// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { Run, WoodpeckerSet } from '../../../shared/woodpecker';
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

describe('WoodpeckerSetPage cycles', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };

  const app = () =>
    ({
      auth: { me },
      config: { lichessHost: 'https://lichess.org' },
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

  it('lists the last cycle and renders every cycle as its own section', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce({ set, runs: [activeRun, freshRun] } as never);
    new WoodpeckerSetPage(app(), me, 'set1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Cycles per run'));

    const headers = [...document.querySelectorAll('table thead th')].map(th => th.textContent);
    expect(headers).toEqual(['Status', 'Cycle', 'Puzzles', 'Performance', 'Time', 'Started']);

    const rows = [...document.querySelectorAll('table tbody tr')];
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
  });
});
