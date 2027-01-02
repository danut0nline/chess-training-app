import { h, type VNode } from 'snabbdom';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import { apiUrl } from '../auth';
import { turnIndicator } from '../view/turnIndicator';
import { boardAppearanceStyle } from '../board/themes';
import { playBoardSound, setSoundEnabled } from '../board/sounds';
import { PuzzleSession, type PuzzleSolutionPly } from '../puzzle/session';
import { formatDuration, themeLabel } from '../woodpecker/util';
import { COMPLETE_CALCULATION_MOVE_MS } from '../../shared/woodpecker';
import type { LichessSubmissionSummary } from '../../shared/lichess';
import type { PuzzleRunItem } from '../../shared/puzzle';
import { RUN_TIMER_COUNTDOWN_MS, RUN_TIMER_TICK_MS, RunTimer, setTimerText } from './runTimer';
import { BoardSettingsCore } from './boardSettings';
import { errorMessage } from '../util';
import {
  BLIND_HIDDEN_PLIES_KEY,
  MAX_BLIND_HIDDEN_PLIES,
  PROMOTION_PIECES,
  loadBlindHiddenPlies,
  loadPuzzleAutoNext,
  savePuzzleAutoNext,
} from '../puzzle/ui';
import { positionHint } from '../puzzle/positionHint';
import { BlindSquareControls } from '../view/blindSquareControls';
import { syncAttemptExtras } from './attemptSync';
import { StockfishEngine, STOCKFISH_NAME } from '../chesscom/engine';
import { buildPlans } from '../../shared/positionPlans';
import type { PositionPlan } from '../../shared/positionPlans';

