import { h } from 'snabbdom';
import page from 'page';
import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { turnIndicator } from '../view/turnIndicator';
import { href, timeFormat } from '../view/util';
import { statCard, table } from '../view/components';
import { errorMessage } from '../util';
import { sameSet, uciOf } from '../puzzle/ui';
import { boardAppearanceStyle } from '../board/themes';
import { playBoardSound, setSoundEnabled } from '../board/sounds';
import { apiGet, apiPost } from '../hanging/api';
import { HANG_EXERCISE_LABELS, HANG_TIME_LIMIT_MS } from '../../shared/hanging';
import type {
  HangingAnswer,
  HangingAnswerResult,
  HangingBestEntry,
  HangingColor,
  HangingExercise,
  HangingOverview,
  HangingRun,
  HangingRunState,
  HangingStartResult,
} from '../../shared/hanging';
import { RunTimer, setTimerText } from './runTimer';
import { BoardSettingsCore } from './boardSettings';
import type { BoardSettingsIds } from './boardSettings';

type Step = 'first' | 'reply';

const WARNING_MS = 15_000;

const colorLabel = (color: HangingColor): string => (color === 'white' ? 'White' : 'Black');

// The shown variation is a SAN line like "1. e4 e5 2. Nf3". The board keeps the
// starting position on purpose: the line has to be visualized, and only the
// answer squares are marked on it.

export class HangingRunPage extends BoardSettingsCore {
  readonly app: App;
  readonly runId: string;
  run?: HangingRun;
  exercise?: HangingExercise;
  chess?: Chess;
  board?: Api;
  boardEl?: HTMLElement;
  timerEl?: HTMLElement;
  timer?: RunTimer;
  loading = false;
  busy = false;
  finishing = false;
  error?: string;
  feedback?: { kind: 'success' | 'danger' | 'info'; text: string };
  step: Step = 'first';
  firstMoveUci?: string;
  afterFirstFen?: string;
  marks: Key[] = [];
  lastMove?: Key[];
  bests?: HangingBestEntry[];
  bestsOpen = false;
  keyHandler?: (event: KeyboardEvent) => void;
  isActive = true;

  constructor(app: App, runId: string) {
    super();
    this.app = app;
    this.runId = runId;
    setSoundEnabled(this.soundOn);
    this.keyHandler = (event: KeyboardEvent) => this.onKeyDown(event);
    document.addEventListener('keydown', this.keyHandler);
    void this.load();
  }

  redraw = () => {
    if (this.isActive) this.app.redraw(this.render());
  };

  destroy = () => {
    this.isActive = false;
    this.stopTimer();
    this.stopBoardResize();
    if (this.keyHandler) document.removeEventListener('keydown', this.keyHandler);
    this.keyHandler = undefined;
  };

  // --- loading -------------------------------------------------------------

