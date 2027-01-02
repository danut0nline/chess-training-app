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
vi.mock('../../chesscom/engine', () => {
  class StockfishEngine {
    evaluateMultiPv() {
      return Promise.resolve([{ multipv: 1, cp: 30, mate: null, pv: ['h7h6', 'g2g4', 'g7g5'] }]);
    }
    destroy() {}
  }
  return { STOCKFISH_NAME: 'stockfish-19-lite-single', StockfishEngine };
});

const me: Me = { id: 'u1', username: 'User' } as Me;

const run: Run = {
  id: 'run1',
  setId: 'set1',
  mode: 'normal',
  status: 'active',
  startedAt: 1,
  rounds: 2,
  round: 1,
  solved: 0,
  failed: 0,
  total: 0,
  setSize: 1,
  setName: 'Test set',
  roundStats: [],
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

// Black to move: the opponent plays Kh7, the user promotes with g8=Q.
const promotionPuzzle: NextPuzzle = {
  done: false,
  run,
  puzzle: {
    id: 'p2',
    fen: '7k/6P1/8/8/8/8/8/6K1 b - - 0 1',
    moves: 'h8h7 g7g8q',
    rating: 900,
    themes: ['promotion'],
    round: 1,
    index: 1,
    roundTotal: 1,
  },
};

const secondPuzzle: NextPuzzle = {
  ...next,
  puzzle: { ...next.puzzle!, id: 'p3', index: 2, roundTotal: 2 },
};

// After ...Ka7, White promotes with g8=Q and the puzzle continues with ...Kb6.
const midPromotionPuzzle: NextPuzzle = {
  ...next,
  puzzle: {
    id: 'p4',
    fen: 'k7/6P1/8/8/8/8/8/6K1 b - - 0 1',
    moves: 'a8a7 g7g8q a7b6 g8b8',
    rating: 1000,
    themes: ['promotion', 'quietMove'],
    round: 1,
    index: 1,
    roundTotal: 1,
  },
};

const completeRun: Run = { ...run, mode: 'completeCalculation' };

const completeMidPromotionPuzzle: NextPuzzle = {
  ...midPromotionPuzzle,
  run: completeRun,
};

describe('WoodpeckerRunPage', () => {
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

  const render = async (puzzle: NextPuzzle, after: NextPuzzle = puzzle): Promise<WoodpeckerRunPage> => {
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path.endsWith('/submissions')) return undefined as never;
      nextCalls++;
      return (nextCalls === 1 ? puzzle : after) as never;
    });
    const page = new WoodpeckerRunPage(app(), 'run1');
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap')).toBeTruthy());
    if (page.session?.setupMove && !page.isCompleteCalculation())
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
  });

  it('renders the board and waits for an explicit next action by default', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });

    const page = await render(next, secondPuzzle);
    expect(document.querySelector('.cg-wrap piece')).toBeTruthy();
    expect(document.querySelector('nav[aria-label="breadcrumb"] a[href*="training-room"]')).toBeTruthy();
    expect(document.body.textContent).toContain('Test set');
    expect(document.body.textContent).toContain('Round 1 of 2');
    expect(document.body.textContent).toContain('Puzzle 1 / 1');
    expect(document.body.textContent).toContain('White to move');
    expect(
      document.querySelector<HTMLInputElement>(
        '[aria-label="Automatically go to the next puzzle after a counted success"]',
      )?.checked,
    ).toBe(false);

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p1', round: 1, result: 'solved' }),
    );
    expect(localStorage.getItem('puzzle-auto-next')).toBeNull();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Next puzzle'));
    expect(document.body.textContent).toContain('Next puzzle');
    expect(vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/runs/run1/next')).toHaveLength(1);
    document.querySelector<HTMLButtonElement>('button.btn-primary.btn-lg')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Puzzle 2 / 2'));
    const nextCalls = vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/runs/run1/next');
    expect(nextCalls).toHaveLength(2);
    expect(document.body.textContent).not.toContain('Next puzzle');
  });

  it('records the first hint once and keeps repeated hints in uncounted practice', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });
    const page = await render(next);
    const hintButton = () =>
      [...document.querySelectorAll('button')].find(button =>
        ['Hint', 'Hide hint'].includes(button.textContent ?? ''),
      );

    hintButton()!.click();
    await vi.waitFor(() => expect(page.hintShown).toBe(true));
    expect(page.phase).toBe('practice');
    expect(page.board?.state.selected).toBe('e1');
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(apiPost).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'failed' }),
    );

    hintButton()!.click();
    hintButton()!.click();
    await vi.waitFor(() => expect(page.hintShown).toBe(true));
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('persists the automatic-next preference across runner pages', async () => {
    const page = await render(next);
    const control = document.querySelector<HTMLInputElement>(
      '[aria-label="Automatically go to the next puzzle after a counted success"]',
    )!;
    expect(control.checked).toBe(false);

    control.checked = true;
    control.dispatchEvent(new Event('change', { bubbles: true }));
    expect(page.autoNextEnabled).toBe(true);
    expect(localStorage.getItem('puzzle-auto-next')).toBe('true');

    redraw(h('div'));
    const restored = await render(next);
    expect(restored.autoNextEnabled).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>(
        '[aria-label="Automatically go to the next puzzle after a counted success"]',
      )?.checked,
    ).toBe(true);
  });

  it('supports annotation buttons and flipping without changing the puzzle position', async () => {
    const page = await render(next);
    const position = page.session?.fen();
    const select = page.board?.state.events.select;
    expect(select).toBeTruthy();

    [...document.querySelectorAll('button')].find(button => button.textContent === 'Flip board')!.click();
    expect(page.board?.state.orientation).toBe('black');
    [...document.querySelectorAll('button')].find(button => button.textContent === 'Draw arrow')!.click();
    select?.('e2' as Key);
    select?.('e4' as Key);
    expect(page.drawnShapes).toContainEqual({ orig: 'e2', dest: 'e4', brush: 'blue' });

    [...document.querySelectorAll('button')].find(button => button.textContent === 'Circle square')!.click();
    select?.('a1' as Key);
    expect(page.drawnShapes).toContainEqual({ orig: 'a1', brush: 'blue' });
    [...document.querySelectorAll('button')].find(button => button.textContent === 'Clear drawings')!.click();

    expect(page.drawnShapes).toHaveLength(0);
    expect(page.board?.state.drawable.shapes).toHaveLength(0);
    expect(page.session?.fen()).toBe(position);
    expect(page.board?.state.orientation).toBe('black');
  });

  it('supports keyboard square selection and moves', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });
    const page = await render(next);
    const board = document.querySelector<HTMLElement>('.cg-wrap')!;
    const press = (key: string) => board.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

    page.keyboardSquare = 'e1' as Key;
    press('Enter');
    expect(page.keyboardMoveFrom).toBe('e1');
    for (let rank = 0; rank < 7; rank++) press('ArrowUp');
    expect(page.keyboardSquare).toBe('e8');
    press('Enter');

    await vi.waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/runs/run1/attempts',
        expect.objectContaining({ puzzleId: 'p1', result: 'solved' }),
      ),
    );
  });

  it('keeps the flipped orientation when choosing a promotion', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });
    const page = await render(promotionPuzzle);
    page.flipBoard();
    page.onMove('g7' as Key, 'g8' as Key);

    await vi.waitFor(() => expect(document.querySelectorAll('.promotion-overlay piece')).toHaveLength(4));
    page.choosePromotion('q');

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(page.board?.state.orientation).toBe('black');
    expect(page.session?.game.get('g8')).toMatchObject({ color: 'w', type: 'q' });
  });

  it('loads the next puzzle without waiting for slow rating or submission refreshes', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path.endsWith('/submissions')) return new Promise(() => {}) as never;
      nextCalls++;
      return (nextCalls === 1 ? next : secondPuzzle) as never;
    });
    const auth = { me, refreshPuzzleRating: vi.fn(() => new Promise<void>(() => {})) };
    const page = new WoodpeckerRunPage({ auth, redraw } as unknown as App, 'run1');
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap')).toBeTruthy());
    if (page.session?.setupMove) await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Puzzle 2 / 2'));
    expect(auth.refreshPuzzleRating).toHaveBeenCalled();
  });

  it('offers retry or solution after a wrong move and restores the position', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });

    const page = await render(next);
    const boardFen = () => (page.board as { getFen: () => string }).getFen();
    const fenBefore = boardFen();

    page.onMove('e1' as Key, 'e7' as Key);

    expect(boardFen()).toBe(page.session?.lastWrongFen?.split(' ')[0]);
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'failed', failedAtMove: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));
    expect(document.body.textContent).toContain('Next puzzle');
    expect(document.body.textContent).toContain('Show solution');
    const analyze = [...document.querySelectorAll('a')].find(a => a.textContent === 'Analyze on Lichess');
    expect(analyze?.getAttribute('href')).toBe('https://lichess.org/training/p1');
    expect(analyze?.getAttribute('target')).toBe('_blank');
    await vi.waitFor(() => expect(boardFen()).toBe(fenBefore));

    // Retry restarts the puzzle without recording another attempt.
    vi.mocked(apiPost).mockClear();
    page.retry();
    expect(document.body.textContent).toContain('Retry mode');
    page.onMove('e1' as Key, 'e8' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Solved in practice'));
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('offers a next puzzle action after a failure and advances when clicked', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });

    const page = await render(next, secondPuzzle);
    page.onMove('e1' as Key, 'e7' as Key);

    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));
    const nextButton = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Next puzzle',
    );
    expect(nextButton).toBeTruthy();
    nextButton!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Puzzle 2 / 2'));
    expect(document.body.textContent).not.toContain('Retry');
  });

  it('does not auto-advance after a practice solve when preference is enabled', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });
    const page = await render(next, secondPuzzle);
    page.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));

    page.retry();
    page.onMove('e1' as Key, 'e8' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Solved in practice'));

    expect(vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/runs/run1/next')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('Puzzle 2 / 2');
  });

  it('requires explicit continuation when a counted solve cannot be saved', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockRejectedValueOnce(new Error('Network unavailable'));
    const page = await render(next, secondPuzzle);

    page.onMove('e1' as Key, 'e8' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Continue without saving result'));
    expect(document.body.textContent).toContain('Network unavailable');
    expect(vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/runs/run1/next')).toHaveLength(1);

    [...document.querySelectorAll('button')]
      .find(button => button.textContent === 'Continue without saving result')!
      .click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Puzzle 2 / 2'));
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('records a give-up failure before showing the solution and ignores repeat requests', async () => {
    let resolveAttempt!: (value: Run) => void;
    vi.mocked(apiPost).mockImplementation(() => new Promise(resolve => (resolveAttempt = resolve)) as never);
    const page = await render(next);

    const giveUp = page.giveUpPuzzle();
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(document.body.textContent).toContain('Saving failed attempt...');
    expect(document.body.textContent).not.toContain('Next puzzle');
    expect(document.body.textContent).not.toContain('Solution shown.');
    await page.giveUpPuzzle();
    expect(apiPost).toHaveBeenCalledTimes(1);

    resolveAttempt({ ...run, failed: 1, total: 1 });
    await giveUp;
    expect(document.body.textContent).toContain('You gave up');
    expect(document.body.textContent).toContain('Solution:');
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('requires explicit continuation after a give-up result cannot be saved', async () => {
    vi.mocked(apiPost).mockRejectedValueOnce(new Error('Network unavailable'));
    const page = await render(next, secondPuzzle);

    await page.giveUpPuzzle();
    expect(document.body.textContent).toContain('Continue without saving result');
    expect(document.body.textContent).toContain('Network unavailable');
    expect(vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/runs/run1/next')).toHaveLength(1);

    page.giveUpPuzzle();
    expect(apiPost).toHaveBeenCalledTimes(1);
    [...document.querySelectorAll('button')]
      .find(button => button.textContent === 'Continue without saving result')!
      .click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Puzzle 2 / 2'));
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('shows the solution on request after a failure', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });
    const page = await render(next);
    page.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Show solution'));

    const showButton = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Show solution',
    );
    expect(showButton).toBeTruthy();
    showButton!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Solution:'));
    expect(document.body.textContent).toContain('Re8#');
    const analyze = [...document.querySelectorAll('a')].find(a => a.textContent === 'Analyze on Lichess');
    expect(analyze?.getAttribute('href')).toBe('https://lichess.org/training/p1');
    expect(analyze?.getAttribute('target')).toBe('_blank');
  });

  it('shows the solution on request after retrying a failed puzzle', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });
    const page = await render(next);
    page.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));
    page.retry();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry mode'));

    const showButton = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Show solution',
    );
    expect(showButton).toBeTruthy();
    showButton!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Solution:'));
    expect(document.body.textContent).toContain('Re8#');
  });

  it('uses the on-board promotion picker instead of a select', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });

    const page = await render(promotionPuzzle);
    expect(document.querySelector('select#promotion')).toBeNull();

    page.onMove('g7' as Key, 'g8' as Key);

    await vi.waitFor(() => expect(document.querySelectorAll('.promotion-overlay piece')).toHaveLength(4));
    for (const piece of document.querySelectorAll<HTMLElement>('.promotion-overlay piece')) {
      expect(piece.style.backgroundColor).toMatch(/^rgb\(/);
    }
    page.choosePromotion('q');

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p2', result: 'solved' }),
    );
    await vi.waitFor(() => expect(document.querySelector('.promotion-overlay')).toBeNull());
    await vi.waitFor(() =>
      expect(vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/runs/run1/next')).toHaveLength(2),
    );
  });

  it('clears the promotion picker after a correct promotion that continues the puzzle', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });
    const page = await render(midPromotionPuzzle);
    page.onMove('g7' as Key, 'g8' as Key);
    await vi.waitFor(() => expect(document.querySelectorAll('.promotion-overlay piece')).toHaveLength(4));

    document
      .querySelector('.promotion-overlay piece.queen')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(document.querySelector('.promotion-overlay')).toBeNull();
    expect(apiPost).not.toHaveBeenCalled();
    expect((page.board as { getFen: () => string }).getFen()).toBe(page.session?.lastUserFen?.split(' ')[0]);
    expect(page.board?.state.movable.color).toBeUndefined();
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    expect((page.board as { getFen: () => string }).getFen()).toBe(page.session?.fen().split(' ')[0]);
    page.onMove('g8' as Key, 'b8' as Key);
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p4', result: 'solved' }),
    );
  });

  it('pauses and resumes the run, locking the board and excluding paused time', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });
    const page = await render(next, secondPuzzle);
    const pauseButton = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Pause',
    );
    expect(pauseButton).toBeTruthy();
    pauseButton!.click();

    expect(page.paused).toBe(true);
    expect(page.timer).toBeUndefined();
    expect(document.body.textContent).toContain('Paused');
    expect(document.body.textContent).toContain('Resume');
    page.onMove('e1' as Key, 'e8' as Key);
    expect(apiPost).not.toHaveBeenCalled();

    // Simulate 12 seconds elapsed with 10 of them paused: only ~2s count.
    page.startedAt -= 12_000;
    page.pausedAt -= 10_000;
    const resumeButton = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Resume',
    );
    expect(resumeButton).toBeTruthy();
    resumeButton!.click();

    expect(page.paused).toBe(false);
    expect(page.timer).toBeDefined();
    expect(document.body.textContent).toContain('Pause');
    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    const params = vi.mocked(apiPost).mock.calls[0]?.[1] as { durationMs?: number } | undefined;
    expect(params?.durationMs).toBeGreaterThanOrEqual(1900);
    expect(params?.durationMs).toBeLessThan(4000);
  });

  it('cancels the setup transition when pausing and restores input on resume', async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) =>
      path.endsWith('/submissions') ? (undefined as never) : (next as never),
    );
    const page = new WoodpeckerRunPage(app(), 'run1');
    await vi.waitFor(() => expect(page.session?.setupMove).toBeTruthy());
    expect(page.board?.state.movable.color).toBeUndefined();
    expect((page.board as { getFen: () => string }).getFen()).toBe(page.session?.initialFen?.split(' ')[0]);

    page.pause();
    expect((page.board as { getFen: () => string }).getFen()).toBe(page.session?.fen().split(' ')[0]);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(page.paused).toBe(true);
    expect(page.board?.state.movable.color).toBeUndefined();

    page.resume();
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
  });

  it('cancels an old move transition when advancing to another puzzle', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });
    const page = await render(next, promotionPuzzle);

    page.onMove('e1' as Key, 'e7' as Key);
    const advancing = page.nextPuzzle();
    await advancing;
    expect(page.next?.puzzle?.id).toBe('p2');
    const fen = page.session?.fen();
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    await new Promise(resolve => setTimeout(resolve, 300));

    expect((page.board as { getFen: () => string }).getFen()).toBe(fen?.split(' ')[0]);
    expect(page.next?.puzzle?.id).toBe('p2');
  });

  it('clears delayed board transitions when the page is destroyed', async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) =>
      path.endsWith('/submissions') ? (undefined as never) : (next as never),
    );
    const page = new WoodpeckerRunPage(app(), 'run1');
    await vi.waitFor(() => expect(page.session?.setupMove).toBeTruthy());

    redraw(h('div'));
    expect(page.isActive).toBe(false);
    expect(page.board).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 300));

    expect(page.board).toBeUndefined();
  });

  it('hides the board size slider and still resizes via the drag handle', async () => {
    const page = await render(next);
    const board = () => document.querySelector<HTMLElement>('.woodpecker-board')!;
    expect(page.boardSize).toBe(720);
    expect(board().style.width).toBe('720px');
    expect(document.querySelector('#board-size')).toBeNull();
    expect(document.body.textContent).not.toContain('Board size');

    const handle = document.querySelector<HTMLButtonElement>('.board-resize-handle')!;
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 60 }));
    expect(page.boardSize).toBe(680);
    expect(board().style.width).toBe('680px');
    expect(localStorage.getItem('woodpecker.boardSize')).toBeNull();
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(localStorage.getItem('woodpecker.boardSize')).toBe('680');
    expect(board().style.width).toBe('680px');

    document
      .querySelector<HTMLButtonElement>('.board-resize-handle')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(page.boardSize).toBe(660);
  });

  it('restores the saved board size on a new run page', async () => {
    localStorage.setItem('woodpecker.boardSize', '340');
    const page = await render(next);
    expect(page.boardSize).toBe(340);
    expect(document.querySelector<HTMLElement>('.woodpecker-board')!.style.width).toBe('340px');
    expect(document.querySelector('#board-size')).toBeNull();
  });

  it('opens board settings from the gear button and changes theme and pieces', async () => {
    const page = await render(next);
    const board = () => document.querySelector<HTMLElement>('.woodpecker-board')!;
    expect(page.boardTheme).toBe('brown');
    expect(page.pieceSet).toBe('cburnett');
    expect(board().getAttribute('data-board')).toBe('brown');
    expect(board().getAttribute('data-piece-set')).toBe('cburnett');
    expect(board().getAttribute('style')).toContain('board/brown.png');
    expect(board().getAttribute('style')).toContain('piece/cburnett/wK.svg');
    expect(document.querySelector('#board-settings')).toBeNull();

    const gear = document.querySelector<HTMLButtonElement>('#board-settings-toggle')!;
    expect(gear.getAttribute('aria-label')).toBe('Board settings');
    expect(gear.getAttribute('aria-expanded')).toBe('false');
    gear.click();
    expect(gear.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('#board-settings')).toBeTruthy();

    const themeSelect = document.querySelector<HTMLSelectElement>('#board-theme')!;
    themeSelect.value = 'blue2';
    themeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(page.boardTheme).toBe('blue2');
    expect(localStorage.getItem('woodpecker.boardTheme')).toBe('blue2');
    expect(board().getAttribute('data-board')).toBe('blue2');
    expect(board().getAttribute('style')).toContain('board/blue2.jpg');

    const pieceSelect = document.querySelector<HTMLSelectElement>('#piece-set')!;
    pieceSelect.value = 'merida';
    pieceSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(page.pieceSet).toBe('merida');
    expect(localStorage.getItem('woodpecker.pieceSet')).toBe('merida');
    expect(board().getAttribute('data-piece-set')).toBe('merida');
    expect(board().getAttribute('style')).toContain('piece/merida/wK.svg');
    expect(board().getAttribute('style')).toContain('piece/merida/bQ.svg');

    gear.click();
    expect(document.querySelector('#board-settings')).toBeNull();
    expect(gear.getAttribute('aria-expanded')).toBe('false');
  });

  it('restores the saved board theme and piece set and ignores invalid values', async () => {
    localStorage.setItem('woodpecker.boardTheme', 'green');
    localStorage.setItem('woodpecker.pieceSet', 'staunty');
    const page = await render(next);
    expect(page.boardTheme).toBe('green');
    expect(page.pieceSet).toBe('staunty');
    document.querySelector<HTMLButtonElement>('#board-settings-toggle')!.click();
    expect(document.querySelector<HTMLSelectElement>('#board-theme')!.value).toBe('green');
    expect(document.querySelector<HTMLSelectElement>('#piece-set')!.value).toBe('staunty');

    localStorage.setItem('woodpecker.boardTheme', 'not-a-board');
    localStorage.setItem('woodpecker.pieceSet', 'not-a-set');
    const fallback = await render(next);
    expect(fallback.boardTheme).toBe('brown');
    expect(fallback.pieceSet).toBe('cburnett');
    fallback.setBoardTheme('bogus');
    fallback.setPieceSet('bogus');
    expect(fallback.boardTheme).toBe('brown');
    expect(fallback.pieceSet).toBe('cburnett');
  });

  it('complete calculation: unlimited before the first move, then 3 seconds per move', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...completeRun, solved: 1, total: 1 });
    const page = await render(completeMidPromotionPuzzle);
    expect(page.isCompleteCalculation()).toBe(true);
    expect(document.body.textContent).not.toContain('Hint');
    expect(document.body.textContent).not.toContain('Draw arrow');
    expect(document.body.textContent).not.toContain('Circle square');
    expect(document.body.textContent).toContain('Complete calculation');
    expect(document.body.textContent).toContain('unlimited time before your first move');
    expect(page.timerEl?.textContent).toBe('∞');
    expect(page.checkMoveTimeout()).toBe(false);

    page.onMove('g7' as Key, 'g8' as Key);
    await vi.waitFor(() => expect(document.querySelectorAll('.promotion-overlay piece')).toHaveLength(4));
    page.choosePromotion('q');

    await vi.waitFor(() => expect(page.moveDeadlineAt).toBeGreaterThan(Date.now()));
    expect(page.timerDisplayText()).toMatch(/^\d\.\ds$/);
    await vi.waitFor(() => expect(document.body.textContent).toContain('3 seconds per move'));
  });

  it('complete calculation: timeouts after the first move fail the puzzle', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...completeRun, failed: 1, total: 1 });
    const page = await render(completeMidPromotionPuzzle);
    page.onMove('g7' as Key, 'g8' as Key);
    await vi.waitFor(() => expect(document.querySelectorAll('.promotion-overlay piece')).toHaveLength(4));
    page.choosePromotion('q');
    await vi.waitFor(() => expect(page.moveDeadlineAt).toBeDefined());

    page.moveDeadlineAt = Date.now() - 1;
    expect(page.checkMoveTimeout()).toBe(true);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p4', result: 'failed', movesPlayed: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Time expired'));
    expect(document.body.textContent).toContain('Retry');
    expect(document.body.textContent).toContain('Show solution');
  });

  it('complete calculation: solves a subsequent move within the deadline', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...completeRun, solved: 1, total: 1 });
    const page = await render(completeMidPromotionPuzzle);
    page.onMove('g7' as Key, 'g8' as Key);
    await vi.waitFor(() => expect(document.querySelectorAll('.promotion-overlay piece')).toHaveLength(4));
    page.choosePromotion('q');
    await vi.waitFor(() => expect(page.moveDeadlineAt).toBeDefined());

    page.onMove('g8' as Key, 'b8' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p4', result: 'solved' }),
    );
  });

  it('hides the puzzle rating and themes by default and toggles them', async () => {
    await render(next);
    expect(document.body.textContent).not.toContain('Rating 1500');
    expect(document.body.textContent).not.toContain('Mate in 1');
    expect(document.body.textContent).toContain('Show rating & themes');

    const showButton = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Show rating & themes',
    );
    expect(showButton).toBeTruthy();
    showButton!.click();

    expect(document.body.textContent).toContain('Rating 1500');
    expect(document.body.textContent).toContain('Mate in 1');
    expect(document.body.textContent).toContain('Hide rating & themes');

    const hideButton = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Hide rating & themes',
    );
    expect(hideButton).toBeTruthy();
    hideButton!.click();

    expect(document.body.textContent).not.toContain('Rating 1500');
    expect(document.body.textContent).not.toContain('Mate in 1');
    expect(document.body.textContent).toContain('Show rating & themes');
  });

  it('keeps the board orientation after solving and shows a loading overlay while the next puzzle loads', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, solved: 1, total: 1 });
    let resolveNext!: (value: NextPuzzle) => void;
    const pendingNext = new Promise<NextPuzzle>(resolve => (resolveNext = resolve));
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path.endsWith('/submissions')) return undefined as never;
      nextCalls++;
      return (nextCalls === 1 ? next : pendingNext) as never;
    });
    const page = new WoodpeckerRunPage(app(), 'run1');
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap piece')).toBeTruthy());
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    // The opponent's setup move leaves the user (White) to move.
    expect(page.board?.state.orientation).toBe('white');

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(document.body.textContent).toContain('Loading puzzle...'));
    // Re8# hands the turn to Black, but the board must not flip.
    expect(page.board?.state.orientation).toBe('white');
    expect(document.querySelector('.woodpecker-board .spinner-border')).toBeTruthy();

    resolveNext(secondPuzzle);
    await vi.waitFor(() => expect(page.next?.puzzle?.id).toBe('p3'));
    await vi.waitFor(() => expect(document.body.textContent).not.toContain('Loading puzzle...'));
  });

  it('shows plans on give up without revealing solution', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...run, failed: 1, total: 1 });
    await render(next);

    const showPlans = [...document.querySelectorAll('button')].find(
      b => b.textContent === 'Show plans',
    ) as HTMLButtonElement;
    expect(showPlans).toBeTruthy();
    expect([...document.querySelectorAll('button')].find(b => b.textContent === 'Give up')).toBeTruthy();

    showPlans.click();

    await vi.waitFor(() => expect(vi.mocked(apiPost)).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/runs/run1/attempts',
      expect.objectContaining({ puzzleId: 'p1', result: 'failed' }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Showing engine plans'));
    expect(document.body.textContent).not.toContain('Solution:');
    expect(document.body.textContent).toContain('Plans for');
    expect(document.body.textContent).toContain('engine suggestions');
    expect(document.body.textContent).not.toContain('+0.30');
    expect(document.body.textContent).not.toMatch(/\bM\d/);
    expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Next puzzle')).toBe(true);
  });

  it('shows Lichess sync status, reconnect link and retries pending results', async () => {
    vi.mocked(apiGet).mockResolvedValueOnce(next).mockResolvedValueOnce({
      sent: 0,
      pending: 1,
      lastError: 'Lichess puzzle submission failed (500)',
      needsReconnect: true,
    });
    const page = new WoodpeckerRunPage(app(), 'run1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Lichess sync: 0 sent · 1 pending'));
    expect(document.body.textContent).toContain('Lichess puzzle submission failed (500)');
    const reconnect = document.querySelector<HTMLAnchorElement>('a.ms-2');
    expect(reconnect?.getAttribute('href')).toContain('/api/auth/login');

    vi.mocked(apiPost).mockResolvedValueOnce({ sent: 1, pending: 0, needsReconnect: false });
    await page.retrySubmissions();
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith('/submissions/retry', { runId: 'run1' });
    await vi.waitFor(() => expect(document.body.textContent).toContain('Lichess sync: 1 sent · 0 pending'));
    expect(document.body.textContent).not.toContain('Reconnect Lichess');
  });
});
