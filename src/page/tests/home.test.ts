// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { ReviewOverview } from '../../../shared/review';
import type { StatsDashboard } from '../../../shared/lichess';
import { apiGet } from '../../review/api';
import { apiGet as woodpeckerApiGet } from '../../woodpecker/api';
import { fetchStatsDashboard } from '../../stats/api';
import { Home } from '../home';

vi.mock('../../review/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('../../woodpecker/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn() }));
vi.mock('../../stats/api', () => ({ fetchStatsDashboard: vi.fn() }));

const me: Me = {
  id: 'user-1',
  username: 'danutonline',
  puzzleRating: 1842,
  localRating: 1560,
  httpClient: vi.fn(),
};

const reviewOverview: ReviewOverview = {
  due: 2,
  total: 7,
  cards: [],
};

const woodpeckerSets = [
  {
    id: 'set-1',
    name: 'Forks and pins',
    themes: ['fork', 'pin'],
    ratingMin: 1000,
    ratingMax: 2000,
    puzzleCount: 20,
    repetitions: 4,
    mode: 'normal',
    createdAt: 1,
    progress: {
      puzzlesCompleted: 12,
      totalPuzzles: 80,
      performance: 0.75,
      cyclesCompleted: 1,
      totalCycles: 4,
      lastPlayedAt: 3000,
    },
  },
  {
    id: 'set-2',
    name: 'Recently played',
    themes: [],
    ratingMin: 1000,
    ratingMax: 2000,
    puzzleCount: 10,
    repetitions: 2,
    mode: 'normal',
    createdAt: 2,
    progress: {
      puzzlesCompleted: 5,
      totalPuzzles: 20,
      performance: 0.8,
      cyclesCompleted: 0,
      totalCycles: 2,
      lastPlayedAt: 5000,
    },
  },
  {
    id: 'set-3',
    name: 'Older activity',
    themes: [],
    ratingMin: 1000,
    ratingMax: 2000,
    puzzleCount: 10,
    repetitions: 2,
    mode: 'normal',
    createdAt: 3,
    progress: {
      puzzlesCompleted: 4,
      totalPuzzles: 20,
      performance: 0.5,
      cyclesCompleted: 0,
      totalCycles: 2,
      lastPlayedAt: 1000,
    },
  },
];

const statsDashboard: StatsDashboard = {
  dashboard: {
    days: 30,
    global: { nb: 12, firstWins: 8, replayWins: 2, puzzleRatingAvg: 1500, performance: 1650 },
    themes: {
      fork: {
        theme: 'Fork',
        results: { nb: 8, firstWins: 6, replayWins: 1, puzzleRatingAvg: 1500, performance: 1700 },
      },
      pin: {
        theme: 'Pin',
        results: { nb: 4, firstWins: 0, replayWins: 1, puzzleRatingAvg: 1500, performance: 1550 },
      },
    },
  },
  fetchedAt: 1,
  cached: true,
};

describe('Home dashboard', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;
  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };
  const app = (user?: Me) =>
    ({
      auth: { me: user },
      config: { lichessHost: 'https://lichess.org' },
      redraw,
    }) as unknown as App;

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(apiGet).mockReset();
    vi.mocked(woodpeckerApiGet).mockReset();
    vi.mocked(fetchStatsDashboard).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('shows personalized training actions and live account stats', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(reviewOverview);
    vi.mocked(woodpeckerApiGet).mockResolvedValueOnce(woodpeckerSets);
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(statsDashboard);
    new Home(app(me)).redraw();

    await vi.waitFor(() => expect(document.body.textContent).toContain('2 puzzles due now'));
    await vi.waitFor(() => expect(document.querySelector('.home-mini-radar')).toBeTruthy());

    expect(document.body.textContent).toContain('Welcome back, danutonline');
    expect(document.body.textContent).toContain('1,560');
    expect(document.body.textContent).toContain('1,842');
    expect(document.body.textContent).toContain('More ways to train');
    expect(document.querySelector('.home-mini-radar .radar-area')).toBeTruthy();
    expect(document.querySelector('.home-mini-radar .theme-radar-chart')?.getAttribute('viewBox')).toBe(
      '0 0 420 300',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-progress-links a')?.getAttribute('href')).toBe(
      '/endpoint/stats',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.getAttribute('href')).toBe(
      '/endpoint/daily-plan',
    );
    const setLinks = [...document.querySelectorAll<HTMLAnchorElement>('.home-set-link')];
    expect(setLinks).toHaveLength(2);
    expect(setLinks.map(link => link.getAttribute('href'))).toEqual([
      '/endpoint/woodpecker/sets/set-2',
      '/endpoint/woodpecker/sets/set-1',
    ]);
    expect(document.body.textContent).toContain('Forks and pins');
    expect(document.body.textContent).toContain('Fork, Pin');
    expect(document.body.textContent).not.toContain('Older activity');
    expect(document.body.textContent).toContain('Puzzles completed: 12 / 80');
    expect(document.body.textContent).toContain('Performance: 75%');
    expect(document.body.textContent).toContain('Cycles completed: 1 / 4');
    expect(
      document
        .querySelector('.home-woodpecker-panel')!
        .compareDocumentPosition(document.querySelector('.home-plan-panel')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith('/overview');
    expect(woodpeckerApiGet).toHaveBeenCalledWith('/sets');
    expect(fetchStatsDashboard).toHaveBeenCalledWith(30, false);
  });

  it('offers sign-in and public help to guests without requesting account data', () => {
    new Home(app()).redraw();

    expect(document.body.textContent).toContain('Make every puzzle count');
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.getAttribute('href')).toBe(
      '/login',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-text-link')?.getAttribute('href')).toBe(
      '/endpoint/help',
    );
    expect(apiGet).not.toHaveBeenCalled();
    expect(woodpeckerApiGet).not.toHaveBeenCalled();
    expect(fetchStatsDashboard).not.toHaveBeenCalled();
  });

  it('does not redraw the page after navigation while review data is loading', async () => {
    let resolveReview: (overview: ReviewOverview) => void = () => undefined;
    vi.mocked(apiGet).mockReturnValueOnce(
      new Promise(resolve => {
        resolveReview = resolve;
      }),
    );
    vi.mocked(woodpeckerApiGet).mockResolvedValueOnce([]);
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(statsDashboard);
    const appRedraw = vi.fn(redraw);
    const home = new Home({ ...app(me), redraw: appRedraw } as unknown as App);

    home.redraw();
    expect(appRedraw).toHaveBeenCalledTimes(1);

    redraw(h('div')); // Simulate the router replacing the home page.
    resolveReview(reviewOverview);
    await vi.waitFor(() => expect(home.reviewOverview).toBe(reviewOverview));

    expect(appRedraw).toHaveBeenCalledTimes(1);
  });
});
