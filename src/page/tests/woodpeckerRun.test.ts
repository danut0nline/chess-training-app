// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Key } from '@lichess-org/chessground/types';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { NextPuzzle, Run } from '../../../shared/woodpecker';
import { apiGet, apiPost } from '../../woodpecker/api';
import { WoodpeckerRunPage } from '../woodpeckerRun';

vi.mock('../../woodpecker/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const run: Run = {
  id: 'run1',
  setId: 'set1',
  status: 'active',
  startedAt: 1,
  rounds: 2,
  round: 1,
  solved: 0,
  failed: 0,
  total: 0,
  setSize: 1,
};

// Black to move: the opponent plays Kh8, the user mates with Re8#.
const next: NextPuzzle = {
  done: false,
  run,
  puzzle: {
    id: 'p1',
    fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1',
    moves: 'g8h8 e1e8',
    rating: 1500,
    themes: ['mateIn1'],
    round: 1,
    index: 1,
    roundTotal: 1,
  },
};

describe('WoodpeckerRunPage', () => {
  let vnode: VNode;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };
  let patch: ReturnType<typeof init>;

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
    if (!globalThis.requestAnimationFrame)
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 0) as unknown as number;
    vi.mocked(apiGet).mockReset();
    vi.mocked(apiPost).mockReset();
  });

  afterEach(() => {
    redraw(h('div')); // removes the board: fires chessground/timer destroy hooks
  });

  it('renders the board and records a solved attempt', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(next);
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });

    const page = new WoodpeckerRunPage(app(), me, 'run1');
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap')).toBeTruthy());
    expect(document.querySelector('.cg-wrap piece')).toBeTruthy();
    expect(document.body.textContent).toContain('Puzzle 1 / 1');

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p1', round: 1, result: 'solved' }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Solved in'));
  });

  it('fails the attempt on a wrong move and re-renders the position', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(next);
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });

    const page = new WoodpeckerRunPage(app(), me, 'run1');
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap')).toBeTruthy());
    const boardFen = (page.board as { getFen: () => string }).getFen();

    page.onMove('e1' as Key, 'e7' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'failed', failedAtMove: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Wrong move'));
    expect((page.board as { getFen: () => string }).getFen()).toBe(boardFen);
  });
});
