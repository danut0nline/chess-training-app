// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Key } from '@lichess-org/chessground/types';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { SolveCounts, SolveNext, SolveSessionSummary } from '../../../shared/solve';
import { apiGet, apiPost } from '../../solve/api';
import { SOLUTION_PLAYBACK_DELAY_MS } from '../puzzleRunCore';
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
const basePgn = `[SetUp "1"]
[FEN "${basePuzzle.fen}"]

1... Kh8 2. Re8#`;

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
      redraw,
    }) as unknown as App;

  const render = async (
    first: SolveNext,
    after: SolveNext = first,
    blindMode = false,
    visualization = false,
  ): Promise<SolveRunPage> => {
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/submissions') return undefined as never;
      if (path.endsWith('/game')) return { pgn: basePgn } as never;
      nextCalls++;
      return (nextCalls === 1 ? first : after) as never;
    });
    const page = new SolveRunPage(app(), 's1', blindMode, visualization);
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap')).toBeTruthy());
    if (blindMode) await vi.waitFor(() => expect(page.blindGameLoading).toBe(false));
    else if (page.session?.setupMove && !page.isCompleteCalculation())
      await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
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
    vi.useRealTimers();
  });

  it('records a solved puzzle and advances to the summary', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce(done.session);

    const page = await render(nextNormal, done);
    expect(page.board?.state.draggable.enabled).toBe(true);
    expect(
      [...document.querySelectorAll('button')].filter(button => button.textContent === 'Finish session'),
    ).toHaveLength(1);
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

  it('disables dragging after solving when auto-next is off', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(summary);

    const page = await render(nextNormal);
    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(page.phase).toBe('solution'));
    expect(page.board?.state.draggable.enabled).toBe(false);
  });

  it('plays blind moves by square selection and reveals the final position when solved', async () => {
    let resolveAttempt!: (value: SolveSessionSummary) => void;
    vi.mocked(apiPost).mockReturnValueOnce(
      new Promise(resolve => {
        resolveAttempt = resolve;
      }),
    );
    const page = await render(nextNormal, nextNormal, true);
    expect(document.body.textContent).toContain('Blind puzzle 1');
    expect(page.board?.state.draggable.enabled).toBe(false);
    expect(document.body.textContent).not.toContain('Normal puzzle');
    expect(document.body.textContent).not.toContain('Hint');
    expect(document.body.textContent).not.toContain('Draw arrow');
    expect(document.body.textContent).not.toContain('Circle square');
    expect(document.querySelectorAll('.blind-square-control')).toHaveLength(64);
    expect(document.querySelector('#blind-move')).toBeNull();
    const frozenFen = page.blindFrozenFen;
    expect(page.board?.state.pieces.get('e1')).toBeTruthy();
    expect(page.board?.state.pieces.get('e8')).toBeUndefined();
    expect(page.board?.state.pieces.get('g8')).toMatchObject({ color: 'black', role: 'king' });
    expect(page.board?.state.pieces.get('h8')).toBeUndefined();
    expect(document.body.textContent).toContain('1... Kh8');

    document.querySelector<HTMLButtonElement>('[aria-label="Select piece on e1"]')!.click();
    expect(page.blindLegalDests).toContain('e8');
    expect(document.querySelector('[aria-label="Move to e8"]')).toBeTruthy();
    document.querySelector<HTMLButtonElement>('[aria-label="Move to e8"]')!.click();

    expect(page.blindRevealed).toBe(true);
    expect(page.board?.state.pieces.get('e1')).toBeUndefined();
    expect(page.board?.state.pieces.get('e8')).toMatchObject({ color: 'white', role: 'rook' });
    expect(document.body.textContent).toContain('In this position the following moves were played');
    expect(document.body.textContent).toContain('Re8#');
    expect(frozenFen).not.toBe(page.session?.solutionFen());

    resolveAttempt(summary);
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
  });

  it('keeps the blind board frozen after an incorrect legal move', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(summary);
    const page = await render(nextNormal, nextNormal, true);
    document.querySelector<HTMLButtonElement>('[aria-label="Select piece on e1"]')!.click();
    document.querySelector<HTMLButtonElement>('[aria-label="Move to e7"]')!.click();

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

  it('keeps the blind board frozen during intermediate correct moves', async () => {
    const linePuzzle: SolveNext = {
      ...nextNormal,
      puzzle: {
        ...nextNormal.puzzle!,
        fen: '4k3/8/8/8/8/8/8/4K2R b - - 0 4',
        moves: 'e8d8 h1h8 d8c7 h8h7',
      },
    };
    const page = await render(linePuzzle, linePuzzle, true);
    const frozenFen = page.blindFrozenFen;
    expect(page.board?.state.pieces.get('h1')).toMatchObject({ color: 'white', role: 'rook' });
    expect(page.board?.state.pieces.get('e8')).toMatchObject({ color: 'black', role: 'king' });

    document.querySelector<HTMLButtonElement>('[aria-label="Select piece on h1"]')!.click();
    document.querySelector<HTMLButtonElement>('[aria-label="Move to h8"]')!.click();

    expect(page.blindRevealed).toBe(false);
    expect(page.phase).toBe('playing');
    expect(page.board?.state.pieces.get('h1')).toMatchObject({ color: 'white', role: 'rook' });
    expect(page.board?.state.pieces.get('h8')).toBeUndefined();
    expect(page.board?.state.pieces.get('e8')).toMatchObject({ color: 'black', role: 'king' });
    expect(page.board?.state.pieces.get('d8')).toBeUndefined();
    expect(page.blindFrozenFen).toBe(frozenFen);
  });

  it('records and reveals a completed visualization exercise', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(summary);
    const page = await render(nextNormal, done, true, true);
    expect(document.body.textContent).toContain('Visualization puzzle 1');
    expect(document.body.textContent).toContain('1... Kh8');
    expect(page.board?.state.pieces.get('e8')).toBeUndefined();
    document.querySelector<HTMLButtonElement>('[aria-label="Select piece on e1"]')!.click();
    document.querySelector<HTMLButtonElement>('[aria-label="Move to e8"]')!.click();
    await vi.waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/sessions/s1/attempts',
        expect.objectContaining({ puzzleId: 'p1', result: 'solved' }),
      ),
    );
    expect(page.blindRevealed).toBe(true);
    expect(page.board?.state.pieces.get('e8')).toMatchObject({ color: 'white', role: 'rook' });
    expect(document.body.textContent).toContain('Solved in');
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll('button')].some(button => button.textContent === 'Next puzzle'),
      ).toBe(true),
    );
    [...document.querySelectorAll('button')].find(button => button.textContent === 'Next puzzle')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Session complete'));
    const back = [...document.querySelectorAll('a')].find(
      link => link.textContent === 'Back to visualization practice',
    );
    expect(back?.getAttribute('href')).toContain('/endpoint/visualization');
  });

  it('auto-retries after a failed blind attempt and allows uncounted moves', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(summary);
    const page = await render(nextNormal, nextNormal, true);
    document.querySelector<HTMLButtonElement>('[aria-label="Select piece on e1"]')!.click();
    document.querySelector<HTMLButtonElement>('[aria-label="Move to e7"]')!.click();

    await vi.waitFor(() => expect(page.phase).toBe('practice'));
    expect(document.body.textContent).toContain('Try again.');
    expect(document.body.textContent).toContain('Wrong move');
    expect(document.querySelector<HTMLButtonElement>('[aria-label="Select piece on e1"]')?.disabled).toBe(
      false,
    );
    document.querySelector<HTMLButtonElement>('[aria-label="Select piece on e1"]')!.click();
    document.querySelector<HTMLButtonElement>('[aria-label="Move to e8"]')!.click();

    expect(page.practiceSolved).toBe(true);
    expect(page.board?.state.pieces.get('e8')).toMatchObject({ color: 'white', role: 'rook' });
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('auto-retries after a failed blind attempt then offers retry after a wrong practice move', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce(summary);
    const page = await render(nextNormal, nextNormal, true);

    const missWithRe7 = () => {
      document.querySelector<HTMLButtonElement>('[aria-label="Select piece on e1"]')!.click();
      document.querySelector<HTMLButtonElement>('[aria-label="Move to e7"]')!.click();
    };

    missWithRe7();
    await vi.waitFor(() => expect(page.phase).toBe('practice'));
    missWithRe7();

    expect(document.body.textContent).toContain('Not the solution move - retry or show the solution.');
    expect([...document.querySelectorAll('button')].some(button => button.textContent === 'Retry')).toBe(
      true,
    );
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('applies the hidden-ply setting to the next blind puzzle and persists it', async () => {
    const page = await render(nextNormal, nextNormal, true);
    const setting = document.querySelector<HTMLInputElement>('#blind-hidden-plies')!;
    setting.value = '0';
    setting.dispatchEvent(new Event('change'));

    expect(page.blindHiddenPlies).toBe(0);
    expect(page.blindActiveHiddenPlies).toBe(4);
    expect(localStorage.getItem('blind-hidden-plies')).toBe('0');

    await page.nextPuzzle();
    await vi.waitFor(() => expect(page.blindGameLoading).toBe(false));

    expect(page.blindActiveHiddenPlies).toBe(0);
    expect(page.blindInitialMoves).toEqual([]);
    expect(page.blindFrozenFen).toBe(page.session?.fen());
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
    expect(
      [...document.querySelectorAll('button')].filter(button => button.textContent === 'Finish session'),
    ).toHaveLength(1);
    page.onMove('e1' as Key, 'e7' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/sessions/s1/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'failed', failedAtMove: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));
    expect(
      [...document.querySelectorAll('button')].filter(button => button.textContent === 'Finish session'),
    ).toHaveLength(1);
    expect(document.body.textContent).toContain('Next puzzle');
    expect(document.body.textContent).toContain('Show solution');
    expect(document.body.textContent).toContain('added to your review queue');
    page.retry();
    expect(
      [...document.querySelectorAll('button')].filter(button => button.textContent === 'Finish session'),
    ).toHaveLength(1);
    page.showSolution();
    expect(page.board?.state.draggable.enabled).toBe(false);
    expect(
      [...document.querySelectorAll('button')].filter(button => button.textContent === 'Finish session'),
    ).toHaveLength(1);
  });

  it('plays and numbers both sides of the full solution line', async () => {
    const linePuzzle: SolveNext = {
      ...nextNormal,
      puzzle: {
        ...nextNormal.puzzle!,
        fen: '4k3/8/8/8/8/8/8/4K2R b - - 0 4',
        moves: 'e8d8 h1h8 d8c7 h8h7',
      },
    };
    const page = await render(linePuzzle);
    page.stopTimer();
    vi.useFakeTimers();

    page.showSolution();
    expect(
      [...document.querySelectorAll('.puzzle-solution [data-color]')].map(move => move.textContent),
    ).toEqual(['5. Rh8+', '5... Kc7', '6. Rh7+']);
    expect(page.board?.state.pieces.get('d8')).toMatchObject({ color: 'black', role: 'king' });
    expect(page.board?.state.pieces.get('h1')).toMatchObject({ color: 'white', role: 'rook' });

    await vi.advanceTimersByTimeAsync(SOLUTION_PLAYBACK_DELAY_MS);
    expect(page.board?.state.pieces.get('h8')).toMatchObject({ color: 'white', role: 'rook' });
    expect(page.board?.state.pieces.get('d8')).toMatchObject({ color: 'black', role: 'king' });

    await vi.advanceTimersByTimeAsync(SOLUTION_PLAYBACK_DELAY_MS);
    expect(page.board?.state.pieces.get('c7')).toMatchObject({ color: 'black', role: 'king' });
    expect(page.board?.state.pieces.get('h8')).toMatchObject({ color: 'white', role: 'rook' });

    await vi.advanceTimersByTimeAsync(SOLUTION_PLAYBACK_DELAY_MS);
    expect(page.board?.state.pieces.get('h7')).toMatchObject({ color: 'white', role: 'rook' });
    expect(page.board?.state.pieces.get('h8')).toBeUndefined();
  });

  it('stops solution playback when the page is destroyed', async () => {
    const linePuzzle: SolveNext = {
      ...nextNormal,
      puzzle: {
        ...nextNormal.puzzle!,
        fen: '4k3/8/8/8/8/8/8/4K2R b - - 0 4',
        moves: 'e8d8 h1h8 d8c7 h8h7',
      },
    };
    const page = await render(linePuzzle);
    page.stopTimer();
    vi.useFakeTimers();

    page.showSolution();
    const timerCount = vi.getTimerCount();
    expect(timerCount).toBeGreaterThan(0);
    page.destroy();

    expect(vi.getTimerCount()).toBe(timerCount - 1);
  });

  it('stops solution playback when advancing to another puzzle', async () => {
    const linePuzzle: SolveNext = {
      ...nextNormal,
      puzzle: {
        ...nextNormal.puzzle!,
        fen: '4k3/8/8/8/8/8/8/4K2R b - - 0 4',
        moves: 'e8d8 h1h8 d8c7 h8h7',
      },
    };
    const page = await render(linePuzzle);
    page.stopTimer();
    vi.useFakeTimers();

    page.showSolution();
    await page.nextPuzzle();
    await vi.advanceTimersByTimeAsync(SOLUTION_PLAYBACK_DELAY_MS);

    expect(page.board?.state.pieces.get('h1')).toMatchObject({ color: 'white', role: 'rook' });
    expect(page.board?.state.pieces.get('h8')).toBeUndefined();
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
    localStorage.setItem('puzzle-auto-next', 'true');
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
    const page = new SolveRunPage(app(), 's1');
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap piece')).toBeTruthy());
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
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

  it('ignores a pending load after the page is destroyed', async () => {
    let resolveNext!: (value: SolveNext) => void;
    const pendingNext = new Promise<SolveNext>(resolve => (resolveNext = resolve));
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/submissions') return undefined as never;
      return pendingNext as never;
    });
    const appRedraw = vi.fn(redraw);
    const page = new SolveRunPage(
      {
        auth: { me, refreshPuzzleRating: vi.fn(async () => {}) },
        config: { lichessHost: 'https://lichess.org' },
        redraw: appRedraw,
      } as unknown as App,
      's1',
    );
    await vi.waitFor(() => expect(apiGet).toHaveBeenCalledWith('/sessions/s1/next'));

    redraw(h('div')); // Simulate the router replacing the run page.
    const redrawsAfterDestroy = appRedraw.mock.calls.length;
    resolveNext(nextNormal);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(page.next).toBeUndefined();
    expect(page.session).toBeUndefined();
    expect(page.timer).toBeUndefined();
    expect(appRedraw).toHaveBeenCalledTimes(redrawsAfterDestroy);
  });
});
