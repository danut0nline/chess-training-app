import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href, timeFormat } from '../view/util';
import { errorMessage } from '../util';
import { apiDelete, apiGet, apiPost } from '../woodpecker/api';
import {
  difficultyLabel,
  formatDelta,
  formatDuration,
  formatPercent,
  formatSeconds,
  themeLabel,
} from '../woodpecker/util';
import { progressBar, statCard, table } from '../view/components';
import type { RoundStat, Run, WoodpeckerSet, WoodpeckerSetStats } from '../../shared/woodpecker';

export class WoodpeckerSetPage {
  readonly app: App;
  readonly id: string;
  set?: WoodpeckerSet;
  runs?: Run[];
  stats?: WoodpeckerSetStats;
  error?: string;
  busy = false;

  constructor(app: App, id: string) {
    this.app = app;
    this.id = id;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      const [data, stats] = await Promise.all([
        apiGet<{ set: WoodpeckerSet; runs: Run[] }>(`/sets/${this.id}`),
        apiGet<WoodpeckerSetStats>(`/sets/${this.id}/stats`),
      ]);
      this.set = data.set;
      this.runs = data.runs;
      this.stats = stats;
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.redraw();
  };

  startRun = async () => {
    if (this.busy) return;
    this.busy = true;
    this.redraw();
    try {
      const run = await apiPost<Run>(`/sets/${this.id}/runs`);
      page(`/endpoint/woodpecker/runs/${run.id}`);
    } catch (err) {
      this.error = errorMessage(err);
      this.busy = false;
      this.redraw();
    }
  };

