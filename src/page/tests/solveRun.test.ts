// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Key } from '@lichess-org/chessground/types';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { SolveCounts, SolveNext, SolveSessionSummary } from '../../../shared/solve';
import { apiGet, apiPost } from '../../solve/api';
import { SolveRunPage } from '../solveRun';

vi.mock('../../solve/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const counts: SolveCounts = {
  total: 10,
  completed: 0,
  solved: 0,
  failed: 0,
  normal: { total: 5, completed: 0, solved: 0, failed: 0 },
  calculation: { total: 5, completed: 0, solved: 0, failed: 0 },
};

const summary: SolveSessionSummary = {
  id: 's1',
  selection: 'random',
  mode: 'mixed',
  puzzleRating: 1500,
  ratingMin: 1400,
  ratingMax: 1600,
  createdAt: 1,
  counts,
};

const basePuzzle = {
  id: 'p1',
  // Black to move: the opponent plays Kh8, the user mates with Re8#.
  fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1',
  moves: 'g8h8 e1e8',
  rating: 1500,
  themes: ['mateIn1'],
  position: 0,
  index: 1,
  total: 10,
};

const nextNormal: SolveNext = {
  done: false,
  session: summary,
  puzzle: { ...basePuzzle, kind: 'normal', mode: 'normal' },
};

const nextCalculation: SolveNext = {
  done: false,
  session: { ...summary, counts: { ...counts, completed: 5, solved: 5 } },
  puzzle: {
    ...basePuzzle,
    id: 'c1',
    kind: 'calculation',
    mode: 'completeCalculation',
    position: 5,
    index: 6,
  },
};

const done: SolveNext = {
  done: true,
  session: {
    ...summary,
    counts: {
      total: 10,
      completed: 10,
      solved: 10,
      failed: 0,
      normal: { total: 5, completed: 5, solved: 5, failed: 0 },
      calculation: { total: 5, completed: 5, solved: 5, failed: 0 },
    },
  },
};

describe('SolveRunPage', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };

  const app = () =>
    ({
      auth: { me, refreshPuzzleRating: vi.fn(async () => {}) },
      config: { lichessHost: 'https://lichess.org' },
      redraw,
    }) as unknown as App;

  const render = async (
    first: SolveNext,
    after: SolveNext = first,
    blindMode = false,
  ): Promise<SolveRunPage> => {
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/submissions') return undefined as never;
      nextCalls++;
      return (nextCalls === 1 ? first : after) as never;
    });
    const page = new SolveRunPage(app(), me, 's1', blindMode);
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap')).toBeTruthy());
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

  it('records a solved puzzle and advances to the summary', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(done.session);

    const page = await render(nextNormal, done);
    expect(document.body.textContent).toContain('Puzzle 1');
    expect(document.body.textContent).not.toContain('Puzzle 1 / 10');
    expect(document.body.textContent).toContain('Normal puzzle');
    expect(document.body.textContent).toContain('0 completed');
    expect(document.body.textContent).toContain('0 solved');
    expect(document.body.textContent).toContain('0 failed');

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/sessions/s1/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'solved', movesPlayed: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Session complete'));
    expect(document.body.textContent).toContain('Solved');
  });

  it('keeps the board frozen while entering blind moves and reveals the final position when solved', async () => {
    let resolveAttempt!: (value: SolveSessionSummary) => void;
    vi.mocked(apiPost).mockReturnValueOnce(
      new Promise(resolve => {
        resolveAttempt = resolve;
      }),
    );
    const page = await render(nextNormal, nextNormal, true);
    const frozenFen = page.blindFrozenFen;
    expect(page.board?.state.pieces.get('e1')).toBeTruthy();
    expect(page.board?.state.pieces.get('e8')).toBeUndefined();

    page.blindInput = 'Re8#';
    page.submitBlindMove(new Event('submit', { cancelable: true }));

    expect(page.blindRevealed).toBe(true);
    expect(page.board?.state.pieces.get('e1')).toBeUndefined();
    expect(page.board?.state.pieces.get('e8')).toMatchObject({ color: 'white', role: 'rook' });
    expect(document.body.textContent).toContain('Moves since the board froze');
    expect(document.body.textContent).toContain('Re8#');
    expect(frozenFen).not.toBe(page.session?.solutionFen());

    resolveAttempt(summary);
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
  });

  it('keeps the blind board frozen after an incorrect legal move', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(summary);
    const page = await render(nextNormal, nextNormal, true);
    page.blindInput = 'Re7';
    page.submitBlindMove(new Event('submit', { cancelable: true }));

    await vi.waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/sessions/s1/attempts',
        expect.objectContaining({ result: 'failed', movesPlayed: 0 }),
      ),
    );
    expect(page.blindRevealed).toBe(false);
    expect(page.board?.state.pieces.get('e1')).toBeTruthy();
    expect(page.board?.state.pieces.get('e7')).toBeUndefined();
    expect(document.body.textContent).toContain('Wrong move');
  });

  it('records a failed puzzle and offers retry, next and solution', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({
      ...summary,
      counts: {
        ...counts,
        completed: 1,
        failed: 1,
        normal: { total: 5, completed: 1, solved: 0, failed: 1 },
      },
    });

    const page = await render(nextNormal);
    page.onMove('e1' as Key, 'e7' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/sessions/s1/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'failed', failedAtMove: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));
    expect(document.body.textContent).toContain('Next puzzle');
    expect(document.body.textContent).toContain('Show solution');
    expect(document.body.textContent).toContain('added to your review queue');
  });

  it('does not record attempts solved in practice mode', async () => {
    const page = await render(nextNormal);
    page.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));

    vi.mocked(apiPost).mockClear();
    page.retry();
    expect(document.body.textContent).toContain('Retry mode');
    page.onMove('e1' as Key, 'e8' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Solved in practice'));
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('keeps the board orientation after solving and shows a loading overlay while the next puzzle loads', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({
      ...summary,
      counts: { ...counts, completed: 1, solved: 1 },
    });
    let resolveNext!: (value: SolveNext) => void;
    const pendingNext = new Promise<SolveNext>(resolve => (resolveNext = resolve));
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/submissions') return undefined as never;
      nextCalls++;
      return (nextCalls === 1 ? nextNormal : pendingNext) as never;
    });
    const page = new SolveRunPage(app(), me, 's1');
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap piece')).toBeTruthy());
    // The opponent's setup move leaves the user (White) to move.
    expect(page.board?.state.orientation).toBe('white');

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(document.body.textContent).toContain('Loading puzzle...'));
    // Re8# hands the turn to Black, but the board must not flip.
    expect(page.board?.state.orientation).toBe('white');
    expect(document.querySelector('.woodpecker-board .spinner-border')).toBeTruthy();

    resolveNext({ ...nextNormal, puzzle: { ...nextNormal.puzzle!, id: 'p2', position: 1, index: 2 } });
    await vi.waitFor(() => expect(page.next?.puzzle?.id).toBe('p2'));
    await vi.waitFor(() => expect(document.body.textContent).not.toContain('Loading puzzle...'));
  });

  it('shows complete calculation timing for calculation puzzles', async () => {
    await render(nextCalculation);
    expect(document.body.textContent).toContain('Complete calculation');
    expect(document.body.textContent).toContain(
      'Complete calculation: unlimited time before your first move.',
    );
    expect(document.body.textContent).toContain('∞');
  });
});
