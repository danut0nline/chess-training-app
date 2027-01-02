// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Key } from '@lichess-org/chessground/types';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { ReviewNext } from '../../../shared/review';
import { apiGet, apiPost } from '../../review/api';
import { ReviewRunPage } from '../reviewRun';

vi.mock('../../review/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

// Black to move: the opponent plays Kh8, the user mates with Re8#.
const next: ReviewNext = {
  done: false,
  due: 1,
  total: 1,
  puzzle: {
    id: 'p1',
    fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1',
    moves: 'g8h8 e1e8',
    rating: 1500,
    themes: ['mateIn1'],
  },
};

const done: ReviewNext = { done: true, due: 0, total: 1 };

describe('ReviewRunPage', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };

  const app = () =>
    ({
      auth: { me, refreshPuzzleRating: vi.fn(async () => {}) },
      redraw,
    }) as unknown as App;

  const render = async (first: ReviewNext, after: ReviewNext = first): Promise<ReviewRunPage> => {
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/submissions') return undefined as never;
      nextCalls++;
      return (nextCalls === 1 ? first : after) as never;
    });
    const page = new ReviewRunPage(app());
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap')).toBeTruthy());
    if (page.session?.setupMove) await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    return page;
  };

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    if (!globalThis.requestAnimationFrame)
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 0) as unknown as number;
    vi.mocked(apiGet).mockReset();
    vi.mocked(apiPost).mockReset();
    localStorage.clear();
  });

  afterEach(() => {
    redraw(h('div')); // removes the board: fires chessground/timer destroy hooks
  });

  it('records a solved review and advances to the summary', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce({
      due: 0,
      total: 1,
      nextDueAt: Date.now() + 86_400_000,
      dueAt: Date.now() + 86_400_000,
      intervalDays: 1,
    });

    const page = await render(next, done);
    expect(document.body.textContent).toContain('Puzzle review');
    expect(document.body.textContent).toContain('Reviewed 0 of 1');

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'solved', movesPlayed: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Review session complete'));
    expect(document.body.textContent).toContain('Solved');
  });

  it('records a failure and offers retry, next and solution', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({
      due: 0,
      total: 1,
      nextDueAt: Date.now() + 86_400_000,
      dueAt: Date.now() + 86_400_000,
      intervalDays: 1,
    });

    const page = await render(next);
    page.onMove('e1' as Key, 'e7' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'failed', failedAtMove: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));
    expect(document.body.textContent).toContain('Next puzzle');
    expect(document.body.textContent).toContain('Show solution');
    expect(document.body.textContent).toContain('scheduled again tomorrow');
  });

  it('keeps the board orientation after solving and shows a loading overlay while the next puzzle loads', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce({
      due: 1,
      total: 1,
      nextDueAt: Date.now() + 86_400_000,
      dueAt: Date.now() + 86_400_000,
      intervalDays: 1,
    });
    let resolveNext!: (value: ReviewNext) => void;
    const pendingNext = new Promise<ReviewNext>(resolve => (resolveNext = resolve));
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/submissions') return undefined as never;
      nextCalls++;
      return (nextCalls === 1 ? next : pendingNext) as never;
    });
    const page = new ReviewRunPage(app());
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap piece')).toBeTruthy());
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    // The opponent's setup move leaves the user (White) to move.
    expect(page.board?.state.orientation).toBe('white');

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(document.body.textContent).toContain('Loading puzzle...'));
    // Re8# hands the turn to Black, but the board must not flip.
    expect(page.board?.state.orientation).toBe('white');
    expect(document.querySelector('.woodpecker-board .spinner-border')).toBeTruthy();

    resolveNext({ ...next, total: 2, puzzle: { ...next.puzzle!, id: 'p2' } });
    await vi.waitFor(() => expect(page.next?.puzzle?.id).toBe('p2'));
    await vi.waitFor(() => expect(document.body.textContent).not.toContain('Loading puzzle...'));
  });

  it('does not record attempts solved in practice mode', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({
      due: 0,
      total: 1,
      nextDueAt: Date.now() + 86_400_000,
      dueAt: Date.now() + 86_400_000,
      intervalDays: 1,
    });

    const page = await render(next);
    page.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));

    vi.mocked(apiPost).mockClear();
    page.retry();
    expect(document.body.textContent).toContain('Retry mode');
    page.onMove('e1' as Key, 'e8' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Solved in practice'));
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('hides position note on hint and shows it on solution reveal', async () => {
    const gmNext: ReviewNext = {
      ...next,
      puzzle: {
        ...next.puzzle!,
        id: 'gm:lichess:abc:12',
        comment:
          'Best move: Re8. You played Qh5, a blunder. Position plan: Material: White has 1 rook, 5 pawns; Black has 5 pawns. Material is equal. Re8 fits this plan better than Qh5.',
      },
    };
    vi.mocked(apiPost).mockResolvedValueOnce({
      due: 0,
      total: 1,
      nextDueAt: Date.now() + 86_400_000,
      dueAt: Date.now() + 86_400_000,
      intervalDays: 1,
    });

    const page = await render(gmNext);
    const hintButton = Array.from(document.querySelectorAll('button')).find(
      b => b.textContent?.trim() === 'Hint',
    );
    expect(hintButton).toBeTruthy();
    hintButton!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Hint shown'));
    expect(document.body.textContent).toContain('Position details (hint)');
    expect(document.body.textContent).not.toContain('Position note:');
    expect(document.body.textContent).not.toContain('Best move: Re8');
    expect(page.hintShown).toBe(true);
    expect(page.board?.state.selected).toBe('e1');
    expect(apiPost).toHaveBeenCalledWith('/attempts', expect.objectContaining({ result: 'failed' }));

    const showSolution = Array.from(document.querySelectorAll('button')).find(
      b => b.textContent?.trim() === 'Show solution',
    );
    expect(showSolution).toBeTruthy();
    showSolution!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Position note:'));
    expect(document.body.textContent).toContain('Best move: Re8');
  });
});