  remove = async () => {
    if (!confirm('Delete this set and all of its runs?')) return;
    try {
      await apiDelete(`/sets/${this.id}`);
      page('/endpoint/woodpecker');
    } catch (err) {
      this.error = errorMessage(err);
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([
          { label: 'Home', path: '/' },
          { label: 'Woodpecker training', path: '/endpoint/woodpecker' },
          { label: this.set?.name ?? 'Set' },
        ]),
        h('h1.mt-3', this.set?.name ?? 'Set'),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.set ? this.renderSet() : h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } })),
      ]),
    );

  renderSet = () => {
    const set = this.set!;
    return h('div', [
      h('div.card.mb-4', [
        h('div.card-body', [
          h('div.mb-2', [
            ...(set.themes.length
              ? set.themes.map(t => h('span.badge.text-bg-secondary.me-1', themeLabel(t)))
              : [h('span.badge.text-bg-secondary.me-1', 'All themes')]),
            h('span.text-body-secondary', ` ${difficultyLabel(set.difficulty)} difficulty`),
          ]),
          h('p.mb-3', [
            `${set.puzzleCount} puzzles, repeated ${set.repetitions} times per run.`,
            set.mode === 'completeCalculation'
              ? ' Complete calculation mode: unlimited time before the first move, then 3 seconds per move.'
              : ' Normal mode.',
          ]),
          h('div.d-flex.flex-wrap.gap-2', [
            h(
              'button.btn.btn-primary.btn-lg',
              { on: { click: this.startRun } },
              this.busy ? 'Starting...' : 'Start / resume run',
            ),
            h('button.btn.btn-outline-danger', { on: { click: this.remove } }, 'Delete set'),
          ]),
        ]),
      ]),
      this.renderStats(),
      h('h2', 'Runs'),
      this.renderRuns(),
    ]);
  };

  renderStats = () => {
    const stats = this.stats;
    if (!stats) return undefined;
    return h('section.card.mb-4', [
      h('div.card-header', h('strong', 'Woodpecker statistics')),
      h(
        'div.card-body',
        stats.cycles.length || stats.leeches.length || stats.themes.length
          ? [
              h('div.row', [
                statCard(
                  'First-try rate',
                  stats.firstTryRate === undefined ? '–' : formatPercent(stats.firstTryRate),
                  'col-6 col-md-3',
                ),
                statCard(
                  'Speedup vs cycle 1',
                  stats.speedup === undefined ? '–' : `${stats.speedup.toFixed(2)}×`,
                  'col-6 col-md-3',
                ),
                statCard(
                  'Active cycle',
                  stats.activeCycle === undefined ? '–' : `${stats.activeCycle} / ${stats.rounds}`,
                  'col-6 col-md-3',
                ),
                statCard('Overdue reviews', String(stats.overdueReviews), 'col-6 col-md-3'),
              ]),
              this.renderActiveCycle(stats),
              this.renderCycleBreakdown(stats),
              this.renderRetention(stats),
              this.renderThemeDeltas(stats),
              this.renderActivity(stats),
            ]
          : h(
              'p.text-body-secondary.mb-0',
              'Play a few puzzles to unlock cycle, speed and retention statistics.',
            ),
      ),
    ]);
  };

  renderActiveCycle = (stats: WoodpeckerSetStats) =>
    h('div.d-flex.flex-wrap.align-items-center.gap-3.mb-3', [
      h('div.flex-grow-1', [
        h(
          'div.small.text-body-secondary.mb-1',
          `Active cycle progress: ${stats.activeCycleAttempts} / ${stats.setSize} puzzles · ${stats.cyclesCompleted} / ${stats.rounds} cycles complete`,
        ),
        progressBar(stats.setSize ? stats.activeCycleAttempts / stats.setSize : 0, {
          label: 'Active cycle progress',
          height: 8,
          variant: 'bg-primary',
        }),
      ]),
      h(
        'a.btn.btn-sm.btn-outline-primary',
        { attrs: href('/endpoint/review') },
        `Review due puzzles (${stats.overdueReviews})`,
      ),
    ]);

  renderCycleBreakdown = (stats: WoodpeckerSetStats) => {
    if (!stats.cycles.length) return undefined;
    return h('div.mt-4', [
      h('h3.h5', 'Cycle breakdown'),
      h(
        'p.text-body-secondary',
        'Accuracy per cycle with the change from the previous one, time, pace and speedup over cycle 1.',
      ),
      h(
        'div.table-responsive',
        h('table.table.table-sm.table-striped.align-middle.mb-0', [
          h(
            'thead',
            h(
              'tr',
              ['Cycle', 'Puzzles', 'Accuracy', 'Δ vs prev', 'Time', 'Sec/puzzle', 'Speedup', 'First try'].map(
                label => h('th', label),
              ),
            ),
          ),
          h(
            'tbody',
            stats.cycles.map(cycle =>
              h('tr', [
                h('td', `${cycle.round} / ${stats.rounds}`),
                h('td', `${cycle.attempts} / ${stats.setSize}`),
                h('td', formatPercent(cycle.accuracy)),
                h('td', cycle.accuracyDelta === undefined ? '–' : deltaNode(cycle.accuracyDelta)),
                h('td', formatDuration(cycle.totalMs)),
                h('td', formatSeconds(cycle.secPerPuzzle)),
                h('td', cycle.speedup === undefined ? '–' : `${cycle.speedup.toFixed(2)}×`),
                h(
                  'td',
                  cycle.firstTryAttempts ? formatPercent(cycle.firstTrySolved / cycle.firstTryAttempts) : '–',
                ),
              ]),
            ),
          ),
        ]),
      ),
    ]);
  };

  renderRetention = (stats: WoodpeckerSetStats) =>
    h('div.mt-4', [
      h('h3.h5', 'Retention'),
      stats.leeches.length
        ? h('div', [
            h(
              'p.text-body-secondary',
              'Leech puzzles failed in two or more cycles. Rework them in the review queue.',
            ),
            h(
              'div.list-group.mb-2',
              stats.leeches.map(leech =>
                h('div.list-group-item', [
                  h('div.d-flex.flex-wrap.justify-content-between.gap-2', [
                    h('span', [
                      h('strong', leech.puzzleId),
                      leech.rating === undefined
                        ? undefined
                        : h('span.text-body-secondary', ` · rating ${leech.rating}`),
                    ]),
                    h('span.badge.text-bg-danger', `${leech.failedCycles} cycles failed`),
                  ]),
                  h('div.small.text-body-secondary.mt-1', [
                    ...leech.themes.map(theme => h('span.badge.text-bg-secondary.me-1', themeLabel(theme))),
                    leech.dueAt === undefined
                      ? `${leech.failedAttempts} failed attempts`
                      : `review due ${timeFormat(new Date(leech.dueAt))}`,
                  ]),
                ]),
              ),
            ),
            h(
              'a.btn.btn-sm.btn-outline-primary',
              { attrs: href('/endpoint/review') },
              'Review these puzzles',
            ),
          ])
        : h('p.text-body-secondary', 'No leech puzzles yet: no puzzle has failed in two different cycles.'),
    ]);

  renderThemeDeltas = (stats: WoodpeckerSetStats) => {
    if (!stats.themes.length) return undefined;
    const themes = [...stats.themes].sort((a, b) => a.delta - b.delta);
    return h('div.mt-4', [
      h('h3.h5', 'Theme accuracy vs baseline'),
      h(
        'p.text-body-secondary',
        stats.baselineAccuracy === undefined
          ? 'Theme accuracy compared with the set baseline.'
          : `Set baseline: ${formatPercent(stats.baselineAccuracy)} across every attempt. Negative deltas are the themes to rework.`,
      ),
      table(
        ['Theme', 'Attempts', 'Accuracy', 'Δ vs baseline'],
        themes.map(theme => [
          themeLabel(theme.theme),
          String(theme.attempts),
          formatPercent(theme.accuracy),
          deltaNode(theme.delta),
        ]),
      ),
    ]);
  };

  renderActivity = (stats: WoodpeckerSetStats) =>
    h(
      'p.text-body-secondary.mb-0',
      `Active training days: ${stats.activity.days14} in the last 14 days, ${stats.activity.days30} in the last 30 · current streak ${stats.activity.streak} ${
        stats.activity.streak === 1 ? 'day' : 'days'
      }.`,
    );

  // The latest cycle that has attempts: the cycle in progress while a run is
  // active, or the final cycle once it is finished.
  lastRound = (run: Run): RoundStat | undefined => run.roundStats[run.roundStats.length - 1];

  // Total time spent solving the set, summed over every cycle.
  runTotalMs = (run: Run): number => run.roundStats.reduce((sum, stat) => sum + stat.totalMs, 0);

  renderRuns = () => {
    const runs = this.runs ?? [];
    if (!runs.length) return h('p.text-body-secondary', 'No runs yet.');
    return h('div', [
      this.renderRunsTable(runs),
      h('h2.mt-4', 'Cycles per run'),
      ...runs.map(run => this.renderRunCycles(run)),
    ]);
  };

  renderRunsTable = (runs: Run[]) =>
    h('table.table.table-striped.runs-table', [
      h('thead', [
        h('tr', [
          h('th', 'Status'),
          h('th', 'Cycle'),
          h('th', 'Puzzles'),
          h('th', 'Accuracy'),
          h('th', 'Time'),
          h('th', 'Started'),
        ]),
      ]),
      h(
        'tbody',
        runs.map(run => {
          const last = this.lastRound(run);
          return h('tr', [
            h(
              'td',
              h(
                'a',
                { attrs: href(`/endpoint/woodpecker/runs/${run.id}`) },
                run.status === 'finished' ? 'Finished' : 'Active',
              ),
            ),
            h('td', `${last?.round ?? run.round} / ${run.rounds}`),
            h('td', `${last?.attempts ?? 0} / ${run.setSize}`),
            h('td', last ? `${formatPercent(last.accuracy)} · ${formatDuration(last.avgMs)} avg` : '–'),
            h('td', last ? formatDuration(this.runTotalMs(run)) : '–'),
            h('td', timeFormat(new Date(run.startedAt))),
          ]);
        }),
      ),
    ]);

  renderRunCycles = (run: Run) => {
    const last = this.lastRound(run);
    return h('div.card.mb-4', [
      h('div.card-header.d-flex.flex-wrap.justify-content-between.align-items-center.gap-2', [
        h('span', [
          h('strong', run.status === 'finished' ? 'Finished run' : 'Active run'),
          h('span.text-body-secondary.ms-2', timeFormat(new Date(run.startedAt))),
        ]),
        h(
          'a.btn.btn-sm.btn-outline-secondary',
          { attrs: href(`/endpoint/woodpecker/runs/${run.id}`) },
          'Open run',
        ),
      ]),
      h(
        'div.card-body',
        run.roundStats.length
          ? run.roundStats.map(stat => this.renderCycle(run, stat, stat === last))
          : h('p.text-body-secondary.mb-0', 'No puzzles attempted in this run yet.'),
      ),
    ]);
  };

  renderCycle = (run: Run, stat: RoundStat, isLast: boolean) => {
    const pct = run.setSize ? Math.min(100, Math.round((stat.attempts / run.setSize) * 100)) : 0;
    return h('section.border.rounded.p-3.mb-2', [
      h('div.d-flex.flex-wrap.justify-content-between.align-items-center.gap-2.mb-1', [
        h('span', [
          h('strong', `Cycle ${stat.round} / ${run.rounds}`),
          isLast && run.status === 'active' ? h('span.badge.text-bg-primary.ms-2', 'Current') : undefined,
        ]),
        h(
          'span',
          `${formatPercent(stat.accuracy)} accuracy · ${formatDuration(stat.avgMs)} avg · ${formatDuration(stat.totalMs)} total`,
        ),
      ]),
      h(
        'div.progress.mb-1',
        { attrs: { style: 'height: 6px' } },
        h('div.progress-bar', { attrs: { style: `width: ${pct}%` } }),
      ),
      h(
        'div.small.text-body-secondary',
        `${stat.attempts} / ${run.setSize} puzzles · ${stat.solved} solved · ${stat.failed} failed`,
      ),
    ]);
  };
}

const deltaNode = (value: number) =>
  h('span', { class: { 'text-success': value > 0, 'text-danger': value < 0 } }, formatDelta(value));
