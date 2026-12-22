import { h } from 'snabbdom';
import { Chess, type Square } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import { apiUrl, type Me } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { turnIndicator } from '../view/turnIndicator';
import { href } from '../view/util';
import {
  BOARD_THEMES,
  PIECE_SETS,
  boardAppearanceStyle,
  isBoardTheme,
  isPieceSet,
  loadBoardTheme,
  loadPieceSet,
  saveBoardTheme,
  savePieceSet,
} from '../board/themes';
import { BOARD_SIZE_STEP, clampBoardSize, loadBoardSize, saveBoardSize } from '../board/size';
import {
  loadSoundEnabled,
  playBoardSound,
  preloadBoardSounds,
  saveSoundEnabled,
  setSoundEnabled,
} from '../board/sounds';
import { PuzzleSession } from '../puzzle/session';
import { blindPositionFromPgn } from '../puzzle/blindPosition';
import { apiGet, apiPost } from '../dailyPlan/api';
import { formatDuration, formatPercent, themeLabel } from '../woodpecker/util';
import { COMPLETE_CALCULATION_MOVE_MS } from '../../shared/woodpecker';
import type { LichessSubmissionSummary } from '../../shared/lichess';
import type { SolvePuzzleGame } from '../../shared/solve';
import { HANG_EXERCISE_LABELS } from '../../shared/hanging';
import type { HangingAnswer } from '../../shared/hanging';
import {
  localPlanDate,
  type DailyPlanKind,
  type DailyPlanNext,
  type DailyPlanSummary,
} from '../../shared/dailyPlan';
import { RUN_TIMER_COUNTDOWN_MS, RUN_TIMER_TICK_MS, RunTimer, setTimerText } from './runTimer';

type Phase = 'playing' | 'choice' | 'practice' | 'solution';

const PROMOTION_PIECES: [string, string][] = [
  ['q', 'queen'],
  ['r', 'rook'],
  ['b', 'bishop'],
  ['n', 'knight'],
];

const BLIND_HIDDEN_PLIES_KEY = 'blind-hidden-plies';
const DEFAULT_BLIND_HIDDEN_PLIES = 4;
const MAX_BLIND_HIDDEN_PLIES = 100;

const loadBlindHiddenPlies = (): number => {
  const raw = localStorage.getItem(BLIND_HIDDEN_PLIES_KEY);
  if (raw === null) return DEFAULT_BLIND_HIDDEN_PLIES;
  const saved = Number(raw);
  return Number.isFinite(saved)
    ? Math.max(0, Math.min(MAX_BLIND_HIDDEN_PLIES, Math.floor(saved)))
    : DEFAULT_BLIND_HIDDEN_PLIES;
};

const kindLabel = (kind: DailyPlanKind): string =>
  kind === 'review'
    ? 'Puzzle review'
    : kind === 'rating'
      ? 'Rating puzzle'
      : kind === 'calculation'
        ? 'Complete calculation'
        : kind === 'blind'
          ? 'Blind tactics'
          : 'Hanging pieces';

const uciOf = (move: { from: string; to: string; promotion?: string }): string =>
  `${move.from}${move.to}${move.promotion ?? ''}`;

const sameSet = (a: string[], b: string[]): boolean => {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
};

export class DailyPlanRunPage {
  readonly app: App;
  readonly me: Me;
  planDate = localPlanDate();
  next?: DailyPlanNext;
  session?: PuzzleSession;
  hangingChess?: Chess;
  hangingStep: 'first' | 'reply' = 'first';
  hangingFirstMove?: string;
  hangingAfterFirstFen?: string;
  hangingMarks: Key[] = [];
  hangingLastMove?: [Key, Key];
  blindFrozenFen?: string;
  blindStartTurn?: 'w' | 'b';
  blindStartMoveNumber = 1;
  blindInitialMoves: string[] = [];
  blindSelectedFrom?: string;
  blindLegalDests: string[] = [];
  blindRevealed = false;
  blindHiddenPlies = loadBlindHiddenPlies();
  blindActiveHiddenPlies = this.blindHiddenPlies;
  blindGameLoading = false;
  blindGameError?: string;
  blindGameRequestId = 0;
  board?: Api;
  boardEl?: HTMLElement;
  boardWrapEl?: HTMLElement;
  promotionOverlayEl?: HTMLElement;
  boardOrientation?: 'white' | 'black';
  loading = false;
  boardSize = loadBoardSize();
  boardTheme = loadBoardTheme();
  pieceSet = loadPieceSet();
  soundOn = loadSoundEnabled();
  resizing?: { onMove: (event: Event) => void; onEnd: () => void };
  timerEl?: HTMLElement;
  timer?: RunTimer;
  startedAt = 0;
  paused = false;
  pausedAt = 0;
  pausedMs = 0;
  timerWasRunning = false;
  moveDeadlineAt?: number;
  pausedMoveRemainingMs?: number;
  phase: Phase = 'playing';
  pendingPromotion?: { from: string; to: string };
  practiceSolved = false;
  showPuzzleRatingThemes = false;
  boardSettingsOpen = false;
  solutionSan?: string[];
  feedback?: { kind: 'success' | 'danger' | 'info'; text: string };
  attemptSent = false;
  pendingAttempt?: Promise<boolean>;
  submissions?: LichessSubmissionSummary;
  syncing = false;
  error?: string;

