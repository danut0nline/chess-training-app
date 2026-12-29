// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { ReviewOverview } from '../../../shared/review';
import type { StatsDashboard } from '../../../shared/lichess';
import type { DailyPlanCounts, DailyPlanNext } from '../../../shared/dailyPlan';
import { localPlanDate } from '../../../shared/dailyPlan';
import { apiGet } from '../../review/api';
import { apiGet as woodpeckerApiGet } from '../../woodpecker/api';
import { apiGet as dailyPlanApiGet } from '../../dailyPlan/api';
import { fetchStatsDashboard } from '../../stats/api';
import { Home } from '../home';

vi.mock('../../review/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('../../woodpecker/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn() }));
vi.mock('../../dailyPlan/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('../../stats/api', () => ({ fetchStatsDashboard: vi.fn() }));

const me: Me = {
  id: 'user-1',
  username: 'danutonline',
  puzzleRating: 1842,
  localRating: 1560,
};

const reviewOverview: ReviewOverview = {
  due: 2,
  total: 7,
  cards: [],
};

const emptySection = () => ({ total: 0, completed: 0, solved: 0, failed: 0 });

const planCounts = (completed: number, total: number): DailyPlanCounts => ({
  total,
  completed,
  solved: completed,
  failed: 0,
  review: { total, completed, solved: completed, failed: 0 },
  reviewMistakes: emptySection(),
  rating: emptySection(),
  calculation: emptySection(),
  blind: emptySection(),
  hanging: emptySection(),
  endgame: emptySection(),
});

const planNext = (completed: number, total: number, done = false): DailyPlanNext => ({
  done,
  plan: {
    date: '2026-12-19',
    createdAt: 1,
    needsReconnect: false,
    counts: planCounts(completed, total),
  },
});

const woodpeckerSets = [
  {
    id: 'set-1',
    name: 'Forks and pins',
    themes: ['fork', 'pin'],
    difficulty: 'normal',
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
      activeCycle: 1,
      activeCycleCompleted: 12,
      activeCycleAccuracy: 0.75,
      activeCycleAvgMs: 12000,
      lastCycleAccuracy: 0.75,
    },
  },
  {
    id: 'set-2',
    name: 'Recently played',
    themes: [],
    difficulty: 'normal',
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
      activeCycle: 1,
      activeCycleCompleted: 5,
      activeCycleAccuracy: 0.8,
      activeCycleAvgMs: 9000,
      lastCycleAccuracy: 0.8,
    },
  },
  {
    id: 'set-3',
    name: 'Older activity',
    themes: [],
    difficulty: 'normal',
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
      redraw,
    }) as unknown as App;

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(apiGet).mockReset();
    vi.mocked(woodpeckerApiGet).mockReset();
    vi.mocked(dailyPlanApiGet).mockReset();
    vi.mocked(fetchStatsDashboard).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('shows personalized training actions and live account stats', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(reviewOverview);
    vi.mocked(woodpeckerApiGet).mockResolvedValueOnce(woodpeckerSets);
    vi.mocked(dailyPlanApiGet).mockResolvedValueOnce(planNext(12, 25));
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(statsDashboard);
    new Home(app(me)).redraw();

    await vi.waitFor(() => expect(document.body.textContent).toContain('2 puzzles due now'));
    await vi.waitFor(() => expect(document.querySelector('.home-mini-radar')).toBeTruthy());

    expect(document.body.textContent).toContain('Welcome back, danutonline');
    expect(document.body.textContent).toContain('1,560');
    expect(document.body.textContent).toContain('1,842');
    expect(document.body.textContent).toContain('Training room');
    expect(
      document
        .querySelector<HTMLAnchorElement>('.home-explore-panel .home-section-heading a')
        ?.getAttribute('href'),
    ).toBe('/endpoint/training-room');
    expect(document.querySelector('.home-mini-radar .radar-area')).toBeTruthy();
    expect(document.querySelector('.home-mini-radar .theme-radar-chart')?.getAttribute('viewBox')).toBe(
      '0 0 420 300',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-progress-links a')?.getAttribute('href')).toBe(
      '/endpoint/stats',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.getAttribute('href')).toBe(
      '/endpoint/daily-plan/run',
    );
    expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('12 of 25 done');
    expect(document.querySelector('.home-plan-panel')?.textContent).toContain(
      '13 tasks left in today’s plan.',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.textContent).toContain(
      'Continue today’s plan',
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
    expect(document.body.textContent).toContain('Set: 12 / 80 puzzles');
    expect(document.body.textContent).toContain('Cycle 1 / 4: 12 / 20');
    expect(document.body.textContent).toContain('Accuracy: 75%');
    expect(document.body.textContent).toContain('Active cycle accuracy');
    expect(document.body.textContent).toContain('80%');
    expect(document.body.textContent).toContain('Avg sec/puzzle');
    expect(document.body.textContent).toContain('9.0s');
    expect(document.querySelectorAll('.home-training-card')).toHaveLength(4);
    const dashboard = document.querySelector('.home-dashboard')!;
    expect([...dashboard.children].map(element => element.className)).toEqual([
      'home-feature-grid',
      'home-stat-grid',
      'home-training-options',
      'home-lower-grid',
    ]);
    expect(
      document
        .querySelector('.home-plan-panel')!
        .compareDocumentPosition(document.querySelector('.home-progress-panel')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith('/overview');
    expect(woodpeckerApiGet).toHaveBeenCalledWith('/sets');
    expect(dailyPlanApiGet).toHaveBeenCalledWith(`/next?date=${localPlanDate()}`);
    expect(fetchStatsDashboard).toHaveBeenCalledWith(30, false);
  });

  it('keeps primary actions as keyboard-focusable links in reading order', async () => {
    vi.mocked(dailyPlanApiGet).mockResolvedValueOnce(planNext(1, 2));
    new Home(app(me)).redraw();

    await vi.waitFor(() =>
      expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('1 of 2 done'),
    );
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.home-dashboard a')];
    expect(links.slice(0, 5).map(link => link.getAttribute('href'))).toEqual([
      '/endpoint/daily-plan/run',
      '/endpoint/stats',
      '/endpoint/review',
      '/endpoint/solve',
      '/endpoint/woodpecker',
    ]);
    for (const link of links) {
      expect(link.tabIndex).toBe(0);
      link.focus();
      expect(document.activeElement).toBe(link);
    }
  });

  it('preserves loading and empty states without inventing progress', async () => {
    vi.mocked(apiGet).mockReturnValueOnce(new Promise(() => {}));
    vi.mocked(woodpeckerApiGet).mockReturnValueOnce(new Promise(() => {}));
    vi.mocked(dailyPlanApiGet).mockReturnValueOnce(new Promise(() => {}));
    vi.mocked(fetchStatsDashboard).mockReturnValueOnce(new Promise(() => {}));
    const home = new Home(app(me));
    home.redraw();

    expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('Ready when you are');
    expect(document.body.textContent).toContain('Checking your queue…');
    expect(document.body.textContent).toContain('Loading your training sets…');
    expect(document.querySelectorAll('.home-stat-value')[2]?.textContent).toBe('—');
    expect(document.querySelector('.home-mini-radar')).toBeNull();

    home.woodpeckerSets = [];
    home.reviewOverview = { ...reviewOverview, due: 0 };
    home.dailyPlan = planNext(0, 0, true);
    home.redraw();
    expect(document.body.textContent).toContain('No training sets yet.');
    expect(document.body.textContent).toContain('0 puzzles due now');
    expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('No plan for today yet');
  });

  it('retains fallback actions when account data is unavailable', async () => {
    vi.mocked(apiGet).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(woodpeckerApiGet).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(dailyPlanApiGet).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(fetchStatsDashboard).mockRejectedValueOnce(new Error('offline'));
    new Home(app(me)).redraw();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Your training sets are unavailable'));
    expect(document.body.textContent).toContain('Review your saved puzzles');
    expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('Ready when you are');
    expect(document.querySelector('.home-mini-radar')).toBeNull();
    expect(document.querySelector<HTMLAnchorElement>('.home-progress-links a')?.getAttribute('href')).toBe(
      '/endpoint/stats',
    );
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
    expect(dailyPlanApiGet).not.toHaveBeenCalled();
    expect(fetchStatsDashboard).not.toHaveBeenCalled();
  });

  it('prompts to start today’s plan when nothing has been done yet', async () => {
    vi.mocked(dailyPlanApiGet).mockResolvedValueOnce(planNext(0, 25));
    new Home(app(me)).redraw();

    await vi.waitFor(() =>
      expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('Today’s plan is ready'),
    );
    expect(document.querySelector('.home-plan-panel')?.textContent).toContain('25 tasks waiting for you.');
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.textContent).toContain(
      'Start today’s plan',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.getAttribute('href')).toBe(
      '/endpoint/daily-plan/run',
    );
  });

  it('prompts to start when the plan has no tasks yet', async () => {
    vi.mocked(dailyPlanApiGet).mockResolvedValueOnce(planNext(0, 0, true));
    new Home(app(me)).redraw();

    await vi.waitFor(() =>
      expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('No plan for today yet'),
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.textContent).toContain(
      'Start today’s plan',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.getAttribute('href')).toBe(
      '/endpoint/daily-plan',
    );
  });

  it('marks today’s plan as complete', async () => {
    vi.mocked(dailyPlanApiGet).mockResolvedValueOnce(planNext(25, 25, true));
    new Home(app(me)).redraw();

    await vi.waitFor(() =>
      expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('Today’s plan complete ✓'),
    );
    expect(document.querySelector('.home-plan-panel')?.textContent).toContain(
      'All 25 tasks done. Nicely played.',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.textContent).toContain(
      'View today’s plan',
    );
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.getAttribute('href')).toBe(
      '/endpoint/daily-plan',
    );
  });

  it('keeps the generic prompt when the plan cannot be loaded', async () => {
    let rejectPlan: (error: Error) => void = () => undefined;
    vi.mocked(dailyPlanApiGet).mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectPlan = reject;
      }),
    );
    const appRedraw = vi.fn(redraw);
    new Home({ ...app(me), redraw: appRedraw } as unknown as App).redraw();
    expect(appRedraw).toHaveBeenCalledTimes(1);

    rejectPlan(new Error('offline'));
    await vi.waitFor(() => expect(appRedraw).toHaveBeenCalledTimes(2));

    expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('Ready when you are');
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.textContent).toContain(
      'Start today’s plan',
    );
  });

  it('does not redraw the page after navigation while review data is loading', async () => {
    let resolveReview: (overview: ReviewOverview) => void = () => undefined;
    vi.mocked(apiGet).mockReturnValueOnce(
      new Promise(resolve => {
        resolveReview = resolve;
      }),
    );
    vi.mocked(woodpeckerApiGet).mockResolvedValueOnce([]);
    vi.mocked(dailyPlanApiGet).mockResolvedValueOnce(planNext(0, 25));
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
