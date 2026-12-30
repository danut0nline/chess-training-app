// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { DailyPlanCounts, DailyPlanNext } from '../../../shared/dailyPlan';
import { localPlanDate } from '../../../shared/dailyPlan';
import { apiGet as dailyPlanApiGet } from '../../dailyPlan/api';
import { Home } from '../home';

vi.mock('../../dailyPlan/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = {
  id: 'user-1',
  username: 'danutonline',
  puzzleRating: 1842,
  localRating: 1560,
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
  opening: emptySection(),
});

const planNext = (completed: number, total: number, done = false): DailyPlanNext => ({
  done,
  plan: {
    date: '2026-12-19',
    createdAt: 1,
    needsReconnect: false,
    openingAvailable: false,
    openingIncluded: false,
    counts: planCounts(completed, total),
  },
});

describe('Home', () => {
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
    vi.mocked(dailyPlanApiGet).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('shows a simplified dashboard with only daily plan and training room links', async () => {
    vi.mocked(dailyPlanApiGet).mockResolvedValueOnce(planNext(12, 25));
    new Home(app(me)).redraw();

    await vi.waitFor(() =>
      expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('12 of 25 done'),
    );

    expect(document.body.textContent).toContain('Welcome back, danutonline');
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.home-dashboard a')].map(a => ({
      text: a.textContent?.replace(/\s+/g, ' ').trim(),
      href: a.getAttribute('href'),
    }));
    expect(links).toEqual([
      { text: 'Continue today’s plan→', href: '/endpoint/daily-plan/run' },
      { text: 'Open training room→', href: '/endpoint/training-room' },
    ]);

    expect(document.querySelector('.home-dashboard')?.textContent).not.toContain('Ratings & stats');
    expect(document.querySelector('nav[aria-label="Primary"]')?.textContent).not.toContain('Ratings & stats');
    expect(document.querySelector('.dropdown-menu a[href="/endpoint/stats"]')?.textContent).toBe(
      'Ratings & stats',
    );
    expect(document.body.textContent).not.toContain('Review queue');
    expect(document.body.textContent).not.toContain('Woodpecker training');
    expect(document.body.textContent).not.toContain('Active cycle accuracy');
    expect(document.querySelector('.home-mini-radar')).toBeNull();
    expect(dailyPlanApiGet).toHaveBeenCalledWith(`/next?date=${localPlanDate()}`);
  });

  it('shows guest sign-in without extra links', () => {
    new Home(app()).redraw();

    expect(document.body.textContent).toContain('Make every puzzle count');
    const links = [...document.querySelectorAll<HTMLAnchorElement>('main.app-home a')].map(a =>
      a.getAttribute('href'),
    );
    expect(links).toEqual(['/login']);
    expect(dailyPlanApiGet).not.toHaveBeenCalled();
  });

  it('keeps a generic plan prompt when loading fails', async () => {
    vi.mocked(dailyPlanApiGet).mockRejectedValueOnce(new Error('offline'));
    new Home(app(me)).redraw();

    await vi.waitFor(() => expect(dailyPlanApiGet).toHaveBeenCalled());
    expect(document.querySelector('.home-plan-panel h2')?.textContent).toBe('Ready when you are');
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.getAttribute('href')).toBe(
      '/endpoint/daily-plan',
    );
  });
});
