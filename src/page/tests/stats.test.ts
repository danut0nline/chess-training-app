// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { PuzzleDashboard, StatsDashboard } from '../../../shared/lichess';
import { fetchStatsDashboard, StatsApiError } from '../../stats/api';
import { Stats } from '../stats';

vi.mock('../../stats/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../../stats/api')>();
  return { ...actual, fetchStatsDashboard: vi.fn() };
});

const me: Me = { id: 'u1', username: 'User' } as Me;

const sampleDashboard: PuzzleDashboard = {
  days: 30,
  global: { nb: 20, firstWins: 15, replayWins: 2, puzzleRatingAvg: 1500, performance: 1750 },
  themes: {
    fork: {
      theme: 'Fork',
      results: { nb: 10, firstWins: 8, replayWins: 1, puzzleRatingAvg: 1400, performance: 1800 },
    },
    pin: {
      theme: 'Pin',
      results: { nb: 10, firstWins: 4, replayWins: 1, puzzleRatingAvg: 1600, performance: 1650 },
    },
  },
};

const sampleStats = (overrides: Partial<StatsDashboard> = {}): StatsDashboard => ({
  dashboard: sampleDashboard,
  fetchedAt: Date.UTC(2026, 0, 1, 12),
  cached: true,
  ...overrides,
});

describe('Stats page', () => {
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

  const render = async (): Promise<Stats> => {
    const page = new Stats(app(), me);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Lichess stats'));
    return page;
  };

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(fetchStatsDashboard).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('renders global stats, themes sorted by accuracy, and the cached timestamp', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('1750'));
    expect(fetchStatsDashboard).toHaveBeenCalledWith(30, false);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Puzzles played');
    expect(text).toContain('20');
    expect(text).toContain('Accuracy');
    expect(text).toContain('75%');
    expect(text).toContain('(cached)');
    expect(text).toContain('Strengths');
    expect(text).toContain('Improvement areas');
    expect(text).toContain('Fork');
    expect(text).toContain('Pin');
    expect(text.indexOf('Fork')).toBeLessThan(text.indexOf('Pin'));
  });

  it('refreshes on demand and changes the lookback period', async () => {
    vi.mocked(fetchStatsDashboard)
      .mockResolvedValueOnce(sampleStats({ cached: true }))
      .mockResolvedValueOnce(
        sampleStats({
          cached: false,
          dashboard: {
            ...sampleDashboard,
            global: { ...sampleDashboard.global, performance: 1800 },
          },
        }),
      )
      .mockResolvedValueOnce(
        sampleStats({
          cached: false,
          dashboard: { ...sampleDashboard, days: 7 },
        }),
      );
    await render();
    await vi.waitFor(() => expect(document.body.textContent).toContain('1750'));

    const refresh = document.querySelector<HTMLButtonElement>('button.btn-outline-primary')!;
    refresh.click();
    await vi.waitFor(() => expect(fetchStatsDashboard).toHaveBeenCalledWith(30, true));
    await vi.waitFor(() => expect(document.body.textContent).toContain('1800'));
    expect(document.body.textContent).not.toContain('(cached)');

    const select = document.querySelector<HTMLSelectElement>('#stats-days')!;
    select.value = '7';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(fetchStatsDashboard).toHaveBeenCalledWith(7, false));
  });

  it('prompts to reconnect Lichess when the dashboard reports reconnect', async () => {
    vi.mocked(fetchStatsDashboard)
      .mockRejectedValueOnce(new StatsApiError('Reconnect Lichess to grant puzzle access.', 401, 'reconnect'))
      .mockResolvedValueOnce(sampleStats());
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Reconnect Lichess'));
    const reconnect = document.querySelector<HTMLAnchorElement>('a.btn.btn-primary');
    expect(reconnect?.getAttribute('href')).toContain('/api/auth/login');
    expect(document.body.textContent).toContain('Reconnect Lichess to grant puzzle access.');

    document.querySelector<HTMLButtonElement>('button.btn-outline-primary')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('1750'));
    expect(document.body.textContent).not.toContain('Reconnect Lichess to grant');
  });
});
