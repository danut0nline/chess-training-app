import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import type { Me } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { href, timeFormat } from '../view/util';
import { apiDelete, apiGet, apiPost } from '../woodpecker/api';
import { formatPercent, themeLabel } from '../woodpecker/util';
import type { Run, WoodpeckerSet } from '../../shared/woodpecker';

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

  renderRuns = () => {
    const runs = this.runs ?? [];
    if (!runs.length) return h('p.text-body-secondary', 'No runs yet.');
    return h('table.table.table-striped', [
      h('thead', [
        h('tr', [
          h('th', 'Status'),
          h('th', 'Round'),
          h('th', 'Solved'),
          h('th', 'Failed'),
          h('th', 'Accuracy'),
          h('th', 'Started'),
        ]),
      ]),
      h(
        'tbody',
        runs.map(run =>
          h('tr', [
            h(
              'td',
              h(
                'a',
                { attrs: href(`/endpoint/woodpecker/runs/${run.id}`) },
                run.status === 'finished' ? 'Finished' : 'Active',
              ),
            ),
            h('td', `${run.round} / ${run.rounds}`),
            h('td', run.solved),
            h('td', run.failed),
            h('td', formatPercent(run.total ? run.solved / run.total : 0)),
            h('td', timeFormat(new Date(run.startedAt))),
          ]),
        ),
      ),
    ]);
  };
}
