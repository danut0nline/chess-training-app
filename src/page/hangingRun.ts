import { h } from 'snabbdom';
import page from 'page';
import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { turnIndicator } from '../view/turnIndicator';
import { href, timeFormat } from '../view/util';
import { statCard, table } from '../view/components';
import { errorMessage } from '../util';
import { sameSet, uciOf } from '../puzzle/ui';
import { boardAppearanceStyle } from '../board/themes';
import { playBoardSound, setSoundEnabled } from '../board/sounds';
import { apiGet, apiPost } from '../hanging/api';
import { HANG_EXERCISE_LABELS, HANG_TIME_LIMIT_MS, hangWrongLimit } from '../../shared/hanging';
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
  blunderPrevention: boolean;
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
  wrongAttempts = 0;
  streak = 0;
  hintShown = false;
  revealText?: string;
  revealTimer?: number;
  pendingNextExercise?: HangingExercise;
  pendingFinish = false;
  selectedChoiceUci?: string;
  correctChoiceUci?: string;

  constructor(app: App, runId: string, blunderPrevention = false) {
    super();
    this.app = app;
    this.runId = runId;
    this.blunderPrevention = blunderPrevention;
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
    this.clearRevealTimer();
    if (this.keyHandler) document.removeEventListener('keydown', this.keyHandler);
    this.keyHandler = undefined;
  };

  clearRevealTimer = () => {
    if (this.revealTimer !== undefined) window.clearTimeout(this.revealTimer);
    this.revealTimer = undefined;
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
      this.blunderPrevention = state.run.activity === 'blunder-prevention';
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
    this.clearRevealTimer();
    this.exercise = exercise;
    this.chess = new Chess(exercise.fen);
    this.step = 'first';
    this.firstMoveUci = undefined;
    this.afterFirstFen = undefined;
    this.marks = [];
    this.lastMove = undefined;
    this.feedback = undefined;
    this.busy = false;
    this.wrongAttempts = exercise.wrongAttempts ?? 0;
    this.hintShown = false;
    this.revealText = undefined;
    this.pendingNextExercise = undefined;
    this.pendingFinish = false;
    this.selectedChoiceUci = undefined;
    this.correctChoiceUci = undefined;
    this.syncBoard();
    if (this.run?.status === 'active' && this.run.mode === 'timed' && !this.timer) this.startTimer();
  };

  showFinished = () => {
    this.stopTimer();
    this.clearRevealTimer();
    this.exercise = undefined;
    this.chess = undefined;
    this.marks = [];
    this.feedback = undefined;
    this.revealText = undefined;
    this.pendingNextExercise = undefined;
    this.pendingFinish = false;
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
    if (this.revealText || this.busy) {
      return {
        ...base,
        movable: { free: false, color: undefined, dests: new Map() },
        draggable: { enabled: false },
        selectable: { enabled: false },
      };
    }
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
    if (ex.type === 'analyzedBlunder') {
      return {
        ...base,
        movable: { free: false, color: undefined, dests: new Map() },
        draggable: { enabled: false },
        selectable: { enabled: false },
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

  hintText = (): string | undefined => {
    const ex = this.exercise;
    if (!ex) return undefined;
    if (ex.type === 'analyzedBlunder')
      return 'One choice was played in the game. The other is the best move. Pick the best move.';
    if (ex.type === 'oneMoveBlunder')
      return this.step === 'first'
        ? this.blunderPrevention
          ? 'Play the candidate move shown above, then test the opponent’s strongest capture.'
          : 'Play the blunder move shown above, then look for the most valuable reply capture.'
        : this.blunderPrevention
          ? 'Find the opponent reply that wins the hanging material.'
          : 'Find the capture that wins the most material after that move.';
    if (ex.type === 'variationBlunder')
      return `Find a winning capture or mate for ${ex.prompt.kind === 'variationBlunder' ? colorLabel(ex.prompt.winningColor) : 'the side to move'}. Select its start and end square.`;
    const loose = this.looseSquares().length;
    return `There ${loose === 1 ? 'is' : 'are'} ${loose} undefended non-pawn piece${loose === 1 ? '' : 's'}.`;
  };

  solutionText = (answer?: HangingAnswer): string => {
    const ex = this.exercise;
    if (!ex) return 'Solution shown.';
    if (ex.type === 'analyzedBlunder') {
      const correctUci = answer?.kind === 'choice' ? answer.uci : undefined;
      const prompt = ex.prompt.kind === 'analyzedBlunder' ? ex.prompt : undefined;
      const correct = prompt?.choices.find(choice => choice.uci === correctUci);
      const played = prompt?.choices.find(choice => choice.uci === prompt.playedUci);
      const correctLabel = correct ? correct.san : correctUci;
      const playedLabel = played ? played.san : prompt?.playedUci;
      if (correctLabel && playedLabel && correctLabel !== playedLabel)
        return `Best move: ${correctLabel}. Played in game: ${playedLabel}.`;
      return correctLabel ? `Best move: ${correctLabel}.` : 'Solution shown.';
    }
    if (ex.type === 'oneMoveBlunder') {
      const ref = answer?.kind === 'moves' ? answer.moves[1] : undefined;
      return ref
        ? this.blunderPrevention
          ? `After ${ex.prompt.kind === 'oneMoveBlunder' ? ex.prompt.san : 'the move'}, ${ref} wins the hanging material.`
          : `Solution: after ${ex.prompt.kind === 'oneMoveBlunder' ? ex.prompt.san : 'the move'}, the refutation is ${ref}.`
        : `Solution: play ${ex.prompt.kind === 'oneMoveBlunder' ? ex.prompt.san : 'the move'}, then the best refutation.`;
    }
    if (ex.type === 'variationBlunder') {
      const squares = answer?.kind === 'squares' ? answer.squares : this.marks;
      return `Winning move: ${squares.join(' → ')}.`;
    }
    const squares = answer?.kind === 'squares' ? answer.squares : this.looseSquares();
    return `Undefended pieces: ${squares.join(', ') || 'none'}.`;
  };

  revealSolution = (
    text: string,
    nextExercise?: HangingExercise,
    pendingFinish = false,
    answer?: HangingAnswer,
  ) => {
    this.revealText = text;
    this.pendingNextExercise = nextExercise;
    this.pendingFinish = pendingFinish;
    if (!this.blunderPrevention) this.feedback = undefined;
    this.busy = false;
    this.applyRevealToBoard(answer);
    this.clearRevealTimer();
    if (!this.blunderPrevention) this.revealTimer = window.setTimeout(() => this.advanceAfterReveal(), 1200);
    this.redraw();
  };

  applyRevealToBoard = (answer?: HangingAnswer) => {
    const ex = this.exercise;
    if (!ex) return;
    if (ex.type === 'analyzedBlunder') {
      this.syncBoard();
      return;
    }
    if (ex.type === 'oneMoveBlunder') {
      if (answer?.kind === 'moves' && answer.moves[1]) {
        const ref = answer.moves[1];
        const from = ref.slice(0, 2) as Key;
        const to = ref.slice(2, 4) as Key;
        // Reset to the position after the blunder, then show the refutation.
        if (this.afterFirstFen) {
          this.chess = new Chess(this.afterFirstFen);
          const move = this.tryMove(from, to);
          if (move) this.lastMove = [move.from, move.to];
          else this.lastMove = [from, to];
        } else {
          this.lastMove = [from, to];
        }
        this.syncBoard();
      } else {
        this.syncBoard();
      }
      return;
    }
    const squares =
      answer?.kind === 'squares'
        ? answer.squares
        : ex.type === 'loosePieces'
          ? this.looseSquares()
          : this.marks;
    this.marks = squares as Key[];
    this.syncShapes();
  };

  advanceAfterReveal = () => {
    if (!this.revealText || !this.isActive) return;
    this.clearRevealTimer();
    const next = this.pendingNextExercise;
    const finish = this.pendingFinish;
    this.revealText = undefined;
    this.pendingNextExercise = undefined;
    this.pendingFinish = false;
    if (next) {
      this.beginExercise(next);
      this.redraw();
      return;
    }
    if (finish) {
      this.showFinished();
      void this.loadBests();
      this.redraw();
      return;
    }
    void this.load();
  };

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
    if (!ex || ex.type !== 'oneMoveBlunder' || this.busy || this.revealText) return;
    if (this.step === 'first') {
      const expected = this.expectedFirstMove();
      if (!expected || orig !== expected.from || dest !== expected.to) {
        this.feedback = {
          kind: 'danger',
          text: this.blunderPrevention
            ? `That candidate is not the blunder under review. Play ${
                ex.prompt.kind === 'oneMoveBlunder' ? ex.prompt.san : 'the shown move'
              } to test it.`
            : `Not the move from the exercise - play ${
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
      this.feedback = {
        kind: 'info',
        text: this.blunderPrevention
          ? 'Now test the opponent’s best reply to see whether the candidate hangs material.'
          : "Now play the opponent's best reply.",
      };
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
    if (!ex || ex.type === 'oneMoveBlunder' || ex.type === 'analyzedBlunder' || this.busy || this.revealText)
      return;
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
    if (!ex || this.busy || this.revealText) return;
    if (answer.kind === 'choice') this.selectedChoiceUci = answer.uci;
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
        this.streak += 1;
        playBoardSound('success');
        if (answer.kind === 'choice') this.correctChoiceUci = answer.uci;
        this.feedback = {
          kind: 'success',
          text:
            ex.type === 'analyzedBlunder'
              ? 'Correct — that was the best move.'
              : this.blunderPrevention
                ? 'Correct: this reply wins the hanging material.'
                : 'Correct!',
        };
        this.revealSolution(
          this.solutionText(answer),
          result.nextExercise,
          result.run.status === 'finished',
          answer,
        );
        return;
      }
      this.wrongAttempts = result.wrongAttempts ?? this.wrongAttempts + 1;
      playBoardSound('wrong');
      if (result.reveal) {
        this.streak = 0;
        if (result.answer?.kind === 'choice') this.correctChoiceUci = result.answer.uci;
        if (this.blunderPrevention) {
          this.feedback = {
            kind: 'danger',
            text:
              ex.type === 'analyzedBlunder'
                ? "Not quite. Here's the best move."
                : "No correct reply this time. Here's the move that wins the hanging material.",
          };
        }
        this.revealSolution(
          this.solutionText(result.answer),
          result.nextExercise,
          result.run.status === 'finished',
          result.answer,
        );
        return;
      }
      this.handleIncorrect();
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
    const limit = hangWrongLimit(ex.type);
    const remaining = Math.max(0, limit - this.wrongAttempts);
    const count = `Incorrect (${this.wrongAttempts}/${limit}).`;
    const tail =
      remaining > 0 ? ` ${remaining} ${remaining === 1 ? 'try' : 'tries'} left.` : ' No tries left.';
    if (ex.type === 'oneMoveBlunder') {
      this.feedback = {
        kind: 'danger',
        text: this.blunderPrevention
          ? `This reply does not win the hanging material. ${count}${tail}`
          : `${count}${tail}`,
      };
      this.chess = new Chess(this.afterFirstFen ?? ex.fen);
      this.step = 'reply';
      this.lastMove = undefined;
      this.syncBoard();
    } else if (ex.type === 'analyzedBlunder') {
      this.feedback = { kind: 'danger', text: `${count}${tail}` };
    } else {
      this.feedback = { kind: 'danger', text: `${count}${tail}` };
      this.syncShapes();
    }
  };

  // --- finishing -----------------------------------------------------------

  finishRun = async () => {
    if (this.finishing) return;
    this.finishing = true;
    this.stopTimer();
    this.clearRevealTimer();
    this.revealText = undefined;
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
      const result = await apiPost<HangingStartResult>(
        '/runs',
        this.blunderPrevention ? { mode: run.mode, activity: 'blunder-prevention' } : { mode: run.mode },
      );
      if (!this.isActive) return;
      page(
        this.blunderPrevention
          ? `/endpoint/blunder-prevention/run/${result.run.id}`
          : `/endpoint/hanging/run/${result.run.id}`,
      );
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
    } else if (event.key === 'Escape') {
      this.closeBests();
    } else if (event.key === 'Enter' && this.revealText) {
      event.preventDefault();
      this.advanceAfterReveal();
    }
  };

  // --- rendering -----------------------------------------------------------

  render = () =>
    layout(
      this.app,
      h('div', { hook: { destroy: this.destroy } }, [
        breadcrumbs([
          { label: 'Home', path: '/' },
          {
            label: this.blunderPrevention ? 'Blunder prevention' : "Don't hang your pieces",
            path: this.blunderPrevention ? '/endpoint/blunder-prevention' : '/endpoint/hanging',
          },
          { label: 'Run' },
        ]),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.run?.status === 'finished' && !this.revealText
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
        h(
          'h1.h4.mb-1',
          this.exercise
            ? this.blunderPrevention
              ? 'Blunder prevention'
              : HANG_EXERCISE_LABELS[this.exercise.type]
            : this.blunderPrevention
              ? 'Blunder prevention complete'
              : 'Run complete',
        ),
        this.exercise ? h('div.text-body-secondary.small', `Position ${this.exercise.position}`) : undefined,
      ]),
      h('div.d-flex.align-items-center.gap-3.flex-wrap', [
        h('span.badge.text-bg-primary.fs-6', `Score ${run.score}`),
        h(
          'span.badge.text-bg-secondary.fs-6',
          { attrs: { title: 'Consecutive correct answers' } },
          `Streak ${this.streak}`,
        ),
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
        this.renderHint(),
        this.feedback ? h(`div.alert.alert-${this.feedback.kind}.mt-3.mb-0`, this.feedback.text) : undefined,
        this.revealText ? this.renderReveal() : undefined,
        this.renderActions(),
      ]),
    );

  renderHint = () => {
    if (!this.hintShown || this.revealText) return undefined;
    const text = this.hintText();
    if (!text) return undefined;
    return h('div.alert.alert-secondary.mt-3.mb-0', text);
  };

  renderReveal = () =>
    h('div.alert.alert-info.mt-3.mb-0.d-flex.align-items-start.justify-content-between.gap-2', [
      h('div', [h('strong', 'Solution: '), this.revealText]),
      h(
        'button.btn.btn-sm.btn-outline-primary.flex-shrink-0',
        { attrs: { type: 'button' }, on: { click: () => this.advanceAfterReveal() } },
        'Next (Enter)',
      ),
    ]);

  renderActions = () => {
    if (this.revealText || !this.exercise) return undefined;
    return h('div.d-flex.flex-wrap.gap-2.mt-3', [
      h(
        'button.btn.btn-outline-secondary.btn-sm',
        {
          attrs: { type: 'button', ...(this.busy ? { disabled: 'disabled' } : {}) },
          on: {
            click: () => {
              this.hintShown = !this.hintShown;
              this.redraw();
            },
          },
        },
        this.hintShown ? 'Hide hint' : 'Hint',
      ),
      h(
        'span.text-body-secondary.small.align-self-center',
        `Wrong attempts: ${this.wrongAttempts}/${hangWrongLimit(this.exercise.type)}`,
      ),
    ]);
  };

  renderPrompt = () => {
    const ex = this.exercise;
    if (!ex) return undefined;
    const prompt = ex.prompt;
    if (prompt.kind === 'analyzedBlunder')
      return h('div.mb-2', [
        h('p.mb-2', 'One of these moves was played in your game. The other is the best move.'),
        h('p.fw-semibold.mb-2', 'Which move is correct?'),
        this.renderChoiceButtons(prompt.choices),
      ]);
    if (prompt.kind === 'oneMoveBlunder')
      return this.blunderPrevention
        ? h('p.mb-2', [
            'Test the candidate move ',
            h('span.badge.text-bg-warning', prompt.san),
            ': play it, then find the opponent’s best reply that wins the hanging material.',
          ])
        : h('p.mb-2', [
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

  renderChoiceButtons = (choices: { uci: string; san: string }[]) => {
    const answered = !!this.revealText || this.busy;
    return h(
      'div.d-grid.gap-2',
      choices.map(choice => {
        const selected = this.selectedChoiceUci === choice.uci;
        const correct = this.correctChoiceUci === choice.uci;
        const revealed = !!this.revealText;
        const showCorrect = revealed && correct;
        const showWrong = revealed && selected && !correct;
        const cls = showCorrect
          ? 'btn-success'
          : showWrong
            ? 'btn-danger'
            : selected && !revealed
              ? 'btn-primary'
              : 'btn-outline-primary';
        return h(
          'button.btn.btn-lg.text-start',
          {
            key: choice.uci,
            class: { [cls]: true },
            attrs: {
              type: 'button',
              ...(answered ? { disabled: 'disabled' } : {}),
              'data-choice-uci': choice.uci,
            },
            on: {
              click: () => {
                if (this.busy || this.revealText) return;
                void this.submitAnswer({ kind: 'choice', uci: choice.uci });
              },
            },
          },
          [
            h('span.fw-semibold', choice.san),
            showCorrect ? h('span.ms-2.small', '(best move)') : undefined,
            showWrong ? h('span.ms-2.small', '(your choice)') : undefined,
          ],
        );
      }),
    );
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
      h('h1.h3', this.blunderPrevention ? 'Blunder prevention complete' : 'Run complete'),
      h('div.row.mb-4', [
        statCard('Score', String(run.score), 'col-md-4'),
        statCard('Solved', String(run.solved), 'col-md-4'),
        statCard('Mode', run.mode === 'timed' ? 'Timed' : 'Untimed', 'col-md-4'),
      ]),
      this.isNewBest() ? h('div.alert.alert-success', 'New personal best!') : undefined,
      h('h2.h5', this.blunderPrevention ? 'Exercise result' : 'By exercise type'),
      table(
        ['Exercise', 'Solved', 'Wrong'],
        run.byType
          .filter(stat => !this.blunderPrevention || stat.type === 'oneMoveBlunder')
          .map(stat => [HANG_EXERCISE_LABELS[stat.type], String(stat.solved), String(stat.wrong)]),
        true,
      ),
      h('div.d-flex.flex-wrap.gap-2', [
        h(
          'button.btn.btn-primary',
          {
            attrs: { type: 'button', ...(this.busy ? { disabled: 'disabled' } : {}) },
            on: { click: this.playAgain },
          },
          this.blunderPrevention ? 'Try another blunder' : 'Play again',
        ),
        h(
          'a.btn.btn-outline-secondary',
          {
            attrs: href(this.blunderPrevention ? '/endpoint/blunder-prevention' : '/endpoint/hanging'),
          },
          'Back to setup',
        ),
      ]),
    ]);
  };
}
