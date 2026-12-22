import { h, type VNode } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import type { Me } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { href, timeFormat } from '../view/util';
import { apiGet, apiPost } from '../hanging/api';
import {
  HANG_MODES,
  type HangingMode,
  type HangingOverview,
  type HangingStartResult,
} from '../../shared/hanging';

const modeLabel = (mode: HangingMode): string => HANG_MODES.find(option => option.id === mode)?.label ?? mode;

export class HangingPage {
  readonly app: App;
  readonly me: Me;
  overview?: HangingOverview;
  error?: string;
  busyMode?: HangingMode;

  constructor(app: App, me: Me) {
    this.app = app;
    this.me = me;
    void this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      this.overview = await apiGet<HangingOverview>('/runs');
      this.error = undefined;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.redraw();
  };

  start = async (mode: HangingMode) => {
    if (this.busyMode) return;
    this.busyMode = mode;
    this.error = undefined;
    this.redraw();
    try {
      const result = await apiPost<HangingStartResult>('/runs', { mode });
      page(`/endpoint/hanging/run/${result.run.id}`);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.busyMode = undefined;
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: "Don't hang your pieces" }]),
        h('h1.mt-3', "Don't hang your pieces"),
        h(
          'p.lead',
          'Spot hanging and undefended pieces before your opponent does. Each exercise shows a position: play the move that hangs a piece, find the winning move after a variation, or mark every undefended piece.',
        ),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        h('h2.mt-4', 'Choose a mode'),
        this.renderModes(),
        this.overview
          ? h('div', [
              h('h2.mt-5', 'Personal bests'),
              this.renderBests(),
              h('h2.mt-5', 'Recent runs'),
              this.renderRecent(),
            ])
          : this.error
            ? undefined
            : h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } })),
      ]),
    );

  renderModes = () =>
    h(
      'div.row.g-3',
      HANG_MODES.map(mode =>
        h(
          'div.col-md-6',
          h(
            'div.card.h-100',
            h('div.card-body.d-flex.flex-column', [
              h('h3.h5.card-title', mode.label),
              h('p.card-text.text-body-secondary', mode.description),
              h('div.mt-auto', [
                h(
                  'button.btn.btn-primary',
                  {
                    attrs: {
                      type: 'button',
                      ...(this.busyMode ? { disabled: 'disabled' } : {}),
                    },
                    on: { click: () => this.start(mode.id) },
                  },
                  this.busyMode === mode.id ? 'Starting...' : 'Start',
                ),
              ]),
            ]),
          ),
        ),
      ),
    );

  renderBests = (): VNode | undefined => {
    const best = this.overview?.best;
    if (!best) return undefined;
    if (!best.length) return h('p.text-body-secondary', 'No personal bests yet. Finish a timed run.');
    return table(
      ['#', 'Score', 'Solved', 'Date'],
      best.map((entry, index) => [
        String(index + 1),
        h('strong', String(entry.score)),
        String(entry.solved),
        timeFormat(new Date(entry.finishedAt)),
      ]),
    );
  };

  renderRecent = (): VNode | undefined => {
    const recent = this.overview?.recent;
    if (!recent) return undefined;
    if (!recent.length) return h('p.text-body-secondary', 'No runs yet.');
    return table(
      ['Mode', 'Score', 'Solved', 'Status', 'Started', ''],
      recent.map(run => [
        modeLabel(run.mode),
        String(run.score),
        String(run.solved),
        run.status === 'active'
          ? h('span.badge.text-bg-primary', 'Active')
          : h('span.badge.text-bg-secondary', 'Finished'),
        timeFormat(new Date(run.startedAt)),
        h(
          'a',
          { attrs: href(`/endpoint/hanging/run/${run.id}`) },
          run.status === 'active' ? 'Resume' : 'View',
        ),
      ]),
    );
  };
}

const table = (headers: string[], rows: (string | VNode)[][]) =>
  h('table.table.table-sm.table-striped.align-middle.mb-4', [
    h(
      'thead',
      h(
        'tr',
        headers.map(header => h('th', header)),
      ),
    ),
    h(
      'tbody',
      rows.map(row =>
        h(
          'tr',
          row.map(cell => h('td', cell)),
        ),
      ),
    ),
  ]);
