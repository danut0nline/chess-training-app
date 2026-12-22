// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import navigate from 'page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { PuzzleDashboard, StatsDashboard } from '../../../shared/lichess';
import type { AppRatingOverview } from '../../../shared/rating';
import type { WoodpeckerSet } from '../../../shared/woodpecker';
import { apiPost } from '../../woodpecker/api';
import { fetchStatsDashboard, StatsApiError } from '../../stats/api';
import { fetchAppRatingOverview } from '../../rating/api';
import { StatsPage } from '../stats';

vi.mock('page', () => ({ default: vi.fn() }));
vi.mock('../../woodpecker/api', () => ({ apiPost: vi.fn() }));
vi.mock('../../stats/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../../stats/api')>();
  return { ...actual, fetchStatsDashboard: vi.fn() };
});
vi.mock('../../rating/api', () => ({ fetchAppRatingOverview: vi.fn() }));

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

const sampleAppRating: AppRatingOverview = {
  rating: 1662,
  ratingDeviation: 88,
  games: 20,
  wins: 14,
  losses: 6,
  modules: [
    { module: 'dailyPlan', games: 5, wins: 4, losses: 1 },
    { module: 'solve', games: 5, wins: 3, losses: 2 },
    { module: 'woodpecker', games: 4, wins: 3, losses: 1 },
    { module: 'review', games: 3, wins: 2, losses: 1 },
    { module: 'hanging', games: 3, wins: 2, losses: 1 },
  ],
};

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

  const render = async (): Promise<StatsPage> => {
    const page = new StatsPage(app(), me);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Ratings & stats'));
    return page;
  };

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(fetchStatsDashboard).mockReset();
    vi.mocked(fetchAppRatingOverview).mockReset().mockResolvedValue(sampleAppRating);
    vi.mocked(apiPost).mockReset();
    vi.mocked(navigate).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('combines the app rating, Lichess dashboard and theme radar chart', async () => {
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
    expect(text).toContain('Theme accuracy');
    expect(text).toContain('App puzzle rating');
    expect(text).toContain('1662');
    expect(text).toContain('Rated results by module');
    expect(document.querySelector('.theme-radar-chart .radar-area')).toBeTruthy();
    expect(document.querySelector('.theme-radar-chart')?.getAttribute('viewBox')).toBe('0 0 720 560');
    expect(
      [...document.querySelectorAll('.theme-radar-chart .radar-label')].map(label => label.textContent),
    ).toEqual(['Pin']);
    expect(document.querySelectorAll('.progress-bar.bg-primary')).toHaveLength(2);
    expect(text).toContain('Fork');
    expect(text).toContain('Pin');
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

  it('creates three 100-puzzle Woodpecker sets at current, +500 and +1000 ratings from the top 5 improvement areas', async () => {
    const dashboard: PuzzleDashboard = {
      days: 30,
      global: {
        nb: 100,
        firstWins: 60,
        replayWins: 0,
        puzzleRatingAvg: 1500,
        performance: 2000,
      },
      themes: {
        fork: {
          theme: 'Fork',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1500 },
        },
        pin: {
          theme: 'Pin',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1550 },
        },
        skewer: {
          theme: 'Skewer',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1600 },
        },
        trappedPiece: {
          theme: 'Trapped piece',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1650 },
        },
        kingsideAttack: {
          theme: 'Kingside attack',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1700 },
        },
        endgame: {
          theme: 'Endgame',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1750 },
        },
      },
    };
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats({ dashboard }));
    vi.mocked(apiPost)
      .mockResolvedValueOnce({ id: 'set1' } as WoodpeckerSet)
      .mockResolvedValueOnce({ id: 'set2' } as WoodpeckerSet)
      .mockResolvedValueOnce({ id: 'set3' } as WoodpeckerSet);
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Improvement areas'));
    const button = [...document.querySelectorAll('button')].find(b =>
      b.textContent?.includes('Create Woodpecker sets'),
    );
    expect(button).toBeTruthy();
    button!.click();

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalledTimes(3));
    const themes = ['fork', 'pin', 'skewer', 'trappedPiece', 'kingsideAttack'];
    const expected = [2000, 2500, 3000];
    expected.forEach((ratingMax, index) => {
      expect(apiPost).toHaveBeenNthCalledWith(index + 1, '/sets', {
        name: `Lichess improvement areas (30 days) up to ${ratingMax}`,
        themes,
        ratingMin: 0,
        ratingMax,
        puzzleCount: 100,
        repetitions: 4,
      });
    });
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/endpoint/woodpecker'));
  });

  it('does not offer Woodpecker set creation without improvement areas', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(
      sampleStats({
        dashboard: {
          days: 30,
          global: {
            nb: 0,
            firstWins: 0,
            replayWins: 0,
            puzzleRatingAvg: 0,
            performance: 0,
          },
          themes: {},
        },
      }),
    );
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('No puzzles played in this period.'));
    expect(
      [...document.querySelectorAll('button')].some(b => b.textContent?.includes('Create Woodpecker set')),
    ).toBe(false);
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
