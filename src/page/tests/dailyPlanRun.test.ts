// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import page from 'page';
import type { Key } from '@lichess-org/chessground/types';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { DailyPlanCounts, DailyPlanNext, DailyPlanSummary } from '../../../shared/dailyPlan';
import type { HangingAnswer } from '../../../shared/hanging';
import { apiGet, apiPost } from '../../dailyPlan/api';
import { DailyPlanRunPage } from '../dailyPlanRun';

vi.mock('../../dailyPlan/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('page', () => ({ default: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const counts: DailyPlanCounts = {
  total: 16,
  completed: 0,
  solved: 0,
  failed: 0,
  review: { total: 1, completed: 0, solved: 0, failed: 0 },
  reviewMistakes: { total: 0, completed: 0, solved: 0, failed: 0 },
  rating: { total: 5, completed: 0, solved: 0, failed: 0 },
  calculation: { total: 5, completed: 0, solved: 0, failed: 0 },
  blind: { total: 5, completed: 0, solved: 0, failed: 0 },
  hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
  endgame: { total: 0, completed: 0, solved: 0, failed: 0 },
  opening: { total: 0, completed: 0, solved: 0, failed: 0 },
};

const summary: DailyPlanSummary = {
  date: '2026-12-19',
  createdAt: 1,
  puzzleRating: 1500,
  ratingMin: 1400,
  ratingMax: 1600,
  needsReconnect: false,
  openingAvailable: true,
  openingIncluded: false,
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
  total: 16,
};

const nextReview: DailyPlanNext = {
  done: false,
  plan: summary,
  puzzle: { ...basePuzzle, kind: 'review', mode: 'normal' },
};

const nextRating: DailyPlanNext = {
  done: false,
  plan: { ...summary, counts: { ...counts, completed: 1, solved: 1 } },
  puzzle: { ...basePuzzle, id: 'r1', kind: 'rating', mode: 'normal', position: 1, index: 2 },
};

const nextCalculation: DailyPlanNext = {
  done: false,
  plan: { ...summary, counts: { ...counts, completed: 6, solved: 6 } },
  puzzle: {
    ...basePuzzle,
    id: 'c1',
    kind: 'calculation',
    mode: 'completeCalculation',
    position: 6,
    index: 7,
  },
};

const nextBlind: DailyPlanNext = {
  done: false,
  plan: { ...summary, counts: { ...counts, completed: 11, solved: 11 } },
  puzzle: { ...basePuzzle, id: 'b1', kind: 'blind', mode: 'normal', position: 11, index: 12 },
};

const nextHanging: DailyPlanNext = {
  done: false,
  plan: {
    ...summary,
    counts: {
      ...counts,
      total: 1,
      blind: { total: 0, completed: 0, solved: 0, failed: 0 },
      hanging: { total: 1, completed: 0, solved: 0, failed: 0 },
    },
  },
  puzzle: {
    ...basePuzzle,
    id: 'hang1',
    kind: 'hanging',
    mode: 'normal',
    total: 1,
    hanging: {
      id: 'hang1',
      position: 1,
      type: 'loosePieces',
      fen: '7k/8/8/8/3N4/8/8/K7 w - - 0 1',
      orientation: 'white',
      prompt: { kind: 'loosePieces', color: 'white' },
      wrongAttempts: 0,
    },
  },
};

const nextVariation: DailyPlanNext = {
  ...nextHanging,
  puzzle: {
    ...nextHanging.puzzle!,
    hanging: {
      ...nextHanging.puzzle!.hanging!,
      type: 'variationBlunder',
      prompt: { kind: 'variationBlunder', lineSan: ['Nf3'], winningColor: 'white' },
    },
  },
};

const done: DailyPlanNext = {
  done: true,
  plan: {
    ...summary,
    counts: {
      total: 16,
      completed: 16,
      solved: 16,
      failed: 0,
      review: { total: 1, completed: 1, solved: 1, failed: 0 },
      reviewMistakes: { total: 0, completed: 0, solved: 0, failed: 0 },
      rating: { total: 5, completed: 5, solved: 5, failed: 0 },
      calculation: { total: 5, completed: 5, solved: 5, failed: 0 },
      blind: { total: 5, completed: 5, solved: 5, failed: 0 },
      hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
      endgame: { total: 0, completed: 0, solved: 0, failed: 0 },
      opening: { total: 0, completed: 0, solved: 0, failed: 0 },
    },
  },
};

