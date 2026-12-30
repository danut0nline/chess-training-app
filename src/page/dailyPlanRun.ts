import { h, type VNode } from 'snabbdom';
import page from 'page';
import { Chess } from 'chess.js';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { turnIndicator } from '../view/turnIndicator';
import { href } from '../view/util';
import { statCard } from '../view/components';
import { errorMessage } from '../util';
import { PuzzleSession } from '../puzzle/session';
import { blindPositionFromPgn } from '../puzzle/blindPosition';
import { playBoardSound } from '../board/sounds';
import { sameSet, uciOf } from '../puzzle/ui';
import { apiGet, apiPost } from '../dailyPlan/api';
import { formatPercent } from '../woodpecker/util';
import type { LichessSubmissionSummary } from '../../shared/lichess';
import type { PuzzleRunItem } from '../../shared/puzzle';
import type { SolvePuzzleGame } from '../../shared/solve';
import { HANG_EXERCISE_LABELS } from '../../shared/hanging';
import type { HangingAnswer, HangingExercise } from '../../shared/hanging';
import {
  localPlanDate,
  type DailyPlanKind,
  type DailyPlanNext,
  type DailyPlanSummary,
} from '../../shared/dailyPlan';
import { PuzzleRunCore } from './puzzleRunCore';

const kindLabel = (kind: DailyPlanKind): string =>
  kind === 'review'
    ? 'Puzzle review'
    : kind === 'reviewMistake'
      ? 'Review mistake'
      : kind === 'rating'
        ? 'Rating puzzle'
        : kind === 'calculation'
          ? 'Complete calculation'
          : kind === 'blind'
            ? 'Blind tactics'
            : kind === 'endgame'
              ? 'Weekly endgame'
              : kind === 'opening'
                ? 'Opening repertoire'
                : 'Hanging pieces';

export class DailyPlanRunPage extends PuzzleRunCore {
  planDate = localPlanDate();
  next?: DailyPlanNext;
  hangingChess?: Chess;
  hangingStep: 'first' | 'reply' = 'first';
  hangingFirstMove?: string;
  hangingAfterFirstFen?: string;
  hangingMarks: Key[] = [];
  hangingLastMove?: [Key, Key];
  hangingDone = false;
  checkingVariationAnswer = false;
  private retryId?: string;

  constructor(app: App) {
    super(app);
    this.load();
    this.loadSubmissions();
  }

  protected isBlind(): boolean {
    return this.next?.puzzle?.kind === 'blind';
  }

  isHanging = (): boolean => this.next?.puzzle?.kind === 'hanging';

  protected isHangingPuzzle(): boolean {
    return this.isHanging();
  }

  isCompleteCalculation = (): boolean => this.next?.puzzle?.mode === 'completeCalculation';

  promptText(): string {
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
    return super.promptText();
  }

  protected blindHiddenPliesTitle(): string {
    return 'How many plies should be hidden? (Applies to the next blind puzzle)';
  }

  protected blindHiddenPliesHelp(): string {
    return `The next blind puzzle will begin ${this.blindHiddenPlies} plies before its tactical position.`;
  }

