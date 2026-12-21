import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import type { Me } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { href, timeFormat } from '../view/util';
import { apiDelete, apiGet, apiPost } from '../woodpecker/api';
import { formatDuration, formatPercent, themeLabel } from '../woodpecker/util';
import type { RoundStat, Run, WoodpeckerSet } from '../../shared/woodpecker';

export class WoodpeckerSetPage {
  readonly app: App;
  readonly me: Me;
  readonly id: string;
  set?: WoodpeckerSet;
  runs?: Run[];
  error?: string;
  busy = false;

  constructor(app: App, me: Me, id: string) {
    this.app = app;
    this.me = me;
    this.id = id;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      const data = await apiGet<{ set: WoodpeckerSet; runs: Run[] }>(`/sets/${this.id}`);
      this.set = data.set;
      this.runs = data.runs;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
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
      this.error = err instanceof Error ? err.message : String(err);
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
      this.error = err instanceof Error ? err.message : String(err);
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
            h('span.text-body-secondary', `rating ${set.ratingMin}-${set.ratingMax}`),
          ]),
          h('p.mb-3', [
            `${set.puzzleCount} puzzles, repeated ${set.repetitions} times per run.`,
            set.mode === 'completeCalculation'
              ? ' Complete calculation mode: unlimited time before the first move, then 3 seconds per move.'
              : ' Normal mode.',
          ]),
          h('div.d-flex.gap-2', [
            h(
              'button.btn.btn-primary.btn-lg',
              { on: { click: this.startRun } },
              this.busy ? 'Starting...' : 'Start / resume run',
            ),
            h('button.btn.btn-outline-danger', { on: { click: this.remove } }, 'Delete set'),
          ]),
        ]),
      ]),
      h('h2', 'Runs'),
      this.renderRuns(),
    ]);
  };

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
    h('table.table.table-striped', [
      h('thead', [
        h('tr', [
          h('th', 'Status'),
          h('th', 'Cycle'),
          h('th', 'Puzzles'),
          h('th', 'Performance'),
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
