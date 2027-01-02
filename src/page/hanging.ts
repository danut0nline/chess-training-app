import { h, type VNode } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href, timeFormat } from '../view/util';
import { table } from '../view/components';
import { errorMessage } from '../util';
import { apiGet, apiPost } from '../hanging/api';
import {
  HANG_MODES,
  type HangingMode,
  type HangingOverview,
  type HangingRun,
  type HangingStartResult,
} from '../../shared/hanging';

const modeLabel = (run: HangingRun): string =>
  run.activity === 'blunder-prevention'
    ? 'Blunder prevention'
    : (HANG_MODES.find(option => option.id === run.mode)?.label ?? run.mode);

export class HangingPage {
  readonly app: App;
  readonly blunderPrevention: boolean;
  overview?: HangingOverview;
  error?: string;
  busyMode?: HangingMode;

  constructor(app: App, blunderPrevention = false) {
    this.app = app;
    this.blunderPrevention = blunderPrevention;
    if (!blunderPrevention) void this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      this.overview = await apiGet<HangingOverview>('/runs');
      this.error = undefined;
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.redraw();
  };

  start = async (mode: HangingMode) => {
    if (this.busyMode) return;
    this.busyMode = mode;
    this.error = undefined;
    this.redraw();
    try {
      const result = await apiPost<HangingStartResult>(
        '/runs',
        this.blunderPrevention ? { mode, activity: 'blunder-prevention' } : { mode },
      );
      page(
        this.blunderPrevention
          ? `/endpoint/blunder-prevention/run/${result.run.id}`
          : `/endpoint/hanging/run/${result.run.id}`,
      );
    } catch (err) {
      this.error = errorMessage(err);
      this.busyMode = undefined;
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([
          { label: 'Home', path: '/' },
          {
            label: this.blunderPrevention ? 'Blunder prevention' : "Don't hang your pieces",
          },
        ]),
        h('h1.mt-3', this.blunderPrevention ? 'Blunder prevention' : "Don't hang your pieces"),
        h(
          'p.lead',
          this.blunderPrevention
            ? 'Review mistakes from your analyzed games. For each position, pick the best move instead of the move that was played.'
            : 'Spot hanging and undefended pieces. Solve each position by finding the tactic or marking unsafe pieces.',
        ),
        h(
          'p.text-body-secondary',
          this.blunderPrevention
            ? [
                h('span', 'Want the timed spotting drill? '),
                h('a', { attrs: href('/endpoint/hanging') }, "Open Don't hang your pieces"),
                h('span', '.'),
              ]
            : [
                h('span', 'Want to test a move before playing it? '),
                h('a', { attrs: href('/endpoint/blunder-prevention') }, 'Open Blunder prevention'),
                h('span', '.'),
              ],
        ),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.blunderPrevention ? undefined : h('h2.mt-4', 'Choose a mode'),
        this.renderModes(),
        !this.blunderPrevention && this.overview
          ? h('div', [
              h('h2.mt-5', 'Personal bests'),
              this.renderBests(),
              h('h2.mt-5', 'Recent runs'),
              this.renderRecent(),
            ])
          : this.blunderPrevention || this.error
            ? undefined
            : h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } })),
      ]),
    );

  renderModes = () =>
    this.blunderPrevention
      ? h(
          'div.card.mt-4',
          h('div.card-body.d-flex.flex-wrap.align-items-center.justify-content-between.gap-3', [
            h('div', [
              h('h2.h5.card-title', 'One blunder to inspect'),
              h(
                'p.card-text.text-body-secondary.mb-0',
                'Work through one-move blunders only. Solve or reveal each position, and finish the untimed run whenever you are ready.',
              ),
            ]),
            h(
              'button.btn.btn-primary',
              {
                attrs: {
                  type: 'button',
                  ...(this.busyMode ? { disabled: 'disabled' } : {}),
                },
                on: { click: () => this.start('untimed') },
              },
              this.busyMode ? 'Starting...' : 'Start blunder practice',
            ),
          ]),
        )
      : h(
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
      true,
    );
  };

  renderRecent = (): VNode | undefined => {
    const recent = this.overview?.recent;
    if (!recent) return undefined;
    if (!recent.length) return h('p.text-body-secondary', 'No runs yet.');
    return table(
      ['Mode', 'Score', 'Solved', 'Status', 'Started', ''],
      recent.map(run => [
        modeLabel(run),
        String(run.score),
        String(run.solved),
        run.status === 'active'
          ? h('span.badge.text-bg-primary', 'Active')
          : h('span.badge.text-bg-secondary', 'Finished'),
        timeFormat(new Date(run.startedAt)),
        h(
          'a',
          {
            attrs: href(
              run.activity === 'blunder-prevention'
                ? `/endpoint/blunder-prevention/run/${run.id}`
                : `/endpoint/hanging/run/${run.id}`,
            ),
          },
          run.status === 'active' ? 'Resume' : 'View',
        ),
      ]),
      true,
    );
  };
}
