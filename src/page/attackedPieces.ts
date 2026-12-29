import { h, type VNode } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href, timeFormat } from '../view/util';
import { table } from '../view/components';
import { errorMessage } from '../util';
import { apiGet, apiPost } from '../attackedPieces/api';
import {
  ATTACKED_MODES,
  type AttackedMode,
  type AttackedOverview,
  type AttackedStartResult,
} from '../../shared/attackedPieces';

const modeLabel = (mode: AttackedMode): string =>
  ATTACKED_MODES.find(option => option.id === mode)?.label ?? mode;

export class AttackedPiecesPage {
  readonly app: App;
  overview?: AttackedOverview;
  error?: string;
  busyMode?: AttackedMode;

  constructor(app: App) {
    this.app = app;
    void this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      this.overview = await apiGet<AttackedOverview>('/runs');
      this.error = undefined;
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.redraw();
  };

  start = async (mode: AttackedMode) => {
    if (this.busyMode) return;
    this.busyMode = mode;
    this.error = undefined;
    this.redraw();
    try {
      const result = await apiPost<AttackedStartResult>('/runs', { mode });
      page(`/endpoint/attacked-pieces/run/${result.run.id}`);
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
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Attacked pieces' }]),
        h('h1.mt-3', 'Attacked pieces'),
        h(
          'p.lead',
          'Find which of your pieces are attacked, level by level. Select every piece attacked once, then twice, and so on until every attacked piece is found.',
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
      ATTACKED_MODES.map(mode =>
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
                    attrs: { type: 'button', ...(this.busyMode ? { disabled: 'disabled' } : {}) },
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
        modeLabel(run.mode),
        String(run.score),
        String(run.solved),
        run.status === 'active'
          ? h('span.badge.text-bg-primary', 'Active')
          : h('span.badge.text-bg-secondary', 'Finished'),
        timeFormat(new Date(run.startedAt)),
        h(
          'a',
          { attrs: href(`/endpoint/attacked-pieces/run/${run.id}`) },
          run.status === 'active' ? 'Resume' : 'View',
        ),
      ]),
      true,
    );
  };
}
