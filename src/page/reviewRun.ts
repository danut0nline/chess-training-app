import { h } from 'snabbdom';
import type { VNode } from 'snabbdom';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href } from '../view/util';
import { statCard } from '../view/components';
import { errorMessage } from '../util';
import { PuzzleSession } from '../puzzle/session';
import { apiGet, apiPost } from '../review/api';
import { formatPercent } from '../woodpecker/util';
import type { LichessSubmissionSummary } from '../../shared/lichess';
import type { PuzzleRunItem } from '../../shared/puzzle';
import type { ReviewAttemptResult, ReviewNext } from '../../shared/review';
import { PuzzleRunCore } from './puzzleRunCore';

export class ReviewRunPage extends PuzzleRunCore {
  next?: ReviewNext;
  startDue?: number;
  solved = 0;
  failed = 0;

  constructor(app: App) {
    super(app);
    this.load();
    this.loadSubmissions();
  }

  protected hintInBoardControls = (): boolean => false;

  protected load = async () => {
    const showLoading = !this.loading;
    this.loading = true;
    if (showLoading) this.redraw();
    try {
      const next = await apiGet<ReviewNext>('/next');
      if (!this.isActive) return;
      this.next = next;
      this.loading = false;
      if (this.startDue === undefined && !next.done) this.startDue = next.due;
      if (next.done) this.stopTimer();
      else this.beginPuzzle();
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
      this.loading = false;
    }
    if (!this.isActive) return;
    this.redraw();
  };

  beginPuzzle = () => {
    const puzzle = this.next?.puzzle;
    if (!puzzle) return;
    this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
    this.boardOrientation = this.session.orientation();
    this.startPuzzleRun();
  };

  protected currentPuzzle = (): PuzzleRunItem | undefined => this.next?.puzzle;

  isCompleteCalculation = (): boolean => false;

  protected wrongMoveText(): string {
    return 'Wrong move - puzzle failed. It is scheduled again tomorrow.';
  }

  protected practiceSolvedText(): string {
    return 'Solved in practice - not counted in the review.';
  }

  protected retryFeedbackText(): string {
    return 'Retry mode - this will not be counted in the review.';
  }

  protected submitAttempt = async (
    puzzle: PuzzleRunItem,
    result: 'solved' | 'failed',
    durationMs: number,
  ) => {
    const session = this.session!;
    const summary = await apiPost<ReviewAttemptResult>('/attempts', {
      puzzleId: puzzle.id,
      durationMs,
      result,
      movesPlayed: session.userMovesPlayed,
      moves: session.playedUserMoves(),
      ...(result === 'failed' ? { failedAtMove: session.userMovesPlayed + 1 } : {}),
    });
    if (!this.isActive) return;
    if (this.next) {
      this.next.due = summary.due;
      this.next.total = summary.total;
      this.next.nextDueAt = summary.nextDueAt;
    }
    if (result === 'solved') this.solved++;
    else this.failed++;
  };

  protected fetchSubmissions = () => apiGet<LichessSubmissionSummary>('/submissions');

  protected retrySubmissionSync = () => apiPost<LichessSubmissionSummary>('/submissions/retry');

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

  protected renderHeader = () => {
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

  protected puzzleTitle(): string {
    const puzzle = this.next?.puzzle;
    return puzzle
      ? `Puzzle ${Math.max(1, this.solved + this.failed + (this.attemptSent ? 0 : 1))}`
      : 'Loading...';
  }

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
    const hint = this.renderHintAction();
    const secondary = (...items: Array<VNode | undefined>) => {
      const visible = items.filter((item): item is VNode => item !== undefined);
      return visible.length ? h('div.d-flex.flex-wrap.gap-2.align-items-center', visible) : undefined;
    };
    const group = (primary: Array<VNode | undefined>, extra: Array<VNode | undefined> = []) =>
      h('div.d-flex.flex-column.gap-2', [
        h(
          'div.d-flex.flex-wrap.gap-2.align-items-center',
          primary.filter((item): item is VNode => item !== undefined),
        ),
        secondary(hint, ...extra),
      ]);

    if (this.phase === 'playing' && !this.attemptSent)
      return group(
        [h('button.btn.btn-outline-danger', { on: { click: this.giveUpPuzzle } }, 'Give up')],
        [
          h(
            'button.btn.btn-outline-secondary',
            { attrs: { type: 'button' }, on: { click: this.showPlans } },
            'Show plans',
          ),
          analyze,
        ],
      );
    if (this.phase === 'choice') {
      return group(
        [
          h('button.btn.btn-primary', { on: { click: this.nextPuzzle } }, 'Next puzzle'),
          h('button.btn.btn-warning', { on: { click: this.retry } }, 'Retry'),
          h('button.btn.btn-outline-secondary', { on: { click: this.showSolution } }, 'Show solution'),
        ],
        [analyze],
      );
    }
    if (this.phase === 'practice' && !this.practiceSolved)
      return group(
        [h('button.btn.btn-primary', { on: { click: this.nextPuzzle } }, 'Next puzzle')],
        [
          h('button.btn.btn-outline-secondary', { on: { click: this.showSolution } }, 'Show solution'),
          analyze,
        ],
      );
    if (this.phase === 'solution' || this.practiceSolved)
      return group(
        [h('button.btn.btn-primary.btn-lg', { on: { click: this.nextPuzzle } }, 'Next puzzle')],
        [analyze],
      );
    return secondary(hint, analyze);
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
}