const shuffle = <T>(items: T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

export type RunPhase = 'playing' | 'choice' | 'practice' | 'solution';

export const SOLUTION_PLAYBACK_DELAY_MS = 650;
const BOARD_MOVE_FEEDBACK_MS = 300;
const BOARD_ANIMATION_MS = 200;

export interface RunFeedback {
  kind: 'success' | 'danger' | 'info';
  text: string;
}

/**
 * Shared machinery for the puzzle run pages (solve, daily plan, Woodpecker and
 * review): board lifecycle, run clock, pause/resume, move handling, promotion
 * picker, blind-tactics controls and Lichess submission status.
 *
 * Pages keep their own data loading, endpoint calls, attempt submission and
 * mode-specific rules; everything else lives here.
 */
export abstract class PuzzleRunCore extends BoardSettingsCore {
  readonly app: App;

  session?: PuzzleSession;
  board?: Api;
  boardEl?: HTMLElement;
  promotionOverlayEl?: HTMLElement;
  boardOrientation?: 'white' | 'black';
  keyboardSquare?: Key;
  keyboardMoveFrom?: Key;
  annotationMode?: 'arrow' | 'circle';
  annotationFrom?: Key;
  drawnShapes: DrawShape[] = [];
  loading = false;
  timerEl?: HTMLElement;
  timer?: RunTimer;
  startedAt = 0;
  paused = false;
  pausedAt = 0;
  pausedMs = 0;
  timerWasRunning = false;
  moveDeadlineAt?: number;
  pausedMoveRemainingMs?: number;
  phase: RunPhase = 'playing';
  pendingPromotion?: { from: string; to: string };
  practiceSolved = false;
  showPuzzleRatingThemes = false;
  hintShown = false;
  autoNextEnabled = loadPuzzleAutoNext();
  solutionLine?: PuzzleSolutionPly[];
  private solutionPlaybackTimer?: ReturnType<typeof setTimeout>;
  private solutionPlaybackId = 0;
  feedback?: RunFeedback;
  attemptSent = false;
  pendingAttempt?: Promise<boolean>;
  submissions?: LichessSubmissionSummary;
  syncing = false;
  finishing = false;
  error?: string;
  isActive = true;
  private boardTransitionTimer?: ReturnType<typeof setTimeout>;
  plans?: PositionPlan[];
  plansLoading = false;
  plansError?: string;
  selectedPlan = 0;
  private plansEngine?: StockfishEngine;
  private plansRequestId = 0;
  private boardTransitionActive = false;
  private boardPositionOverride?: string;
  private boardLastMoveOverride?: [Key, Key];
  private setupAnimationSession?: PuzzleSession;
  private attemptInFlight = false;
  private attemptRecordingFailed = false;
  private autoRetryTimer?: ReturnType<typeof setTimeout>;

  blindFrozenFen?: string;
  blindStartTurn?: 'w' | 'b';
  blindStartMoveNumber = 1;
  blindInitialMoves: string[] = [];
  blindSelectedFrom?: string;
  blindLegalDests: string[] = [];
  blindSquareControls = new BlindSquareControls();
  blindRevealed = false;
  blindHiddenPlies = loadBlindHiddenPlies();
  blindActiveHiddenPlies = this.blindHiddenPlies;
  blindGameLoading = false;
  blindGameError?: string;
  blindGameRequestId = 0;

  constructor(app: App) {
    super();
    this.app = app;
    setSoundEnabled(this.soundOn);
  }

  redraw = () => {
    if (this.isActive) this.app.redraw(this.render());
  };

  destroy = () => {
    this.isActive = false;
    this.stopSolutionPlayback();
    this.clearAutoRetry();
    this.clearBoardTransition(false);
    this.stopTimer();
    this.stopBoardResize();
    this.clearPlans();
  };

  protected clearPlans = () => {
    this.plansRequestId++;
    this.plansEngine?.destroy();
    this.plansEngine = undefined;
    this.plans = undefined;
    this.plansLoading = false;
    this.plansError = undefined;
    this.selectedPlan = 0;
  };

  private stopSolutionPlayback = () => {
    if (this.solutionPlaybackTimer !== undefined) clearTimeout(this.solutionPlaybackTimer);
    this.solutionPlaybackTimer = undefined;
    this.solutionPlaybackId++;
  };

  private clearAutoRetry = () => {
    if (this.autoRetryTimer !== undefined) clearTimeout(this.autoRetryTimer);
    this.autoRetryTimer = undefined;
  };

  private playSolution = (startFen: string, line: PuzzleSolutionPly[]) => {
    this.stopSolutionPlayback();
    const board = this.board;
    if (!board || !this.isActive) return;
    const playbackId = this.solutionPlaybackId;
    const setPosition = (fen: string, lastMove: [Key, Key] | []) =>
      board.set({
        fen,
        turnColor: fen.split(' ')[1] === 'w' ? 'white' : 'black',
        lastMove,
        movable: { color: undefined, dests: new Map() },
      });

    setPosition(startFen, []);
    let index = 0;
    const playNext = () => {
      this.solutionPlaybackTimer = undefined;
      if (!this.isActive || this.solutionPlaybackId !== playbackId || this.board !== board) return;
      const ply = line[index++];
      if (!ply) return;
      setPosition(ply.fen, [ply.from as Key, ply.to as Key]);
      if (index < line.length) this.solutionPlaybackTimer = setTimeout(playNext, SOLUTION_PLAYBACK_DELAY_MS);
    };
    if (line.length) this.solutionPlaybackTimer = setTimeout(playNext, SOLUTION_PLAYBACK_DELAY_MS);
  };

  abstract render(): VNode;

  protected abstract load(): Promise<void>;

  abstract isCompleteCalculation(): boolean;

  protected abstract currentPuzzle(): PuzzleRunItem | undefined;

  /** Sends one attempt to the page's endpoint and folds the response back into its state. */
  protected abstract submitAttempt(
    puzzle: PuzzleRunItem,
    result: 'solved' | 'failed',
    durationMs: number,
  ): Promise<void>;

  protected abstract fetchSubmissions(): Promise<LichessSubmissionSummary | undefined>;

  protected abstract retrySubmissionSync(): Promise<LichessSubmissionSummary | undefined>;

  protected abstract renderHeader(): VNode | undefined;

  protected abstract renderActions(): VNode | undefined;

  protected abstract puzzleTitle(): string;

  // --- mode hooks ----------------------------------------------------------

  protected isBlind(): boolean {
    return false;
  }

  protected isHangingPuzzle(): boolean {
    return false;
  }

  protected hasBoardPosition(): boolean {
    return Boolean(this.session);
  }

  protected puzzleBadge(): VNode | undefined {
    return undefined;
  }

  protected showRatingThemesToggle(): boolean {
    return Boolean(this.currentPuzzle());
  }

  promptText(): string {
    if (this.isCompleteCalculation() && this.phase === 'playing') {
      if (this.session && this.session.userMovesPlayed > 0)
        return 'Complete calculation: 3 seconds per move.';
      return 'Complete calculation: unlimited time before your first move.';
    }
    return 'Find the best move for the side to move.';
  }

  protected wrongMoveText(): string {
    return 'Wrong move - puzzle failed. It has been added to your review queue.';
  }

  protected timeoutFeedbackText(): string {
    return 'Time expired - puzzle failed. It has been added to your review queue.';
  }

  protected practiceSolvedText(): string {
    return 'Solved in practice - not counted in the plan.';
  }

  protected retryFeedbackText(): string {
    return 'Retry mode - this will not be counted in the plan.';
  }

  protected blindHiddenPliesTitle(): string {
    return 'How many plies should be hidden? (Updates next Tactic)';
  }

  protected blindHiddenPliesHelp(): string {
    return `The next puzzle will begin ${this.blindHiddenPlies} plies before its tactical position.`;
  }

  // --- run clock -----------------------------------------------------------

  togglePuzzleRatingThemes = () => {
    this.showPuzzleRatingThemes = !this.showPuzzleRatingThemes;
    this.redraw();
  };

  private hasHangingPuzzle = (): boolean => this.isHangingPuzzle();

  protected hasPlans = (): boolean =>
    Boolean(this.plans?.length) || this.plansLoading || Boolean(this.plansError);

  protected activePlanShapes = (): DrawShape[] => {
    const plan = this.plans?.[this.selectedPlan];
    if (!plan) return [];
    return plan.arrows.map(a => ({ orig: a.orig as Key, dest: a.dest as Key, brush: a.brush }));
  };

  selectPlan = (index: number) => {
    this.selectedPlan = index;
    this.redraw();
    this.syncBoard();
  };

  private canDrawOnBoard = (): boolean =>
    Boolean(
      this.currentPuzzle() && !this.hasHangingPuzzle() && !this.isBlind() && !this.isCompleteCalculation(),
    );

  private canShowHint = (): boolean =>
    this.canDrawOnBoard() &&
    !this.paused &&
    !this.loading &&
    !this.attemptInFlight &&
    ((this.phase === 'playing' && !this.attemptSent) || (this.phase === 'practice' && !this.practiceSolved));

  private canMoveOnBoard = (): boolean =>
    !this.paused &&
    !this.loading &&
    !this.attemptInFlight &&
    !this.boardTransitionActive &&
    !this.annotationMode &&
    (this.phase === 'playing' ? !this.attemptSent : this.phase === 'practice' && !this.practiceSolved);

  private freezeBoard = () =>
    this.board?.set({
      movable: { color: undefined, dests: new Map() },
      draggable: { enabled: false },
    });

  setAutoNext = (event: Event) => {
    this.autoNextEnabled = (event.target as HTMLInputElement).checked;
    savePuzzleAutoNext(this.autoNextEnabled);
    this.redraw();
  };

  flipBoard = () => {
    if (!this.session || this.hasHangingPuzzle()) return;
    const orientation = this.boardOrientation ?? this.session.orientation();
    this.boardOrientation = orientation === 'white' ? 'black' : 'white';
    this.syncBoard();
    this.redraw();
  };

  toggleHint = async () => {
    if (!this.canShowHint() || !this.session) return;
    if (this.hintShown) {
      this.hintShown = false;
      this.board?.selectSquare(null);
      this.redraw();
      return;
    }

    const session = this.session;
    const nextMove = session.nextUserMove();
    if (!nextMove) return;
    if (this.phase === 'playing') {
      const pending = this.postAttempt('failed');
      this.pendingAttempt = pending;
      if (!(await pending) || !this.isActive || this.session !== session) return;
      this.phase = 'practice';
      this.syncBoard();
    }
    this.feedback = {
      kind: 'info',
      text: 'Hint shown. Continue in uncounted practice.',
    };
    this.hintShown = true;
    this.board?.selectSquare(nextMove.from as Key, true);
    this.redraw();
  };

  setAnnotationMode = (mode: 'arrow' | 'circle') => {
    if (!this.canDrawOnBoard() || this.paused || this.loading || this.attemptInFlight) return;
    this.annotationMode = this.annotationMode === mode ? undefined : mode;
    this.annotationFrom = undefined;
    this.syncBoard();
    this.redraw();
  };

  clearAnnotations = () => {
    this.drawnShapes = [];
    this.board?.selectSquare(null);
    this.board?.setShapes([]);
    this.annotationMode = undefined;
    this.annotationFrom = undefined;
    this.syncBoard();
    this.redraw();
  };

  private onBoardSelect = (square: Key) => {
    if (!this.annotationMode || !this.canDrawOnBoard()) return;
    if (this.annotationMode === 'circle') {
      this.drawnShapes = [...this.drawnShapes, { orig: square, brush: 'blue' }];
      this.annotationMode = undefined;
    } else if (!this.annotationFrom) this.annotationFrom = square;
    else if (this.annotationFrom !== square) {
      this.drawnShapes = [...this.drawnShapes, { orig: this.annotationFrom, dest: square, brush: 'blue' }];
      this.annotationMode = undefined;
      this.annotationFrom = undefined;
    } else this.annotationFrom = undefined;
    this.board?.setShapes(this.drawnShapes);
    this.syncBoard();
    this.redraw();
  };

  private onBoardKeydown = (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    const board = this.board;
    const session = this.session;
    if (!board || !session || keyEvent.altKey || keyEvent.ctrlKey || keyEvent.metaKey) return;
    if (keyEvent.key === 'Escape') {
      this.keyboardMoveFrom = undefined;
      this.annotationMode = undefined;
      this.annotationFrom = undefined;
      board.set({ selected: undefined });
      this.syncBoard();
      this.redraw();
      keyEvent.preventDefault();
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(keyEvent.key)) return;
    keyEvent.preventDefault();

    const orientation = this.boardOrientation ?? session.orientation();
    const current =
      this.keyboardSquare ?? (session.legalMoves()[0]?.from as Key | undefined) ?? ('e4' as Key);
    const file = current.charCodeAt(0) - 97;
    const rank = Number(current[1]) - 1;
    const fileDelta =
      keyEvent.key === 'ArrowRight'
        ? orientation === 'white'
          ? 1
          : -1
        : keyEvent.key === 'ArrowLeft'
          ? orientation === 'white'
            ? -1
            : 1
          : 0;
    const rankDelta =
      keyEvent.key === 'ArrowUp'
        ? orientation === 'white'
          ? 1
          : -1
        : keyEvent.key === 'ArrowDown'
          ? orientation === 'white'
            ? -1
            : 1
          : 0;
    if (fileDelta || rankDelta) {
      this.keyboardSquare =
        `${String.fromCharCode(97 + Math.max(0, Math.min(7, file + fileDelta)))}${Math.max(0, Math.min(7, rank + rankDelta)) + 1}` as Key;
      board.set({ selected: this.keyboardSquare });
      this.redraw();
      return;
    }

    const square = this.keyboardSquare ?? current;
    if (this.annotationMode) {
      this.onBoardSelect(square);
      return;
    }
    if (!this.canMoveOnBoard()) return;
    if (
      this.keyboardMoveFrom &&
      session.legalMoves().some(move => move.from === this.keyboardMoveFrom && move.to === square)
    ) {
      const from = this.keyboardMoveFrom;
      this.keyboardMoveFrom = undefined;
      board.set({ selected: undefined });
      this.onMove(from, square);
      return;
    }
    this.keyboardMoveFrom = session.legalMoves().some(move => move.from === square) ? square : undefined;
    board.set({ selected: square });
    this.redraw();
  };

  private renderAutoNextControl = (): VNode | undefined => {
    if (!this.currentPuzzle() || this.hasHangingPuzzle()) return undefined;
    return h('label.form-check.form-switch.mt-2', [
      h('input.form-check-input', {
        attrs: {
          type: 'checkbox',
          ...(this.autoNextEnabled ? { checked: 'checked' } : {}),
          'aria-label': 'Automatically go to the next puzzle after a counted success',
        },
        on: { change: this.setAutoNext },
      }),
      h('span.form-check-label', 'Automatically go to the next puzzle'),
    ]);
  };

  protected hintInBoardControls = (): boolean => true;

  protected renderHintAction = (small = false): VNode | undefined =>
    this.canShowHint()
      ? h(
          small ? 'button.btn.btn-sm.btn-outline-secondary' : 'button.btn.btn-outline-secondary',
          {
            attrs: {
              type: 'button',
              'aria-pressed': this.hintShown ? 'true' : 'false',
            },
            on: { click: this.toggleHint },
          },
          this.hintShown ? 'Hide hint' : 'Hint',
        )
      : undefined;

  private renderBoardControls = (): VNode | undefined => {
    const puzzle = this.currentPuzzle();
    if (!puzzle || this.paused || this.loading || this.isBlind()) return undefined;
    const canDraw = this.canDrawOnBoard();
    return h('div.d-flex.flex-wrap.align-items-center.gap-2.mt-2', [
      !this.hasHangingPuzzle()
        ? h(
            'button.btn.btn-sm.btn-outline-secondary',
            {
              attrs: { type: 'button', 'aria-label': 'Flip board' },
              on: { click: this.flipBoard },
            },
            'Flip board',
          )
        : undefined,
      this.hintInBoardControls() ? this.renderHintAction() : undefined,
      canDraw
        ? h(
            'button.btn.btn-sm.btn-outline-secondary',
            {
              attrs: {
                type: 'button',
                'aria-pressed': this.annotationMode === 'arrow' ? 'true' : 'false',
              },
              on: { click: () => this.setAnnotationMode('arrow') },
            },
            this.annotationMode === 'arrow' && this.annotationFrom ? 'Select arrow end' : 'Draw arrow',
          )
        : undefined,
      canDraw
        ? h(
            'button.btn.btn-sm.btn-outline-secondary',
            {
              attrs: {
                type: 'button',
                'aria-pressed': this.annotationMode === 'circle' ? 'true' : 'false',
              },
              on: { click: () => this.setAnnotationMode('circle') },
            },
            'Circle square',
          )
        : undefined,
      canDraw && this.drawnShapes.length
        ? h(
            'button.btn.btn-sm.btn-outline-secondary',
            { attrs: { type: 'button' }, on: { click: this.clearAnnotations } },
            'Clear drawings',
          )
        : undefined,
      this.renderAutoNextControl(),
      h(
        'span.visually-hidden',
        { attrs: { 'aria-live': 'polite' } },
        this.keyboardSquare
          ? `Keyboard square ${this.keyboardSquare}${this.keyboardMoveFrom ? `; selected ${this.keyboardMoveFrom}` : ''}`
          : '',
      ),
      canDraw
        ? h(
            'span.text-body-secondary.small',
            'Right-click or Shift+drag to draw; use Circle square or Draw arrow for touch and keyboard.',
          )
        : undefined,
    ]);
  };

  private renderUnrecordedAttemptActions = (): VNode =>
    h(
      'button.btn.btn-outline-danger',
      {
        attrs: { type: 'button' },
        on: { click: this.nextPuzzle },
      },
      'Continue without saving result',
    );

  elapsedMs = (): number => {
    const end = this.paused ? this.pausedAt : Date.now();
    return Math.min(Math.max(0, end - this.startedAt - this.pausedMs), 60 * 60 * 1000);
  };

  timerDisplayText = (): string => {
    if (this.isCompleteCalculation()) {
      if (this.pausedMoveRemainingMs !== undefined)
        return `${(this.pausedMoveRemainingMs / 1000).toFixed(1)}s`;
      if (this.moveDeadlineAt !== undefined) {
        const remaining = Math.max(0, this.moveDeadlineAt - Date.now());
        return `${(remaining / 1000).toFixed(1)}s`;
      }
      if (this.session && this.session.userMovesPlayed === 0 && !this.attemptSent) return '∞';
    }
    return formatDuration(this.elapsedMs());
  };

  updateTimerText = () => {
    setTimerText(this.timerEl, this.timerDisplayText());
  };

  startMoveCountdown = () => {
    this.moveDeadlineAt = Date.now() + COMPLETE_CALCULATION_MOVE_MS;
    this.pausedMoveRemainingMs = undefined;
    this.updateTimerText();
    // Switch to the fast cadence right away so the tenths never go stale.
    this.timer?.restart();
  };

  checkMoveTimeout = (): boolean => {
    if (
      !this.isCompleteCalculation() ||
      this.phase !== 'playing' ||
      this.attemptSent ||
      this.paused ||
      this.boardTransitionActive ||
      this.moveDeadlineAt === undefined
    )
      return false;
    if (Date.now() < this.moveDeadlineAt) return false;
    void this.handleTimeout();
    return true;
  };

  handleTimeout = async () => {
    if (this.phase !== 'playing' || this.attemptSent || this.pendingAttempt) return;
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.pendingPromotion = undefined;
    this.phase = 'choice';
    this.feedback = { kind: 'danger', text: this.timeoutFeedbackText() };
    this.freezeBoard();
    playBoardSound('wrong');
    this.updateTimerText();
    this.redraw();
    const pending = this.postAttempt('failed');
    this.pendingAttempt = pending;
    await pending;
  };

  startTimer = () => {
    if (!this.isActive) return;
    this.stopTimer();
    this.updateTimerText();
    this.timer = new RunTimer({
      tick: () => {
        if (this.attemptSent || this.paused) return false;
        if (this.timerEl && !this.checkMoveTimeout()) this.updateTimerText();
        return !this.attemptSent && !this.paused;
      },
      delay: () => (this.moveDeadlineAt !== undefined ? RUN_TIMER_COUNTDOWN_MS : RUN_TIMER_TICK_MS),
    });
    this.timer.start();
  };

  stopTimer = () => {
    this.timer?.stop();
    this.timer = undefined;
  };

  // --- pause / resume ------------------------------------------------------

  canPause = (): boolean =>
    !this.attemptSent && (this.phase === 'playing' || (this.phase === 'practice' && !this.practiceSolved));

  pause = () => {
    if (this.paused || !this.canPause()) return;
    this.clearAutoRetry();
    this.clearBoardTransition();
    this.paused = true;
    this.pausedAt = Date.now();
    this.timerWasRunning = Boolean(this.timer);
    this.stopTimer();
    if (this.moveDeadlineAt !== undefined) {
      this.pausedMoveRemainingMs = Math.max(0, this.moveDeadlineAt - this.pausedAt);
      this.moveDeadlineAt = undefined;
    }
    this.pendingPromotion = undefined;
    this.updateTimerText();
    this.freezeBoard();
    this.redraw();
  };

  resume = () => {
    if (!this.paused) return;
    const now = Date.now();
    this.pausedMs += Math.max(0, now - this.pausedAt);
    this.paused = false;
    this.pausedAt = 0;
    if (this.pausedMoveRemainingMs !== undefined) {
      this.moveDeadlineAt = now + this.pausedMoveRemainingMs;
      this.pausedMoveRemainingMs = undefined;
    }
    this.syncBoard();
    if (this.timerWasRunning) this.startTimer();
    this.timerWasRunning = false;
    this.updateTimerText();
    this.checkMoveTimeout();
    this.redraw();
  };

  togglePause = () => {
    if (this.paused) this.resume();
    else this.pause();
  };

  // --- board lifecycle -----------------------------------------------------

  private canAnimateSetup = (session: PuzzleSession): boolean =>
    Boolean(session.setupMove && !this.isBlind() && !this.isCompleteCalculation() && !this.isHangingPuzzle());

  private scheduleBoardTransition = (delay: number, callback: () => void, session = this.session) => {
    if (this.boardTransitionTimer !== undefined) clearTimeout(this.boardTransitionTimer);
    this.boardTransitionTimer = setTimeout(() => {
      this.boardTransitionTimer = undefined;
      if (!this.isActive || !this.board || this.session !== session) return;
      callback();
    }, delay);
  };

  private clearBoardTransition = (restore = true) => {
    if (this.boardTransitionTimer !== undefined) clearTimeout(this.boardTransitionTimer);
    this.boardTransitionTimer = undefined;
    this.boardTransitionActive = false;
    this.boardPositionOverride = undefined;
    this.boardLastMoveOverride = undefined;
    if (restore && this.board && this.session) this.board.set(this.boardConfig());
  };

  private animateSetupPosition = (session: PuzzleSession) => {
    this.setupAnimationSession = session;
    this.boardTransitionActive = true;
    this.boardPositionOverride = session.initialFen;
    this.boardLastMoveOverride = undefined;
    if (this.board) this.board.set(this.boardConfig());
    else if (this.boardEl) this.board = Chessground(this.boardEl, this.boardConfig());
    this.scheduleBoardTransition(
      50,
      () => {
        this.boardPositionOverride = undefined;
        this.board?.set(this.boardConfig());
        this.scheduleBoardTransition(
          BOARD_ANIMATION_MS,
          () => {
            this.boardTransitionActive = false;
            this.board?.set(this.boardConfig());
          },
          session,
        );
      },
      session,
    );
  };

  private clearInteractionState = () => {
    this.hintShown = false;
    this.keyboardSquare = undefined;
    this.keyboardMoveFrom = undefined;
    this.annotationMode = undefined;
    this.annotationFrom = undefined;
    this.drawnShapes = [];
    this.board?.setShapes([]);
    this.board?.setAutoShapes([]);
  };

  syncBoard(): void {
    if (!this.hasBoardPosition()) return;
    const session = this.session;
    if (!session) {
      if (this.board) this.board.set(this.boardConfig());
      else if (this.boardEl) this.board = Chessground(this.boardEl, this.boardConfig());
      return;
    }
    if (this.board) {
      if (this.setupAnimationSession !== session && this.canAnimateSetup(session))
        this.animateSetupPosition(session);
      else this.board.set(this.boardConfig());
    } else if (this.boardEl) {
      if (this.canAnimateSetup(session)) this.animateSetupPosition(session);
      else {
        this.setupAnimationSession = session;
        this.board = Chessground(this.boardEl, this.boardConfig());
      }
    }
  }

  boardConfig(): Config {
    const session = this.session!;
    const frozen = this.isBlind() && !this.blindRevealed;
    const fen =
      this.boardPositionOverride ??
      (frozen ? this.blindFrozenFen! : this.isBlind() ? session.solutionFen() : session.fen());
    const canMove = this.canMoveOnBoard();
    const canDraw = this.canDrawOnBoard();
    const planShapes = this.activePlanShapes();
    const shapes = planShapes.length ? planShapes : this.drawnShapes;
    return {
      fen,
      orientation: this.boardOrientation ?? session.orientation(),
      turnColor: fen.split(' ')[1] === 'w' ? 'white' : 'black',
      movable: {
        color: this.isBlind() || !canMove ? undefined : fen.split(' ')[1] === 'w' ? 'white' : 'black',
        free: false,
        dests: (this.isBlind() || !canMove ? new Map() : session.dests()) as Dests,
        events: { after: (orig, dest) => this.onMove(orig, dest) },
      },
      lastMove:
        this.boardLastMoveOverride ??
        (!frozen && session.lastMove
          ? [session.lastMove.orig as Key, session.lastMove.dest as Key]
          : undefined),
      animation: { enabled: true, duration: 200 },
      highlight: { lastMove: true, check: true },
      draggable: { enabled: !this.isBlind() && canMove, showGhost: true },
      selectable: { enabled: true },
      events: { select: this.onBoardSelect },
      drawable: {
        enabled: canDraw && !this.annotationMode && !planShapes.length,
        visible: canDraw || planShapes.length > 0,
        shapes,
        onChange: shapes => {
          if (planShapes.length) return;
          this.drawnShapes = shapes;
        },
      },
    };
  }

  protected resetBlindState = (puzzleFen: string) => {
    this.blindInitialMoves = [];
    this.blindSelectedFrom = undefined;
    this.blindLegalDests = [];
    this.blindRevealed = false;
    this.blindGameError = undefined;
    this.blindGameLoading = this.isBlind();
    this.blindActiveHiddenPlies = this.blindHiddenPlies;
    this.setBlindBoardStart(puzzleFen);
  };

  /** Resets the clock and per-puzzle state, then starts the timer and board. */
  protected startPuzzleRun = () => {
    this.clearAutoRetry();
    this.stopSolutionPlayback();
    this.clearBoardTransition(false);
    this.clearInteractionState();
    this.startedAt = Date.now();
    this.paused = false;
    this.pausedAt = 0;
    this.pausedMs = 0;
    this.timerWasRunning = false;
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.phase = 'playing';
    this.pendingPromotion = undefined;
    this.practiceSolved = false;
    this.solutionLine = undefined;
    this.feedback = undefined;
    this.attemptSent = false;
    this.attemptInFlight = false;
    this.attemptRecordingFailed = false;
    this.pendingAttempt = undefined;
    if (this.isBlind()) this.updateTimerText();
    else this.startTimer();
    this.syncBoard();
    if (this.session?.lastMove) playBoardSound(this.session.lastMove.capture ? 'capture' : 'move');
  };

  // --- moves ---------------------------------------------------------------

  onMove(orig: Key, dest: Key): void {
    const session = this.session;
    if (
      !session ||
      this.pendingPromotion ||
      this.paused ||
      this.boardTransitionActive ||
      this.attemptInFlight
    )
      return;
    if (this.phase === 'choice' || this.phase === 'solution' || this.practiceSolved) return;
    if (this.phase === 'playing' && this.attemptSent) return;
    if (this.checkMoveTimeout()) return;
    if (session.needsPromotion(orig, dest)) {
      this.pendingPromotion = { from: orig, to: dest };
      this.board?.set({ movable: { dests: new Map() } });
      this.redraw();
      return;
    }
    this.applyMove(orig, dest);
  }

  applyMove = (from: string, to: string, promotion?: string) => {
    const session = this.session;
    if (!session) return;
    this.clearBoardTransition(false);
    this.clearInteractionState();
    const result = session.play(from, to, promotion);
    if (result === 'illegal') {
      this.syncBoard();
      return;
    }
    this.blindSelectedFrom = undefined;
    this.blindLegalDests = [];
    if (result === 'wrong') {
      this.showIncorrectMove(session);
      void this.handleWrong();
      return;
    }
    // Clear the previous move countdown before any opponent-reply animation.
    // A stale deadline can expire during the transition and falsely timeout a
    // move that was already played; the next countdown starts after the reply.
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    if (result === 'correct' && session.lastUserFen && session.lastOpponentFen && !this.isBlind())
      this.animateOpponentReply(session);
    else this.syncBoard();
    playBoardSound(session.lastUserMove?.capture ? 'capture' : 'move');
    if (this.phase === 'practice') {
      this.practiceSolved = result === 'solved';
      if (this.practiceSolved) {
        if (this.isBlind()) {
          this.blindRevealed = true;
          this.syncBoard();
        }
        this.feedback = { kind: 'success', text: this.practiceSolvedText() };
        this.freezeBoard();
        playBoardSound('success');
      }
    } else if (result === 'solved') this.finishSolved();
    else if (this.phase === 'playing' && this.isCompleteCalculation() && !this.boardTransitionActive)
      this.startMoveCountdown();
    this.redraw();
  };

  private showIncorrectMove = (session: PuzzleSession) => {
    if (this.isBlind() || !session.lastWrongFen || !session.lastWrongMove) {
      this.syncBoard();
      return;
    }
    this.boardTransitionActive = true;
    this.boardPositionOverride = session.lastWrongFen;
    this.boardLastMoveOverride = [session.lastWrongMove.orig as Key, session.lastWrongMove.dest as Key];
    this.board?.set(this.boardConfig());
    this.scheduleBoardTransition(
      BOARD_MOVE_FEEDBACK_MS,
      () => {
        this.boardTransitionActive = false;
        this.boardPositionOverride = undefined;
        this.boardLastMoveOverride = undefined;
        this.syncBoard();
      },
      session,
    );
  };

  private animateOpponentReply = (session: PuzzleSession) => {
    if (!session.lastUserFen || !session.lastUserMove) return;
    this.boardTransitionActive = true;
    this.boardPositionOverride = session.lastUserFen;
    this.boardLastMoveOverride = [session.lastUserMove.orig as Key, session.lastUserMove.dest as Key];
    this.board?.set(this.boardConfig());
    this.scheduleBoardTransition(
      BOARD_MOVE_FEEDBACK_MS,
      () => {
        this.boardTransitionActive = false;
        this.boardPositionOverride = undefined;
        this.boardLastMoveOverride = undefined;
        this.syncBoard();
        if (session.lastOpponentMove) playBoardSound(session.lastOpponentMove.capture ? 'capture' : 'move');
        if (this.phase === 'playing' && this.isCompleteCalculation()) this.startMoveCountdown();
      },
      session,
    );
  };

  handleWrong = async () => {
    playBoardSound('wrong');
    if (this.phase === 'practice') {
      if (this.isBlind()) {
        this.phase = 'choice';
        this.freezeBoard();
        this.feedback = {
          kind: 'info',
          text: 'Not the solution move - retry or show the solution.',
        };
      } else this.feedback = { kind: 'info', text: 'Not the solution move - try again (not counted).' };
      this.redraw();
      return;
    }
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.phase = 'choice';
    this.freezeBoard();
    this.feedback = { kind: 'danger', text: this.wrongMoveText() };
    this.redraw();
    const pending = this.postAttempt('failed');
    this.pendingAttempt = pending;
    await pending;
    if (
      !this.isActive ||
      this.paused ||
      this.phase !== 'choice' ||
      !this.attemptSent ||
      this.attemptRecordingFailed
    )
      return;
    this.scheduleAutoRetry();
  };

  finishSolved = async () => {
    const solvedMs = this.elapsedMs();
    if (this.isBlind()) {
      this.blindRevealed = true;
      this.solutionLine = this.session?.solutionLine() ?? [];
      this.syncBoard();
    }
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.feedback = { kind: 'success', text: `Solved in ${formatDuration(solvedMs)}.` };
    this.freezeBoard();
    playBoardSound('success');
    this.stopTimer();
    this.updateTimerText();
    const pending = this.postAttempt('solved', false);
    this.pendingAttempt = pending;
    const recorded = await pending;
    if (!this.isActive) return;
    if (!recorded) {
      this.phase = 'choice';
      this.freezeBoard();
      this.redraw();
      return;
    }
    if (this.autoNextEnabled) await this.nextPuzzle();
    else {
      this.phase = 'solution';
      this.freezeBoard();
      this.redraw();
    }
  };

  postAttempt = async (result: 'solved' | 'failed', redraw = true): Promise<boolean> => {
    const puzzle = this.currentPuzzle();
    if (this.attemptSent || this.attemptInFlight || !puzzle || !this.session) return false;
    this.attemptSent = true;
    this.attemptInFlight = true;
    this.freezeBoard();
    this.redraw();
    this.stopTimer();
    this.updateTimerText();
    const durationMs = this.elapsedMs();
    let recorded = false;
    try {
      await this.submitAttempt(puzzle, result, durationMs);
      if (!this.isActive) return false;
      recorded = true;
    } catch (err) {
      if (!this.isActive) return false;
      this.feedback = { kind: 'danger', text: errorMessage(err) };
      this.attemptRecordingFailed = true;
    } finally {
      this.attemptInFlight = false;
    }
    // Refresh submissions and ratings in the background; the local attempt is
    // recorded, so the next puzzle must not wait on supplementary requests.
    if (recorded) syncAttemptExtras(this.app.auth, this.loadSubmissions, this.redraw);
    if (redraw || !recorded) this.redraw();
    return recorded;
  };

  protected autoRetryText(): string {
    return `${this.wrongMoveText()} Try again.`;
  }

  private scheduleAutoRetry = () => {
    this.clearAutoRetry();
    const delay = this.boardTransitionActive ? BOARD_MOVE_FEEDBACK_MS : 0;
    if (this.boardTransitionActive) {
      // Take over the wrong-move reveal timer to avoid a double snap-back.
      if (this.boardTransitionTimer !== undefined) clearTimeout(this.boardTransitionTimer);
      this.boardTransitionTimer = undefined;
    }
    this.autoRetryTimer = setTimeout(() => {
      this.autoRetryTimer = undefined;
      if (
        !this.isActive ||
        this.paused ||
        this.phase !== 'choice' ||
        !this.attemptSent ||
        this.attemptRecordingFailed
      )
        return;
      this.autoRetryAfterWrong();
    }, delay);
  };

  private autoRetryAfterWrong = () => {
    const puzzle = this.currentPuzzle();
    if (!puzzle || this.paused || this.phase !== 'choice') return;
    this.clearBoardTransition(false);
    this.clearInteractionState();
    this.clearPlans();
    this.phase = 'practice';
    this.practiceSolved = false;
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.solutionLine = undefined;
    this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
    this.setupAnimationSession = this.session;
    this.boardOrientation = this.session.orientation();
    this.blindSelectedFrom = undefined;
    this.blindLegalDests = [];
    this.blindRevealed = false;
    this.feedback = { kind: 'danger', text: this.autoRetryText() };
    this.syncBoard();
    this.updateTimerText();
    this.redraw();
  };

  retry = () => {
    const puzzle = this.currentPuzzle();
    if (!puzzle || this.paused) return;
    this.clearAutoRetry();
    this.stopSolutionPlayback();
    this.clearBoardTransition(false);
    this.clearInteractionState();
    this.clearPlans();
    this.phase = 'practice';
    this.practiceSolved = false;
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.solutionLine = undefined;
    this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
    this.setupAnimationSession = this.session;
    this.boardOrientation = this.session.orientation();
    this.blindSelectedFrom = undefined;
    this.blindLegalDests = [];
    this.blindRevealed = false;
    this.feedback = { kind: 'info', text: this.retryFeedbackText() };
    this.syncBoard();
    this.updateTimerText();
    this.redraw();
  };

  showSolution = () => {
    const session = this.session;
    this.clearAutoRetry();
    this.stopSolutionPlayback();
    this.clearBoardTransition(false);
    this.clearInteractionState();
    this.clearPlans();
    this.stopTimer();
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.phase = 'solution';
    const line = session?.solutionLine() ?? [];
    this.solutionLine = line;
    if (this.isBlind()) this.blindRevealed = true;
    this.feedback = { kind: 'info', text: 'Solution shown.' };
    this.freezeBoard();
    if (session) this.playSolution(session.solutionStartFen(), line);
    this.redraw();
  };

  nextPuzzle = async () => {
    if (this.loading) return;
    this.clearAutoRetry();
    this.stopSolutionPlayback();
    this.clearBoardTransition(false);
    this.clearInteractionState();
    this.clearPlans();
    this.loading = true;
    this.freezeBoard();
    this.redraw();
    // Ensure a failed attempt is recorded before fetching the next puzzle.
    if (this.pendingAttempt) await this.pendingAttempt;
    if (!this.isActive) return;
    await this.load();
  };

  // --- promotion -----------------------------------------------------------

  choosePromotion = (role: string) => {
    if (this.paused || this.checkMoveTimeout()) return;
    const pending = this.pendingPromotion;
    this.pendingPromotion = undefined;
    if (!pending) return;
    // Remove the picker before applying the move so no stale choice pieces
    // can remain visible if move handling is interrupted.
    this.redraw();
    if (this.promotionOverlayEl) {
      this.promotionOverlayEl.remove();
      this.promotionOverlayEl = undefined;
    }
    this.applyMove(pending.from, pending.to, role);
    // Clear the promotion picker immediately, regardless of the move result.
    this.redraw();
  };

  cancelPromotion = () => {
    this.pendingPromotion = undefined;
    this.syncBoard();
    this.redraw();
  };

  // --- blind tactics -------------------------------------------------------

  setBlindBoardStart = (fen: string) => {
    const fields = fen.split(' ');
    this.blindFrozenFen = fen;
    this.blindStartTurn = fields[1] === 'b' ? 'b' : 'w';
    this.blindStartMoveNumber = Number(fields[5]) || 1;
  };

  setBlindHiddenPlies = (event: Event) => {
    const input = event.target as HTMLInputElement;
    if (!input.value.trim()) return;
    const parsed = Number(input.value);
    if (!Number.isFinite(parsed)) return;
    this.blindHiddenPlies = Math.max(0, Math.min(MAX_BLIND_HIDDEN_PLIES, Math.floor(parsed)));
    localStorage.setItem(BLIND_HIDDEN_PLIES_KEY, String(this.blindHiddenPlies));
    input.value = String(this.blindHiddenPlies);
    this.redraw();
  };

  clickBlindSquare = (square: string) => {
    const session = this.session;
    const playing = this.phase === 'playing' && !this.attemptSent;
    const practice = this.phase === 'practice' && !this.practiceSolved;
    if (
      !this.isBlind() ||
      !session ||
      this.paused ||
      this.loading ||
      this.blindGameLoading ||
      (!playing && !practice)
    )
      return;

    if (this.blindSelectedFrom && this.blindLegalDests.includes(square)) {
      const from = this.blindSelectedFrom;
      this.blindSelectedFrom = undefined;
      this.blindLegalDests = [];
      if (session.needsPromotion(from, square)) {
        this.pendingPromotion = { from, to: square };
        this.redraw();
        return;
      }
      this.applyMove(from, square);
      return;
    }

    if (this.blindSelectedFrom === square) {
      this.blindSelectedFrom = undefined;
      this.blindLegalDests = [];
      this.redraw();
      return;
    }

    const destinations = session
      .legalMoves()
      .filter(move => move.from === square)
      .map(move => move.to);
    if (destinations.length) {
      this.blindSelectedFrom = square;
      this.blindLegalDests = [...new Set(destinations)];
      this.feedback = undefined;
    } else {
      this.blindSelectedFrom = undefined;
      this.blindLegalDests = [];
    }
    this.redraw();
  };

  flipBlindBoard = () => {
    if (!this.isBlind() || !this.boardOrientation) return;
    this.boardOrientation = this.boardOrientation === 'white' ? 'black' : 'white';
    this.syncBoard();
    this.redraw();
  };

  giveUpPuzzle = async () => {
    if (
      this.phase !== 'playing' ||
      this.attemptSent ||
      this.pendingAttempt ||
      this.paused ||
      this.attemptInFlight
    )
      return;
    const session = this.session;
    this.stopSolutionPlayback();
    this.clearBoardTransition();
    this.clearPlans();
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.stopTimer();
    this.updateTimerText();
    this.phase = 'choice';
    this.feedback = {
      kind: 'danger',
      text: 'Saving failed attempt...',
    };
    this.syncBoard();
    this.redraw();
    const pending = this.postAttempt('failed', false);
    this.pendingAttempt = pending;
    const recorded = await pending;
    if (!recorded || !this.isActive) return;
    this.phase = 'solution';
    const line = session?.solutionLine() ?? [];
    this.solutionLine = line;
    this.feedback = {
      kind: 'danger',
      text: 'You gave up - puzzle failed. It has been added to your review queue.',
    };
    this.freezeBoard();
    if (session) this.playSolution(session.solutionStartFen(), line);
    this.redraw();
  };

  giveUpBlindPuzzle = async () => {
    if (!this.isBlind() || this.phase !== 'playing' || this.attemptSent || this.pendingAttempt) return;
    this.clearPlans();
    this.phase = 'choice';
    this.feedback = {
      kind: 'danger',
      text: 'You gave up - puzzle failed. It has been added to your review queue.',
    };
    this.freezeBoard();
    this.redraw();
    const pending = this.postAttempt('failed');
    this.pendingAttempt = pending;
    await pending;
  };

  showPlans = async () => {
    if (
      this.phase !== 'playing' ||
      this.attemptSent ||
      this.pendingAttempt ||
      this.paused ||
      this.attemptInFlight
    )
      return;
    const session = this.session;
    const puzzle = this.currentPuzzle();
    if (!session || !puzzle) return;
    const fen = this.isBlind() ? this.blindFrozenFen || session.fen() : session.fen();
    this.stopSolutionPlayback();
    this.clearBoardTransition(false);
    this.clearAutoRetry();
    this.clearInteractionState();
    this.clearPlans();
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.stopTimer();
    this.updateTimerText();
    this.solutionLine = undefined;
    this.phase = 'choice';
    this.feedback = { kind: 'danger', text: 'Saving failed attempt...' };
    this.freezeBoard();
    this.redraw();

    const pending = this.postAttempt('failed', false);
    this.pendingAttempt = pending;
    const recorded = await pending;
    if (!recorded || !this.isActive) return;

    this.phase = 'solution';
    if (this.isBlind()) {
      this.blindRevealed = true;
      this.boardPositionOverride = fen;
    }
    this.selectedPlan = 0;
    this.plans = undefined;
    this.plansError = undefined;
    this.plansLoading = true;
    this.feedback = {
      kind: 'danger',
      text: 'You gave up - puzzle failed. Showing engine plans (solution hidden).',
    };
    this.redraw();
    this.syncBoard();

    const requestId = ++this.plansRequestId;
    const engine = new StockfishEngine(`${import.meta.env.BASE_URL}stockfish/stockfish-19-lite-single.js`);
    this.plansEngine = engine;
    try {
      const lines = await engine.evaluateMultiPv(fen, 14, 3);
      if (!this.isActive || requestId !== this.plansRequestId) return;
      this.plans = shuffle(buildPlans(fen, lines, 3));
      if (!this.plans.length) this.plansError = 'No legal engine plans found for this position.';
    } catch (err) {
      if (!this.isActive || requestId !== this.plansRequestId) return;
      this.plansError = errorMessage(err);
    } finally {
      engine.destroy();
      if (this.plansEngine === engine) this.plansEngine = undefined;
      if (this.isActive && requestId === this.plansRequestId) {
        this.plansLoading = false;
        this.redraw();
        this.syncBoard();
      }
    }
  };

  // --- submission status ---------------------------------------------------

  loadSubmissions = async (redraw = true) => {
    try {
      const summary = await this.fetchSubmissions();
      if (!this.isActive) return;
      if (summary) {
        this.submissions = summary;
        if (redraw) this.redraw();
      }
    } catch {
      // Submission status is supplementary; never break the trainer over it.
    }
  };

  retrySubmissions = async () => {
    if (this.syncing) return;
    this.syncing = true;
    this.redraw();
    try {
      const summary = await this.retrySubmissionSync();
      if (!this.isActive) return;
      if (summary) this.submissions = summary;
    } catch (err) {
      if (!this.isActive) return;
      const message = errorMessage(err);
      this.submissions = {
        sent: this.submissions?.sent ?? 0,
        pending: this.submissions?.pending ?? 0,
        lastError: message,
        needsReconnect: this.submissions?.needsReconnect ?? false,
      };
    }
    this.syncing = false;
    this.redraw();
  };

  // --- shared rendering ----------------------------------------------------

  protected renderTurnIndicator(): VNode | undefined {
    return this.session ? turnIndicator(this.session.turn() === 'w' ? 'white' : 'black') : undefined;
  }

  renderBoard = (): VNode =>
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
          attrs: {
            tabindex: '0',
            role: 'group',
            'aria-label':
              'Chessboard. Use arrow keys to choose squares, Enter to select a piece and destination, and Escape to cancel.',
          },
          on: { keydown: this.onBoardKeydown },
          hook: {
            insert: vnode => {
              this.boardEl = vnode.elm as HTMLElement;
              if (this.hasBoardPosition()) this.syncBoard();
            },
            destroy: () => {
              this.stopSolutionPlayback();
              this.clearBoardTransition(false);
              this.stopTimer();
              this.board?.destroy();
              this.board = undefined;
              this.boardEl = undefined;
            },
          },
        }),
        this.renderBlindSquareControls(),
        this.renderPromotionOverlay(),
        this.renderBoardLoadingOverlay(),
        this.renderBoardExtraOverlay(),
        this.renderBoardPausedOverlay(),
        this.renderResizeHandle(),
      ],
    );

  protected renderBoardExtraOverlay = (): VNode | undefined => undefined;

  protected renderBoardLoadingOverlay = (): VNode | undefined =>
    this.loading || this.blindGameLoading
      ? h(
          'div.d-flex.align-items-center.justify-content-center',
          {
            attrs: {
              role: 'status',
              'aria-live': 'polite',
              style:
                'position: absolute; inset: 0; z-index: 14; background: rgba(0, 0, 0, 0.45); border-radius: var(--bs-border-radius);',
            },
          },
          h('div.d-flex.flex-column.align-items-center.gap-2.text-white', [
            h('div.spinner-border', { attrs: { 'aria-hidden': 'true' } }),
            h('span.fw-semibold', this.blindGameLoading ? 'Loading full game...' : 'Loading puzzle...'),
          ]),
        )
      : undefined;

  protected renderBoardPausedOverlay = (): VNode | undefined =>
    this.paused
      ? h(
          'div.d-flex.align-items-center.justify-content-center',
          {
            attrs: {
              style:
                'position: absolute; inset: 0; z-index: 11; background: rgba(0, 0, 0, 0.45); border-radius: var(--bs-border-radius);',
            },
          },
          h('span.text-white.fs-4.fw-semibold', 'Paused'),
        )
      : undefined;

  protected renderResizeHandle = (): VNode =>
    h('button.board-resize-handle', {
      attrs: {
        type: 'button',
        title: 'Drag to resize board',
        'aria-label': 'Resize board',
      },
      on: {
        mousedown: this.startBoardResize,
        touchstart: this.startBoardResize,
        keydown: this.resizeBoardKey,
      },
    });

  renderPuzzle = (): VNode => {
    const puzzle = this.currentPuzzle();
    return h('div.mt-4', [
      this.renderHeader(),
      h('div.d-flex.flex-wrap.gap-4.align-items-start', [
        h('div', { attrs: { style: 'max-width: 100%;' } }, [
          this.renderTurnIndicator(),
          this.isBlind() && !this.blindRevealed
            ? h(
                'p.text-body-secondary.small.mb-2',
                'Frozen board — follow the move list as the position changes.',
              )
            : undefined,
          this.renderBoard(),
          this.renderBoardControls(),
          this.renderBoardSettingsButton(),
          this.renderBoardSettings(),
        ]),
        h('div', { attrs: { style: 'flex: 1 1 280px; min-width: 280px; max-width: 100%;' } }, [
          h(
            'div.card.mb-3',
            h('div.card-body', [
              h('div.d-flex.justify-content-between.align-items-center.mb-2', [
                h('h3.card-title.mb-0', [this.puzzleTitle(), this.puzzleBadge()]),
                this.showRatingThemesToggle()
                  ? h(
                      'button.btn.btn-sm.btn-outline-secondary',
                      {
                        attrs: {
                          type: 'button',
                          'aria-expanded': this.showPuzzleRatingThemes ? 'true' : 'false',
                        },
                        on: { click: this.togglePuzzleRatingThemes },
                      },
                      this.showPuzzleRatingThemes ? 'Hide rating & themes' : 'Show rating & themes',
                    )
                  : undefined,
              ]),
              puzzle && this.showPuzzleRatingThemes
                ? h('div.mb-3', [
                    h('span.badge.text-bg-secondary.me-1', `Rating ${puzzle.rating}`),
                    ...puzzle.themes.map(t => h('span.badge.text-bg-secondary.me-1', themeLabel(t))),
                  ])
                : undefined,
              this.renderTimerSection(),
              this.renderFeedbackSection(),
              this.renderHintSection(),
              this.blindGameError
                ? h(
                    'div.alert.alert-warning',
                    `${this.blindGameError} The puzzle can still be played from its starting position.`,
                  )
                : undefined,
              this.isBlind() ? this.renderBlindMoveList() : undefined,
              this.renderSolutionSection(),
              this.renderPlansSection(),
              this.attemptInFlight
                ? undefined
                : this.attemptRecordingFailed
                  ? this.renderUnrecordedAttemptActions()
                  : this.isBlind()
                    ? this.renderBlindControls()
                    : this.renderActions(),
            ]),
          ),
        ]),
      ]),
    ]);
  };

  protected renderTimerSection = (): VNode =>
    h('div.display-6.mb-3', {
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

  protected renderHintComment = (): VNode | undefined => {
    const comment = this.currentPuzzle()?.comment;
    if (!comment) return undefined;
    const show =
      this.phase === 'solution' ||
      (this.phase === 'practice' && (this.practiceSolved || Boolean(this.solutionLine)));
    if (!show) return undefined;
    return h('div.alert.alert-secondary.mb-2', [h('strong', 'Position note: '), comment]);
  };

  protected renderFeedbackSection = (): VNode => {
    const hintComment = this.renderHintComment();
    if (this.paused)
      return h('div', [hintComment, h('div.alert.alert-info', 'Paused - click Resume to continue.')]);
    if (this.feedback)
      return h('div', [hintComment, h(`div.alert.alert-${this.feedback.kind}`, this.feedback.text)]);
    return h('div', [hintComment, h('p.text-body-secondary', this.promptText())]);
  };

  protected hintMessage = (): string | undefined => {
    const puzzle = this.currentPuzzle();
    if (!puzzle || !this.hintShown || !this.session) return undefined;
    return positionHint(this.session.fen());
  };

  protected renderHintSection = (): VNode | undefined => {
    const message = this.hintMessage();
    if (!message) return undefined;
    return h('div.alert.alert-secondary.puzzle-hint.mb-3', [
      h('strong.d-block.mb-1', 'Position details (hint)'),
      h('div.small', message),
    ]);
  };

  protected renderPlansSection = (): VNode | undefined => {
    if (!this.hasPlans()) return undefined;
    const turn =
      this.session?.fen().split(' ')[1] === 'w'
        ? 'White'
        : this.session?.fen().split(' ')[1] === 'b'
          ? 'Black'
          : 'Side';
    return h('div.card.mt-3.puzzle-plans', [
      h('div.card-body', [
        h('div.d-flex.justify-content-between.align-items-center.mb-2', [
          h('h3.h6.mb-0', `Plans for ${turn} (engine)`),
          h('span.badge.text-bg-secondary', this.plansLoading ? 'Analyzing...' : STOCKFISH_NAME),
        ]),
        this.plansError ? h('div.alert.alert-warning.mb-0', this.plansError) : undefined,
        this.plansLoading ? h('div.text-body-secondary', 'Calculating candidate plans...') : undefined,
        this.plans?.length
          ? h(
              'ul.list-group.list-group-flush',
              this.plans.map((plan, index) =>
                h(
                  'li.list-group-item.list-group-item-action.py-2',
                  {
                    class: { active: index === this.selectedPlan },
                    attrs: { role: 'button', tabindex: '0' },
                    on: {
                      mouseenter: () => this.selectPlan(index),
                      focus: () => this.selectPlan(index),
                      click: () => this.selectPlan(index),
                    },
                  },
                  [
                    h('div.d-flex.justify-content-between.gap-2', [
                      h('span', [h('strong', `${index + 1}. ${plan.san}`), ` ${plan.text}`]),
                    ]),
                  ],
                ),
              ),
            )
          : undefined,
        h('p.small.text-body-secondary.mb-0.mt-2', 'Plans are engine suggestions, not the puzzle solution.'),
      ]),
    ]);
  };

  protected renderSolutionSection = (): VNode | undefined =>
    this.solutionLine
      ? h('div.puzzle-solution.mb-3', [
          h('strong.me-2', 'Solution:'),
          h(
            'div.d-flex.flex-wrap.gap-2',
            this.solutionLine.map(ply =>
              h(
                'span.badge.text-bg-success',
                {
                  attrs: {
                    'data-color': ply.color,
                    'data-move-number': ply.moveNumber,
                  },
                },
                `${ply.moveNumber}${ply.color === 'w' ? '.' : '...'} ${ply.san}`,
              ),
            ),
          ),
        ])
      : undefined;

  renderBlindMoveList = (): VNode => {
    const moves = [...this.blindInitialMoves, ...(this.session?.game.history().slice(1) ?? [])];
    const startTurn = this.blindStartTurn ?? 'w';
    const initialPly = startTurn === 'w' ? 0 : 1;
    return h('div.card.mb-3', [
      h('div.card-body', [
        h('h3.h5.card-title', 'In this position the following moves were played'),
        moves.length
          ? h(
              'div.d-flex.flex-wrap.gap-2',
              moves.map((san, index) => {
                const ply = initialPly + index;
                const moveNumber = this.blindStartMoveNumber + Math.floor(ply / 2);
                const prefix =
                  ply % 2 === 0
                    ? `${moveNumber}. `
                    : index === 0 && startTurn === 'b'
                      ? `${moveNumber}... `
                      : '';
                return h('span.badge.text-bg-secondary.fs-5', `${prefix}${san}`);
              }),
            )
          : h('p.text-body-secondary.mb-0', 'No moves have been played since the board froze.'),
      ]),
    ]);
  };

  renderBlindControls = (): VNode | undefined => {
    if (this.attemptInFlight) return undefined;
    if (this.attemptRecordingFailed) return this.renderUnrecordedAttemptActions();
    if (this.paused || this.loading || this.blindGameLoading) return undefined;
    return h('div', [
      h('div.d-flex.flex-wrap.gap-2', [
        h(
          'button.btn.btn-sm.btn-outline-secondary',
          { attrs: { type: 'button' }, on: { click: this.flipBlindBoard } },
          'Flip board',
        ),
        this.phase === 'playing' && !this.attemptSent
          ? h(
              'button.btn.btn-sm.btn-outline-danger',
              { attrs: { type: 'button' }, on: { click: this.giveUpBlindPuzzle } },
              'Give up',
            )
          : undefined,
        this.phase === 'playing' && !this.attemptSent
          ? h(
              'button.btn.btn-sm.btn-outline-secondary',
              { attrs: { type: 'button' }, on: { click: this.showPlans } },
              'Show plans',
            )
          : undefined,
        this.renderActions(),
      ]),
      this.renderAutoNextControl(),
      h('div.mt-4', [
        h('label.form-label', { attrs: { for: 'blind-hidden-plies' } }, this.blindHiddenPliesTitle()),
        h('input#blind-hidden-plies.form-control', {
          attrs: {
            type: 'number',
            min: '0',
            max: String(MAX_BLIND_HIDDEN_PLIES),
            step: '1',
            value: String(this.blindHiddenPlies),
            'aria-describedby': 'blind-hidden-plies-help',
          },
          on: { change: this.setBlindHiddenPlies },
        }),
        h('div#blind-hidden-plies-help.form-text', this.blindHiddenPliesHelp()),
      ]),
    ]);
  };

  renderBlindSquareControls = (): VNode | undefined => {
    if (!this.isBlind() || this.blindRevealed || this.paused || this.loading || this.blindGameLoading)
      return undefined;
    const canMove =
      (this.phase === 'playing' && !this.attemptSent) || (this.phase === 'practice' && !this.practiceSolved);
    const possibleFrom = new Set(canMove ? (this.session?.legalMoves() ?? []).map(move => move.from) : []);
    return this.blindSquareControls.render({
      orientation: this.boardOrientation ?? 'white',
      canMove,
      possibleFrom,
      selected: this.blindSelectedFrom,
      destinations: this.blindLegalDests,
      onClick: this.clickBlindSquare,
    });
  };

  // Lichess-style promotion picker: the four pieces stacked over the promotion
  // square, rendered with chessground's own piece styles on a full-board layer.
  renderPromotionOverlay = (): VNode | undefined => {
    const pending = this.pendingPromotion;
    const session = this.session;
    if (!pending || !session) return undefined;
    const orientation = this.boardOrientation ?? session.orientation();
    const file = pending.to.charCodeAt(0) - 97;
    const rank = Number(pending.to[1]) - 1;
    const x = orientation === 'white' ? file : 7 - file;
    const y = orientation === 'white' ? 7 - rank : rank;
    const color = session.game.turn() === 'w' ? 'white' : 'black';
    const step = (color === 'white') === (orientation === 'white') ? 1 : -1;
    return h(
      'div.cg-wrap.promotion-overlay',
      {
        key: 'promotion-overlay',
        attrs: { style: 'position: absolute; inset: 0; z-index: 12;' },
        hook: {
          insert: vnode => {
            this.promotionOverlayEl = vnode.elm as HTMLElement;
          },
          destroy: () => {
            this.promotionOverlayEl = undefined;
          },
        },
        on: {
          click: (e: Event) => {
            if (e.target === e.currentTarget) this.cancelPromotion();
          },
        },
      },
      PROMOTION_PIECES.map(([role, name], i) => {
        // Opaque square-colored backdrop keeps the board (and its pieces)
        // from showing through behind the stacked promotion choices.
        const backdrop = (file + rank + i) % 2 === 0 ? '#b58863' : '#f0d9b5';
        return h(`piece.${name}.${color}`, {
          attrs: {
            style: `transform: translate(${x * 100}%, ${(y + step * i) * 100}%); background-color: ${backdrop}; pointer-events: auto; cursor: pointer;`,
          },
          on: { click: () => this.choosePromotion(role) },
        });
      }),
    );
  };

  renderPauseButton = () => {
    if (!this.currentPuzzle()) return undefined;
    if (!this.paused && !this.canPause()) return undefined;
    return h(
      'button.btn.btn-sm',
      {
        class: {
          'btn-primary': this.paused,
          'btn-outline-secondary': !this.paused,
        },
        attrs: { type: 'button' },
        on: { click: this.togglePause },
      },
      this.paused ? 'Resume' : 'Pause',
    );
  };

  renderSubmissionLine = () => {
    const s = this.submissions;
    if (!s) return undefined;
    return h('p.text-body-secondary.small.mb-3', [
      h('span', `Lichess sync: ${s.sent} sent · ${s.pending} pending`),
      s.lastError ? h('span.text-danger.ms-2', `Last error: ${s.lastError}`) : undefined,
      s.needsReconnect
        ? h('a.ms-2', { attrs: { href: apiUrl('/api/auth/login') } }, 'Reconnect Lichess')
        : undefined,
    ]);
  };

  renderSubmissions = () => {
    const s = this.submissions;
    if (!s) return h('p.text-body-secondary', 'Loading Lichess sync status...');
    return h(
      'div.card.mb-4',
      h('div.card-body', [
        h('div.d-flex.align-items-center.gap-2.mb-2', [
          h('span.badge.text-bg-success', `${s.sent} sent`),
          h('span.badge.text-bg-secondary', `${s.pending} pending`),
        ]),
        s.lastError ? h('div.alert.alert-warning.mb-2', s.lastError) : undefined,
        h('div.d-flex.gap-2', [
          s.pending > 0
            ? h(
                'button.btn.btn-outline-primary',
                {
                  attrs: this.syncing ? { disabled: 'disabled' } : {},
                  on: { click: this.retrySubmissions },
                },
                this.syncing ? 'Retrying...' : 'Retry pending',
              )
            : undefined,
          s.needsReconnect
            ? h('a.btn.btn-primary', { attrs: { href: apiUrl('/api/auth/login') } }, 'Reconnect Lichess')
            : undefined,
        ]),
      ]),
    );
  };
}
