import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import { apiUrl } from '../auth';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href, timeFormat } from '../view/util';
import { errorMessage } from '../util';
import { coalesceRedraw } from '../util';
import { apiDelete, apiGet, apiPost } from '../solve/api';
import { ApiError } from '../api/client';
import { themeLabel } from '../woodpecker/util';
import type { LichessPuzzleActivity } from '../../shared/lichess';
import {
  SOLVE_MODES,
  SOLVE_SELECTIONS,
  parseSolveMode,
  parseSolveSelection,
  type SolveMode,
  type SolveOption,
  type SolveOverview,
  type SolveSelection,
  type SolveSessionSummary,
} from '../../shared/solve';

export class SolvePage {
  readonly app: App;
  readonly blindMode: boolean;
  readonly visualization: boolean;
  selection: SolveSelection = 'random';
  mode: SolveMode = 'mixed';
  overview?: SolveOverview;
  sessions?: SolveSessionSummary[];
  history?: LichessPuzzleActivity[];
  historyError?: string;
  busy = false;
  error?: string;
  errorNeedsReconnect = false;
  showHistory = false;

  constructor(app: App, blindMode = false, visualization = false) {
    this.app = app;
    this.blindMode = blindMode;
    this.visualization = visualization;
    this.load();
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

  redraw = () => this.app.redraw(this.render());
  redrawSoon = coalesceRedraw(this.redraw);

  load = async () => {
    const history = this.loadHistory();
    try {
      const [overview, sessions] = await Promise.all([
        apiGet<SolveOverview>('/overview'),
        apiGet<SolveSessionSummary[]>('/sessions'),
      ]);
      this.overview = overview;
      this.sessions = sessions;
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.redrawSoon();
    await history;
  };

  loadHistory = async () => {
    try {
      this.history = await apiGet<LichessPuzzleActivity[]>('/history?max=30');
      this.historyError = undefined;
    } catch (err) {
      this.historyError = errorMessage(err);
    }
    this.redrawSoon();
  };

  setSelection = (event: Event) => {
    this.selection = parseSolveSelection((event.target as HTMLSelectElement).value);
    this.redraw();
  };

  setMode = (event: Event) => {
    this.mode = parseSolveMode((event.target as HTMLSelectElement).value);
    this.redraw();
  };

  start = async () => {
    if (this.busy) return;
    this.busy = true;
    this.error = undefined;
    this.errorNeedsReconnect = false;
    this.redraw();
    try {
      const session = await apiPost<SolveSessionSummary>('/sessions', {
        selection: this.blindMode ? 'random' : this.selection,
        mode: this.blindMode ? 'normal' : this.mode,
      });
      page(`${this.activityPath}/runs/${session.id}`);
    } catch (err) {
      this.error = errorMessage(err);
      this.errorNeedsReconnect = err instanceof ApiError && err.needsReconnect;
      this.busy = false;
      this.redraw();
    }
  };

  remove = async (session: SolveSessionSummary) => {
    if (!confirm('Delete this session and its attempts?')) return;
    try {
      await apiDelete(`/sessions/${session.id}`);
      await this.load();
    } catch (err) {
      this.error = errorMessage(err);
      this.redraw();
    }
  };

  toggleHistory = () => {
    this.showHistory = !this.showHistory;
    this.redraw();
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: this.activityTitle }]),
        h('h1.mt-3', this.activityTitle),
        h(
          'p.lead',
          this.blindMode
            ? 'Train visualization on a frozen board. Play moves by selecting a piece and a highlighted destination.'
            : 'Solve puzzles in your rating band. Pick a focus, or start with the recommended default.',
        ),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.renderOverview(),
        this.blindMode ? this.renderBlindStart() : this.renderOptions(),
        h('h2.mt-5', this.blindMode ? 'Recent puzzle sessions' : 'Recent sessions'),
        this.renderSessions(),
        h('div.d-flex.align-items-center.justify-content-between.gap-2.mt-5.flex-wrap', [
          h('h2.mb-0', 'Lichess puzzle history'),
          h(
            'button.btn.btn-outline-secondary.btn-sm',
            {
              attrs: { type: 'button', 'aria-expanded': this.showHistory ? 'true' : 'false' },
              on: { click: this.toggleHistory },
            },
            this.showHistory ? 'Hide' : 'Show',
          ),
        ]),
        this.showHistory
          ? this.renderHistory()
          : h('p.text-body-secondary.mt-2', 'Optional: view recent Lichess puzzle activity.'),
      ]),
    );

  renderBlindStart = () =>
    h(
      'div.card.mb-4',
      h('div.card-body', [
        h('h2.h5.card-title', this.visualization ? 'New visualization session' : 'New blind tactics session'),
        this.visualization
          ? h(
              'p',
              'Visualization practice uses Blind tactics puzzles and the same recorded attempts, review queue, and Lichess sync. Solve the puzzle to reveal the final position.',
            )
          : undefined,
        h('p', 'Click a piece, then click one of its highlighted legal destination squares to play a move.'),
        h(
          'button.btn.btn-primary.btn-lg',
          {
            attrs: {
              type: 'button',
              ...(this.busy || this.overview?.puzzleRating === undefined ? { disabled: 'disabled' } : {}),
            },
            on: { click: this.start },
          },
          this.busy ? 'Starting...' : this.visualization ? 'Start visualization' : 'Start blind tactics',
        ),
      ]),
    );

  renderOverview = () => {
    const overview = this.overview;
    if (!overview) return undefined;
    if (overview.needsReconnect)
      return h('div.alert.alert-warning', [
        h('div.mb-2', overview.error ?? 'Reconnect Lichess to load your puzzle rating.'),
        h('a.btn.btn-sm.btn-primary', { attrs: { href: apiUrl('/api/auth/login') } }, 'Reconnect Lichess'),
      ]);
    return h(
      'div.alert.alert-info',
      overview.puzzleRating === undefined
        ? 'No Lichess puzzle rating available yet.'
        : `Lichess puzzle rating ${overview.puzzleRating} · puzzle band ${overview.ratingMin}-${overview.ratingMax}.`,
    );
  };

  renderOptions = () =>
    h(
      'div.card.mb-4',
      h('div.card-body', [
        h('h2.h5.card-title', 'New session'),
        h('div.row.g-3', [
          this.renderOption(
            'Puzzles',
            'solve-selection',
            SOLVE_SELECTIONS,
            this.selection,
            this.setSelection,
          ),
          this.renderOption('Calculation', 'solve-mode', SOLVE_MODES, this.mode, this.setMode),
        ]),
        h('div.mt-3', [
          h(
            'button.btn.btn-primary.btn-lg',
            {
              attrs: {
                type: 'button',
                ...(this.busy || this.overview?.puzzleRating === undefined ? { disabled: 'disabled' } : {}),
              },
              on: { click: this.start },
            },
            this.busy ? 'Starting...' : 'Start session',
          ),
        ]),
      ]),
    );

  renderOption = <T extends string>(
    label: string,
    id: string,
    options: SolveOption<T>[],
    current: T,
    onChange: (event: Event) => void,
  ) =>
    h('div.col-md-6', [
      h('label.form-label', { attrs: { for: id } }, label),
      h(
        `select#${id}.form-select`,
        { on: { change: onChange } },
        options.map(option =>
          h(
            'option',
            {
              attrs: {
                value: option.id,
                ...(option.id === current ? { selected: 'selected' } : {}),
              },
            },
            option.label,
          ),
        ),
      ),
      h('p.form-text.mb-0', options.find(option => option.id === current)?.description ?? ''),
    ]);

  renderSessions = () => {
    if (this.sessions === undefined)
      return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    if (!this.sessions.length) return h('p.text-body-secondary', 'No sessions yet.');
    return h('div.list-group', [
      ...this.sessions.map(session => {
        const counts = session.counts;
        return h('div.list-group-item', [
          h('div.d-flex.flex-wrap.justify-content-between.align-items-center.gap-2', [
            h('div', [
              h(
                'a.fw-semibold',
                {
                  attrs: href(`${this.activityPath}/runs/${session.id}`),
                },
                `${this.visualization ? 'Visualization view' : this.blindMode ? 'Blind tactics view' : session.selection === 'weakness' ? 'Weakness training' : 'Random'} · ${
                  session.mode === 'mixed'
                    ? 'Mixed'
                    : session.mode === 'normal'
                      ? 'Normal'
                      : 'Full calculation'
                }`,
              ),
              h(
                'span.text-body-secondary.ms-2',
                `${counts.solved} solved / ${counts.failed} failed (${counts.completed} completed)`,
              ),
            ]),
            h('div.d-flex.align-items-center.gap-2', [
              h('span.text-body-secondary.small', timeFormat(new Date(session.createdAt))),
              h(
                'button.btn.btn-sm.btn-outline-danger',
                { attrs: { type: 'button' }, on: { click: () => this.remove(session) } },
                'Delete',
              ),
            ]),
          ]),
          h('div.mt-1', [
            session.puzzleRating !== undefined
              ? h('span.badge.text-bg-secondary.me-1', `Rating ${session.puzzleRating}`)
              : undefined,
            ...(session.focusThemes ?? []).map(theme =>
              h('span.badge.text-bg-warning.me-1', themeLabel(theme)),
            ),
          ]),
        ]);
      }),
    ]);
  };

  renderHistory = () => {
    if (this.historyError) return h('div.alert.alert-warning', this.historyError);
    if (this.history === undefined)
      return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    if (!this.history.length) return h('p.text-body-secondary', 'No recent Lichess puzzle history.');
    return h(
      'div.list-group.mb-4',
      this.history.map(item =>
        h('div.list-group-item.d-flex.justify-content-between.align-items-center.gap-2', [
          h('div', [
            h('span.me-2', item.win ? '✅' : '❌'),
            h(
              'a',
              {
                attrs: {
                  href: `https://lichess.org/training/${item.puzzleId}`,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                },
              },
              item.puzzleId,
            ),
            h('span.text-body-secondary.ms-2', `Rating ${item.rating}`),
            ...(item.themes ?? [])
              .slice(0, 4)
              .map(theme => h('span.badge.text-bg-secondary.ms-1', themeLabel(theme))),
          ]),
          h('span.text-body-secondary.small', timeFormat(new Date(item.date))),
        ]),
      ),
    );
  };
}
