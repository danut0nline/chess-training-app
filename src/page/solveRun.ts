import { h, type VNode } from 'snabbdom';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href } from '../view/util';
import { statCard } from '../view/components';
import { errorMessage } from '../util';
import { PuzzleSession } from '../puzzle/session';
import { blindPositionFromPgn } from '../puzzle/blindPosition';
import { apiGet, apiPost } from '../solve/api';
import { formatPercent } from '../woodpecker/util';
import type { LichessSubmissionSummary } from '../../shared/lichess';
import type { PuzzleRunItem } from '../../shared/puzzle';
import type { SolveKind, SolveNext, SolvePuzzleGame, SolveSessionSummary } from '../../shared/solve';
import { PuzzleRunCore } from './puzzleRunCore';

const kindLabel = (kind: SolveKind): string =>
  kind === 'calculation' ? 'Complete calculation' : 'Normal puzzle';

export class SolveRunPage extends PuzzleRunCore {
  readonly sessionId: string;
  readonly blindMode: boolean;
  readonly visualization: boolean;
  next?: SolveNext;

  constructor(app: App, sessionId: string, blindMode = false, visualization = false) {
    super(app);
    this.sessionId = sessionId;
    this.blindMode = blindMode;
    this.visualization = visualization;
    this.load();
    this.loadSubmissions();
  }

  get activityPath() {
    return this.visualization
      ? '/endpoint/visualization'
      : this.blindMode
        ? '/endpoint/blind'
        : '/endpoint/solve';
  }

  get activityTitle() {
    return this.visualization
      ? 'Visualization practice'
      : this.blindMode
        ? 'Blind tactics'
        : 'Puzzle solving';
  }

  protected isBlind(): boolean {
    return this.blindMode;
  }

  isCompleteCalculation = (): boolean => this.next?.puzzle?.mode === 'completeCalculation';

  promptText(): string {
    if (this.blindMode && (this.phase === 'playing' || (this.phase === 'practice' && !this.practiceSolved)))
      return 'Click a piece, then click its destination square.';
    return super.promptText();
  }

