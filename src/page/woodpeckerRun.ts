import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href } from '../view/util';
import { statCard, table } from '../view/components';
import { errorMessage } from '../util';
import { PuzzleSession } from '../puzzle/session';
import { apiGet, apiPost } from '../woodpecker/api';
import { formatDuration, formatPercent, themeLabel } from '../woodpecker/util';
import type { LichessSubmissionSummary } from '../../shared/lichess';
import type { PuzzleRunItem } from '../../shared/puzzle';
import type { NextPuzzle, Report, Run, WoodpeckerSet } from '../../shared/woodpecker';
import { PuzzleRunCore } from './puzzleRunCore';

export class WoodpeckerRunPage extends PuzzleRunCore {
  readonly runId: string;
  next?: NextPuzzle;
  report?: Report;

  constructor(app: App, runId: string) {
    super(app);
    this.runId = runId;
    this.load();
    this.loadSubmissions();
  }

  protected load = async () => {
    const showLoading = !this.loading;
    this.loading = true;
    if (showLoading) this.redraw();
    try {
      const next = await apiGet<NextPuzzle>(`/runs/${this.runId}/next`);
      if (!this.isActive) return;
      this.next = next;
      this.loading = false;
      if (next.done) await this.loadReport();
      else this.beginPuzzle();
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
      this.loading = false;
    }
    if (!this.isActive) return;
    this.redraw();
  };

  loadReport = async () => {
    try {
      const report = await apiGet<Report>(`/runs/${this.runId}/report`);
      if (!this.isActive) return;
      this.report = report;
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
    }
  };

  beginPuzzle = () => {
    const puzzle = this.next?.puzzle;
    if (!puzzle) return;
    this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
    this.boardOrientation = this.session.orientation();
    this.startPuzzleRun();
  };

  protected currentPuzzle = (): PuzzleRunItem | undefined => this.next?.puzzle;

  isCompleteCalculation = (): boolean => this.next?.run.mode === 'completeCalculation';

  // Total time recorded for the set so far, summed over every cycle.
  runTotalMs = (): number => this.next?.run.roundStats.reduce((sum, stat) => sum + stat.totalMs, 0) ?? 0;

  protected wrongMoveText(): string {
    return 'Wrong move - puzzle failed for this round.';
  }

  protected timeoutFeedbackText(): string {
    return 'Time expired - puzzle failed for this round.';
  }

  protected practiceSolvedText(): string {
    return 'Solved in practice - not counted in the stats.';
  }

  protected retryFeedbackText(): string {
    return 'Retry mode - this will not be counted in the stats.';
  }

  protected submitAttempt = async (
    puzzle: PuzzleRunItem,
    result: 'solved' | 'failed',
    durationMs: number,
  ) => {
    const session = this.session!;
    const run = await apiPost<Run>(`/runs/${this.runId}/attempts`, {
      puzzleId: puzzle.id,
      round: this.next?.puzzle?.round,
      durationMs,
      result,
      movesPlayed: session.userMovesPlayed,
      moves: session.playedUserMoves(),
      ...(result === 'failed' ? { failedAtMove: session.userMovesPlayed + 1 } : {}),
    });
    if (!this.isActive) return;
    if (this.next) this.next.run = run;
  };

  protected fetchSubmissions = () => apiGet<LichessSubmissionSummary>(`/runs/${this.runId}/submissions`);

  protected retrySubmissionSync = () =>
    apiPost<LichessSubmissionSummary>('/submissions/retry', { runId: this.runId });

