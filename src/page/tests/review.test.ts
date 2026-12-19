// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { ReviewOverview } from '../../../shared/review';
import { apiGet } from '../../review/api';
import { Review } from '../review';

vi.mock('../../review/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const overview: ReviewOverview = {
  due: 1,
  total: 2,
  nextDueAt: Date.now() + 86_400_000,
  cards: [
    {
      puzzleId: 'p1',
      rating: 1500,
      themes: ['fork'],
      dueAt: 0,
      intervalDays: 1,
      ease: 2.5,
      reps: 1,
      lapses: 2,
      lastResult: 'failed',
    },
    {
      puzzleId: 'p2',
      rating: 1800,
      themes: [],
      dueAt: Date.now() + 86_400_000,
      intervalDays: 6,
      ease: 2.6,
      reps: 2,
      lapses: 0,
      lastResult: 'solved',
    },
  ],
};

describe('Review overview', () => {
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

  it('lists review cards with due state and scheduling info', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(overview);
    new Review(app(), me);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Review cards'));

    expect(document.body.textContent).toContain('Start review (1)');
    expect(document.body.textContent).toContain('p1');
    expect(document.body.textContent).toContain('Due now');
    expect(document.body.textContent).toContain('Fork');
    expect(document.body.textContent).toContain('2.50');
    expect(document.body.textContent).toContain('failed');

    const links = [...document.querySelectorAll<HTMLAnchorElement>('table a')];
    expect(links[0].getAttribute('href')).toBe('https://lichess.org/training/p1');
  });

  it('disables the start button when nothing is due', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce({ ...overview, due: 0, cards: [] });
    new Review(app(), me);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Nothing due'));
    const button = document.querySelector<HTMLButtonElement>('button.btn-primary')!;
    expect(button.disabled).toBe(true);
    expect(document.body.textContent).toContain('No failed puzzles yet');
  });
});