describe('DailyPlanRunPage', () => {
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

  const render = async (first: DailyPlanNext, after: DailyPlanNext = first): Promise<DailyPlanRunPage> => {
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/submissions') return undefined as never;
      if (path.startsWith('/puzzles/') && path.includes('/game?'))
        return {
          pgn: `[SetUp "1"]\n[FEN "${basePuzzle.fen}"]\n\n1... Kh8 2. Re8# *`,
        } as never;
      nextCalls++;
      return (nextCalls === 1 ? first : after) as never;
    });
    const page = new DailyPlanRunPage(app());
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap')).toBeTruthy());
    if (page.session?.setupMove && page.next?.puzzle?.kind !== 'blind')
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
    vi.mocked(page).mockReset();
    localStorage.clear();
  });

  afterEach(() => {
    redraw(h('div')); // removes the board: fires chessground/timer destroy hooks
    vi.restoreAllMocks();
  });

  const recovery: DailyPlanNext = {
    done: false,
    plan: { ...summary, sessionId: 'daily-session' },
    openingRecovery: {
      error: 'The study changed. Refresh this daily-plan opening before continuing.',
      taskId: 'stale-task',
    },
  };
  const recoveryButton = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!;

  it('shows stale opening recovery in the normal daily UI and skips to an unrelated puzzle', async () => {
    vi.mocked(apiGet).mockImplementation(
      async path => (path === '/submissions' ? undefined : recovery) as never,
    );
    vi.mocked(apiPost).mockResolvedValue({ skipped: true } as never);
    const run = new DailyPlanRunPage(app());
    await vi.waitFor(() => expect(recoveryButton('Skip unavailable opening')).toBeTruthy());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('The study changed');
    expect(recoveryButton('Refresh stale opening')).toBeTruthy();
    expect(page).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
    expect(run.session).toBeUndefined();
    vi.mocked(apiGet).mockResolvedValue(nextRating as never);
    recoveryButton('Skip unavailable opening').click();
    await vi.waitFor(() => expect(run.next?.puzzle?.id).toBe('r1'));
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/openings/skip', {
      date: run.planDate,
      taskId: 'stale-task',
      sessionId: 'daily-session',
    });
    expect(document.body.textContent).not.toContain('The study changed');
    expect(document.querySelector('.cg-wrap')).toBeTruthy();
  });

  it('keeps recovery errors visible after a failed explicit refresh, then hands off current data', async () => {
    vi.mocked(apiGet).mockImplementation(
      async path => (path === '/submissions' ? undefined : recovery) as never,
    );
    vi.mocked(apiPost)
      .mockRejectedValueOnce(new Error('Study unavailable; try again.'))
      .mockResolvedValueOnce({
        refreshed: false,
        skipped: false,
        error: 'This opening task is no longer pending.',
      } as never);
    const run = new DailyPlanRunPage(app());
    await vi.waitFor(() => expect(recoveryButton('Refresh stale opening')).toBeTruthy());
    recoveryButton('Refresh stale opening').click();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('Study unavailable'),
    );
    expect(recoveryButton('Skip unavailable opening').disabled).toBe(false);
    expect(page).not.toHaveBeenCalled();
    recoveryButton('Refresh stale opening').click();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('no longer pending'),
    );
    expect(page).not.toHaveBeenCalled();
    vi.mocked(apiPost).mockResolvedValue({ refreshed: true } as never);
    vi.mocked(apiGet).mockResolvedValue({
      done: false,
      plan: recovery.plan,
      opening: { attemptId: 'current-attempt' },
    } as never);
    recoveryButton('Refresh stale opening').click();
    await vi.waitFor(() =>
      expect(page).toHaveBeenCalledWith(
        `/endpoint/repertoire/run?dailyPlanDate=${run.planDate}&sessionId=daily-session`,
      ),
    );
    expect(apiPost).toHaveBeenLastCalledWith('/openings/refresh', {
      date: run.planDate,
      taskId: 'stale-task',
      sessionId: 'daily-session',
    });
  });

  it('does not offer opening recovery for unrelated daily API errors', async () => {
    vi.mocked(apiGet).mockImplementation(async path => {
      if (path === '/submissions') return undefined as never;
      throw new Error('Puzzle missing from library');
    });

    new DailyPlanRunPage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Puzzle missing from library'));
    expect(recoveryButton('Refresh stale opening')).toBeUndefined();
    expect(recoveryButton('Skip unavailable opening')).toBeUndefined();
    expect(apiPost).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
  });

  it('keeps the captured recovery visible when a skip conflicts', async () => {
    vi.mocked(apiGet).mockImplementation(
      async path => (path === '/submissions' ? undefined : recovery) as never,
    );
    vi.mocked(apiPost).mockRejectedValue(new Error('Daily opening task not found or changed.'));
    new DailyPlanRunPage(app());
    await vi.waitFor(() => expect(recoveryButton('Skip unavailable opening')).toBeTruthy());
    recoveryButton('Skip unavailable opening').click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('task not found or changed'));
    expect(apiPost).toHaveBeenCalledWith('/openings/skip', expect.objectContaining({ taskId: 'stale-task' }));
    expect(page).not.toHaveBeenCalled();
    expect(recoveryButton('Skip unavailable opening').disabled).toBe(false);
  });

  it('records a solved review and advances to the summary', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    const after: DailyPlanSummary = {
      ...summary,
      counts: {
        ...counts,
        completed: 16,
        solved: 16,
        review: { total: 1, completed: 1, solved: 1, failed: 0 },
        rating: { total: 5, completed: 5, solved: 5, failed: 0 },
        calculation: { total: 5, completed: 5, solved: 5, failed: 0 },
        blind: { total: 5, completed: 5, solved: 5, failed: 0 },
        hanging: { total: 0, completed: 0, solved: 0, failed: 0 },
        endgame: { total: 0, completed: 0, solved: 0, failed: 0 },
      },
    };
    vi.mocked(apiPost).mockResolvedValueOnce(after);

    const page = await render(nextReview, done);
    expect(document.body.textContent).toContain('Puzzle 1 / 16');
    expect(document.body.textContent).toContain('Puzzle review');
    expect(document.body.textContent).toContain('0 of 16 complete');

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/attempts',
      expect.objectContaining({ date: page.planDate, puzzleId: 'p1', result: 'solved', movesPlayed: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Daily plan complete'));
    expect(document.body.textContent).toContain('Solved');
  });

  it('routes weekly endgame tasks through the Syzygy endgame runner', async () => {
    const challengeId = 'eg1:KPvK:win:white:weekly';
    vi.mocked(apiGet).mockImplementation(
      async (path: string) =>
        (path === '/submissions'
          ? undefined
          : {
              done: false,
              plan: summary,
              endgame: { challengeId, position: 0, index: 1, total: 1 },
            }) as never,
    );

    const run = new DailyPlanRunPage(app());
    await vi.waitFor(() =>
      expect(page).toHaveBeenCalledWith(
        `/endpoint/endgame/runs/${encodeURIComponent(challengeId)}?dailyPlanDate=${encodeURIComponent(run.planDate)}`,
      ),
    );
  });

  it('routes opening tasks into the repertoire trainer with the current plan session', async () => {
    vi.mocked(apiGet).mockImplementation(
      async (path: string) =>
        (path === '/submissions'
          ? undefined
          : {
              done: false,
              plan: { ...summary, sessionId: 'session-1' },
              opening: {
                attemptId: 'opening-1',
                decisionKey: 'white|root',
                color: 'white',
                fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
                studyId: 'study001',
                chapterId: 'chapter1',
                priority: 'new',
                remaining: 1,
                sources: [],
                position: 0,
                index: 1,
                total: 1,
              },
            }) as never,
    );

    const run = new DailyPlanRunPage(app());
    await vi.waitFor(() =>
      expect(page).toHaveBeenCalledWith(
        `/endpoint/repertoire/run?dailyPlanDate=${encodeURIComponent(run.planDate)}&sessionId=session-1`,
      ),
    );
  });

  it('records a failed rating puzzle and offers retry, next and solution', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({
      ...summary,
      counts: {
        ...counts,
        completed: 2,
        solved: 1,
        failed: 1,
        review: { total: 1, completed: 1, solved: 1, failed: 0 },
        rating: { total: 5, completed: 1, solved: 0, failed: 1 },
      },
    });

    const page = await render(nextRating);
    expect(document.body.textContent).toContain('Rating puzzle');
    page.onMove('e1' as Key, 'e7' as Key);

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/attempts',
      expect.objectContaining({ puzzleId: 'r1', result: 'failed', failedAtMove: 1 }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));
    expect(document.body.textContent).toContain('Next puzzle');
    expect(document.body.textContent).toContain('Show solution');
    expect(document.body.textContent).toContain('added to your review queue');
  });

  it('does not record attempts solved in practice mode', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({
      ...summary,
      counts: {
        ...counts,
        completed: 1,
        failed: 1,
        rating: { total: 5, completed: 1, solved: 0, failed: 1 },
      },
    });
    const page = await render(nextRating);
    page.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Retry'));

    vi.mocked(apiPost).mockClear();
    page.retry();
    expect(document.body.textContent).toContain('Retry mode');
    page.onMove('e1' as Key, 'e8' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Solved in practice'));
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('records each game-mistake retry without changing plan completion', async () => {
    const failedPlan: DailyPlanSummary = {
      ...summary,
      counts: {
        ...counts,
        completed: 1,
        failed: 1,
        reviewMistakes: { total: 1, completed: 1, solved: 0, failed: 1 },
      },
    };
    vi.mocked(apiPost).mockResolvedValue(failedPlan);
    const page = await render({
      ...nextReview,
      puzzle: {
        ...basePuzzle,
        fen: '7k/5ppp/8/8/8/8/5PPP/4R1K1 w - - 1 2',
        moves: 'e1e8',
        kind: 'reviewMistake',
        mode: 'normal',
      },
    });
    page.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Tracked retry'));
    expect(apiPost).toHaveBeenCalledWith(
      '/attempts',
      expect.objectContaining({ result: 'failed', puzzleId: 'p1' }),
    );
    const button = Array.from(document.querySelectorAll('button')).find(
      candidate => candidate.textContent === 'Tracked retry',
    )!;
    button.click();
    expect(document.body.textContent).toContain('Tracked retry - this attempt updates your review schedule.');
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    page.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    expect(apiPost).toHaveBeenLastCalledWith(
      '/attempts',
      expect.objectContaining({ result: 'failed', puzzleId: 'p1', retryId: expect.any(String) }),
    );
    const firstRetryId = (vi.mocked(apiPost).mock.calls[1][1] as { retryId: string }).retryId;
    await vi.waitFor(() => expect(document.body.textContent).toContain('Tracked retry'));
    Array.from(document.querySelectorAll('button'))
      .find(candidate => candidate.textContent === 'Tracked retry')!
      .click();
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    page.onMove('e1' as Key, 'e8' as Key);
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalledTimes(3));
    expect(apiPost).toHaveBeenLastCalledWith(
      '/attempts',
      expect.objectContaining({ result: 'solved', puzzleId: 'p1', retryId: expect.any(String) }),
    );
    expect((vi.mocked(apiPost).mock.calls[2][1] as { retryId: string }).retryId).not.toBe(firstRetryId);
    expect(page.next?.plan.counts).toEqual(failedPlan.counts);
  });

  it('keeps the board orientation after solving and shows a loading overlay while the next puzzle loads', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce({
      ...summary,
      counts: { ...counts, completed: 1, solved: 1 },
    });
    let resolveNext!: (value: DailyPlanNext) => void;
    const pendingNext = new Promise<DailyPlanNext>(resolve => (resolveNext = resolve));
    let nextCalls = 0;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/submissions') return undefined as never;
      nextCalls++;
      return (nextCalls === 1 ? nextReview : pendingNext) as never;
    });
    const page = new DailyPlanRunPage(app());
    await vi.waitFor(() => expect(document.querySelector('.cg-wrap piece')).toBeTruthy());
    await vi.waitFor(() => expect(page.board?.state.movable.color).toBeTruthy());
    // The opponent's setup move leaves the user (White) to move.
    expect(page.board?.state.orientation).toBe('white');

    page.onMove('e1' as Key, 'e8' as Key);

    await vi.waitFor(() => expect(document.body.textContent).toContain('Loading puzzle...'));
    // Re8# hands the turn to Black, but the board must not flip.
    expect(page.board?.state.orientation).toBe('white');
    expect(document.querySelector('.woodpecker-board .spinner-border')).toBeTruthy();

    resolveNext(nextRating);
    await vi.waitFor(() => expect(page.next?.puzzle?.id).toBe('r1'));
    await vi.waitFor(() => expect(document.body.textContent).not.toContain('Loading puzzle...'));
  });

  it('shows complete calculation timing for calculation tasks', async () => {
    await render(nextCalculation);
    expect(document.body.textContent).toContain('Complete calculation');
    expect(document.body.textContent).toContain(
      'Complete calculation: unlimited time before your first move.',
    );
    expect(document.body.textContent).toContain('∞');
  });

  it('clears move countdown while animating a correct complete-calculation reply', async () => {
    const multi: DailyPlanNext = {
      done: false,
      plan: { ...summary, counts: { ...counts, completed: 6, solved: 6 } },
      puzzle: {
        ...basePuzzle,
        id: 'c2',
        fen: '6k1/5ppp/8/8/8/8/8/R3R1K1 b - - 0 1',
        moves: 'g8h8 e1e7 h8g8 a1a7 g8f8 e7e8',
        kind: 'calculation',
        mode: 'completeCalculation',
        position: 6,
        index: 7,
      },
    };
    const runPage = await render(multi);

    runPage.onMove('e1' as Key, 'e7' as Key);
    await vi.waitFor(() => expect(runPage.moveDeadlineAt).toBeDefined());

    runPage.onMove('a1' as Key, 'a7' as Key);
    expect(runPage.moveDeadlineAt).toBeUndefined();
    expect(runPage.checkMoveTimeout()).toBe(false);
    expect(vi.mocked(apiPost)).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(runPage.moveDeadlineAt).toBeDefined());
  });

  it('runs daily blind tactics from the game history and records click-to-move attempts', async () => {
    localStorage.setItem('puzzle-auto-next', 'true');
    vi.mocked(apiPost).mockResolvedValueOnce(done.plan);
    const page = await render(nextBlind, done);
    await vi.waitFor(() => expect(document.querySelector('.blind-square-controls')).toBeTruthy());

    expect(document.body.textContent).toContain('Blind tactics');
    expect(document.body.textContent).toContain('Kh8');
    expect(document.body.textContent).toContain('How many plies should be hidden?');
    expect(vi.mocked(apiGet)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/puzzles\/b1\/game\?date=\d{4}-\d{2}-\d{2}$/),
    );

    page.clickBlindSquare('e1');
    page.clickBlindSquare('e8');

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalledWith('/attempts', expect.any(Object)));
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/attempts',
      expect.objectContaining({ puzzleId: 'b1', result: 'solved', moves: ['e1e8'] }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Daily plan complete'));
  });

  it('submits a hanging-piece answer and advances when it is correct', async () => {
    const finishedSummary = {
      ...summary,
      counts: {
        ...counts,
        total: 1,
        completed: 1,
        solved: 1,
        hanging: { total: 1, completed: 1, solved: 1, failed: 0 },
      },
    };
    vi.mocked(apiPost).mockResolvedValueOnce({ correct: true, plan: finishedSummary });
    const page = await render(nextHanging, {
      done: true,
      plan: finishedSummary,
    });
    expect(page.board?.state.draggable.enabled).toBe(false);
    expect(page.board?.state.selectable.enabled).toBe(true);
    expect(document.body.textContent).not.toContain('Hint');
    expect(document.body.textContent).not.toContain('Draw arrow');
    expect(document.body.textContent).not.toContain('Circle square');
    expect(document.body.textContent).not.toContain('Flip board');
    const answer: HangingAnswer = { kind: 'squares', squares: ['d4'] };

    page.onHangingSelect('d4' as Key);

    expect(apiPost).toHaveBeenCalledWith(
      '/hanging-attempts',
      expect.objectContaining({ exerciseId: 'hang1', answer }),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain('Daily plan complete'));
  });

  it('keeps variation selection circles visible while checking and supports wrong and failed retries', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 400));
    const run = await render(nextCalculation, done);
    const previousBoard = run.board!;
    expect(previousBoard.state.drawable.visible).toBe(false);

    run.next = nextVariation;
    run.beginPuzzle();
    run.redraw();
    const board = run.board!;
    expect(board).not.toBe(previousBoard);
    expect(board.state.drawable.visible).toBe(true);
    expect(board.state.drawable.enabled).toBe(false);
    expect(board.state.dom.elements.shapes).toBeTruthy();

    let resolveAnswer!: (value: { correct: boolean }) => void;
    vi.mocked(apiPost).mockImplementationOnce(
      () => new Promise(resolve => (resolveAnswer = resolve)) as never,
    );
    const shapes = () => board.state.drawable.shapes.map(shape => shape.orig);
    const circles = () => document.querySelectorAll('.cg-wrap svg circle');
    const checking = () => document.querySelector('.woodpecker-board [role="status"]');

    run.onHangingSelect('d4');
    expect(shapes()).toEqual(['d4']);
    await vi.waitFor(() => expect(circles()).toHaveLength(1));
    expect(checking()).toBeNull();

    run.onHangingSelect('e6');
    expect(shapes()).toEqual(['d4', 'e6']);
    expect(apiPost).toHaveBeenCalledWith(
      '/hanging-attempts',
      expect.objectContaining({ answer: { kind: 'squares', squares: ['d4', 'e6'] } }),
    );
    expect(checking()?.textContent).toContain('Checking answer...');
    expect(checking()?.querySelector('span')?.classList.contains('visually-hidden')).toBe(false);
    expect(checking()?.querySelector('.spinner-border')).toBeTruthy();
    await vi.waitFor(() => expect(circles()).toHaveLength(2));
    run.onHangingSelect('a1');
    expect(shapes()).toEqual(['d4', 'e6']);

    resolveAnswer({ correct: false });
    await vi.waitFor(() => expect(document.body.textContent).toContain('Not quite'));
    expect(checking()).toBeNull();
    expect(shapes()).toEqual(['d4', 'e6']);
    await vi.waitFor(() => expect(circles()).toHaveLength(2));

    vi.mocked(apiPost).mockRejectedValueOnce(new Error('Network failed'));
    run.onHangingSelect('e6');
    run.onHangingSelect('f5');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Network failed'));
    expect(checking()).toBeNull();
    expect(shapes()).toEqual(['d4', 'f5']);
    await vi.waitFor(() => expect(circles()).toHaveLength(2));

    vi.mocked(apiPost).mockResolvedValueOnce({ correct: true });
    run.onHangingSelect('f5');
    run.onHangingSelect('e6');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Daily plan complete'));
    expect(checking()).toBeNull();
  });

  it.each([
    ['white', 'a8', 'h8', '12.5%'],
    ['black', 'h1', 'a1', '12.5%'],
    ['white', 'd8', 'e7', '25%'],
    ['black', 'd1', 'e2', '25%'],
    ['white', 'd4', 'e5', '0%'],
  ] as const)(
    'shows visible board checking text without covering %s selections %s and %s',
    async (orientation, first, second, top) => {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 400));
      const variation: DailyPlanNext = {
        ...nextVariation,
        puzzle: {
          ...nextVariation.puzzle!,
          hanging: { ...nextVariation.puzzle!.hanging!, orientation },
        },
      };
      let resolveAnswer!: (value: { correct: boolean }) => void;
      vi.mocked(apiPost).mockImplementationOnce(
        () => new Promise(resolve => (resolveAnswer = resolve)) as never,
      );
      const run = await render(variation);
      run.onHangingSelect(first);
      run.onHangingSelect(second);

      const status = document.querySelector<HTMLElement>('.woodpecker-board [role="status"]')!;
      expect(status.style.top).toBe(top);
      expect(status.style.height).toBe('12.5%');
      const message = status.querySelector('span')!;
      expect(message.textContent).toBe('Checking answer...');
      expect(message.closest('.visually-hidden, [aria-hidden="true"]')).toBeNull();
      await vi.waitFor(() => expect(document.querySelectorAll('.cg-wrap svg circle')).toHaveLength(2));
      resolveAnswer({ correct: false });
      await vi.waitFor(() => expect(document.body.textContent).toContain('Not quite'));
    },
  );
});