  createFollowUp = async () => {
    const report = this.report;
    if (!report || !report.weaknesses.length) return;
    try {
      const data = await apiGet<{ set: WoodpeckerSet; runs: Run[] }>(`/sets/${report.setId}`);
      if (!this.isActive) return;
      const set = await apiPost<WoodpeckerSet>('/sets', {
        name: `${data.set.name} - focus`,
        themes: report.weaknesses.slice(0, 3).map(w => w.theme),
        difficulty: data.set.difficulty,
        puzzleCount: data.set.puzzleCount,
        repetitions: data.set.repetitions,
        mode: data.set.mode,
      });
      if (!this.isActive) return;
      page(`/endpoint/woodpecker/sets/${set.id}`);
    } catch (err) {
      if (!this.isActive) return;
      this.error = errorMessage(err);
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', { hook: { destroy: this.destroy } }, [
        breadcrumbs([
          { label: 'Home', path: '/' },
          { label: 'Woodpecker training', path: '/endpoint/woodpecker' },
          { label: this.next?.run.setName ?? 'Run' },
        ]),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.next?.done ? h('div.mt-4', [this.renderHeader(), this.renderReport()]) : this.renderPuzzle(),
      ]),
      this.renderSubmissionLine(),
    );

  protected renderHeader = () => {
    const run = this.next?.run;
    if (!run) return h('h2.h5.mb-2', 'Woodpecker run');
    const total = run.setSize * run.rounds;
    const done = run.solved + run.failed;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return h('div', [
      h('h2.h5.mb-2', [
        run.setName,
        run.mode === 'completeCalculation'
          ? h('span.badge.text-bg-info.align-middle.ms-2', 'Complete calculation')
          : undefined,
      ]),
      h(
        'p.lead',
        `Round ${run.round} of ${run.rounds} · ${done} of ${total} puzzles · ${formatPercent(run.total ? run.solved / run.total : 0)} accuracy · ${formatDuration(this.runTotalMs())} total`,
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
    return puzzle ? `Puzzle ${puzzle.index} / ${puzzle.roundTotal}` : 'Loading...';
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
    if (this.phase === 'playing' && !this.attemptSent)
      return h('div.d-flex.flex-wrap.gap-2', [
        h('button.btn.btn-outline-danger', { on: { click: this.giveUpPuzzle } }, 'Give up'),
        h(
          'button.btn.btn-outline-secondary',
          { attrs: { type: 'button' }, on: { click: this.showPlans } },
          'Show plans',
        ),
        analyze,
      ]);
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
        h('button.btn.btn-outline-secondary', { on: { click: this.nextPuzzle } }, 'Next puzzle'),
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

  renderReport = () => {
    const report = this.report;
    if (!report) return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    return h('div', [
      h('h2', 'Run complete'),
      h('div.row.mb-4', [
        statCard('Accuracy', formatPercent(report.accuracy)),
        statCard('Solved', `${report.solved}`),
        statCard('Failed', `${report.failed}`),
        statCard('Total time', formatDuration(report.totalMs)),
      ]),
      h('h3', 'Lichess sync'),
      this.renderSubmissions(),
      h('h3', 'Rounds'),
      table(
        ['Round', 'Puzzles', 'Accuracy', 'Avg time', 'Total time'],
        report.rounds.map(r => [
          String(r.round),
          String(r.attempts),
          formatPercent(r.accuracy),
          formatDuration(r.avgMs),
          formatDuration(r.totalMs),
        ]),
      ),
      h('h3', 'Themes'),
      report.themes.length
        ? table(
            ['Theme', 'Attempts', 'Accuracy', 'Avg time'],
            report.themes.map(t => [
              themeLabel(t.theme),
              String(t.attempts),
              formatPercent(t.accuracy),
              formatDuration(t.avgMs),
            ]),
          )
        : h('p.text-body-secondary', 'No theme data yet.'),
      h('h3', 'Areas for improvement'),
      this.renderWeaknesses(),
      h(
        'a.btn.btn-outline-secondary',
        { attrs: href(`/endpoint/woodpecker/sets/${report.setId}`) },
        'Back to set',
      ),
    ]);
  };

  renderWeaknesses = () => {
    const report = this.report!;
    if (!report.weaknesses.length)
      return h('p.text-body-secondary', 'Not enough attempts per theme to rank weaknesses yet.');
    return h('div.mb-3', [
      h(
        'ol.list-group.mb-3',
        report.weaknesses
          .slice(0, 5)
          .map(w =>
            h('li.list-group-item.d-flex.justify-content-between', [
              themeLabel(w.theme),
              h('span.badge.text-bg-danger', w.score.toFixed(1)),
            ]),
          ),
      ),
      h(
        'button.btn.btn-success',
        { on: { click: this.createFollowUp } },
        'Create follow-up set from weakest themes',
      ),
    ]);
  };
}
