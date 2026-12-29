import { h } from 'snabbdom';
import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { turnIndicator } from '../view/turnIndicator';
import { href } from '../view/util';
import { statCard } from '../view/components';
import { errorMessage } from '../util';
import { boardAppearanceStyle } from '../board/themes';
import { playBoardSound, setSoundEnabled } from '../board/sounds';
import { apiGet, apiPost } from '../attackedPieces/api';
import { ATTACKED_TIME_LIMIT_MS } from '../../shared/attackedPieces';
import type {
  AttackedBestEntry,
  AttackedClickResult,
  AttackedExercise,
  AttackedGiveUpResult,
  AttackedLevelSolution,
  AttackedLevelState,
  AttackedOverview,
  AttackedRun,
  AttackedRunState,
} from '../../shared/attackedPieces';
import { RunTimer, setTimerText, RUN_TIMER_TICK_MS } from './runTimer';
import { BoardSettingsCore } from './boardSettings';

type Feedback = { kind: 'success' | 'danger' | 'info'; text: string };

export class AttackedPiecesRunPage extends BoardSettingsCore {
  readonly app: App;
  readonly runId: string;
  run?: AttackedRun;
  exercise?: AttackedExercise;
  progress?: AttackedLevelState;
  chess?: Chess;
  board?: Api;
  boardEl?: HTMLElement;
  timerEl?: HTMLElement;
  timer?: RunTimer;
  loading = false;
  busy = false;
  finishing = false;
  error?: string;
  feedback?: Feedback;
  found: Key[] = [];
  wrong: Key[] = [];
  revealed: AttackedLevelSolution[] = [];
  lastMove?: Key[];
  bests?: AttackedBestEntry[];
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