  protected load = async () => {
    const showLoading = !this.loading;
    this.loading = true;
    if (showLoading) this.redraw();
    try {
      const session = this.next?.plan.sessionId;
      const next = await apiGet<DailyPlanNext>(
        `/next?date=${encodeURIComponent(this.planDate)}${session ? `&sessionId=${encodeURIComponent(session)}` : ''}`,
      );
      if (!this.isActive) return;
      this.next = next;
      if (next.openingRecovery) {
        this.error = next.openingRecovery.error;
        this.stopTimer();
      } else if (next.opening) {
        const query = new URLSearchParams({ dailyPlanDate: this.planDate });
        if (next.plan.sessionId) query.set('sessionId', next.plan.sessionId);
        page(`/endpoint/repertoire/run?${query.toString()}`);
        return;
      } else if (next.endgame) {
        page(
          `/endpoint/endgame/runs/${encodeURIComponent(next.endgame.challengeId)}?dailyPlanDate=${encodeURIComponent(this.planDate)}`,
        );
        return;
      } else if (next.done) this.stopTimer();
      else {
        this.retryId = undefined;
        this.beginPuzzle();
      }
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
    if (!this.isActive) return;
    this.loading = false;
    this.redraw();
  };

  private recoverOpening = async (action: 'refresh' | 'skip') => {
    if (this.loading || !this.next?.openingRecovery) return;
    this.loading = true;
    this.redraw();
    try {
      const result = await apiPost<{ refreshed?: boolean; skipped: boolean; error?: string }>(
        `/openings/${action}`,
        {
          date: this.planDate,
          taskId: this.next.openingRecovery.taskId,
          ...(this.next.plan.sessionId ? { sessionId: this.next.plan.sessionId } : {}),
        },
      );
      if (!this.isActive) return;
      if (!result.refreshed && !result.skipped)
        throw new Error(result.error ?? 'Opening recovery did not complete. Refresh or skip again.');
      this.error = '';
      await this.load();
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
      this.loading = false;
      this.redraw();
    }
  };

  beginPuzzle = () => {
    const puzzle = this.next?.puzzle;
    if (!puzzle) return;
    this.board?.setShapes([]);
    // Chessground creates its SVG drawing layer only when the board is initialized.
    if (puzzle.hanging?.type === 'variationBlunder' && this.board && !this.board.state.drawable.visible) {
      this.board.destroy();
      this.board = undefined;
    }
    if (puzzle.hanging) {
      this.session = undefined;
      this.hangingChess = new Chess(puzzle.hanging.fen);
      this.hangingStep = 'first';
      this.hangingFirstMove = undefined;
      this.hangingAfterFirstFen = undefined;
      this.hangingMarks = [];
      this.hangingLastMove = undefined;
      this.hangingDone = false;
      this.boardOrientation = puzzle.hanging.orientation;
    } else {
      this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
      this.hangingChess = undefined;
      this.hangingMarks = [];
      this.hangingLastMove = undefined;
      this.boardOrientation = this.session.orientation();
    }
    this.resetBlindState(puzzle.fen);
    this.startPuzzleRun();
    if (this.isBlind()) void this.loadBlindGame(puzzle.id, puzzle.fen, puzzle.moves);
  };

  loadBlindGame = async (puzzleId: string, puzzleFen: string, puzzleMoves: string) => {
    const requestId = ++this.blindGameRequestId;
    try {
      const { pgn } = await apiGet<SolvePuzzleGame>(
        `/puzzles/${puzzleId}/game?date=${encodeURIComponent(this.planDate)}`,
      );
      if (!this.isActive || requestId !== this.blindGameRequestId || this.next?.puzzle?.id !== puzzleId)
        return;
      const setupMove = puzzleMoves.split(/\s+/)[0];
      if (!setupMove) throw new Error('The puzzle has no setup move.');
      const position = blindPositionFromPgn(pgn, puzzleFen, setupMove, this.blindActiveHiddenPlies);
      this.setBlindBoardStart(position.fen);
      this.blindInitialMoves = position.history;
      this.syncBoard();
    } catch (err) {
      if (!this.isActive || requestId !== this.blindGameRequestId || this.next?.puzzle?.id !== puzzleId)
        return;
      this.setBlindBoardStart(puzzleFen);
      this.blindInitialMoves = this.session?.game.history().slice(0, 1) ?? [];
      this.blindGameError =
        err instanceof Error
          ? `Could not use the full Lichess game: ${err.message}`
          : 'Could not use the full Lichess game.';
      this.syncBoard();
    } finally {
      if (this.isActive && requestId === this.blindGameRequestId && this.next?.puzzle?.id === puzzleId) {
        this.blindGameLoading = false;
        if (this.phase === 'playing' && !this.attemptSent && !this.paused) {
          this.startedAt = Date.now();
          this.startTimer();
        }
        this.redraw();
      }
    }
  };

  protected hasBoardPosition(): boolean {
    return Boolean(this.session || this.hangingChess);
  }

  boardConfig(): Config {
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
        ...(exercise.type === 'variationBlunder'
          ? {
              drawable: {
                enabled: false,
                visible: true,
                shapes: this.hangingMarks.map(orig => ({ orig, brush: 'blue' })),
              },
            }
          : {}),
        events: { select: key => this.onHangingSelect(key) },
        animation: { enabled: true, duration: 200 },
        highlight: { lastMove: true, check: true },
      };
    }
    return super.boardConfig();
  }

  onMove(orig: Key, dest: Key): void {
    if (this.isHanging()) {
      this.onHangingMove(orig, dest);
      return;
    }
    super.onMove(orig, dest);
  }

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
    this.checkingVariationAnswer = exercise.type === 'variationBlunder';
    this.feedback = undefined;
    this.redraw();
    try {
      const result = await apiPost<{ correct: boolean; plan?: DailyPlanSummary }>('/hanging-attempts', {
        date: this.planDate,
        ...(this.next?.plan.sessionId ? { sessionId: this.next.plan.sessionId } : {}),
        exerciseId: exercise.id,
        answer,
      });
      if (!this.isActive) return;
      this.checkingVariationAnswer = false;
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
      if (!this.isActive) return;
      this.checkingVariationAnswer = false;
      this.attemptSent = false;
      this.feedback = { kind: 'danger', text: errorMessage(err) };
      if (exercise.type === 'oneMoveBlunder') {
        this.hangingChess = new Chess(this.hangingAfterFirstFen ?? exercise.fen);
        this.hangingLastMove = undefined;
      }
      this.redraw();
    }
  };

  protected currentPuzzle = (): PuzzleRunItem | undefined => this.next?.puzzle;

  protected wrongMoveText(): string {
    const kind = this.next?.puzzle?.kind;
    return kind === 'review' || kind === 'reviewMistake'
      ? 'Wrong move - puzzle failed. It is scheduled again tomorrow.'
      : super.wrongMoveText();
  }

  protected submitAttempt = async (
    puzzle: PuzzleRunItem,
    result: 'solved' | 'failed',
    durationMs: number,
  ) => {
    const session = this.session!;
    const plan = await apiPost<DailyPlanSummary>('/attempts', {
      date: this.planDate,
      ...(this.next?.plan.sessionId ? { sessionId: this.next.plan.sessionId } : {}),
      puzzleId: puzzle.id,
      durationMs,
      result,
      movesPlayed: session.userMovesPlayed,
      moves: session.playedUserMoves(),
      ...(this.retryId ? { retryId: this.retryId } : {}),
      ...(result === 'failed' ? { failedAtMove: session.userMovesPlayed + 1 } : {}),
    });
    if (!this.isActive) return;
    if (this.next) this.next.plan = plan;
  };

  protected fetchSubmissions = () => apiGet<LichessSubmissionSummary>('/submissions');

  protected retrySubmissionSync = () => apiPost<LichessSubmissionSummary>('/submissions/retry');

  private retryMistake = () => {
    if (this.paused || this.loading) return;
    this.retryId = crypto.randomUUID();
    this.beginPuzzle();
    this.feedback = { kind: 'info', text: 'Tracked retry - this attempt updates your review schedule.' };
    this.redraw();
  };

  private hangingSolutionText = (ex: HangingExercise, answer?: HangingAnswer): string => {
    if (!answer) return 'Solution revealed.';
    if (ex.type === 'oneMoveBlunder' && answer.kind === 'moves')
      return `Solution: play ${ex.prompt.kind === 'oneMoveBlunder' ? ex.prompt.san : 'the move'}, then ${answer.moves[1]}.`;
    if (ex.type === 'variationBlunder' && answer.kind === 'squares')
      return `Winning move: ${answer.squares.join(' → ')}.`;
    if (ex.type === 'loosePieces' && answer.kind === 'squares')
      return `Undefended pieces: ${answer.squares.join(', ') || 'none'}.`;
    return 'Solution revealed.';
  };

  giveUpHanging = async () => {
    const puzzle = this.next?.puzzle;
    const ex = puzzle?.hanging;
    if (!ex || this.attemptSent || this.hangingDone || this.paused || this.loading) return;
    this.attemptSent = true;
    this.stopTimer();
    this.updateTimerText();
    try {
      const res = await apiPost<{
        correct: boolean;
        gaveUp?: boolean;
        answer?: HangingAnswer;
        plan: DailyPlanSummary;
      }>('/hanging-attempts', {
        date: this.planDate,
        ...(this.next?.plan.sessionId ? { sessionId: this.next.plan.sessionId } : {}),
        exerciseId: ex.id,
        giveUp: true,
      });
      if (!this.isActive) return;
      if (this.next) this.next.plan = res.plan;
      this.hangingDone = true;
      this.hangingChess = undefined;
      this.session = undefined;
      this.feedback = { kind: 'danger', text: `You gave up. ${this.hangingSolutionText(ex, res.answer)}` };
      this.redraw();
    } catch (err) {
      if (!this.isActive) return;
      this.attemptSent = false;
      this.feedback = { kind: 'danger', text: errorMessage(err) };
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', { hook: { destroy: this.destroy } }, [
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
        this.error ? h('div.alert.alert-danger', { attrs: { role: 'alert' } }, this.error) : undefined,
        this.next === undefined
          ? h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }))
          : this.next.done
            ? this.renderSummary()
            : this.next.openingRecovery
              ? h('div', [
                  h('h2.h5', 'Opening repertoire'),
                  h(
                    'p',
                    'Refresh the current study reference or skip this opening to continue the daily plan.',
                  ),
                  h(
                    'button.btn.btn-outline-primary.me-2',
                    {
                      attrs: { type: 'button', disabled: this.loading },
                      on: { click: () => void this.recoverOpening('refresh') },
                    },
                    'Refresh stale opening',
                  ),
                  h(
                    'button.btn.btn-outline-danger',
                    {
                      attrs: { type: 'button', disabled: this.loading },
                      on: { click: () => void this.recoverOpening('skip') },
                    },
                    'Skip unavailable opening',
                  ),
                ])
              : this.renderPuzzle(),
      ]),
      this.renderSubmissionLine(),
    );

  protected renderHeader = () => {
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

  protected puzzleTitle(): string {
    const puzzle = this.next?.puzzle;
    return puzzle ? `Puzzle ${puzzle.index} / ${puzzle.total}` : 'Loading...';
  }

  protected puzzleBadge(): VNode | undefined {
    const puzzle = this.next?.puzzle;
    return puzzle
      ? h(
          'span.badge.text-bg-info.align-middle.ms-2',
          puzzle.hanging ? HANG_EXERCISE_LABELS[puzzle.hanging.type] : kindLabel(puzzle.kind),
        )
      : undefined;
  }

  protected showRatingThemesToggle(): boolean {
    return Boolean(this.next?.puzzle && !this.next.puzzle.hanging);
  }

  protected renderTurnIndicator(): VNode | undefined {
    return this.hangingChess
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
        : undefined;
  }

  protected renderBoardExtraOverlay = (): VNode | undefined => {
    if (!this.checkingVariationAnswer) return undefined;
    const ranks = this.boardOrientation === 'black' ? '12345678' : '87654321';
    const row = [...ranks].findIndex(rank => !this.hangingMarks.some(key => key[1] === rank));
    return h(
      'div.d-flex.align-items-center.justify-content-center.text-white.rounded',
      {
        attrs: {
          role: 'status',
          'aria-live': 'polite',
          style: `position: absolute; top: ${row * 12.5}%; left: 0; width: 100%; height: 12.5%; z-index: 14; pointer-events: none;`,
        },
      },
      h(
        'div.d-flex.align-items-center.gap-2.rounded.px-2',
        { attrs: { style: 'height: 100%; background: rgba(0, 0, 0, 0.8);' } },
        [
          h('div.spinner-border.spinner-border-sm', { attrs: { 'aria-hidden': 'true' } }),
          h('span.fw-semibold', 'Checking answer...'),
        ],
      ),
    );
  };

  protected renderActions = () => {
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
    if (puzzle?.hanging) {
      if (this.hangingDone)
        return h('div.d-flex.flex-wrap.gap-2', [
          h('button.btn.btn-primary.btn-lg', { on: { click: this.nextPuzzle } }, 'Next puzzle'),
        ]);
      if (!this.attemptSent)
        return h('div.d-flex.flex-wrap.gap-2', [
          h('button.btn.btn-outline-danger', { on: { click: this.giveUpHanging } }, 'Give up'),
        ]);
      return undefined;
    }
    if (this.phase === 'playing' && !this.attemptSent)
      return h('div.d-flex.flex-wrap.gap-2', [
        h('button.btn.btn-outline-danger', { on: { click: this.giveUpPuzzle } }, 'Give up'),
        analyze,
      ]);
    if (this.phase === 'choice') {
      return h('div.d-flex.flex-wrap.gap-2', [
        h(
          'button.btn.btn-warning',
          { on: { click: puzzle?.kind === 'reviewMistake' ? this.retryMistake : this.retry } },
          puzzle?.kind === 'reviewMistake' ? 'Tracked retry' : 'Retry',
        ),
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
}
