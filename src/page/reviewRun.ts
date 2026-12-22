import { h } from 'snabbdom';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import { apiUrl } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { turnIndicator } from '../view/turnIndicator';
import { href } from '../view/util';
import { statCard } from '../view/components';
import { errorMessage } from '../util';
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
import { loadSoundEnabled, playBoardSound, saveSoundEnabled, setSoundEnabled } from '../board/sounds';
import { PuzzleSession } from '../puzzle/session';
import { PROMOTION_PIECES } from '../puzzle/ui';
import { apiGet, apiPost } from '../review/api';
import { formatDuration, formatPercent, themeLabel } from '../woodpecker/util';
import type { LichessSubmissionSummary } from '../../shared/lichess';
import type { ReviewAttemptResult, ReviewNext } from '../../shared/review';
import { RUN_TIMER_TICK_MS, RunTimer, setTimerText } from './runTimer';
import { syncAttemptExtras } from './attemptSync';

type Phase = 'playing' | 'choice' | 'practice' | 'solution';

export class ReviewRunPage {
  readonly app: App;
  next?: ReviewNext;
  session?: PuzzleSession;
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
  startDue?: number;
  solved = 0;
  failed = 0;
  isActive = true;

  constructor(app: App) {
    this.app = app;
    setSoundEnabled(this.soundOn);
    this.load();
    this.loadSubmissions();
  }

  redraw = () => {
    if (this.isActive) this.app.redraw(this.render());
  };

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