  protected load = async () => {
    const showLoading = !this.loading;
    this.loading = true;
    if (showLoading) this.redraw();
    try {
      const next = await apiGet<SolveNext>(`/sessions/${this.sessionId}/next`);
      if (!this.isActive) return;
      this.next = next;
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
    this.resetBlindState(puzzle.fen);
    this.startPuzzleRun();
    if (this.blindMode) void this.loadBlindGame(puzzle.id, puzzle.fen, puzzle.moves);
  };

  loadBlindGame = async (puzzleId: string, puzzleFen: string, puzzleMoves: string) => {
    const requestId = ++this.blindGameRequestId;
    try {
      const { pgn } = await apiGet<SolvePuzzleGame>(`/sessions/${this.sessionId}/puzzles/${puzzleId}/game`);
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

  protected currentPuzzle = (): PuzzleRunItem | undefined => this.next?.puzzle;

  protected submitAttempt = async (
    puzzle: PuzzleRunItem,
    result: 'solved' | 'failed',
    durationMs: number,
  ) => {
    const session = this.session!;
    const summary = await apiPost<SolveSessionSummary>(`/sessions/${this.sessionId}/attempts`, {
      puzzleId: puzzle.id,
      durationMs,
      result,
      movesPlayed: session.userMovesPlayed,
      moves: session.playedUserMoves(),
      ...(result === 'failed' ? { failedAtMove: session.userMovesPlayed + 1 } : {}),
    });
    if (!this.isActive) return;
    if (this.next) this.next.session = summary;
  };

  protected fetchSubmissions = () => apiGet<LichessSubmissionSummary>('/submissions');

  protected retrySubmissionSync = () => apiPost<LichessSubmissionSummary>('/submissions/retry');

  render = () =>
    layout(
      this.app,
      h('div', { hook: { destroy: this.destroy } }, [
        breadcrumbs([
          { label: 'Home', path: '/' },
          {
            label: this.activityTitle,
            path: this.activityPath,
          },
          {
            label: this.next?.done
              ? 'Session summary'
              : this.next?.puzzle
                ? `${this.visualization ? 'Visualization puzzle' : this.blindMode ? 'Blind puzzle' : 'Puzzle'} ${this.next.puzzle.index}`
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

  protected renderHeader = () => {
    const session = this.next?.session;
    const title = this.activityTitle;
    if (!session) return h('h2.h5.mb-2', title);
    const counts = session.counts;
    return h('div', [
      h('h2.h5.mb-2', [
        title,
        session.selection === 'weakness'
          ? h('span.badge.text-bg-primary.align-middle.ms-2', 'Weakness training')
          : undefined,
      ]),
      h(
        'p.lead',
        `${counts.completed} completed · ${counts.solved} solved · ${counts.failed} failed · ${formatPercent(counts.completed ? counts.solved / counts.completed : 0)} accuracy`,
      ),
      h('div.d-flex.align-items-center.gap-2.mb-4', [this.renderPauseButton(), this.renderFinishButton()]),
    ]);
  };

  protected puzzleTitle(): string {
    const puzzle = this.next?.puzzle;
    return puzzle
      ? `${this.visualization ? 'Visualization puzzle' : this.blindMode ? 'Blind puzzle' : 'Puzzle'} ${puzzle.index}`
      : 'Loading...';
  }

  protected puzzleBadge(): VNode | undefined {
    const puzzle = this.next?.puzzle;
    return puzzle && !this.blindMode
      ? h('span.badge.text-bg-info.align-middle.ms-2', kindLabel(puzzle.kind))
      : undefined;
  }

  renderFinishButton = () => {
    if (!this.next || this.next.done) return undefined;
    return h(
      'button.btn.btn-sm.btn-outline-secondary',
      {
        attrs: { type: 'button', ...(this.finishing ? { disabled: 'disabled' } : {}) },
        on: { click: this.finishSession },
      },
      this.finishing ? 'Finishing...' : 'Finish session',
    );
  };

  protected renderActions = () => {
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
        h(
          'button.btn.btn-outline-secondary',
          { attrs: this.finishing ? { disabled: 'disabled' } : {}, on: { click: this.finishSession } },
          this.finishing ? 'Finishing...' : 'Finish session',
        ),
        analyze,
      ]);
    }
    if (this.phase === 'practice' && !this.practiceSolved)
      return h('div.d-flex.flex-wrap.gap-2', [
        h('button.btn.btn-outline-secondary', { on: { click: this.showSolution } }, 'Show solution'),
        h(
          'button.btn.btn-outline-secondary',
          { attrs: this.finishing ? { disabled: 'disabled' } : {}, on: { click: this.finishSession } },
          this.finishing ? 'Finishing...' : 'Finish session',
        ),
        analyze,
      ]);
    if (this.phase === 'solution' || this.practiceSolved)
      return h('div.d-flex.flex-wrap.gap-2', [
        h('button.btn.btn-primary.btn-lg', { on: { click: this.nextPuzzle } }, 'Next puzzle'),
        h(
          'button.btn.btn-outline-secondary',
          { attrs: this.finishing ? { disabled: 'disabled' } : {}, on: { click: this.finishSession } },
          this.finishing ? 'Finishing...' : 'Finish session',
        ),
        analyze,
      ]);
    return undefined;
  };

  finishSession = async () => {
    if (this.finishing) return;
    this.finishing = true;
    this.redraw();
    try {
      await apiPost<SolveSessionSummary>(`/sessions/${this.sessionId}/finish`);
      if (!this.isActive) return;
      await this.load();
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
      this.finishing = false;
      this.redraw();
    }
  };

  renderSummary = () => {
    const session = this.next?.session;
    const counts = session?.counts;
    return h('div.mt-4', [
      h('h2', 'Session complete'),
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
      h(
        'a.btn.btn-outline-secondary',
        { attrs: href(this.activityPath) },
        this.visualization
          ? 'Back to visualization practice'
          : this.blindMode
            ? 'Back to blind tactics'
            : 'Back to puzzle solving',
      ),
    ]);
  };
}