  constructor(app: App, me: Me) {
    this.app = app;
    this.me = me;
    setSoundEnabled(this.soundOn);
    preloadBoardSounds();
    this.load();
    this.loadSubmissions();
  }

  redraw = () => this.app.redraw(this.render());

  applyBoardSize = () => {
    if (this.boardWrapEl) this.boardWrapEl.style.width = `${this.boardSize}px`;
  };

  setBoardSize = (size: number) => {
    const next = clampBoardSize(size);
    if (next === this.boardSize) return;
    this.boardSize = next;
    saveBoardSize(next);
    this.applyBoardSize();
    this.redraw();
  };

  setBoardTheme = (theme: string) => {
    if (!isBoardTheme(theme) || theme === this.boardTheme) return;
    this.boardTheme = theme;
    saveBoardTheme(theme);
    this.redraw();
  };

  setPieceSet = (set: string) => {
    if (!isPieceSet(set) || set === this.pieceSet) return;
    this.pieceSet = set;
    savePieceSet(set);
    this.redraw();
  };

  toggleBoardSettings = () => {
    this.boardSettingsOpen = !this.boardSettingsOpen;
    this.redraw();
  };

  toggleSound = () => {
    this.soundOn = !this.soundOn;
    setSoundEnabled(this.soundOn);
    saveSoundEnabled(this.soundOn);
    this.redraw();
  };

  resizePoint = (event: Event): { clientX: number } | undefined => {
    if (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) {
      const touch = event.touches[0] ?? event.changedTouches[0];
      return touch ? { clientX: touch.clientX } : undefined;
    }
    return event instanceof MouseEvent ? { clientX: event.clientX } : undefined;
  };

