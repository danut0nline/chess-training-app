// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from './app';

const routeCalls = vi.hoisted(() => [] as unknown[][]);

vi.mock('page', () => ({
  default: Object.assign(
    vi.fn((...args: unknown[]) => {
      routeCalls.push(args);
    }),
    { base: vi.fn() },
  ),
}));

import page from 'page';
import routing, { normalizeEndgameChallengeRouteId } from './routing';

describe('endgame route registration', () => {
  beforeEach(() => {
    routeCalls.length = 0;
    vi.mocked(page).mockClear();
  });

  it('normalizes percent-encoded FENs after hashbang route decoding', () => {
    const canonicalId = 'eg1:KPvK:win:white:8%2F1k6%2F8%2F4P3%2F8%2F6K1%2F8%2F8%20w%20-%20-%200%201';
    const rawFenId = 'eg1:KPvK:win:white:8/1k6/8/4P3/8/6K1/8/8 w - - 0 1';

    expect(normalizeEndgameChallengeRouteId(rawFenId)).toBe(canonicalId);
    expect(normalizeEndgameChallengeRouteId(canonicalId)).toBe(canonicalId);
    expect(normalizeEndgameChallengeRouteId(encodeURIComponent(canonicalId))).toBe(canonicalId);
  });

  it('registers the authenticated setup route and redirects anonymous users to login', () => {
    routing({
      auth: { me: undefined },
      redraw: vi.fn(),
      notFound: vi.fn(),
      tooManyRequests: vi.fn(),
    } as unknown as App);

    const route = routeCalls.find(call => call[0] === '/endpoint/endgame');
    expect(route).toBeTruthy();
    expect(typeof route?.[1]).toBe('function');
    (route![1] as (_: { params: Record<string, string> }) => void)({ params: {} });
    expect(routeCalls.some(call => call[0] === '/login')).toBe(true);
  });

  it('registers the authenticated run route and passes the challenge id to the page', () => {
    const app = {
      auth: { me: { id: 'u1', username: 'User' } },
      redraw: vi.fn(),
      notFound: vi.fn(),
      tooManyRequests: vi.fn(),
    } as unknown as App;
    routing(app);

    const route = routeCalls.find(call => call[0] === '/endpoint/endgame/runs/:id');
    expect(route).toBeTruthy();
    expect(typeof route?.[1]).toBe('function');
    (route![1] as (_: { params: Record<string, string> }) => void)({
      params: { id: 'eg1:KPvK:win:white:example' },
    });
    expect(app.redraw).toHaveBeenCalled();
  });
});
