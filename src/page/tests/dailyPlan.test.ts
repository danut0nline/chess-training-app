// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { DailyPlan } from '../../../shared/dailyPlan';
import { apiGet } from '../../dailyPlan/api';
import { DailyPlanPage } from '../dailyPlan';

vi.mock('../../dailyPlan/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const plan: DailyPlan = {
  date: '2026-12-19',
  createdAt: 1,
  puzzleRating: 1500,
  ratingMin: 1400,
  ratingMax: 1600,
  needsReconnect: false,
  counts: {
    total: 12,
    completed: 1,
    solved: 1,
    failed: 0,
    review: { total: 2, completed: 1, solved: 1, failed: 0 },
    rating: { total: 5, completed: 0, solved: 0, failed: 0 },
    calculation: { total: 5, completed: 0, solved: 0, failed: 0 },
    hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
  },
  items: [
    {
      position: 0,
      kind: 'review',
      puzzleId: 'p1',
      rating: 1480,
      themes: ['fork'],
      completed: true,
      result: 'solved',
      completedAt: 10,
    },
    {
      position: 1,
      kind: 'review',
      puzzleId: 'p2',
      rating: 1520,
      themes: ['pin'],
      completed: false,
    },
    ...Array.from({ length: 5 }, (_, i) => ({
      position: 2 + i,
      kind: 'rating' as const,
      puzzleId: `r${i + 1}`,
      rating: 1500,
      themes: ['fork'],
      completed: false,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      position: 7 + i,
      kind: 'calculation' as const,
      puzzleId: `c${i + 1}`,
      rating: 1550,
      themes: ['mateIn2'],
      completed: false,
    })),
  ],
};

describe('DailyPlanPage', () => {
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

  it('shows the three sections, rating band and progress', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(plan);
    new DailyPlanPage(app(), me);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Local day 2026-12-19'));

    expect(vi.mocked(apiGet).mock.calls[0][0]).toMatch(/^\/overview\?date=\d{4}-\d{2}-\d{2}$/);
    expect(document.body.textContent).toContain('Lichess rating 1500 · range 1400-1600');
    expect(document.body.textContent).toContain('Continue plan (1/12)');
    expect(document.body.textContent).toContain('Review due now');
    expect(document.body.textContent).toContain('Rating puzzles');
    expect(document.body.textContent).toContain('Full calculation');
    expect(document.body.textContent).toContain('p1');
    expect(document.body.textContent).toContain('Solved');
    expect(document.body.textContent).toContain('Pending');
    expect(document.body.textContent).toContain('r1');
    expect(document.body.textContent).toContain('c1');
  });

  it('shows the reconnect prompt while keeping due reviews startable', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce({
      ...plan,
      puzzleRating: undefined,
      ratingMin: undefined,
      ratingMax: undefined,
      needsReconnect: true,
      randomError: 'Lichess authorization is missing or expired.',
      counts: {
        total: 2,
        completed: 0,
        solved: 0,
        failed: 0,
        review: { total: 2, completed: 0, solved: 0, failed: 0 },
        rating: { total: 0, completed: 0, solved: 0, failed: 0 },
        calculation: { total: 0, completed: 0, solved: 0, failed: 0 },
        hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
      },
      items: plan.items.slice(0, 2),
    });
    new DailyPlanPage(app(), me);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Lichess authorization is missing'));

    expect(document.body.textContent).toContain('Reconnect Lichess');
    expect(document.querySelector('a[href="/api/auth/login"]')).toBeTruthy();
    const start = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button =>
      button.textContent?.includes('Start plan'),
    );
    expect(start?.disabled).toBe(false);
    expect(document.body.textContent).toContain('Review puzzles still work');
  });

  it('disables the start button when the plan is complete', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce({
      ...plan,
      counts: {
        ...plan.counts,
        completed: 12,
        solved: 12,
        review: { total: 2, completed: 2, solved: 2, failed: 0 },
        rating: { total: 5, completed: 5, solved: 5, failed: 0 },
        calculation: { total: 5, completed: 5, solved: 5, failed: 0 },
        hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
      },
      items: plan.items.map(item => ({
        ...item,
        completed: true,
        result: 'solved' as const,
        completedAt: 10,
      })),
    });
    new DailyPlanPage(app(), me);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Plan complete'));
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      candidate => candidate.textContent === 'Plan complete',
    );
    expect(button?.disabled).toBe(true);
  });
});