  loadSubmissions = async (redraw = true) => {
    try {
      const summary = await apiGet<LichessSubmissionSummary>('/submissions');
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
      const summary = await apiPost<LichessSubmissionSummary>('/submissions/retry');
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

  elapsedMs = (): number => {
    const end = this.paused ? this.pausedAt : Date.now();
    return Math.min(Math.max(0, end - this.startedAt - this.pausedMs), 60 * 60 * 1000);
  };

  updateTimerText = () => {
    setTimerText(this.timerEl, formatDuration(this.elapsedMs()));
  };

  canPause = (): boolean =>
    !this.attemptSent && (this.phase === 'playing' || (this.phase === 'practice' && !this.practiceSolved));

  pause = () => {
    if (this.paused || !this.canPause()) return;
    this.paused = true;
    this.pausedAt = Date.now();
    this.timerWasRunning = Boolean(this.timer);
    this.stopTimer();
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
    this.syncBoard();
    if (this.timerWasRunning) this.startTimer();
    this.timerWasRunning = false;
    this.updateTimerText();
    this.redraw();
  };

  togglePause = () => {
    if (this.paused) this.resume();
    else this.pause();
  };

  load = async () => {
    const showLoading = !this.loading;
    this.loading = true;
    if (showLoading) this.redraw();
    try {
      const next = await apiGet<ReviewNext>('/next');
      if (!this.isActive) return;
      this.next = next;
      if (this.startDue === undefined && !next.done) this.startDue = next.due;
      if (next.done) this.stopTimer();
      else this.beginPuzzle();
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
    if (!this.isActive) return;
    this.loading = false;
    this.redraw();
  };

  beginPuzzle = () => {
    const puzzle = this.next?.puzzle;
    if (!puzzle) return;
    this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
    this.boardOrientation = this.session.orientation();
    this.startedAt = Date.now();
    this.paused = false;
    this.pausedAt = 0;
    this.pausedMs = 0;
    this.timerWasRunning = false;
    this.phase = 'playing';
    this.pendingPromotion = undefined;
    this.practiceSolved = false;
    this.solutionSan = undefined;
    this.feedback = undefined;
    this.attemptSent = false;
    this.pendingAttempt = undefined;
    this.startTimer();
    this.syncBoard();
    if (this.session.lastMove) playBoardSound(this.session.lastMove.capture ? 'capture' : 'move');
  };

  startTimer = () => {
    if (!this.isActive) return;
    this.stopTimer();
    this.updateTimerText();
    this.timer = new RunTimer({
      tick: () => {
        if (this.attemptSent || this.paused) return false;
        this.updateTimerText();
        return !this.attemptSent && !this.paused;
      },
      delay: () => RUN_TIMER_TICK_MS,
    });
    this.timer.start();
  };

  stopTimer = () => {
    this.timer?.stop();
    this.timer = undefined;
  };

  destroy = () => {
    this.isActive = false;
    this.stopTimer();
    this.stopBoardResize();
  };

  boardConfig = (): Config => {
    const session = this.session!;
    return {
      fen: session.fen(),
      orientation: this.boardOrientation ?? session.orientation(),
      turnColor: session.turn() === 'w' ? 'white' : 'black',
      movable: {
        color: session.turn() === 'w' ? 'white' : 'black',
        free: false,
        dests: session.dests() as Dests,
        events: { after: (orig, dest) => this.onMove(orig, dest) },
      },
      lastMove: session.lastMove ? [session.lastMove.orig as Key, session.lastMove.dest as Key] : undefined,
      animation: { enabled: true, duration: 200 },
      highlight: { lastMove: true, check: true },
      draggable: { enabled: true, showGhost: true },
    };
  };

  syncBoard = () => {
    if (!this.session) return;
    if (this.board) this.board.set(this.boardConfig());
    else if (this.boardEl) this.board = Chessground(this.boardEl, this.boardConfig());
  };

  onMove = (orig: Key, dest: Key) => {
    const session = this.session;
    if (!session || this.pendingPromotion || this.paused) return;
    if (this.phase === 'choice' || this.phase === 'solution' || this.practiceSolved) return;
    if (this.phase === 'playing' && this.attemptSent) return;
    if (session.needsPromotion(orig, dest)) {
      this.pendingPromotion = { from: orig, to: dest };
      this.board?.set({ movable: { dests: new Map() } });
      this.redraw();
      return;
    }
    this.applyMove(orig, dest);
  };

  applyMove = (from: string, to: string, promotion?: string) => {
    const session = this.session;
    if (!session) return;
    const result = session.play(from, to, promotion);
    if (result === 'illegal') {
      this.syncBoard();
      return;
    }
    if (result === 'wrong') {
      this.handleWrong();
      return;
    }
    this.syncBoard();
    playBoardSound(session.lastUserMove?.capture ? 'capture' : 'move');
    if (result === 'correct') {
      setTimeout(() => {
        if (this.isActive && this.session === session)
          playBoardSound(session.lastMove?.capture ? 'capture' : 'move');
      }, 120);
    }
    if (this.phase === 'practice') {
      this.practiceSolved = result === 'solved';
      if (this.practiceSolved) {
        this.feedback = { kind: 'success', text: 'Solved in practice - not counted in the review.' };
        this.board?.set({ movable: { color: undefined, dests: new Map() } });
        playBoardSound('success');
      }
    } else if (result === 'solved') this.finishSolved();
    this.redraw();
  };

  handleWrong = async () => {
    this.syncBoard(); // undo the wrong move on the board
    playBoardSound('wrong');
    if (this.phase === 'practice') {
      this.feedback = { kind: 'info', text: 'Not the solution move - try again (not counted).' };
      this.redraw();
      return;
    }
    this.phase = 'choice';
    this.feedback = { kind: 'danger', text: 'Wrong move - puzzle failed. It is scheduled again tomorrow.' };
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    this.redraw();
    const pending = this.postAttempt('failed');
    this.pendingAttempt = pending;
    await pending;
  };

  finishSolved = async () => {
    const solvedMs = this.elapsedMs();
    this.feedback = { kind: 'success', text: `Solved in ${formatDuration(solvedMs)}.` };
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    playBoardSound('success');
    this.stopTimer();
    this.updateTimerText();
    const pending = this.postAttempt('solved', false);
    this.pendingAttempt = pending;
    const recorded = await pending;
    if (!this.isActive) return;
    // Solving correctly moves on by itself; do not advance if recording failed.
    if (recorded) await this.nextPuzzle();
  };

  postAttempt = async (result: 'solved' | 'failed', redraw = true): Promise<boolean> => {
    const puzzle = this.next?.puzzle;
    if (this.attemptSent || !puzzle || !this.session) return false;
    this.attemptSent = true;
    this.stopTimer();
    this.updateTimerText();
    const durationMs = this.elapsedMs();
    let recorded = false;
    try {
      const summary = await apiPost<ReviewAttemptResult>('/attempts', {
        puzzleId: puzzle.id,
        durationMs,
        result,
        movesPlayed: this.session.userMovesPlayed,
        moves: this.session.playedUserMoves(),
        ...(result === 'failed' ? { failedAtMove: this.session.userMovesPlayed + 1 } : {}),
      });
      if (!this.isActive) return false;
      if (this.next) {
        this.next.due = summary.due;
        this.next.total = summary.total;
        this.next.nextDueAt = summary.nextDueAt;
      }
      if (result === 'solved') this.solved++;
      else this.failed++;
      recorded = true;
    } catch (err) {
      if (!this.isActive) return false;
      this.feedback = { kind: 'danger', text: errorMessage(err) };
    }
    if (recorded) await syncAttemptExtras(this.app.auth, this.loadSubmissions);
    if (redraw || !recorded) this.redraw();
    return recorded;
  };

  retry = () => {
    const puzzle = this.next?.puzzle;
    if (!puzzle || this.paused) return;
    this.phase = 'practice';
    this.practiceSolved = false;
    this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
    this.boardOrientation = this.session.orientation();
    this.feedback = { kind: 'info', text: 'Retry mode - this will not be counted in the review.' };
    this.syncBoard();
    this.updateTimerText();
    this.redraw();
  };

  showSolution = () => {
    this.phase = 'solution';
    this.solutionSan = this.session?.solutionSan() ?? [];
    this.feedback = { kind: 'info', text: 'Solution shown.' };
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    this.redraw();
  };

  choosePromotion = (role: string) => {
    if (this.paused) return;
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
    if (!this.isActive) return;
    await this.load();
  };

  render = () => {
    const reviewed = this.solved + this.failed;
    return layout(
      this.app,
      h('div', { hook: { destroy: this.destroy } }, [
        breadcrumbs([
          { label: 'Home', path: '/' },
          { label: 'Puzzle review', path: '/endpoint/review' },
          { label: this.next?.done ? 'Session summary' : `Review ${reviewed + 1}` },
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
  };

  renderHeader = () => {
    const reviewed = this.solved + this.failed;
    const startDue = this.startDue ?? reviewed + (this.next?.due ?? 0);
    const pct = startDue ? Math.round((reviewed / startDue) * 100) : 0;
    return h('div', [
      h('h2.h5.mb-2', 'Puzzle review'),
      h(
        'p.lead',
        `Reviewed ${reviewed} of ${startDue} · ${this.next?.due ?? 0} due · ${formatPercent(reviewed ? this.solved / reviewed : 0)} accuracy`,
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
        this.session ? turnIndicator(this.session.turn() === 'w' ? 'white' : 'black') : undefined,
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
                  if (this.session) this.board = Chessground(this.boardEl, this.boardConfig());
                },
                destroy: () => {
                  this.stopTimer();
                  this.board?.destroy();
                  this.board = undefined;
                  this.boardEl = undefined;
                },
              },
            }),
            this.renderPromotionOverlay(),
            this.loading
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
                    h('span.fw-semibold', 'Loading puzzle...'),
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
              h(
                'h3.card-title.mb-0',
                puzzle
                  ? `Puzzle ${Math.max(1, this.solved + this.failed + (this.attemptSent ? 0 : 1))}`
                  : 'Loading...',
              ),
              puzzle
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
                : h('p.text-body-secondary', 'Find the best move for the side to move.'),
            this.solutionSan
              ? h('div.mb-3', [
                  h('strong.me-2', 'Solution:'),
                  ...this.solutionSan.map(san => h('span.badge.text-bg-success.me-1', san)),
                ])
              : undefined,
            this.renderActions(),
          ]),
        ),
      ]),
    ]);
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
    const analyze = puzzle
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
    const reviewed = this.solved + this.failed;
    return h('div.mt-4', [
      h('h2', 'Review session complete'),
      h('div.row.mb-4', [
        statCard('Reviewed', String(reviewed)),
        statCard('Solved', String(this.solved)),
        statCard('Failed', String(this.failed)),
        statCard('Accuracy', formatPercent(reviewed ? this.solved / reviewed : 0)),
      ]),
      this.next?.nextDueAt
        ? h('p.text-body-secondary', `Next review is due ${new Date(this.next.nextDueAt).toLocaleString()}.`)
        : h('p.text-body-secondary', 'No cards are scheduled.'),
      h('h3', 'Lichess sync'),
      this.renderSubmissions(),
      h('a.btn.btn-outline-secondary', { attrs: href('/endpoint/review') }, 'Back to puzzle review'),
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
