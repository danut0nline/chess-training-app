// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { DailyPlan } from '../../../shared/dailyPlan';
import { apiGet, apiPost } from '../../dailyPlan/api';
import { DailyPlanPage } from '../dailyPlan';
import { ENDGAME_GENERATED_MATERIAL_FAMILIES } from '../../../shared/endgame';

vi.mock('../../dailyPlan/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const plan: DailyPlan = {
  date: '2026-12-19',
  createdAt: 1,
  puzzleRating: 1500,
  ratingMin: 1400,
  ratingMax: 1600,
  settings: {
    review: 50,
    reviewMistakes: 5,
    rating: 5,
    calculation: 5,
    blind: 5,
    hanging: 5,
    openingEnabled: false,
    openingCount: 10,
    endgameEnabled: true,
    endgameMaterialFamily: 'KPvK',
    endgameSide: 'white',
    endgameObjective: 'win',
  },
  settingsAppliedToCurrentPlan: true,
  needsReconnect: false,
  openingAvailable: true,
  openingIncluded: false,
  counts: {
    total: 17,
    completed: 1,
    solved: 1,
    failed: 0,
    review: { total: 2, completed: 1, solved: 1, failed: 0 },
    reviewMistakes: { total: 0, completed: 0, solved: 0, failed: 0 },
    rating: { total: 5, completed: 0, solved: 0, failed: 0 },
    calculation: { total: 5, completed: 0, solved: 0, failed: 0 },
    blind: { total: 5, completed: 0, solved: 0, failed: 0 },
    hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
    endgame: { total: 0, completed: 0, solved: 0, failed: 0 },
    opening: { total: 0, completed: 0, solved: 0, failed: 0 },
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
    ...Array.from({ length: 5 }, (_, i) => ({
      position: 12 + i,
      kind: 'blind' as const,
      puzzleId: `b${i + 1}`,
      rating: 1520,
      themes: ['middlegame'],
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
      redraw,
    }) as unknown as App;

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(apiGet).mockReset();
    vi.mocked(apiPost).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('starts a fresh completed-plan session and displays preserved history', async () => {
    const completed: DailyPlan = {
      ...plan,
      sessionId: '11111111-1111-4111-8111-111111111111',
      counts: { ...plan.counts, completed: 17 },
    };
    vi.mocked(apiGet).mockResolvedValueOnce(completed);
    const screen = new DailyPlanPage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Plan complete'));
    vi.mocked(apiPost).mockResolvedValueOnce({ ...plan, sessionId: '22222222-2222-4222-8222-222222222222' });
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      b => b.textContent === 'New session',
    )!;
    expect(button.disabled).toBe(false);
    button.click();
    await vi.waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/sessions', {
        date: completed.date,
        sessionId: completed.sessionId,
        requestId: expect.any(String),
      }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Continue plan'));
    vi.mocked(apiGet).mockResolvedValueOnce({ sessions: [completed] });
    await screen.toggleHistory();
    expect(document.body.textContent).toContain('Previous sessions');
    expect(document.body.textContent).toContain('17/17 complete');
    expect(document.body.textContent).toContain('p1 (solved)');
  });

  it('keeps unfinished plans intact and surfaces new-session errors', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce({ ...plan, sessionId: '11111111-1111-4111-8111-111111111111' });
    const screen = new DailyPlanPage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Continue plan'));
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      b => b.textContent === 'New session',
    )!;
    expect(button.disabled).toBe(true);
    vi.mocked(apiPost).mockRejectedValueOnce(new Error('Finish the current daily plan'));
    await screen.startNewSession();
    expect(document.body.textContent).toContain('Finish the current daily plan');
    expect(screen.plan?.counts.completed).toBe(1);
  });

  it('explains the saved selection and evidence limits', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce({
      ...plan,
      mistakeExplanation: {
        status: 'prioritized',
        limit: 5,
        selected: 2,
        prioritized: 1,
        areas: [{ startMove: 11, endMove: 20, mistakes: 2, blunders: 1, games: 2, selected: 1 }],
      },
    });
    new DailyPlanPage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('1 of 2 due game mistakes'));
    expect(document.body.textContent).toContain(
      'moves 11–20 (2 mistakes, 1 blunder, 2 affected games, 1 selected)',
    );
    expect(document.body.textContent).toContain('Counts are not rates');
    expect(document.body.textContent).toContain('latest 100 analyzed games');
  });

  it('opens configuration from Setup without exposing the puzzle lists', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(plan);
    new DailyPlanPage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Local day 2026-12-19'));

    expect(vi.mocked(apiGet).mock.calls[0][0]).toMatch(/^\/overview\?date=\d{4}-\d{2}-\d{2}$/);
    expect(document.body.textContent).toContain('Lichess rating 1500 · range 1400-1600');
    expect(document.body.textContent).toContain('Continue plan (1/17)');
    expect(document.body.textContent).not.toContain('Daily plan configuration');
    const setup = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button =>
      button.textContent?.includes('Plan settings'),
    )!;
    expect(setup.getAttribute('aria-expanded')).toBe('false');
    setup.click();
    expect(setup.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).toContain('Daily plan configuration');
    expect(document.body.textContent).toContain('Review due now');
    expect(document.body.textContent).toContain('Rating puzzles');
    expect(document.body.textContent).toContain('Full calculation');
    expect(document.body.textContent).toContain('Blind tactics');
    expect(document.body.textContent).toContain('Hanging pieces');
    expect(document.body.textContent).toContain('Daily opening tasks');
    expect(document.body.textContent).toContain('Opening repertoire');
    expect(document.body.textContent).toContain('Weekly endgame');
    expect(document.querySelectorAll('#daily-plan-endgame-family option')).toHaveLength(
      ENDGAME_GENERATED_MATERIAL_FAMILIES.length,
    );
    expect(document.body.textContent).not.toContain('p1');
    expect(document.body.textContent).not.toContain('r1');
    expect(document.body.textContent).not.toContain('c1');
    expect(document.body.textContent).not.toContain('b1');
    expect(document.querySelector('table')).toBeNull();
  });

  it('saves per-type counts and refreshes the current plan', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(plan);
    vi.mocked(apiPost).mockResolvedValueOnce({ plan, appliedToCurrentPlan: true });
    new DailyPlanPage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Continue plan (1/17)'));
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.includes('Plan settings'))!
      .click();

    const rating = document.querySelector<HTMLInputElement>('#daily-plan-rating')!;
    rating.value = '3';
    rating.dispatchEvent(new Event('input', { bubbles: true }));
    const family = document.querySelector<HTMLSelectElement>('#daily-plan-endgame-family')!;
    family.value = 'KQvK';
    family.dispatchEvent(new Event('change', { bubbles: true }));
    const side = document.querySelector<HTMLSelectElement>('#daily-plan-endgame-side')!;
    side.value = 'black';
    side.dispatchEvent(new Event('change', { bubbles: true }));
    const objective = document.querySelector<HTMLSelectElement>('#daily-plan-endgame-objective')!;
    objective.value = 'draw';
    objective.dispatchEvent(new Event('change', { bubbles: true }));
    const openingCount = document.querySelector<HTMLInputElement>('#daily-plan-openingCount')!;
    openingCount.value = '7';
    openingCount.dispatchEvent(new Event('input', { bubbles: true }));
    const openingEnabled = document.querySelector<HTMLInputElement>('#daily-plan-opening-enabled')!;
    openingEnabled.checked = true;
    openingEnabled.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('button.btn-primary.mt-3')!.click();

    await vi.waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/settings', {
        date: plan.date,
        settings: {
          ...plan.settings,
          rating: 3,
          endgameMaterialFamily: 'KQvK',
          endgameSide: 'black',
          endgameObjective: 'draw',
          openingCount: 7,
          openingEnabled: true,
        },
      }),
    );
    expect(document.body.textContent).toContain('Settings saved and applied to today’s plan.');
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
        blind: { total: 0, completed: 0, solved: 0, failed: 0 },
        hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
        endgame: { total: 0, completed: 0, solved: 0, failed: 0 },
      },
      items: plan.items.slice(0, 2),
    });
    new DailyPlanPage(app());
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
        completed: 17,
        solved: 17,
        review: { total: 2, completed: 2, solved: 2, failed: 0 },
        rating: { total: 5, completed: 5, solved: 5, failed: 0 },
        calculation: { total: 5, completed: 5, solved: 5, failed: 0 },
        blind: { total: 5, completed: 5, solved: 5, failed: 0 },
        hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
      },
      items: plan.items.map(item => ({
        ...item,
        completed: true,
        result: 'solved' as const,
        completedAt: 10,
      })),
    });
    new DailyPlanPage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Plan complete'));
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      candidate => candidate.textContent === 'Plan complete',
    );
    expect(button?.disabled).toBe(true);
  });
});