  startBoardResize = (event: Event) => {
    if (this.resizing) return;
    const point = this.resizePoint(event);
    if (!point) return;
    event.preventDefault();
    const startX = point.clientX;
    const startSize = this.boardSize;
    const onMove = (ev: Event) => {
      const current = this.resizePoint(ev);
      if (!current) return;
      if (ev.cancelable) ev.preventDefault();
      this.boardSize = clampBoardSize(startSize + current.clientX - startX);
      this.applyBoardSize();
    };
    const onEnd = () => {
      this.stopBoardResize();
      this.redraw();
    };
    this.resizing = { onMove, onEnd };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onEnd);
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
    document.addEventListener('touchcancel', onEnd);
  };

  stopBoardResize = () => {
    const resizing = this.resizing;
    if (!resizing) return;
    this.resizing = undefined;
    document.removeEventListener('mousemove', resizing.onMove);
    document.removeEventListener('mouseup', resizing.onEnd);
    document.removeEventListener('touchmove', resizing.onMove);
    document.removeEventListener('touchend', resizing.onEnd);
    document.removeEventListener('touchcancel', resizing.onEnd);
    saveBoardSize(this.boardSize);
  };

  resizeBoardKey = (event: Event) => {
    const key = (event as KeyboardEvent).key;
    let delta = 0;
    if (key === 'ArrowLeft' || key === 'ArrowDown') delta = -BOARD_SIZE_STEP;
    else if (key === 'ArrowRight' || key === 'ArrowUp') delta = BOARD_SIZE_STEP;
    else return;
    event.preventDefault();
    this.setBoardSize(this.boardSize + delta);
  };

  togglePuzzleRatingThemes = () => {
    this.showPuzzleRatingThemes = !this.showPuzzleRatingThemes;
    this.redraw();
  };

  loadSubmissions = async () => {
    try {
      const summary = await apiGet<LichessSubmissionSummary>('/submissions');
      if (summary) {
        this.submissions = summary;
        this.redraw();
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
      const summary = await apiPost<LichessSubmissionSummary>('/submissions/retry');
      if (summary) this.submissions = summary;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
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

  elapsedMs = (): number => {
    const end = this.paused ? this.pausedAt : Date.now();
    return Math.min(Math.max(0, end - this.startedAt - this.pausedMs), 60 * 60 * 1000);
  };

  isCompleteCalculation = (): boolean => this.next?.puzzle?.mode === 'completeCalculation';

  isHanging = (): boolean => this.next?.puzzle?.kind === 'hanging';

  isBlind = (): boolean => this.next?.puzzle?.kind === 'blind';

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

  promptText = (): string => {
    if (this.isBlind() && (this.phase === 'playing' || (this.phase === 'practice' && !this.practiceSolved)))
      return 'Click a piece, then click its destination square.';
    const hanging = this.next?.puzzle?.hanging;
    if (hanging) {
      if (hanging.prompt.kind === 'oneMoveBlunder')
        return `Play ${hanging.prompt.san}, then find the opponent's best reply.`;
      if (hanging.prompt.kind === 'variationBlunder')
        return `The line was ${hanging.prompt.lineSan.join(' ')}. Click the start and end squares of the winning move for ${hanging.prompt.winningColor}.`;
      return `Click every ${hanging.prompt.color} piece (not a pawn) that is undefended.`;
    }
    if (this.isCompleteCalculation() && this.phase === 'playing') {
      if (this.session && this.session.userMovesPlayed > 0)
        return 'Complete calculation: 3 seconds per move.';
      return 'Complete calculation: unlimited time before your first move.';
    }
    return 'Find the best move for the side to move.';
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
    this.feedback = {
      kind: 'danger',
      text: 'Time expired - puzzle failed. It has been added to your review queue.',
    };
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    playBoardSound('wrong');
    this.updateTimerText();
    this.redraw();
    const pending = this.postAttempt('failed');
    this.pendingAttempt = pending;
    await pending;
  };

  canPause = (): boolean =>
    !this.attemptSent && (this.phase === 'playing' || (this.phase === 'practice' && !this.practiceSolved));

  pause = () => {
    if (this.paused || !this.canPause()) return;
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
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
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

  load = async () => {
    this.loading = true;
    this.redraw();
    try {
      this.next = await apiGet<DailyPlanNext>(`/next?date=${encodeURIComponent(this.planDate)}`);
      if (this.next.done) this.stopTimer();
      else this.beginPuzzle();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.loading = false;
    this.redraw();
  };

  beginPuzzle = () => {
    const puzzle = this.next?.puzzle;
    if (!puzzle) return;
    this.board?.setShapes([]);
    if (puzzle.hanging) {
      this.session = undefined;
      this.hangingChess = new Chess(puzzle.hanging.fen);
      this.hangingStep = 'first';
      this.hangingFirstMove = undefined;
      this.hangingAfterFirstFen = undefined;
      this.hangingMarks = [];
      this.hangingLastMove = undefined;
      this.boardOrientation = puzzle.hanging.orientation;
    } else {
      this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
      this.hangingChess = undefined;
      this.hangingMarks = [];
      this.hangingLastMove = undefined;
      this.boardOrientation = this.session.orientation();
    }
    this.blindInitialMoves = [];
    this.blindSelectedFrom = undefined;
    this.blindLegalDests = [];
    this.blindRevealed = false;
    this.blindGameError = undefined;
    this.blindGameLoading = this.isBlind();
    this.blindActiveHiddenPlies = this.blindHiddenPlies;
    if (this.isBlind()) this.setBlindBoardStart(puzzle.fen);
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
    this.solutionSan = undefined;
    this.feedback = undefined;
    this.attemptSent = false;
    this.pendingAttempt = undefined;
    if (this.isBlind()) this.updateTimerText();
    else this.startTimer();
    this.syncBoard();
    if (this.session?.lastMove) playBoardSound(this.session.lastMove.capture ? 'capture' : 'move');
    if (this.isBlind()) void this.loadBlindGame(puzzle.id, puzzle.fen, puzzle.moves);
  };

  loadBlindGame = async (puzzleId: string, puzzleFen: string, puzzleMoves: string) => {
    const requestId = ++this.blindGameRequestId;
    try {
      const { pgn } = await apiGet<SolvePuzzleGame>(
        `/puzzles/${puzzleId}/game?date=${encodeURIComponent(this.planDate)}`,
      );
      if (requestId !== this.blindGameRequestId || this.next?.puzzle?.id !== puzzleId) return;
      const setupMove = puzzleMoves.split(/\s+/)[0];
      if (!setupMove) throw new Error('The puzzle has no setup move.');
      const position = blindPositionFromPgn(pgn, puzzleFen, setupMove, this.blindActiveHiddenPlies);
      this.setBlindBoardStart(position.fen);
      this.blindInitialMoves = position.history;
      this.syncBoard();
    } catch (err) {
      if (requestId !== this.blindGameRequestId || this.next?.puzzle?.id !== puzzleId) return;
      this.setBlindBoardStart(puzzleFen);
      this.blindInitialMoves = this.session?.game.history().slice(0, 1) ?? [];
      this.blindGameError =
        err instanceof Error
          ? `Could not use the full Lichess game: ${err.message}`
          : 'Could not use the full Lichess game.';
      this.syncBoard();
    } finally {
      if (requestId === this.blindGameRequestId && this.next?.puzzle?.id === puzzleId) {
        this.blindGameLoading = false;
        if (this.phase === 'playing' && !this.attemptSent && !this.paused) {
          this.startedAt = Date.now();
          this.startTimer();
        }
        this.redraw();
      }
    }
  };

  startTimer = () => {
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

  boardConfig = (): Config => {
    if (this.isHanging() && this.hangingChess) {
      const chess = this.hangingChess;
      const exercise = this.next!.puzzle!.hanging!;
      const turn = chess.turn() === 'w' ? 'white' : 'black';
      if (exercise.type === 'oneMoveBlunder') {
        const dests: Dests = new Map();
        for (const move of chess.moves({ verbose: true })) {
          const list = dests.get(move.from) ?? [];
          list.push(move.to);
          dests.set(move.from, list);
        }
        return {
          fen: chess.fen(),
          orientation: exercise.orientation,
          turnColor: turn,
          movable: {
            color: turn,
            free: false,
            dests,
            events: { after: (orig, dest) => this.onHangingMove(orig, dest) },
          },
          lastMove: this.hangingLastMove,
          animation: { enabled: true, duration: 200 },
          highlight: { lastMove: true, check: true },
          draggable: { enabled: true, showGhost: true },
        };
      }
      return {
        fen: chess.fen(),
        orientation: exercise.orientation,
        turnColor: turn,
        movable: { free: false, color: undefined, dests: new Map() },
        selectable: { enabled: true },
        draggable: { enabled: false },
        events: { select: key => this.onHangingSelect(key) },
        animation: { enabled: true, duration: 200 },
        highlight: { lastMove: true, check: true },
      };
    }
    const session = this.session!;
    const blind = this.isBlind();
    const frozen = blind && !this.blindRevealed;
    const fen = frozen ? this.blindFrozenFen! : blind ? session.solutionFen() : session.fen();
    return {
      fen,
      orientation: this.boardOrientation ?? session.orientation(),
      turnColor: fen.split(' ')[1] === 'w' ? 'white' : 'black',
      movable: {
        color: blind ? undefined : session.turn() === 'w' ? 'white' : 'black',
        free: false,
        dests: (blind ? new Map() : session.dests()) as Dests,
        events: { after: (orig, dest) => this.onMove(orig, dest) },
      },
      lastMove:
        !frozen && session.lastMove
          ? [session.lastMove.orig as Key, session.lastMove.dest as Key]
          : undefined,
      animation: { enabled: true, duration: 200 },
      highlight: { lastMove: true, check: true },
      draggable: { enabled: true, showGhost: true },
    };
  };

  syncBoard = () => {
    if (!this.session && !this.hangingChess) return;
    if (this.board) this.board.set(this.boardConfig());
    else if (this.boardEl) this.board = Chessground(this.boardEl, this.boardConfig());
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
    const destinations = session.game
      .moves({ verbose: true })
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

  giveUpBlindPuzzle = async () => {
    if (!this.isBlind() || this.phase !== 'playing' || this.attemptSent || this.pendingAttempt) return;
    this.phase = 'choice';
    this.feedback = {
      kind: 'danger',
      text: 'You gave up - puzzle failed. It has been added to your review queue.',
    };
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    this.redraw();
    const pending = this.postAttempt('failed');
    this.pendingAttempt = pending;
    await pending;
  };

  onMove = (orig: Key, dest: Key) => {
    if (this.isHanging()) {
      this.onHangingMove(orig, dest);
      return;
    }
    const session = this.session;
    if (!session || this.pendingPromotion || this.paused) return;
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
  };

  onHangingMove = (orig: Key, dest: Key) => {
    const exercise = this.next?.puzzle?.hanging;
    const chess = this.hangingChess;
    if (!exercise || exercise.type !== 'oneMoveBlunder' || !chess || this.attemptSent || this.paused) return;
    if (this.hangingStep === 'first') {
      let expected;
      try {
        expected = new Chess(exercise.fen).move(
          exercise.prompt.kind === 'oneMoveBlunder' ? exercise.prompt.san : '',
        );
      } catch {
        expected = undefined;
      }
      if (!expected || expected.from !== orig || expected.to !== dest) {
        this.feedback = {
          kind: 'danger',
          text: `Play the move ${exercise.prompt.kind === 'oneMoveBlunder' ? exercise.prompt.san : ''}.`,
        };
        playBoardSound('wrong');
        this.hangingChess = new Chess(exercise.fen);
        this.syncBoard();
        this.redraw();
        return;
      }
      const played = chess.move({
        from: orig,
        to: dest,
        ...(expected.promotion ? { promotion: expected.promotion } : {}),
      });
      if (!played) return;
      this.hangingFirstMove = uciOf(played);
      this.hangingAfterFirstFen = chess.fen();
      this.hangingLastMove = [played.from as Key, played.to as Key];
      this.hangingStep = 'reply';
      this.feedback = { kind: 'info', text: "Now play the opponent's best reply." };
      playBoardSound(played.captured ? 'capture' : 'move');
      this.syncBoard();
      this.redraw();
      return;
    }
    let reply;
    try {
      reply = chess.move({ from: orig, to: dest, promotion: 'q' });
    } catch {
      reply = undefined;
    }
    if (!reply || !this.hangingFirstMove) {
      this.syncBoard();
      return;
    }
    playBoardSound(reply.captured ? 'capture' : 'move');
    this.hangingLastMove = [reply.from as Key, reply.to as Key];
    void this.submitHangingAnswer({ kind: 'moves', moves: [this.hangingFirstMove, uciOf(reply)] });
  };

  looseHangingSquares = (): string[] => {
    const exercise = this.next?.puzzle?.hanging;
    if (!exercise || exercise.prompt.kind !== 'loosePieces') return [];
    const game = new Chess(exercise.fen);
    const side = exercise.prompt.color === 'white' ? 'w' : 'b';
    const loose: string[] = [];
    for (const rank of game.board()) {
      for (const entry of rank) {
        if (!entry || entry.color !== side || entry.type === 'p' || entry.type === 'k') continue;
        if (game.attackers(entry.square, side).length === 0) loose.push(entry.square);
      }
    }
    return loose;
  };

  onHangingSelect = (key: Key) => {
    const exercise = this.next?.puzzle?.hanging;
    if (!exercise || exercise.type === 'oneMoveBlunder' || this.attemptSent || this.paused) return;
    const index = this.hangingMarks.indexOf(key);
    if (index >= 0) this.hangingMarks.splice(index, 1);
    else {
      if (exercise.type === 'variationBlunder' && this.hangingMarks.length >= 2) this.hangingMarks.shift();
      this.hangingMarks.push(key);
    }
    this.board?.setShapes(this.hangingMarks.map(orig => ({ orig, brush: 'blue' })));
    if (exercise.type === 'variationBlunder' && this.hangingMarks.length === 2) {
      void this.submitHangingAnswer({ kind: 'squares', squares: [...this.hangingMarks] });
      return;
    }
    if (exercise.type === 'loosePieces') {
      const answer = this.looseHangingSquares();
      if (answer.length && sameSet(this.hangingMarks, answer)) {
        void this.submitHangingAnswer({ kind: 'squares', squares: [...this.hangingMarks] });
        return;
      }
    }
    this.redraw();
  };

  submitHangingAnswer = async (answer: HangingAnswer) => {
    const exercise = this.next?.puzzle?.hanging;
    if (!exercise || this.attemptSent) return;
    this.attemptSent = true;
    this.feedback = undefined;
    this.redraw();
    try {
      const result = await apiPost<{ correct: boolean; plan?: DailyPlanSummary }>('/hanging-attempts', {
        date: this.planDate,
        exerciseId: exercise.id,
        answer,
      });
      if (result.correct) {
        if (this.next && result.plan) this.next.plan = result.plan;
        this.feedback = { kind: 'success', text: 'Correct!' };
        playBoardSound('success');
        this.redraw();
        await this.nextPuzzle();
        return;
      }
      this.attemptSent = false;
      this.feedback = { kind: 'danger', text: 'Not quite - adjust your answer and try again.' };
      if (exercise.type === 'oneMoveBlunder') {
        this.hangingChess = new Chess(this.hangingAfterFirstFen ?? exercise.fen);
        this.hangingStep = 'reply';
        this.hangingLastMove = undefined;
      }
      this.syncBoard();
      this.redraw();
    } catch (err) {
      this.attemptSent = false;
      this.feedback = { kind: 'danger', text: err instanceof Error ? err.message : String(err) };
      if (exercise.type === 'oneMoveBlunder') {
        this.hangingChess = new Chess(this.hangingAfterFirstFen ?? exercise.fen);
        this.hangingLastMove = undefined;
      }
      this.redraw();
    }
  };

  applyMove = (from: string, to: string, promotion?: string) => {
    const session = this.session;
    if (!session) return;
    const result = session.play(from, to, promotion);
    if (result === 'illegal') {
      this.syncBoard();
      return;
    }
    this.blindSelectedFrom = undefined;
    this.blindLegalDests = [];
    if (result === 'wrong') {
      this.handleWrong();
      return;
    }
    this.syncBoard();
    playBoardSound(session.lastUserMove?.capture ? 'capture' : 'move');
    if (result === 'correct') {
      setTimeout(() => {
        if (this.session === session) playBoardSound(session.lastMove?.capture ? 'capture' : 'move');
      }, 120);
    }
    if (this.phase === 'practice') {
      this.practiceSolved = result === 'solved';
      if (this.practiceSolved) {
        if (this.isBlind()) {
          this.blindRevealed = true;
          this.syncBoard();
        }
        this.feedback = { kind: 'success', text: 'Solved in practice - not counted in the plan.' };
        this.board?.set({ movable: { color: undefined, dests: new Map() } });
        playBoardSound('success');
      }
    } else if (result === 'solved') this.finishSolved();
    else if (this.phase === 'playing' && this.isCompleteCalculation()) this.startMoveCountdown();
    this.redraw();
  };

  handleWrong = async () => {
    this.syncBoard(); // undo the wrong move on the board
    playBoardSound('wrong');
    if (this.phase === 'practice') {
      if (this.isBlind()) {
        this.phase = 'choice';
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
    this.feedback = {
      kind: 'danger',
      text:
        this.next?.puzzle?.kind === 'review'
          ? 'Wrong move - puzzle failed. It is scheduled again tomorrow.'
          : 'Wrong move - puzzle failed. It has been added to your review queue.',
    };
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    this.redraw();
    const pending = this.postAttempt('failed');
    this.pendingAttempt = pending;
    await pending;
  };

  finishSolved = async () => {
    const solvedMs = this.elapsedMs();
    if (this.isBlind()) {
      this.blindRevealed = true;
      this.solutionSan = this.session?.solutionSan() ?? [];
      this.syncBoard();
    }
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.feedback = { kind: 'success', text: `Solved in ${formatDuration(solvedMs)}.` };
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    playBoardSound('success');
    this.stopTimer();
    this.updateTimerText();
    const pending = this.postAttempt('solved');
    this.pendingAttempt = pending;
    const recorded = await pending;
    // Solving correctly moves on by itself; do not advance if recording failed.
    if (recorded) await this.nextPuzzle();
  };

  postAttempt = async (result: 'solved' | 'failed'): Promise<boolean> => {
    const puzzle = this.next?.puzzle;
    if (this.attemptSent || !puzzle || !this.session) return false;
    this.attemptSent = true;
    this.stopTimer();
    this.updateTimerText();
    const durationMs = this.elapsedMs();
    let recorded = false;
    try {
      const plan = await apiPost<DailyPlanSummary>('/attempts', {
        date: this.planDate,
        puzzleId: puzzle.id,
        durationMs,
        result,
        movesPlayed: this.session.userMovesPlayed,
        moves: this.session.playedUserMoves(),
        ...(result === 'failed' ? { failedAtMove: this.session.userMovesPlayed + 1 } : {}),
      });
      if (this.next) this.next.plan = plan;
      recorded = true;
    } catch (err) {
      this.feedback = { kind: 'danger', text: err instanceof Error ? err.message : String(err) };
    }
    if (recorded) void this.loadSubmissions();
    if (recorded) void this.app.auth.refreshPuzzleRating().then(this.redraw);
    this.redraw();
    return recorded;
  };

  retry = () => {
    const puzzle = this.next?.puzzle;
    if (!puzzle || this.paused) return;
    this.phase = 'practice';
    this.practiceSolved = false;
    this.moveDeadlineAt = undefined;
    this.pausedMoveRemainingMs = undefined;
    this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
    this.boardOrientation = this.session.orientation();
    this.blindSelectedFrom = undefined;
    this.blindLegalDests = [];
    this.blindRevealed = false;
    this.feedback = { kind: 'info', text: 'Retry mode - this will not be counted in the plan.' };
    this.syncBoard();
    this.updateTimerText();
    this.redraw();
  };

  showSolution = () => {
    this.phase = 'solution';
    this.solutionSan = this.session?.solutionSan() ?? [];
    if (this.isBlind()) this.blindRevealed = true;
    this.feedback = { kind: 'info', text: 'Solution shown.' };
    if (this.isBlind()) this.syncBoard();
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    this.redraw();
  };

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

  nextPuzzle = async () => {
    if (this.loading) return;
    this.loading = true;
    this.redraw();
    // Ensure a failed attempt is recorded before fetching the next puzzle.
    if (this.pendingAttempt) await this.pendingAttempt;
    await this.load();
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([
          { label: 'Home', path: '/' },
          { label: 'Daily plan', path: '/endpoint/daily-plan' },
          {
            label: this.next?.done
              ? 'Session summary'
              : this.next?.puzzle
                ? `Task ${this.next.puzzle.index}`
                : 'Runner',
          },
        ]),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.next === undefined
          ? h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }))
          : this.next.done
            ? this.renderSummary()
            : this.renderPuzzle(),
      ]),
      this.renderSubmissionLine(),
    );

  renderHeader = () => {
    const plan = this.next?.plan;
    if (!plan) return h('h2.h5.mb-2', 'Daily plan');
    const counts = plan.counts;
    const pct = counts.total ? Math.round((counts.completed / counts.total) * 100) : 0;
    return h('div', [
      h('h2.h5.mb-2', 'Daily plan'),
      h(
        'p.lead',
        `${counts.completed} of ${counts.total} complete · ${counts.solved} solved · ${counts.failed} failed · ${formatPercent(counts.completed ? counts.solved / counts.completed : 0)} accuracy`,
      ),
      h('div.d-flex.align-items-center.gap-2.mb-4', [
        h(
          'div.progress.flex-grow-1',
          { attrs: { style: 'height: 8px' } },
          h('div.progress-bar', { attrs: { style: `width: ${pct}%` } }),
        ),
        this.renderPauseButton(),
      ]),
    ]);
  };

  renderPauseButton = () => {
    if (!this.next || this.next.done) return undefined;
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

  renderPuzzle = () => {
    const puzzle = this.next?.puzzle;
    return h('div.d-flex.flex-wrap.gap-4.align-items-start.mt-4', [
      h('div', { attrs: { style: 'max-width: 100%;' } }, [
        this.hangingChess
          ? turnIndicator(this.hangingChess.turn() === 'w' ? 'white' : 'black')
          : this.session
            ? turnIndicator(
                this.isBlind() && !this.blindRevealed
                  ? this.blindStartTurn === 'b'
                    ? 'black'
                    : 'white'
                  : this.session.turn() === 'w'
                    ? 'white'
                    : 'black',
              )
            : undefined,
        this.isBlind() && !this.blindRevealed
          ? h(
              'p.text-body-secondary.small.mb-2',
              'Frozen board — follow the move list as the position changes.',
            )
          : undefined,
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
                  if (this.session || this.hangingChess)
                    this.board = Chessground(this.boardEl, this.boardConfig());
                },
                destroy: () => {
                  this.stopTimer();
                  this.board?.destroy();
                  this.board = undefined;
                  this.boardEl = undefined;
                },
              },
            }),
            this.renderBlindSquareControls(),
            this.renderPromotionOverlay(),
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
                    h(
                      'span.fw-semibold',
                      this.blindGameLoading ? 'Loading full game...' : 'Loading puzzle...',
                    ),
                  ]),
                )
              : undefined,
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
              : undefined,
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
            }),
          ],
        ),
        this.renderBoardSettingsButton(),
        this.renderBoardSettings(),
      ]),
      h('div', { attrs: { style: 'flex: 1 1 280px; min-width: 280px; max-width: 100%;' } }, [
        this.renderHeader(),
        h(
          'div.card.mb-3',
          h('div.card-body', [
            h('div.d-flex.justify-content-between.align-items-center.mb-2', [
              h('h3.card-title.mb-0', [
                puzzle ? `Puzzle ${puzzle.index} / ${puzzle.total}` : 'Loading...',
                puzzle
                  ? h(
                      'span.badge.text-bg-info.align-middle.ms-2',
                      puzzle.hanging ? HANG_EXERCISE_LABELS[puzzle.hanging.type] : kindLabel(puzzle.kind),
                    )
                  : undefined,
              ]),
              puzzle && !puzzle.hanging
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
            }),
            this.paused
              ? h('div.alert.alert-info', 'Paused - click Resume to continue.')
              : this.feedback
                ? h(`div.alert.alert-${this.feedback.kind}`, this.feedback.text)
                : h('p.text-body-secondary', this.promptText()),
            this.blindGameError
              ? h(
                  'div.alert.alert-warning',
                  `${this.blindGameError} The puzzle can still be played from its starting position.`,
                )
              : undefined,
            this.isBlind() ? this.renderBlindMoveList() : undefined,
            this.solutionSan
              ? h('div.mb-3', [
                  h('strong.me-2', 'Solution:'),
                  ...this.solutionSan.map(san => h('span.badge.text-bg-success.me-1', san)),
                ])
              : undefined,
            this.isBlind() ? this.renderBlindControls() : this.renderActions(),
          ]),
        ),
      ]),
    ]);
  };

  renderBlindMoveList = () => {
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

  renderBlindControls = () => {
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
        this.renderActions(),
      ]),
      h('div.mt-4', [
        h(
          'label.form-label',
          { attrs: { for: 'blind-hidden-plies' } },
          'How many plies should be hidden? (Applies to the next blind puzzle)',
        ),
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
        h(
          'div#blind-hidden-plies-help.form-text',
          `The next blind puzzle will begin ${this.blindHiddenPlies} plies before its tactical position.`,
        ),
      ]),
    ]);
  };

  renderBlindSquareControls = () => {
    if (!this.isBlind() || this.blindRevealed || this.paused || this.loading || this.blindGameLoading)
      return undefined;
    const orientation = this.boardOrientation ?? 'white';
    const files = 'abcdefgh';
    const canMove =
      (this.phase === 'playing' && !this.attemptSent) || (this.phase === 'practice' && !this.practiceSolved);
    const possibleFrom = new Set(
      canMove ? (this.session?.game.moves({ verbose: true }) ?? []).map(move => move.from) : [],
    );
    return h(
      'div.blind-square-controls',
      { attrs: { role: 'group', 'aria-label': 'Blind puzzle board move controls' } },
      Array.from({ length: 64 }, (_, index) => {
        const row = Math.floor(index / 8);
        const col = index % 8;
        const file = orientation === 'white' ? col : 7 - col;
        const rank = orientation === 'white' ? 7 - row : row;
        const square = `${files[file]}${rank + 1}`;
        const isSelected = square === this.blindSelectedFrom;
        const isDestination = this.blindLegalDests.includes(square);
        return h(
          'button.blind-square-control',
          {
            class: {
              'blind-square-selected': isSelected,
              'blind-square-destination': isDestination,
            },
            attrs: {
              type: 'button',
              'aria-label': isDestination
                ? `Move to ${square}`
                : possibleFrom.has(square as Square)
                  ? `Select piece on ${square}`
                  : `Square ${square}`,
              ...(canMove ? {} : { disabled: 'disabled' }),
            },
            on: { click: () => this.clickBlindSquare(square) },
          },
          isDestination ? h('span.blind-square-dot', { attrs: { 'aria-hidden': 'true' } }) : undefined,
        );
      }),
    );
  };

  renderBoardSettingsButton = () =>
    h('div.d-flex.justify-content-end.mb-2', [
      h(
        'button#board-settings-toggle.btn.btn-sm.btn-outline-secondary.board-settings-toggle',
        {
          class: { active: this.boardSettingsOpen },
          attrs: {
            type: 'button',
            title: 'Board settings',
            'aria-label': 'Board settings',
            'aria-expanded': this.boardSettingsOpen ? 'true' : 'false',
            'aria-controls': 'board-settings',
          },
          on: { click: this.toggleBoardSettings },
        },
        h('span.board-settings-icon', { attrs: { 'aria-hidden': 'true' } }),
      ),
    ]);

  renderBoardSettings = () => {
    if (!this.boardSettingsOpen) return undefined;
    return h(
      'div#board-settings.card.mb-4',
      { attrs: { role: 'region', 'aria-label': 'Board settings' } },
      h('div.card-body', [
        h('h4.card-title.h6.mb-3', 'Board settings'),
        h('div.mb-3', [
          h('label.form-label.small.mb-1', { attrs: { for: 'board-theme' } }, 'Board color'),
          h(
            'select#board-theme.form-select.form-select-sm',
            {
              attrs: { 'aria-label': 'Board theme' },
              on: {
                change: (e: Event) => this.setBoardTheme((e.target as HTMLSelectElement).value),
              },
            },
            BOARD_THEMES.map(theme =>
              h(
                'option',
                {
                  attrs: {
                    value: theme.id,
                    ...(theme.id === this.boardTheme ? { selected: 'selected' } : {}),
                  },
                },
                theme.label,
              ),
            ),
          ),
        ]),
        h('div.mb-3', [
          h('label.form-label.small.mb-1', { attrs: { for: 'piece-set' } }, 'Pieces'),
          h(
            'select#piece-set.form-select.form-select-sm',
            {
              attrs: { 'aria-label': 'Piece set' },
              on: {
                change: (e: Event) => this.setPieceSet((e.target as HTMLSelectElement).value),
              },
            },
            PIECE_SETS.map(set =>
              h(
                'option',
                {
                  attrs: {
                    value: set.id,
                    ...(set.id === this.pieceSet ? { selected: 'selected' } : {}),
                  },
                },
                set.label,
              ),
            ),
          ),
        ]),
        h('div.form-check', [
          h('input#board-sounds.form-check-input', {
            attrs: { type: 'checkbox', ...(this.soundOn ? { checked: 'checked' } : {}) },
            on: { change: this.toggleSound },
          }),
          h('label.form-check-label.small', { attrs: { for: 'board-sounds' } }, 'Board sounds'),
        ]),
      ]),
    );
  };

  // Lichess-style promotion picker: the four pieces stacked over the promotion
  // square, rendered with chessground's own piece styles on a full-board layer.
  renderPromotionOverlay = () => {
    const pending = this.pendingPromotion;
    const session = this.session;
    if (!pending || !session) return undefined;
    const orientation = session.orientation();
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

  renderActions = () => {
    if (this.paused || this.loading) return undefined;
    const puzzle = this.next?.puzzle;
    const analyze =
      puzzle && !puzzle.hanging
        ? h(
            'a.btn.btn-outline-secondary',
            {
              attrs: {
                href: `https://lichess.org/training/${puzzle.id}`,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
            },
            'Analyze on Lichess',
          )
        : undefined;
    if (puzzle?.hanging) return undefined;
    if (this.phase === 'choice') {
      return h('div.d-flex.flex-wrap.gap-2', [
        h('button.btn.btn-warning', { on: { click: this.retry } }, 'Retry'),
        h('button.btn.btn-outline-secondary', { on: { click: this.nextPuzzle } }, 'Next puzzle'),
        h('button.btn.btn-outline-secondary', { on: { click: this.showSolution } }, 'Show solution'),
        analyze,
      ]);
    }
    if (this.phase === 'practice' && !this.practiceSolved)
      return h('div.d-flex.flex-wrap.gap-2', [
        h('button.btn.btn-outline-secondary', { on: { click: this.showSolution } }, 'Show solution'),
        analyze,
      ]);
    if (this.phase === 'solution' || this.practiceSolved)
      return h('div.d-flex.flex-wrap.gap-2', [
        h('button.btn.btn-primary.btn-lg', { on: { click: this.nextPuzzle } }, 'Next puzzle'),
        analyze,
      ]);
    return undefined;
  };

  renderSummary = () => {
    const plan = this.next?.plan;
    const counts = plan?.counts;
    return h('div.mt-4', [
      h('h2', 'Daily plan complete'),
      counts
        ? h('div.row.mb-4', [
            statCard('Tasks', String(counts.total)),
            statCard('Solved', String(counts.solved)),
            statCard('Failed', String(counts.failed)),
            statCard('Accuracy', formatPercent(counts.completed ? counts.solved / counts.completed : 0)),
          ])
        : undefined,
      h('h3', 'Lichess sync'),
      this.renderSubmissions(),
      h('a.btn.btn-outline-secondary', { attrs: href('/endpoint/daily-plan') }, 'Back to daily plan'),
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

const statCard = (label: string, value: string) =>
  h(
    'div.col-md-3.mb-2',
    h(
      'div.card.text-center',
      h('div.card-body', [h('div.display-6', value), h('div.text-body-secondary', label)]),
    ),
  );
