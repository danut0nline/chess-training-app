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
import routing from './routing';

describe('endgame route registration', () => {
  beforeEach(() => {
    routeCalls.length = 0;
    vi.mocked(page).mockClear();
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
});
