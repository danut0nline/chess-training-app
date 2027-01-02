// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import page from 'page';
import type { Key } from '@lichess-org/chessground/types';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type {
  HangingBestEntry,
  HangingExercise,
  HangingOverview,
  HangingRun,
  HangingRunState,
} from '../../../shared/hanging';
import { apiGet, apiPost } from '../../hanging/api';
import { HangingPage } from '../hanging';
import { HangingRunPage } from '../hangingRun';

vi.mock('../../hanging/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('page', () => ({ default: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
// White rook a2 has no defender; the kings are ignored.
const LOOSE_FEN = '4k3/8/8/8/8/8/R7/4K3 w - - 0 1';

const makeRun = (overrides: Partial<HangingRun> = {}): HangingRun => ({
  id: 'r1',
  mode: 'untimed',
  status: 'active',
  score: 0,
  solved: 0,
  byType: [
    { type: 'oneMoveBlunder', attempts: 0, solved: 0, wrong: 0, solveRate: null },
    { type: 'variationBlunder', attempts: 0, solved: 0, wrong: 0, solveRate: null },
    { type: 'loosePieces', attempts: 0, solved: 0, wrong: 0, solveRate: null },
  ],
  startedAt: Date.now(),
  ...overrides,
});

const oneMoveExercise: HangingExercise = {
  id: 'e1',
  position: 1,
  type: 'oneMoveBlunder',
  fen: START_FEN,
  orientation: 'white',
  prompt: { kind: 'oneMoveBlunder', san: 'e4' },
  wrongAttempts: 0,
};

const analyzedBlunderExercise: HangingExercise = {
  id: 'ab1',
  position: 1,
  type: 'analyzedBlunder',
  fen: START_FEN,
  orientation: 'white',
  prompt: {
    kind: 'analyzedBlunder',
    choices: [
      { uci: 'e2e4', san: 'e4' },
      { uci: 'd2d4', san: 'd4' },
    ],
    playedUci: 'e2e4',
    classification: 'blunder',
  },
  wrongAttempts: 0,
};

const nextAnalyzedBlunderExercise: HangingExercise = {
  ...analyzedBlunderExercise,
  id: 'ab2',
  position: 2,
};

const variationExercise: HangingExercise = {
  id: 'v1',
  position: 2,
  type: 'variationBlunder',
  fen: START_FEN,
  orientation: 'white',
  prompt: { kind: 'variationBlunder', lineSan: ['1. e4', '1... e5'], winningColor: 'white' },
  wrongAttempts: 0,
};

const looseExercise: HangingExercise = {
  id: 'l1',
  position: 3,
  type: 'loosePieces',
  fen: LOOSE_FEN,
  orientation: 'white',
  prompt: { kind: 'loosePieces', color: 'white' },
  wrongAttempts: 0,
};

const overview: HangingOverview = {
  best: [{ runId: 'b1', score: 42, solved: 12, finishedAt: Date.UTC(2026, 0, 1) }],
  recent: [
    makeRun({ id: 'r1', mode: 'timed', status: 'active' }),
    makeRun({ id: 'r2', status: 'finished', score: 20, solved: 8 }),
  ],
};

describe("Don't hang your pieces", () => {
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
    if (!globalThis.requestAnimationFrame)
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 0) as unknown as number;
    vi.mocked(apiGet).mockReset();
    vi.mocked(apiPost).mockReset();
    vi.mocked(page).mockReset();
    localStorage.clear();
  });

  afterEach(() => {
    redraw(h('div')); // removes the page: fires chessground/timer/listener destroy hooks
  });

  describe('setup page', () => {
    it('renders the mode cards, personal bests and recent runs', async () => {
      vi.mocked(apiGet).mockResolvedValue(overview);
      new HangingPage(app());
      await vi.waitFor(() => expect(document.body.textContent).toContain('Personal bests'));

      expect(document.body.textContent).toContain('Timed');
      expect(document.body.textContent).toContain('Five minute run');
      expect(document.body.textContent).toContain('Untimed');
      expect([...document.querySelectorAll('button')].filter(b => b.textContent === 'Start')).toHaveLength(2);
      expect(document.body.textContent).toContain('42');
      expect(document.body.textContent).toContain('Resume');
      expect(document.body.textContent).toContain('View');
    });

    it('shows empty states when there is nothing yet', async () => {
      vi.mocked(apiGet).mockResolvedValue({ best: [], recent: [] });
      new HangingPage(app());
      await vi.waitFor(() => expect(document.body.textContent).toContain('No personal bests yet.'));
      expect(document.body.textContent).toContain('No runs yet.');
    });

    it('starts a run and navigates to it', async () => {
      vi.mocked(apiGet).mockResolvedValue(overview);
      vi.mocked(apiPost).mockResolvedValue({
        run: makeRun({ id: 'r9', mode: 'timed' }),
        exercise: oneMoveExercise,
      });
      new HangingPage(app());
      await vi.waitFor(() => expect(document.body.textContent).toContain('Personal bests'));

      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .filter(b => b.textContent === 'Start')[0]
        .click();

      await vi.waitFor(() => expect(apiPost).toHaveBeenCalledWith('/runs', { mode: 'timed' }));
      expect(vi.mocked(page)).toHaveBeenCalledWith('/endpoint/hanging/run/r9');
    });

    it('resumes dedicated runs through the dedicated route from hanging history', async () => {
      vi.mocked(apiGet).mockResolvedValue({
        best: [],
        recent: [makeRun({ id: 'bp1', activity: 'blunder-prevention' })],
      });
      new HangingPage(app());
      await vi.waitFor(() => expect(document.querySelector('a[href$="/bp1"]')).toBeTruthy());

      const resume = document.querySelector<HTMLAnchorElement>('a[href$="/bp1"]')!;
      expect(resume.getAttribute('href')).toBe('/endpoint/blunder-prevention/run/bp1');
      expect(resume.textContent).toBe('Resume');
    });

    it('offers blunder prevention as a focused, tracked activity', async () => {
      vi.mocked(apiPost).mockResolvedValue({
        run: makeRun({ id: 'r10', mode: 'untimed' }),
        exercise: oneMoveExercise,
      });
      new HangingPage(app(), true).redraw();

      expect(document.body.textContent).toContain('Blunder prevention');
      expect(document.body.textContent).toContain('mistakes from your analyzed games');
      expect(document.body.textContent).toContain("Don't hang your pieces");
      expect(document.body.textContent).not.toContain('Personal bests');
      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent === 'Start blunder practice')!
        .click();

      await vi.waitFor(() =>
        expect(apiPost).toHaveBeenCalledWith('/runs', {
          mode: 'untimed',
          activity: 'blunder-prevention',
        }),
      );
      expect(vi.mocked(page)).toHaveBeenCalledWith('/endpoint/blunder-prevention/run/r10');
    });

    it('shows an error alert when loading fails', async () => {
      vi.mocked(apiGet).mockRejectedValueOnce(new Error('boom'));
      new HangingPage(app());
      await vi.waitFor(() => expect(document.body.textContent).toContain('boom'));
      expect(document.querySelector('.alert-danger')).toBeTruthy();
    });
  });

  describe('run page', () => {
    const renderRun = async (
      state: HangingRunState,
      options: { best?: HangingBestEntry[]; ready?: () => void; blunderPrevention?: boolean } = {},
    ): Promise<HangingRunPage> => {
      vi.mocked(apiGet).mockImplementation(async (path: string) => {
        if (path === '/runs') return { best: options.best ?? [], recent: [] } as never;
        return state as never;
      });
      const runPage = new HangingRunPage(app(), 'r1', options.blunderPrevention);
      await vi.waitFor(options.ready ?? (() => expect(document.querySelector('.cg-wrap')).toBeTruthy()));
      return runPage;
    };

    it('oneMoveBlunder: rejects a different move, then posts both moves', async () => {
      vi.mocked(apiPost).mockResolvedValueOnce({
        correct: true,
        run: makeRun({ score: 1, solved: 1 }),
        nextExercise: variationExercise,
      });
      const runPage = await renderRun({ run: makeRun(), exercise: oneMoveExercise });
      expect(runPage.board?.state.draggable.enabled).toBe(true);
      expect(document.body.textContent).toContain('White to move');
      expect(document.body.textContent).toContain('What does the move');
      expect(document.body.textContent).toContain('e4');

      runPage.onBoardMove('d2' as Key, 'd4' as Key);
      expect(runPage.chess?.fen()).toBe(START_FEN);
      expect(document.body.textContent).toContain('Not the move from the exercise');

      runPage.onBoardMove('e2' as Key, 'e4' as Key);
      expect(runPage.step).toBe('reply');
      expect(document.body.textContent).toContain('Black to move');
      runPage.onBoardMove('e7' as Key, 'e5' as Key);

      await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
      expect(vi.mocked(apiPost)).toHaveBeenCalledWith('/runs/r1/answers', {
        exerciseId: 'e1',
        answer: { kind: 'moves', moves: ['e2e4', 'e7e5'] },
      });
      await vi.waitFor(() => expect(document.body.textContent).toContain('Solution:'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await vi.waitFor(() => expect(document.body.textContent).toContain('These moves were played'));
    });

    it('blunder prevention: shows two analyzed-game choices and submits selected move', async () => {
      vi.mocked(apiPost)
        .mockResolvedValueOnce({
          correct: false,
          run: makeRun({ activity: 'blunder-prevention' }),
          wrongAttempts: 1,
        })
        .mockResolvedValueOnce({
          correct: true,
          run: makeRun({ activity: 'blunder-prevention', score: 1, solved: 1 }),
          nextExercise: nextAnalyzedBlunderExercise,
        })
        .mockResolvedValueOnce(
          makeRun({ activity: 'blunder-prevention', status: 'finished', score: 1, solved: 1 }),
        );

      await renderRun(
        {
          run: makeRun({ activity: 'blunder-prevention' }),
          exercise: analyzedBlunderExercise,
        },
        { blunderPrevention: true },
      );

      expect(document.body.textContent).toContain('Blunder prevention');
      expect(document.body.textContent).toContain('Which move is correct?');
      const choiceButtons = [...document.querySelectorAll<HTMLButtonElement>('button[data-choice-uci]')];
      expect(choiceButtons.map(b => b.getAttribute('data-choice-uci')).sort()).toEqual(['d2d4', 'e2e4']);

      choiceButtons.find(b => b.getAttribute('data-choice-uci') === 'e2e4')!.click();
      await vi.waitFor(() =>
        expect(vi.mocked(apiPost)).toHaveBeenCalledWith('/runs/r1/answers', {
          exerciseId: 'ab1',
          answer: { kind: 'choice', uci: 'e2e4' },
        }),
      );
      await vi.waitFor(() => expect(document.body.textContent).toContain('Incorrect (1/3)'));

      choiceButtons.find(b => b.getAttribute('data-choice-uci') === 'd2d4')!.click();
      await vi.waitFor(() =>
        expect(vi.mocked(apiPost)).toHaveBeenCalledWith('/runs/r1/answers', {
          exerciseId: 'ab1',
          answer: { kind: 'choice', uci: 'd2d4' },
        }),
      );
      await vi.waitFor(() => expect(document.body.textContent).toContain('Best move: d4'));
      expect(document.body.textContent).toContain('Next (Enter)');

      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent === 'Next (Enter)')!
        .click();
      await vi.waitFor(() => expect(document.body.textContent).toContain('Position 2'));

      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent === 'Finish run')!
        .click();
      await vi.waitFor(() => expect(document.body.textContent).toContain('Blunder prevention complete'));
    });

    it('variationBlunder: marks two squares, keeps them on a wrong guess and toggles off', async () => {
      vi.mocked(apiPost).mockResolvedValueOnce({ correct: false, run: makeRun(), wrongAttempts: 1 });
      const runPage = await renderRun({ run: makeRun(), exercise: variationExercise });
      expect(runPage.board?.state.draggable.enabled).toBe(false);
      expect(runPage.board?.state.selectable.enabled).toBe(true);
      expect(document.body.textContent).toContain('These moves were played');
      expect(document.body.textContent).toContain('wins material for White');

      runPage.onSelectSquare('g1' as Key);
      expect(runPage.board?.state.drawable.shapes.map(shape => shape.orig)).toEqual(['g1']);
      runPage.onSelectSquare('f3' as Key);

      await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
      expect(vi.mocked(apiPost)).toHaveBeenCalledWith('/runs/r1/answers', {
        exerciseId: 'v1',
        answer: { kind: 'squares', squares: ['g1', 'f3'] },
      });
      await vi.waitFor(() => expect(document.body.textContent).toContain('Incorrect (1/3)'));
      expect(runPage.marks).toEqual(['g1', 'f3']);
      expect(runPage.board?.state.drawable.shapes.map(shape => shape.brush)).toEqual(['blue', 'blue']);

      runPage.onSelectSquare('g1' as Key);
      expect(runPage.marks).toEqual(['f3']);
    });

    it('loosePieces: posts only once every undefended piece is marked', async () => {
      vi.mocked(apiPost).mockResolvedValueOnce({
        correct: true,
        run: makeRun({ score: 1, solved: 1 }),
        nextExercise: oneMoveExercise,
      });
      const runPage = await renderRun({ run: makeRun(), exercise: looseExercise });
      expect(runPage.board?.state.draggable.enabled).toBe(false);
      expect(runPage.board?.state.selectable.enabled).toBe(true);
      expect(runPage.looseSquares()).toEqual(['a2']);
      expect(document.body.textContent).toContain('marked');

      runPage.onSelectSquare('e1' as Key); // king: never counted
      expect(apiPost).not.toHaveBeenCalled();
      runPage.onSelectSquare('e1' as Key); // toggled off
      runPage.onSelectSquare('a2' as Key);

      await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
      expect(vi.mocked(apiPost)).toHaveBeenCalledWith('/runs/r1/answers', {
        exerciseId: 'l1',
        answer: { kind: 'squares', squares: ['a2'] },
      });
      await vi.waitFor(() => expect(document.body.textContent).toContain('Solution:'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await vi.waitFor(() => expect(document.body.textContent).toContain('What does the move'));
    });

    it('shows count-only wrong feedback, hint, streak, and reveals after the third miss', async () => {
      vi.mocked(apiPost)
        .mockResolvedValueOnce({ correct: false, run: makeRun(), wrongAttempts: 1 })
        .mockResolvedValueOnce({ correct: false, run: makeRun(), wrongAttempts: 2 })
        .mockResolvedValueOnce({
          correct: false,
          reveal: true,
          wrongAttempts: 3,
          answer: { kind: 'squares', squares: ['e2', 'e4'] },
          run: makeRun(),
          nextExercise: oneMoveExercise,
        });
      const runPage = await renderRun({ run: makeRun(), exercise: variationExercise });
      expect(document.body.textContent).toContain('Streak 0');

      const hintButton = [...document.querySelectorAll('button')].find(b => b.textContent === 'Hint');
      expect(hintButton).toBeTruthy();
      hintButton!.click();
      await vi.waitFor(() => expect(document.body.textContent).toContain('winning capture or mate'));

      runPage.onSelectSquare('g1' as Key);
      runPage.onSelectSquare('f3' as Key);
      await vi.waitFor(() => expect(document.body.textContent).toContain('Incorrect (1/3)'));
      expect(document.body.textContent).not.toContain('Not the winning move');

      runPage.onSelectSquare('g1' as Key); // toggle off g1, leaves f3
      runPage.onSelectSquare('g1' as Key); // adds g1 back -> submits [f3,g1]
      await vi.waitFor(() => expect(document.body.textContent).toContain('Incorrect (2/3)'));

      runPage.onSelectSquare('f3' as Key); // toggle off f3
      runPage.onSelectSquare('f3' as Key); // submits [g1,f3]
      await vi.waitFor(() => expect(document.body.textContent).toContain('Solution:'));
      expect(document.body.textContent).toContain('Winning move: e2 → e4');
      expect(document.body.textContent).toContain('Next (Enter)');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await vi.waitFor(() => expect(document.body.textContent).toContain('What does the move'));
      expect(runPage.streak).toBe(0);
    });

    it('shows the end panel for a finished run, with a new-best note and play again', async () => {
      const finished = makeRun({
        mode: 'timed',
        status: 'finished',
        score: 5,
        solved: 4,
        finishedAt: Date.now(),
        byType: [
          { type: 'oneMoveBlunder', attempts: 3, solved: 2, wrong: 1, solveRate: 2 / 3 },
          { type: 'variationBlunder', attempts: 1, solved: 1, wrong: 0, solveRate: 1 },
          { type: 'loosePieces', attempts: 3, solved: 1, wrong: 2, solveRate: 1 / 3 },
        ],
      });
      const runPage = await renderRun(
        { run: finished },
        {
          best: [{ runId: 'other', score: 3, solved: 2, finishedAt: 1 }],
          ready: () => expect(document.body.textContent).toContain('Run complete'),
        },
      );
      await vi.waitFor(() => expect(document.body.textContent).toContain('New personal best!'));
      expect(document.body.textContent).toContain('Hanging piece after your move');
      expect(document.body.textContent).toContain('Undefended pieces');

      vi.mocked(apiPost).mockResolvedValueOnce({
        run: makeRun({ id: 'r2', mode: 'timed' }),
        exercise: oneMoveExercise,
      });
      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent === 'Play again')!
        .click();

      await vi.waitFor(() => expect(apiPost).toHaveBeenCalledWith('/runs', { mode: 'timed' }));
      expect(vi.mocked(page)).toHaveBeenCalledWith('/endpoint/hanging/run/r2');
      expect(runPage.isNewBest()).toBe(true);
    });

    it('counts down in timed mode and warns under 15 seconds', async () => {
      const timed = makeRun({
        mode: 'timed',
        startedAt: Date.now() - (5 * 60 * 1000 - 5_000),
      });
      const runPage = await renderRun({ run: timed, exercise: oneMoveExercise });
      expect(runPage.timer).toBeDefined();
      expect(runPage.timerText()).toMatch(/^\d{2}:\d{2}$/);
      await vi.waitFor(() => expect(runPage.timerEl?.classList.contains('text-danger')).toBe(true));
    });

    it('toggles the personal bests overlay with f and Escape', async () => {
      await renderRun({ run: makeRun(), exercise: oneMoveExercise });

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f' }));
      await vi.waitFor(() => expect(document.body.textContent).toContain('Personal bests'));
      expect(document.body.textContent).toContain('Press f to toggle');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(document.body.textContent).not.toContain('Personal bests');
    });
  });
});