  load = async () => {
    this.loading = true;
    this.error = undefined;
    this.redraw();
    try {
      const state = await apiGet<HangingRunState>(`/runs/${this.runId}`);
      if (!this.isActive) return;
      this.run = state.run;
      if (state.run.status === 'finished') {
        this.showFinished();
        void this.loadBests();
      } else if (state.exercise) {
        this.beginExercise(state.exercise);
      } else {
        this.exercise = undefined;
        this.chess = undefined;
        if (state.run.mode === 'timed') this.startTimer();
      }
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
    if (!this.isActive) return;
    this.loading = false;
    this.redraw();
  };

  beginExercise = (exercise: HangingExercise) => {
    this.exercise = exercise;
    this.chess = new Chess(exercise.fen);
    this.step = 'first';
    this.firstMoveUci = undefined;
    this.afterFirstFen = undefined;
    this.marks = [];
    this.lastMove = undefined;
    this.feedback = undefined;
    this.busy = false;
    this.syncBoard();
    if (this.run?.status === 'active' && this.run.mode === 'timed' && !this.timer) this.startTimer();
  };

  showFinished = () => {
    this.stopTimer();
    this.exercise = undefined;
    this.chess = undefined;
    this.marks = [];
    this.feedback = undefined;
  };

  // --- board ---------------------------------------------------------------

  legalDests = (): Dests => {
    const dests: Dests = new Map();
    if (!this.chess) return dests;
    for (const move of this.chess.moves({ verbose: true })) {
      const list = dests.get(move.from) ?? [];
      list.push(move.to);
      dests.set(move.from, list);
    }
    return dests;
  };

  boardConfig = (): Config => {
    const ex = this.exercise!;
    const chess = this.chess!;
    const turn = chess.turn() === 'w' ? 'white' : 'black';
    const base: Config = {
      fen: chess.fen(),
      orientation: ex.orientation,
      turnColor: turn,
      lastMove: this.lastMove,
      animation: { enabled: true, duration: 200 },
      highlight: { lastMove: true, check: true },
    };
    if (ex.type === 'oneMoveBlunder') {
      return {
        ...base,
        movable: {
          free: false,
          color: turn,
          dests: this.legalDests(),
          events: { after: (orig, dest) => this.onBoardMove(orig, dest) },
        },
        draggable: { enabled: true, showGhost: true },
      };
    }
    return {
      ...base,
      movable: { free: false, color: undefined, dests: new Map() },
      selectable: { enabled: true },
      draggable: { enabled: false },
      events: { select: key => this.onSelectSquare(key) },
    };
  };

  syncBoard = () => {
    if (!this.chess || !this.exercise) return;
    if (this.board) this.board.set(this.boardConfig());
    else if (this.boardEl) this.board = Chessground(this.boardEl, this.boardConfig());
    this.syncShapes();
  };

  syncShapes = () => {
    if (!this.board) return;
    this.board.setShapes(this.marks.map(orig => ({ orig, brush: 'blue' })));
  };

  // --- solving -------------------------------------------------------------

  expectedFirstMove = () => {
    const ex = this.exercise;
    if (!ex || ex.prompt.kind !== 'oneMoveBlunder') return undefined;
    try {
      return new Chess(ex.fen).move(ex.prompt.san);
    } catch {
      return undefined;
    }
  };

  tryMove = (from: Key, to: Key, promotion?: string) => {
    if (!this.chess) return undefined;
    try {
      return this.chess.move({ from, to, promotion: promotion ?? 'q' });
    } catch {
      return undefined;
    }
  };

  onBoardMove = (orig: Key, dest: Key) => {
    const ex = this.exercise;
    if (!ex || ex.type !== 'oneMoveBlunder' || this.busy) return;
    if (this.step === 'first') {
      const expected = this.expectedFirstMove();
      if (!expected || orig !== expected.from || dest !== expected.to) {
        this.feedback = {
          kind: 'danger',
          text: `Not the move from the exercise - play ${
            ex.prompt.kind === 'oneMoveBlunder' ? ex.prompt.san : 'the shown move'
          }.`,
        };
        playBoardSound('wrong');
        this.chess = new Chess(ex.fen);
        this.step = 'first';
        this.firstMoveUci = undefined;
        this.afterFirstFen = undefined;
        this.lastMove = undefined;
        this.syncBoard();
        this.redraw();
        return;
      }
      const move = this.tryMove(orig, dest, expected.promotion);
      if (!move) {
        this.syncBoard();
        return;
      }
      this.firstMoveUci = uciOf(move);
      this.afterFirstFen = this.chess?.fen();
      this.lastMove = [move.from, move.to];
      this.step = 'reply';
      this.feedback = { kind: 'info', text: "Now play the opponent's best reply." };
      playBoardSound(move.captured ? 'capture' : 'move');
      this.syncBoard();
      this.redraw();
      return;
    }
    const move = this.tryMove(orig, dest);
    if (!move) {
      this.syncBoard();
      return;
    }
    playBoardSound(move.captured ? 'capture' : 'move');
    this.lastMove = [move.from, move.to];
    if (this.firstMoveUci) void this.submitAnswer({ kind: 'moves', moves: [this.firstMoveUci, uciOf(move)] });
  };

  onSelectSquare = (key: Key) => {
    const ex = this.exercise;
    if (!ex || ex.type === 'oneMoveBlunder' || this.busy) return;
    const index = this.marks.indexOf(key);
    if (index >= 0) this.marks.splice(index, 1);
    else {
      if (ex.type === 'variationBlunder' && this.marks.length >= 2) this.marks.shift();
      this.marks.push(key);
    }
    this.syncShapes();
    if (ex.type === 'variationBlunder') {
      if (this.marks.length === 2) {
        void this.submitAnswer({ kind: 'squares', squares: [...this.marks] });
        return;
      }
    } else {
      const loose = this.looseSquares();
      if (loose.length && sameSet(this.marks, loose)) {
        void this.submitAnswer({ kind: 'squares', squares: [...this.marks] });
        return;
      }
    }
    this.redraw();
  };

  // Undefended non-pawn pieces; kings can never hang because they cannot be
  // captured, so they are left out like the server does.
  looseSquares = (): string[] => {
    const ex = this.exercise;
    if (!ex || ex.prompt.kind !== 'loosePieces') return [];
    const side = ex.prompt.color === 'white' ? 'w' : 'b';
    const game = new Chess(ex.fen);
    const loose: string[] = [];
    for (const rank of game.board()) {
      for (const entry of rank) {
        if (!entry || entry.color !== side || entry.type === 'p' || entry.type === 'k') continue;
        if (game.attackers(entry.square, side).length === 0) loose.push(entry.square);
      }
    }
    return loose;
  };

  submitAnswer = async (answer: HangingAnswer) => {
    const ex = this.exercise;
    if (!ex || this.busy) return;
    this.busy = true;
    this.error = undefined;
    this.redraw();
    try {
      const result = await apiPost<HangingAnswerResult>(`/runs/${this.runId}/answers`, {
        exerciseId: ex.id,
        answer,
      });
      if (!this.isActive) return;
      this.run = result.run;
      if (result.correct) {
        playBoardSound('success');
        this.feedback = { kind: 'success', text: 'Correct!' };
        if (result.nextExercise) this.beginExercise(result.nextExercise);
        else if (result.run.status === 'finished') {
          this.showFinished();
          void this.loadBests();
        } else await this.load();
      } else {
        playBoardSound('wrong');
        this.handleIncorrect();
      }
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
    this.busy = false;
    this.redraw();
  };

  handleIncorrect = () => {
    const ex = this.exercise;
    if (!ex) return;
    if (ex.type === 'oneMoveBlunder') {
      this.feedback = { kind: 'danger', text: 'Not the best reply - try again.' };
      this.chess = new Chess(this.afterFirstFen ?? ex.fen);
      this.step = 'reply';
      this.lastMove = undefined;
      this.syncBoard();
    } else if (ex.type === 'variationBlunder') {
      this.feedback = {
        kind: 'danger',
        text: 'Not the winning move - adjust your squares and try again.',
      };
      this.syncShapes();
    } else {
      this.feedback = {
        kind: 'danger',
        text: 'Not all marked pieces are undefended - adjust your marks and try again.',
      };
      this.syncShapes();
    }
  };

  // --- finishing -----------------------------------------------------------

  finishRun = async () => {
    if (this.finishing) return;
    this.finishing = true;
    this.stopTimer();
    this.redraw();
    try {
      const run = await apiPost<HangingRun>(`/runs/${this.runId}/finish`);
      if (!this.isActive) return;
      this.run = run;
      this.showFinished();
      await this.loadBests();
      if (!this.isActive) return;
      void this.app.auth.refreshLocalRating?.();
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
    this.finishing = false;
    this.redraw();
  };

  playAgain = async () => {
    const run = this.run;
    if (!run || this.busy) return;
    this.busy = true;
    this.error = undefined;
    this.redraw();
    try {
      const result = await apiPost<HangingStartResult>('/runs', { mode: run.mode });
      if (!this.isActive) return;
      page(`/endpoint/hanging/run/${result.run.id}`);
    } catch (err) {
      this.error = errorMessage(err);
      this.busy = false;
      this.redraw();
    }
  };

  isNewBest = (): boolean => {
    const run = this.run;
    if (!run || run.mode !== 'timed' || run.score <= 0 || !this.bests) return false;
    const others = this.bests.filter(entry => entry.runId !== run.id).map(entry => entry.score);
    return others.length === 0 || run.score > Math.max(...others);
  };

  // --- countdown -----------------------------------------------------------

  remainingMs = (): number =>
    this.run ? Math.max(0, this.run.startedAt + HANG_TIME_LIMIT_MS - Date.now()) : 0;

  timerText = (): string => {
    const totalSeconds = Math.ceil(this.remainingMs() / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  };

  updateTimerText = () => {
    if (!this.timerEl) return;
    setTimerText(this.timerEl, this.timerText());
    const danger = this.remainingMs() < WARNING_MS;
    if (this.timerEl.classList.contains('text-danger') !== danger)
      this.timerEl.classList.toggle('text-danger', danger);
  };

  startTimer = () => {
    if (!this.isActive) return;
    this.stopTimer();
    this.updateTimerText();
    this.timer = new RunTimer({
      tick: () => {
        if (!this.run || this.run.status !== 'active') return false;
        this.updateTimerText();
        if (this.remainingMs() <= 0) void this.finishRun();
        return true;
      },
      // Wake on the next whole-second boundary so the MM:SS text and the
      // expiry check never lag behind the wall clock.
      delay: () => {
        const remaining = this.remainingMs();
        return remaining > 0 ? remaining % 1000 || 1000 : 1000;
      },
    });
    this.timer.start();
  };

  stopTimer = () => {
    this.timer?.stop();
    this.timer = undefined;
  };

  // --- personal bests ------------------------------------------------------

  loadBests = async () => {
    try {
      const overview = await apiGet<HangingOverview>('/runs');
      if (!this.isActive) return;
      this.bests = overview.best;
    } catch {
      // Personal bests are supplementary; never break the run over them.
    }
    this.redraw();
  };

  toggleBests = () => {
    this.bestsOpen = !this.bestsOpen;
    if (this.bestsOpen && !this.bests) void this.loadBests();
    this.redraw();
  };

  closeBests = () => {
    if (!this.bestsOpen) return;
    this.bestsOpen = false;
    this.redraw();
  };

  onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
    if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      this.toggleBests();
    } else if (event.key === 'Escape') this.closeBests();
  };

  // --- rendering -----------------------------------------------------------

  render = () =>
    layout(
      this.app,
      h('div', { hook: { destroy: this.destroy } }, [
        breadcrumbs([
          { label: 'Home', path: '/' },
          { label: "Don't hang your pieces", path: '/endpoint/hanging' },
          { label: 'Run' },
        ]),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.run?.status === 'finished'
          ? this.renderEnd()
          : this.exercise
            ? this.renderExercise()
            : this.loading
              ? h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }))
              : this.run
                ? h('div.mt-4', [
                    this.renderHeader(),
                    h('p.text-body-secondary', 'No exercise available right now.'),
                  ])
                : undefined,
        this.renderBestsOverlay(),
      ]),
    );

  renderExercise = () => {
    if (!this.exercise) return undefined;
    return h('div.mt-4', [
      this.renderHeader(),
      h('div.d-flex.flex-wrap.gap-4.align-items-start', [
        h('div', { attrs: { style: 'max-width: 100%;' } }, [
          this.chess ? turnIndicator(this.chess.turn() === 'w' ? 'white' : 'black') : undefined,
          this.renderBoard(),
          this.renderBoardSettingsButton(),
          this.renderBoardSettings(),
        ]),
        h(
          'div',
          { attrs: { style: 'flex: 1 1 280px; min-width: 280px; max-width: 100%;' } },
          this.renderPromptCard(),
        ),
      ]),
    ]);
  };

  renderHeader = () => {
    const run = this.run;
    if (!run) return undefined;
    return h('div.d-flex.flex-wrap.align-items-center.justify-content-between.gap-2.mb-3', [
      h('div', [
        h('h1.h4.mb-1', this.exercise ? HANG_EXERCISE_LABELS[this.exercise.type] : 'Run complete'),
        this.exercise ? h('div.text-body-secondary.small', `Position ${this.exercise.position}`) : undefined,
      ]),
      h('div.d-flex.align-items-center.gap-3', [
        h('span.badge.text-bg-primary.fs-6', `Score ${run.score}`),
        run.status === 'active'
          ? run.mode === 'timed'
            ? this.renderCountdown()
            : this.renderFinishButton()
          : undefined,
      ]),
    ]);
  };

  renderCountdown = () =>
    h('div.fs-4.fw-semibold.font-monospace', {
      class: { 'text-danger': this.remainingMs() < WARNING_MS },
      attrs: { role: 'timer', 'aria-label': 'Time remaining' },
      hook: {
        insert: vnode => {
          this.timerEl = vnode.elm as HTMLElement;
          this.updateTimerText();
        },
        destroy: () => {
          this.timerEl = undefined;
        },
      },
    });

  renderFinishButton = () =>
    h(
      'button.btn.btn-outline-danger.btn-sm',
      {
        attrs: { type: 'button', ...(this.finishing ? { disabled: 'disabled' } : {}) },
        on: { click: this.finishRun },
      },
      this.finishing ? 'Finishing...' : 'Finish run',
    );

  renderBoard = () =>
    h('div', [
      h(
        'div.woodpecker-board',
        {
          attrs: {
            style: `width: ${this.boardSize}px; max-width: 100%; ${boardAppearanceStyle(this.boardTheme, this.pieceSet)};`,
            'data-board': this.boardTheme,
            'data-piece-set': this.pieceSet,
          },
          hook: {
            insert: vnode => {
              this.boardWrapEl = vnode.elm as HTMLElement;
            },
            destroy: () => {
              this.stopBoardResize();
              this.boardWrapEl = undefined;
            },
          },
        },
        [
          h('div.cg-wrap', {
            hook: {
              insert: vnode => {
                this.boardEl = vnode.elm as HTMLElement;
                this.syncBoard();
              },
              destroy: () => {
                this.board?.destroy();
                this.board = undefined;
                this.boardEl = undefined;
              },
            },
          }),
          h('button.board-resize-handle', {
            attrs: { type: 'button', title: 'Drag to resize board', 'aria-label': 'Resize board' },
            on: {
              mousedown: this.startBoardResize,
              touchstart: this.startBoardResize,
              keydown: this.resizeBoardKey,
            },
          }),
        ],
      ),
    ]);

  protected boardSettingsIds(): BoardSettingsIds {
    return {
      toggle: 'hang-board-settings-toggle',
      panel: 'hang-board-settings',
      theme: 'hang-board-theme',
      pieceSet: 'hang-piece-set',
      sounds: 'hang-board-sounds',
    };
  }

  renderPromptCard = () =>
    h(
      'div.card.mb-3',
      h('div.card-body', [
        this.renderPrompt(),
        this.renderMarks(),
        this.feedback ? h(`div.alert.alert-${this.feedback.kind}.mt-3.mb-0`, this.feedback.text) : undefined,
      ]),
    );

  renderPrompt = () => {
    const ex = this.exercise;
    if (!ex) return undefined;
    const prompt = ex.prompt;
    if (prompt.kind === 'oneMoveBlunder')
      return h('p.mb-2', [
        'What does the move ',
        h('span.badge.text-bg-warning', prompt.san),
        ' hang? Play it, then the best reply.',
      ]);
    if (prompt.kind === 'variationBlunder')
      return h('div.mb-2', [
        h('p.mb-2', [
          'These moves were played: ',
          ...prompt.lineSan.map(san => h('span.badge.text-bg-secondary.me-1', san)),
        ]),
        h('p.mb-0', [
          `What move wins material for ${colorLabel(prompt.winningColor)}? Click its start and end square.`,
        ]),
      ]);
    return h('p.mb-2', [`Click every ${colorLabel(prompt.color)} piece (not a pawn) that is undefended.`]);
  };

  renderMarks = () => {
    const ex = this.exercise;
    if (!ex) return undefined;
    if (ex.type === 'loosePieces')
      return h('p.text-body-secondary.small.mb-0', `marked: ${this.marks.length}`);
    if (ex.type === 'variationBlunder' && this.marks.length)
      return h('p.text-body-secondary.small.mb-0', `Selected: ${this.marks.join(' → ')}`);
    return undefined;
  };

  renderBestsOverlay = () => {
    if (!this.bestsOpen) return undefined;
    return h(
      'div',
      {
        key: 'hang-bests-overlay',
        attrs: {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': 'Personal bests',
          style:
            'position: fixed; inset: 0; z-index: 1050; background: rgba(0, 0, 0, 0.5); display: flex; align-items: center; justify-content: center;',
        },
        on: {
          click: (event: Event) => {
            if (event.target === event.currentTarget) this.closeBests();
          },
        },
      },
      h(
        'div.card.shadow',
        { attrs: { style: 'max-width: 32rem; width: 100%; margin: 1rem;' } },
        h('div.card-body', [
          h('div.d-flex.justify-content-between.align-items-center.mb-3', [
            h('h2.h5.mb-0', 'Personal bests'),
            h('button.btn-close', {
              attrs: { type: 'button', 'aria-label': 'Close' },
              on: { click: this.closeBests },
            }),
          ]),
          this.bests
            ? this.bests.length
              ? table(
                  ['#', 'Score', 'Solved', 'Date'],
                  this.bests.map((entry, index) => [
                    String(index + 1),
                    h('strong', String(entry.score)),
                    String(entry.solved),
                    timeFormat(new Date(entry.finishedAt)),
                  ]),
                  true,
                )
              : h('p.text-body-secondary.mb-0', 'No personal bests yet.')
            : h('p.text-body-secondary.mb-0', 'Loading...'),
          h('p.text-body-secondary.small.mt-3.mb-0', 'Press f to toggle this panel, Escape to close.'),
        ]),
      ),
    );
  };

  renderEnd = () => {
    const run = this.run;
    if (!run) return undefined;
    return h('div.mt-4', [
      h('h1.h3', 'Run complete'),
      h('div.row.mb-4', [
        statCard('Score', String(run.score), 'col-md-4'),
        statCard('Solved', String(run.solved), 'col-md-4'),
        statCard('Mode', run.mode === 'timed' ? 'Timed' : 'Untimed', 'col-md-4'),
      ]),
      this.isNewBest() ? h('div.alert.alert-success', 'New personal best!') : undefined,
      h('h2.h5', 'By exercise type'),
      table(
        ['Exercise', 'Solved', 'Wrong'],
        run.byType.map(stat => [HANG_EXERCISE_LABELS[stat.type], String(stat.solved), String(stat.wrong)]),
        true,
      ),
      h('div.d-flex.flex-wrap.gap-2', [
        h(
          'button.btn.btn-primary',
          {
            attrs: { type: 'button', ...(this.busy ? { disabled: 'disabled' } : {}) },
            on: { click: this.playAgain },
          },
          'Play again',
        ),
        h('a.btn.btn-outline-secondary', { attrs: href('/endpoint/hanging') }, 'Back to setup'),
      ]),
    ]);
  };
}
