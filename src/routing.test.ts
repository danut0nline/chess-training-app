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

  describe('Training Room route', () => {
    beforeEach(() => {
      routeCalls.length = 0;
    });

    it('redirects guests to login and renders for authenticated users', async () => {
      const app = {
        auth: { me: undefined as { username: string } | undefined },
        redraw: vi.fn(),
        notFound: vi.fn(),
        tooManyRequests: vi.fn(),
      };
      routing(app as unknown as App);
      const route = routeCalls.find(call => call[0] === '/endpoint/training-room');
      expect(route).toBeTruthy();
      const navigate = route![1] as (_: object) => void;
      navigate({});
      expect(routeCalls.some(call => call[0] === '/login')).toBe(true);
      app.auth.me = { username: 'User' };
      navigate({});
      await vi.waitFor(() => expect(app.redraw).toHaveBeenCalledTimes(2));
      expect(app.notFound).not.toHaveBeenCalled();
    });

    it('registers each hub destination and protects it for guests', () => {
      routing({
        auth: { me: undefined },
        redraw: vi.fn(),
        notFound: vi.fn(),
        tooManyRequests: vi.fn(),
      } as unknown as App);
      for (const path of [
        '/endpoint/daily-plan',
        '/endpoint/trainer-360',
        '/endpoint/solve',
        '/endpoint/blind',
        '/endpoint/woodpecker',
        '/endpoint/review',
        '/endpoint/review-mistakes',
        '/endpoint/hanging',
        '/endpoint/blunder-prevention',
        '/endpoint/blunder-prevention/run/:id',
        '/endpoint/attacked-pieces',
        '/endpoint/endgame',
      ]) {
        const route = routeCalls.find(call => call[0] === path);
        expect(route, path).toBeTruthy();
        const previousLogins = routeCalls.filter(call => call[0] === '/login').length;
        (route![1] as (_: object) => void)({});
        expect(routeCalls.filter(call => call[0] === '/login')).toHaveLength(previousLogins + 1);
      }
    });

    it('renders 360 Trainer for authenticated users', async () => {
      const app = {
        auth: { me: { username: 'User' } },
        redraw: vi.fn(),
        notFound: vi.fn(),
        tooManyRequests: vi.fn(),
      };
      routing(app as unknown as App);
      const route = routeCalls.find(call => call[0] === '/endpoint/trainer-360');
      expect(route).toBeTruthy();
      (route![1] as (_: object) => void)({});
      await vi.waitFor(() => expect(app.redraw).toHaveBeenCalledTimes(2));
      expect(app.notFound).not.toHaveBeenCalled();
    });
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
