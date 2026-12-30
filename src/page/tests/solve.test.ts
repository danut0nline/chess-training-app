// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import page from 'page';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { SolveOverview, SolveSessionSummary } from '../../../shared/solve';
import { apiGet, apiPost } from '../../solve/api';
import { SolvePage } from '../solve';

vi.mock('../../solve/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}));
vi.mock('page', () => ({ default: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const overview: SolveOverview = {
  puzzleRating: 1500,
  ratingMin: 1400,
  ratingMax: 1600,
  needsReconnect: false,
};

const session: SolveSessionSummary = {
  id: 's1',
  selection: 'random',
  mode: 'mixed',
  puzzleRating: 1500,
  ratingMin: 1400,
  ratingMax: 1600,
  createdAt: 1,
  counts: {
    total: 10,
    completed: 0,
    solved: 0,
    failed: 0,
    normal: { total: 5, completed: 0, solved: 0, failed: 0 },
    calculation: { total: 5, completed: 0, solved: 0, failed: 0 },
  },
};

describe('SolvePage', () => {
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
    vi.mocked(page).mockReset();
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/overview') return overview as never;
      if (path.startsWith('/history')) return [] as never;
      return [session] as never;
    });
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('shows the rating band, session options and recent sessions', async () => {
    new SolvePage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Lichess puzzle rating 1500'));

    expect(document.body.textContent).toContain('puzzle band 1400-1600');
    const selection = document.querySelector<HTMLSelectElement>('#solve-selection')!;
    expect([...selection.options].map(option => option.textContent)).toEqual(['Random', 'Weakness training']);
    const mode = document.querySelector<HTMLSelectElement>('#solve-mode')!;
    expect([...mode.options].map(option => option.textContent)).toEqual([
      'Mixed',
      'Normal',
      'Full calculation',
    ]);
    expect(document.body.textContent).toContain('Recent sessions');
  });

  it('starts a session with the selected options', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(session);
    new SolvePage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Lichess puzzle rating 1500'));

    const selection = document.querySelector<HTMLSelectElement>('#solve-selection')!;
    [...selection.options].find(option => option.value === 'weakness')!.selected = true;
    selection.dispatchEvent(new Event('change'));
    const mode = document.querySelector<HTMLSelectElement>('#solve-mode')!;
    [...mode.options].find(option => option.value === 'normal')!.selected = true;
    mode.dispatchEvent(new Event('change'));

    const start = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      button => button.textContent === 'Start session',
    )!;
    expect(start.disabled).toBe(false);
    start.click();

    await vi.waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/sessions', { selection: 'weakness', mode: 'normal' }),
    );
    expect(vi.mocked(page)).toHaveBeenCalledWith('/endpoint/solve/runs/s1');
  });

  it('starts a normal random session from blind tactics', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(session);
    new SolvePage(app(), true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('New blind tactics session'));
    expect(document.body.textContent).toContain('frozen');
    expect(document.querySelector('#solve-selection')).toBeNull();

    document.querySelector<HTMLButtonElement>('button.btn-primary')!.click();

    await vi.waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/sessions', { selection: 'random', mode: 'normal' }),
    );
    expect(vi.mocked(page)).toHaveBeenCalledWith('/endpoint/blind/runs/s1');
  });

  it('starts visualization with the existing blind tactics session mechanics', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(session);
    new SolvePage(app(), true, true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('New visualization session'));
    expect(document.body.textContent).toContain('same recorded attempts');
    expect(document.querySelector('#solve-selection')).toBeNull();
    document.querySelector<HTMLButtonElement>('button.btn-primary')!.click();
    await vi.waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/sessions', { selection: 'random', mode: 'normal' }),
    );
    expect(vi.mocked(page)).toHaveBeenCalledWith('/endpoint/visualization/runs/s1');
    expect(document.querySelector('a[href*="visualization/runs/s1"]')).toBeTruthy();
  });

  it('offers a reconnect prompt and disables starting without a rating', async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/overview')
        return { needsReconnect: true, error: 'Lichess authorization is missing.' } as never;
      if (path.startsWith('/history')) return [] as never;
      return [] as never;
    });
    new SolvePage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Lichess authorization is missing'));

    expect(document.querySelector('a[href="/api/auth/login"]')).toBeTruthy();
    const start = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      button => button.textContent === 'Start session',
    )!;
    expect(start.disabled).toBe(true);
  });

  it('starts history loading concurrently with overview and sessions', async () => {
    let resolveOverview!: (value: SolveOverview) => void;
    let resolveSessions!: (value: SolveSessionSummary[]) => void;
    vi.mocked(apiGet).mockImplementation((path: string) => {
      if (path === '/overview')
        return new Promise<SolveOverview>(resolve => {
          resolveOverview = resolve;
        }) as never;
      if (path === '/sessions')
        return new Promise<SolveSessionSummary[]>(resolve => {
          resolveSessions = resolve;
        }) as never;
      if (path.startsWith('/history')) return Promise.resolve([]) as never;
      return Promise.reject(new Error(`unexpected ${path}`)) as never;
    });

    new SolvePage(app());
    expect(apiGet).toHaveBeenCalledWith('/history?max=30');
    expect(apiGet).toHaveBeenCalledWith('/overview');
    expect(apiGet).toHaveBeenCalledWith('/sessions');

    // History request starts while overview and sessions are still pending.
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Optional: view recent Lichess puzzle activity.'),
    );
    resolveOverview(overview);
    resolveSessions([session]);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Lichess puzzle rating 1500'));
  });
});