  load = async () => {
    this.loading = true;
    this.error = undefined;
    this.redraw();
    try {
      const state = await apiGet<AttackedRunState>(`/runs/${this.runId}`);
      if (!this.isActive) return;
      this.run = state.run;
      if (state.run.status === 'finished') {
        this.showFinished();
        void this.loadBests();
      } else if (state.exercise && state.progress) {
        this.beginExercise(state.exercise, state.progress);
      } else {
        this.exercise = undefined;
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

  beginExercise = (exercise: AttackedExercise, progress: AttackedLevelState) => {
    this.exercise = exercise;
    this.progress = progress;
    this.chess = new Chess(exercise.fen);
    this.found = (progress.found as Key[]) ?? [];
    this.wrong = [];
    this.revealed = [];
    this.lastMove = undefined;
    this.feedback = { kind: 'info', text: `Select every piece attacked ${progress.level}x.` };
    this.busy = false;
    this.syncBoard();
    if (this.run?.status === 'active' && this.run.mode === 'timed' && !this.timer) this.startTimer();
  };

  showFinished = () => {
    this.stopTimer();
    this.exercise = undefined;
    this.progress = undefined;
    this.chess = undefined;
    this.found = [];
    this.wrong = [];
    this.revealed = [];
    this.feedback = undefined;
  };

  boardConfig = (): Config => {
    const ex = this.exercise!;
    const chess = this.chess!;
    return {
      fen: chess.fen(),
      orientation: ex.orientation,
      turnColor: chess.turn() === 'w' ? 'white' : 'black',
      lastMove: this.lastMove,
      animation: { enabled: true, duration: 150 },
      highlight: { lastMove: false, check: true },
      movable: { free: false, color: undefined, dests: new Map() },
      draggable: { enabled: false },
      selectable: { enabled: true },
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
    const shapes = [
      ...this.found.map(orig => ({ orig, brush: 'green' })),
      ...this.wrong.map(orig => ({ orig, brush: 'red' })),
      ...this.revealed.flatMap(level => level.squares.map(orig => ({ orig: orig as Key, brush: 'yellow' }))),
    ];
    this.board.setShapes(shapes);
  };

  onSelectSquare = (key: Key) => {
    if (!this.exercise || !this.run || this.run.status !== 'active' || this.busy) return;
    if (this.revealed.length) return; // giving up revealed solution
    if (this.found.includes(key)) return;
    void this.submitClick(key);
  };

  submitClick = async (square: Key) => {
    if (!this.exercise) return;
    this.busy = true;
    this.error = undefined;
    try {
      const result = await apiPost<AttackedClickResult>(`/runs/${this.runId}/click`, {
        exerciseId: this.exercise.id,
        square,
      });
      if (!this.isActive) return;
      this.run = result.run;
      if (result.correct) {
        playBoardSound('move');
        if (result.exerciseComplete) {
          this.found = [];
          this.wrong = [];
          if (result.nextExercise && result.nextProgress) {
            this.beginExercise(result.nextExercise, result.nextProgress);
            this.feedback = { kind: 'success', text: 'Position complete. Next position.' };
          } else {
            this.showFinished();
            void this.loadBests();
          }
        } else if (result.levelComplete && result.progress) {
          this.progress = result.progress;
          this.found = [];
          this.wrong = [];
          this.feedback = {
            kind: 'success',
            text: `Level complete. Now find pieces attacked ${result.progress.level}x.`,
          };
          this.syncShapes();
        } else if (result.progress) {
          this.progress = result.progress;
          this.found = (result.progress.found as Key[]) ?? [];
          this.feedback = {
            kind: 'info',
            text: `Good. ${this.found.length}/${result.progress.targetCount} found for ${result.progress.level}x.`,
          };
          this.syncShapes();
        }
      } else {
        if (!this.wrong.includes(square)) this.wrong = [...this.wrong, square];
        playBoardSound('wrong');
        this.feedback = { kind: 'danger', text: `Not attacked ${result.level}x. Try another piece.` };
        this.syncShapes();
      }
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
    if (!this.isActive) return;
    this.busy = false;
    this.redraw();
  };

  giveUp = async () => {
    if (!this.exercise || !this.run || this.run.status !== 'active' || this.busy) return;
    this.busy = true;
    this.error = undefined;
    try {
      const result = await apiPost<AttackedGiveUpResult>(`/runs/${this.runId}/give-up`, {
        exerciseId: this.exercise.id,
      });
      if (!this.isActive) return;
      this.run = result.run;
      this.revealed = result.solution;
      this.feedback = { kind: 'info', text: 'Revealed. Review the levels, then continue.' };
      this.syncShapes();
      // Store next exercise to load after reveal acknowledgement.
      this._pendingNext =
        result.nextExercise && result.nextProgress
          ? { exercise: result.nextExercise, progress: result.nextProgress }
          : undefined;
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
    if (!this.isActive) return;
    this.busy = false;
    this.redraw();
  };

  private _pendingNext?: { exercise: AttackedExercise; progress: AttackedLevelState };

  continueAfterReveal = () => {
    if (this._pendingNext) {
      const next = this._pendingNext;
      this._pendingNext = undefined;
      this.beginExercise(next.exercise, next.progress);
    } else {
      this.showFinished();
      void this.loadBests();
    }
    this.redraw();
  };

  finishRun = async () => {
    if (!this.run || this.run.status !== 'active' || this.finishing) return;
    this.finishing = true;
    try {
      this.run = await apiPost<AttackedRun>(`/runs/${this.runId}/finish`, {});
      if (!this.isActive) return;
      this.showFinished();
      void this.loadBests();
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
    if (!this.isActive) return;
    this.finishing = false;
    this.redraw();
  };

  loadBests = async () => {
    try {
      const overview = await apiGet<AttackedOverview>('/runs');
      if (!this.isActive) return;
      this.bests = overview.best;
      this.redraw();
    } catch {
      // non-fatal
    }
  };

  // Timer
  startTimer = () => {
    if (this.timer || !this.run || this.run.mode !== 'timed') return;
    const endsAt = this.run.startedAt + ATTACKED_TIME_LIMIT_MS;
    this.timer = new RunTimer({
      delay: () => RUN_TIMER_TICK_MS,
      tick: () => {
        if (!this.run || this.run.status !== 'active') return false;
        const remaining = Math.max(0, endsAt - Date.now());
        const mm = Math.floor(remaining / 60000);
        const ss = Math.floor((remaining % 60000) / 1000);
        setTimerText(this.timerEl, `${mm}:${String(ss).padStart(2, '0')}`);
        this.timerEl?.classList.toggle('text-danger', remaining <= 15000);
        if (remaining <= 0) {
          void this.load();
          return false;
        }
        return true;
      },
    });
    this.timer.start();
    // immediate tick
    const remaining = Math.max(0, endsAt - Date.now());
    const mm = Math.floor(remaining / 60000);
    const ss = Math.floor((remaining % 60000) / 1000);
    setTimerText(this.timerEl, `${mm}:${String(ss).padStart(2, '0')}`);
  };

  stopTimer = () => {
    this.timer?.stop();
    this.timer = undefined;
  };

  onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      // no-op for now
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([
          { label: 'Home', path: '/' },
          { label: 'Attacked pieces', path: '/endpoint/attacked-pieces' },
          { label: 'Run' },
        ]),
        h('h1.mt-3', 'Attacked pieces'),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.loading
          ? h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }))
          : this.renderBody(),
      ]),
    );

  renderBody = () => {
    if (!this.run) return undefined;
    return h('div.row.g-4', [
      h('div.col-lg-7', this.renderBoardColumn()),
      h('div.col-lg-5', this.renderSide()),
    ]);
  };

  renderBoardColumn = () => {
    if (!this.exercise || !this.chess) return h('div.text-body-secondary', 'No active exercise.');
    const turn = this.chess.turn() === 'w' ? 'white' : 'black';
    return h('div', [
      h('div.d-flex.justify-content-between.align-items-center.mb-2', [
        h('div.d-flex.align-items-center.gap-2', [
          turnIndicator(turn),
          h('span.text-body-secondary', `Side to evaluate: ${this.exercise.orientation}`),
        ]),
        this.run?.mode === 'timed'
          ? h('span.badge.text-bg-dark.fs-6', {
              hook: {
                insert: vnode => {
                  this.timerEl = vnode.elm as HTMLElement;
                  this.startTimer();
                },
                destroy: () => {
                  this.timerEl = undefined;
                },
              },
            })
          : h('span.badge.text-bg-secondary', 'Untimed'),
      ]),
      h(
        'div.blue.merida.woodpecker-board',
        {
          attrs: {
            style: `width: ${this.boardSize}px; max-width: 100%; ${boardAppearanceStyle(this.boardTheme, this.pieceSet)}`,
          },
        },
        [
          h('div.cg-wrap', {
            hook: {
              insert: vnode => {
                this.boardEl = vnode.elm as HTMLElement;
                this.board = Chessground(this.boardEl, this.boardConfig());
                this.syncShapes();
              },
              destroy: () => {
                this.board?.destroy();
                this.board = undefined;
                this.boardEl = undefined;
                this.stopBoardResize();
              },
            },
          }),
        ],
      ),
      this.renderFeedback(),
    ]);
  };

  renderFeedback = () => {
    if (!this.feedback) return undefined;
    const cls =
      this.feedback.kind === 'success'
        ? 'alert alert-success mt-3'
        : this.feedback.kind === 'danger'
          ? 'alert alert-danger mt-3'
          : 'alert alert-info mt-3';
    return h(`div.${cls.split(' ').join('.')}`, this.feedback.text);
  };

  renderSide = () => {
    const run = this.run!;
    return h('div', [
      h('div.row.g-2.mb-3', [
        statCard('Score', String(run.score), 'col-4'),
        statCard('Solved', String(run.solved), 'col-4'),
        statCard('Wrong clicks', String(run.wrong), 'col-4'),
      ]),
      this.renderProgressCard(),
      this.renderControls(),
      this.renderSolution(),
      run.status === 'finished' ? this.renderFinished() : undefined,
    ]);
  };

  renderProgressCard = () => {
    if (!this.progress || !this.exercise) return undefined;
    return h('div.card.mb-3', [
      h('div.card-body', [
        h('h2.h5.card-title', `Current level: ${this.progress.level}x`),
        h(
          'p.card-text',
          `Find all pieces attacked ${this.progress.level} times by the opponent. Selected: ${this.progress.found.length}/${this.progress.targetCount}.`,
        ),
        this.progress.targetCount > 0
          ? h('div.progress', { attrs: { style: 'height: 10px;' } }, [
              h('div.progress-bar.bg-success', {
                attrs: {
                  style: `width: ${(this.progress.found.length / this.progress.targetCount) * 100}%`,
                },
              }),
            ])
          : undefined,
      ]),
    ]);
  };

  renderControls = () => {
    if (!this.run || this.run.status !== 'active') return undefined;
    if (this.revealed.length)
      return h('div.d-flex.gap-2.mb-3', [
        h(
          'button.btn.btn-primary',
          { attrs: { type: 'button' }, on: { click: () => this.continueAfterReveal() } },
          'Next position',
        ),
      ]);
    return h('div.d-flex.gap-2.mb-3', [
      h(
        'button.btn.btn-outline-warning',
        {
          attrs: { type: 'button', ...(this.busy ? { disabled: 'disabled' } : {}) },
          on: { click: () => void this.giveUp() },
        },
        'Give up / reveal',
      ),
      h(
        'button.btn.btn-outline-secondary',
        {
          attrs: { type: 'button', ...(this.finishing ? { disabled: 'disabled' } : {}) },
          on: { click: () => void this.finishRun() },
        },
        this.finishing ? 'Finishing...' : 'Finish run',
      ),
    ]);
  };

  renderSolution = () => {
    if (!this.revealed.length) return undefined;
    return h('div.card.mb-3', [
      h('div.card-body', [
        h('h2.h6.card-title', 'Solution'),
        ...this.revealed.map(level =>
          h('p.mb-1', [h('strong', `${level.level}x: `), level.squares.join(', ') || '(none)']),
        ),
      ]),
    ]);
  };

  renderFinished = () => {
    const run = this.run!;
    return h('div.card.border-success.mb-3', [
      h('div.card-body', [
        h('h2.h5.card-title.text-success', 'Run finished'),
        h('p.mb-2', `Score ${run.score} · Solved ${run.solved}`),
        h('div.d-flex.gap-2.flex-wrap', [
          h('a.btn.btn-primary', { attrs: href('/endpoint/attacked-pieces') }, 'New run'),
          h('a.btn.btn-outline-secondary', { attrs: href('/endpoint/attacked-pieces') }, 'Back to overview'),
        ]),
      ]),
    ]);
  };
}
