// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { EndgameChallenge, EndgamePositionEvaluation, SyzygyWdl } from '../../../shared/endgame';
import {
  EndgameApiError,
  evaluateEndgamePosition,
  fetchEndgameChallenge,
  submitEndgameAttempt,
} from '../../endgame/api';
import { EndgameRunPage } from '../endgameRun';

const boardHarness = vi.hoisted(() => ({
  create: vi.fn(),
  destroy: vi.fn(),
  set: vi.fn(),
}));

vi.mock('@lichess-org/chessground', () => ({
  Chessground: (element: HTMLElement, config: unknown) => {
    boardHarness.create(element, config);
    return { destroy: boardHarness.destroy, set: boardHarness.set };
  },
}));

vi.mock('../../endgame/api', () => ({
  EndgameApiError: class EndgameApiError extends Error {
    code: string;

    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  evaluateEndgamePosition: vi.fn(),
  fetchEndgameChallenge: vi.fn(),
  submitEndgameAttempt: vi.fn(),
}));

const winChallenge: EndgameChallenge = {
  challengeId: 'eg1:KPvK:win:white:example',
  materialFamily: 'KPvK',
  normalizedFen: '7k/8/5K2/8/4P3/8/8/8 w - - 0 1',
  objective: 'win',
  sideToTrain: 'white',
  tablebase: { source: 'syzygy', wdl: 2, dtz: 0 },
};

const drawStalemateChallenge: EndgameChallenge = {
  challengeId: 'eg1:KPvK:draw:black:stalemate',
  materialFamily: 'KPvK',
  normalizedFen: '7k/5K2/6P1/8/8/8/8/8 b - - 0 1',
  objective: 'draw',
  sideToTrain: 'black',
  tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
};

const promotionMateChallenge: EndgameChallenge = {
  ...winChallenge,
  challengeId: 'eg1:KPvK:win:white:promotion-mate',
  normalizedFen: 'k7/2P5/1K6/8/8/8/8/8 w - - 0 1',
};

const evaluation = (
  wdl: SyzygyWdl,
  bestMove: { uci: string; san: string } | null,
  dtz = 0,
): EndgamePositionEvaluation => ({
  source: 'syzygy',
  wdl,
  dtz,
  bestMove: bestMove ? { ...bestMove, wdl, dtz } : null,
  moves: bestMove ? [{ ...bestMove, wdl, dtz }] : [],
});

describe('EndgameRunPage', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };

  const app = () =>
    ({
      auth: { me: { id: 'u1', username: 'User' } },
      redraw,
    }) as unknown as App;

  const createPage = (challenge = winChallenge, dailyPlanDate?: string) => {
    vi.mocked(fetchEndgameChallenge).mockResolvedValue(challenge);
    const runPage = new EndgameRunPage(app(), challenge.challengeId, dailyPlanDate);
    runPage.redraw();
    return runPage;
  };

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(fetchEndgameChallenge).mockReset();
    vi.mocked(evaluateEndgamePosition).mockReset();
    vi.mocked(submitEndgameAttempt).mockReset();
    vi.mocked(submitEndgameAttempt).mockImplementation(() => new Promise(() => undefined));
    vi.mocked(boardHarness.create).mockReset();
    vi.mocked(boardHarness.destroy).mockReset();
    vi.mocked(boardHarness.set).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('loads a challenge, plays legal user and Syzygy moves, and supports reveal and restart', async () => {
    vi.mocked(evaluateEndgamePosition)
      .mockResolvedValueOnce(evaluation(2, { uci: 'e4e5', san: 'e5' }))
      .mockResolvedValueOnce(evaluation(-2, { uci: 'h8h7', san: 'Kh7' }))
      .mockResolvedValueOnce(evaluation(2, { uci: 'e5e6', san: 'e6' }));

    const runPage = createPage();
    await vi.waitFor(() => expect(runPage.positionEvaluation?.bestMove?.uci).toBe('e4e5'));
    expect(document.querySelector('.cg-wrap')).toBeTruthy();
    expect(document.querySelector('.woodpecker-board .cg-wrap')).toBeTruthy();
    expect(boardHarness.create).toHaveBeenCalledTimes(1);
    expect(runPage.orientation).toBe('white');

    runPage.onMove('e4', 'e5');
    await vi.waitFor(() => expect(runPage.chess?.history()).toEqual(['e5', 'Kh7']));
    expect(runPage.chess?.turn()).toBe('w');
    expect(document.body.textContent).toContain('e5');
    expect(document.body.textContent).toContain('Kh7');

    runPage.revealBestMove();
    expect(document.body.textContent).toContain('Syzygy best move: e6');
    runPage.restart();
    expect(runPage.chess?.fen()).toBe(winChallenge.normalizedFen);
    expect(runPage.chess?.history()).toEqual([]);
    expect(document.body.textContent).toContain('Restart');
  });

  it('keeps tablebase progress below the board in a reserved status slot', async () => {
    let resolveOpponent: ((value: EndgamePositionEvaluation) => void) | undefined;
    let resolveUser: ((value: EndgamePositionEvaluation) => void) | undefined;
    vi.mocked(evaluateEndgamePosition)
      .mockResolvedValueOnce(evaluation(2, { uci: 'e4e5', san: 'e5' }))
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveOpponent = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveUser = resolve;
          }),
      );

    const runPage = createPage();
    await vi.waitFor(() => expect(runPage.positionEvaluation?.bestMove?.uci).toBe('e4e5'));

    const board = document.querySelector('.cg-wrap')!;
    const status = document.querySelector('.endgame-tablebase-status')!;
    expect(status.textContent).toBe('');
    expect(board.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    runPage.onMove('e4', 'e5');
    await vi.waitFor(() => expect(status.textContent).toContain('Checking the position with Syzygy'));
    resolveOpponent!(evaluation(-2, { uci: 'h8h7', san: 'Kh7' }));
    await vi.waitFor(() => expect(evaluateEndgamePosition).toHaveBeenCalledTimes(3));
    expect(status.textContent).toContain('Checking the position with Syzygy');

    resolveUser!(evaluation(2, { uci: 'e5e6', san: 'e6' }));
    await vi.waitFor(() => expect(runPage.busy).toBe(false));
    expect(status.textContent).toBe('');
  });

  it('uses the draw objective and ends a terminal drawn game as solved', async () => {
    const runPage = createPage(drawStalemateChallenge);
    await vi.waitFor(() => expect(runPage.result?.kind).toBe('solved'));
    expect(runPage.chess?.isStalemate()).toBe(true);
    expect(runPage.feedback?.text).toContain('game is drawn');
    expect(evaluateEndgamePosition).not.toHaveBeenCalled();
  });

  it('offers promotion choices and recognizes a checkmate win from game state', async () => {
    vi.mocked(evaluateEndgamePosition).mockResolvedValue(evaluation(2, { uci: 'c7c8q', san: 'c8=Q#' }));
    vi.mocked(submitEndgameAttempt).mockResolvedValue({
      attemptId: 'attempt-1',
      result: 'solved',
      optimal: true,
      duplicate: false,
    });
    const runPage = createPage(promotionMateChallenge);
    await vi.waitFor(() => expect(runPage.positionEvaluation?.bestMove?.uci).toBe('c7c8q'));

    runPage.onMove('c7', 'c8');
    const queen = document.querySelector<HTMLElement>('.promotion-overlay piece.queen.white');
    expect(document.querySelectorAll('.promotion-overlay piece')).toHaveLength(4);
    expect(queen?.getAttribute('aria-label')).toBe('Promote to Queen');
    queen?.click();

    expect(runPage.chess?.isCheckmate()).toBe(true);
    expect(runPage.result?.kind).toBe('solved');
    expect(runPage.feedback?.text).toContain('Checkmate');
    expect(document.querySelector('.promotion-overlay')).toBeNull();
    await vi.waitFor(() => expect(runPage.submissionSaved).toBe(true));
    expect(submitEndgameAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        challengeId: promotionMateChallenge.challengeId,
        moves: ['c7c8q'],
        abandoned: false,
      }),
      undefined,
    );
  });

  it('reports the weekly challenge complete for a non-optimal solved daily line', async () => {
    vi.mocked(evaluateEndgamePosition).mockResolvedValue(evaluation(2, { uci: 'c7c8q', san: 'c8=Q#' }));
    vi.mocked(submitEndgameAttempt).mockResolvedValue({
      attemptId: 'attempt-1',
      result: 'solved',
      optimal: false,
      duplicate: false,
    });
    const runPage = createPage(promotionMateChallenge, '2026-12-16');
    await vi.waitFor(() => expect(runPage.positionEvaluation?.bestMove?.uci).toBe('c7c8q'));

    runPage.onMove('c7', 'c8');
    document.querySelector<HTMLElement>('.promotion-overlay piece.queen.white')?.click();
    await vi.waitFor(() => expect(runPage.submissionSaved).toBe(true));

    expect(submitEndgameAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ moves: ['c7c8q'] }),
      '2026-12-16',
    );
    expect(runPage.feedback?.text).toContain('weekly challenge is complete');
    expect(runPage.feedback?.text).toContain('not Syzygy-optimal');
    expect(runPage.feedback?.text).not.toContain('Repeat');
  });

  it('reports an unsupported position without making an engine fallback move', async () => {
    vi.mocked(evaluateEndgamePosition)
      .mockResolvedValueOnce(evaluation(2, { uci: 'e4e5', san: 'e5' }))
      .mockRejectedValueOnce(
        new EndgameApiError('unsupported-position', 'This position is not available in Syzygy.'),
      );
    const runPage = createPage();
    await vi.waitFor(() => expect(runPage.positionEvaluation?.bestMove?.uci).toBe('e4e5'));

    runPage.onMove('e4', 'e5');
    await vi.waitFor(() => expect(runPage.error).toContain('not available in Syzygy'));
    expect(runPage.chess?.history()).toEqual(['e5']);
    expect(runPage.pendingStep).toBe('opponent');
    expect(document.body.textContent).toContain('Retry tablebase request');
  });

  it('marks a draw objective as no longer achievable when Syzygy reports a forced loss', async () => {
    const drawChallenge: EndgameChallenge = {
      ...winChallenge,
      objective: 'draw',
      tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
    };
    vi.mocked(evaluateEndgamePosition)
      .mockResolvedValueOnce(evaluation(0, { uci: 'e4e5', san: 'e5' }))
      .mockResolvedValueOnce(evaluation(2, { uci: 'h8h7', san: 'Kh7' }));
    const runPage = createPage(drawChallenge);
    await vi.waitFor(() => expect(runPage.positionEvaluation?.wdl).toBe(0));

    runPage.onMove('e4', 'e5');
    await vi.waitFor(() => expect(runPage.result?.kind).toBe('failed'));
    expect(runPage.chess?.history()).toEqual(['e5']);
    expect(runPage.feedback?.text).toContain('no longer achievable');
  });

  it('saves an abandoned attempt and retries with the same idempotency payload', async () => {
    vi.mocked(evaluateEndgamePosition).mockResolvedValue(evaluation(2, { uci: 'e4e5', san: 'e5' }));
    vi.mocked(submitEndgameAttempt)
      .mockRejectedValueOnce(new Error('Network unavailable'))
      .mockResolvedValueOnce({
        attemptId: 'attempt-1',
        result: 'abandoned',
        optimal: false,
        duplicate: true,
      });
    const runPage = createPage();
    await vi.waitFor(() => expect(runPage.positionEvaluation?.bestMove?.uci).toBe('e4e5'));

    runPage.giveUp();
    runPage.onMove('e4', 'e5');
    expect(runPage.result?.kind).toBe('abandoned');
    expect(runPage.chess?.history()).toEqual([]);
    expect(runPage.feedback?.text).toBe('Challenge abandoned.');
    await vi.waitFor(() => expect(runPage.submissionError).toContain('Network unavailable'));
    document.querySelector<HTMLButtonElement>('button.btn-warning')!.click();
    await vi.waitFor(() => expect(runPage.submissionSaved).toBe(true));
    expect(submitEndgameAttempt).toHaveBeenCalledTimes(2);
    expect(vi.mocked(submitEndgameAttempt).mock.calls[0]?.[0]).toEqual(
      vi.mocked(submitEndgameAttempt).mock.calls[1]?.[0],
    );
    expect(vi.mocked(submitEndgameAttempt).mock.calls[0]?.[0]).toMatchObject({
      challengeId: winChallenge.challengeId,
      moves: [],
      abandoned: true,
    });
  });

  it('destroys the Chessground widget with the page lifecycle', async () => {
    vi.mocked(evaluateEndgamePosition).mockResolvedValue(evaluation(2, { uci: 'e4e5', san: 'e5' }));
    createPage();
    await vi.waitFor(() => expect(boardHarness.create).toHaveBeenCalledTimes(1));

    redraw(h('div'));
    expect(boardHarness.destroy).toHaveBeenCalledTimes(1);
  });
});
