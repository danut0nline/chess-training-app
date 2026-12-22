// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { ReviewOverview } from '../../../shared/review';
import { apiGet } from '../../review/api';
import { Home } from '../home';

vi.mock('../../review/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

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
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('shows personalized training actions and live account stats', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(reviewOverview);
    new Home(app(me)).redraw();

    await vi.waitFor(() => expect(document.body.textContent).toContain('2 puzzles due now'));

    expect(document.body.textContent).toContain('Welcome back, danutonline');
    expect(document.body.textContent).toContain('1,560');
    expect(document.body.textContent).toContain('1,842');
    expect(document.body.textContent).toContain('More ways to train');
    expect(document.querySelector<HTMLAnchorElement>('.home-primary-action')?.getAttribute('href')).toBe(
      '/endpoint/daily-plan',
    );
    expect(apiGet).toHaveBeenCalledWith('/overview');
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
  });

  it('does not redraw the page after navigation while review data is loading', async () => {
    let resolveReview: (overview: ReviewOverview) => void = () => undefined;
    vi.mocked(apiGet).mockReturnValueOnce(
      new Promise(resolve => {
        resolveReview = resolve;
      }),
    );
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
