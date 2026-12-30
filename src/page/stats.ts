import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import { apiUrl } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { timeFormat } from '../view/util';
import { statCard } from '../view/components';
import { errorMessage } from '../util';
import { apiPost } from '../woodpecker/api';
import { difficultyLabel, formatPercent, themeLabel } from '../woodpecker/util';
import { fetchStatsDashboard, StatsApiError } from '../stats/api';
import { LICHESS_DASHBOARD_DAYS } from '../../shared/lichess';
import type { PuzzlePerformance, StatsDashboard } from '../../shared/lichess';
import {
  WOODPECKER_DIFFICULTIES,
  type WoodpeckerDifficulty,
  type WoodpeckerSet,
} from '../../shared/woodpecker';
import { fetchAppRatingOverview } from '../rating/api';
import type { AppRatingOverview } from '../../shared/rating';
import { coalesceRedraw } from '../util';
import { fetchEndgameProgress } from '../endgame/api';
import { formatEndgameMaterialFamily, type EndgameProgressResponse } from '../../shared/endgame';

interface ThemeRow {
  key: string;
  theme: string;
  results: PuzzlePerformance;
}

const accuracy = (results: PuzzlePerformance): number =>
  results.nb > 0 ? results.firstWins / results.nb : 0;

const failed = (results: PuzzlePerformance): number => Math.max(0, results.nb - results.firstWins);

export class StatsPage {
  readonly app: App;
  days = 30;
  data?: StatsDashboard;
  appRating?: AppRatingOverview;
  endgameProgress?: EndgameProgressResponse;
  busy = false;
  error?: string;
  appRatingError?: string;
  endgameProgressError?: string;
  isActive = true;
  needsReconnect = false;
  reconnectMessage?: string;
  creatingSet = false;
  improvementDifficulty: WoodpeckerDifficulty = 'normal';
  improvementPuzzleCount = '25';
  improvementPuzzleCountInvalid = false;
  creationError?: string;

  constructor(app: App) {
    this.app = app;
    this.load();
    void this.loadAppRating();
    void this.loadEndgameProgress();
  }

  redraw = () => this.app.redraw(this.render());
  redrawSoon = coalesceRedraw(() => {
    if (this.isActive) this.redraw();
  });

  createImprovementSets = async (improvement: ThemeRow[]) => {
    if (this.creatingSet || !improvement.length) return;
    const puzzleCount = Number(this.improvementPuzzleCount);
    if (!Number.isInteger(puzzleCount) || puzzleCount < 1 || puzzleCount > 500) {
      this.improvementPuzzleCountInvalid = true;
      this.creationError = 'Choose a whole number of puzzles from 1 to 500.';
      this.redraw();
      return;
    }
    this.improvementPuzzleCountInvalid = false;
    this.creatingSet = true;
    this.creationError = undefined;
    this.redraw();
    try {
      const selected = improvement.slice(0, 5);
      await apiPost<WoodpeckerSet[]>('/sets/bulk', {
        sets: selected.map(theme => ({
          name: `Lichess improvement areas (${this.days} days) - ${theme.theme} - ${difficultyLabel(this.improvementDifficulty)}`,
          themes: [theme.key],
          difficulty: this.improvementDifficulty,
          puzzleCount,
          repetitions: 4,
        })),
      });
      page('/endpoint/woodpecker');
    } catch (err) {
      this.creationError = errorMessage(err);
      this.creatingSet = false;
      this.redraw();
    }
  };

  load = async (refresh = false) => {
    if (this.busy) return;
    this.busy = true;
    this.error = undefined;
    this.redraw();
    try {
      this.data = await fetchStatsDashboard(this.days, refresh);
      this.needsReconnect = false;
      this.reconnectMessage = undefined;
    } catch (err) {
      if (err instanceof StatsApiError && err.code === 'reconnect') {
        this.needsReconnect = true;
        this.reconnectMessage = err.message;
      } else {
        this.error = errorMessage(err);
      }
    }
    this.busy = false;
    this.redrawSoon();
  };

  loadAppRating = async () => {
    try {
      this.appRating = await fetchAppRatingOverview();
      this.appRatingError = undefined;
    } catch (err) {
      this.appRatingError = errorMessage(err);
    }
    this.redrawSoon();
  };

  loadEndgameProgress = async () => {
    try {
      this.endgameProgress = await fetchEndgameProgress();
      this.endgameProgressError = undefined;
    } catch (err) {
      this.endgameProgressError = errorMessage(err);
    }
    this.redrawSoon();
  };

  changeDays = (days: number) => {
    if (days === this.days || this.busy) return;
    this.days = days;
    this.data = undefined;
    this.error = undefined;
    this.needsReconnect = false;
    this.reconnectMessage = undefined;
    void this.load();
  };

  render = () =>
    layout(
      this.app,
      h(
        'div',
        {
          hook: {
            destroy: () => {
              this.isActive = false;
            },
          },
        },
        [
          breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Ratings & stats' }]),
          h('h1.mt-3', 'Ratings & stats'),
          h(
            'p.lead',
            'A focused snapshot of your practice. Ratings and solve results are signals, not proof of improvement.',
          ),
          this.appRatingError
            ? this.renderAppRatingError()
            : this.appRating
              ? this.renderAppRating(this.appRating)
              : this.renderAppRatingLoading(),
          this.renderEndgameStatistics(),
          h('h2.mt-4', 'Lichess puzzle stats'),
          h(
            'p.text-body-secondary',
            'Lichess puzzle results for the selected period. Theme signals can guide practice, but puzzle difficulty varies.',
          ),
          this.renderControls(),
          this.needsReconnect ? this.renderReconnect() : undefined,
          this.error
            ? h('div.alert.alert-danger', { attrs: { role: 'alert' } }, [
                h('span.me-2', this.error),
                h(
                  'button.btn.btn-sm.btn-outline-primary',
                  { on: { click: () => void this.load(true) } },
                  'Retry',
                ),
              ])
            : undefined,
          this.data
            ? this.renderDashboard(this.data)
            : this.busy
              ? h('div.m-5', { attrs: { role: 'status', 'aria-live': 'polite' } }, [
                  h('div.spinner-border', { attrs: { 'aria-hidden': 'true' } }),
                  h('span.visually-hidden', 'Loading Lichess puzzle statistics…'),
                  h('span.ms-2', 'Loading Lichess puzzle statistics…'),
                ])
              : undefined,
        ],
      ),
    );

  renderAppRatingLoading = () =>
    h(
      'div.d-flex.align-items-center.gap-2.text-body-secondary.mb-4',
      {
        attrs: { role: 'status', 'aria-live': 'polite' },
      },
      [
        h('div.spinner-border.spinner-border-sm', { attrs: { 'aria-hidden': 'true' } }),
        'Loading app rating…',
      ],
    );

  renderAppRatingError = () =>
    h('div.alert.alert-warning.mb-4', { attrs: { role: 'alert' } }, [
      h('div.mb-2', `Could not load your app rating: ${this.appRatingError}`),
      h('button.btn.btn-sm.btn-outline-primary', { on: { click: () => void this.loadAppRating() } }, 'Retry'),
    ]);

  renderAppRating = (data: AppRatingOverview) =>
    h('section.card.mb-4', [
      h('div.card-body', [
        h('h2.h4', 'App puzzle rating'),
        h(
          'p.text-body-secondary',
          'Cumulative local Glicko-2 rating from accepted results across training modules; it is not a measure of playing strength.',
        ),
        h('div.row.g-3.mb-3', [
          statCard('App rating', String(data.rating), 'col-12 col-sm-4'),
          statCard(
            '30-day rating change',
            data.trends.days30.ratedAttempts
              ? `${data.trends.days30.ratingChange > 0 ? '+' : ''}${data.trends.days30.ratingChange}`
              : '—',
            'col-12 col-sm-4',
          ),
          statCard('Rated sample', `${data.sampleSize.toLocaleString()} rated results`, 'col-12 col-sm-4'),
        ]),
        h('p.small.text-body-secondary', [
          data.trends.days30.ratedAttempts
            ? `30-day trend: ${data.trends.days30.startRating} to ${data.trends.days30.currentRating}; `
            : 'No rated results in the last 30 days. ',
          `n = ${data.trends.days30.ratedAttempts} rated results in this period.`,
        ]),
        this.renderConfidence(
          data.provisional,
          data.comparisonEligible,
          data.sampleSize,
          data.ratingDeviation,
        ),
        data.games === 0
          ? h('div.alert.alert-info', 'Your rating starts at 1500 and will update as you solve puzzles.')
          : undefined,
      ]),
    ]);

  renderConfidence = (
    provisional: boolean,
    comparisonEligible: boolean,
    sampleSize: number,
    ratingDeviation: number,
  ) =>
    h(
      `div.alert.${provisional || !comparisonEligible ? 'alert-warning' : 'alert-info'}.py-2`,
      provisional || !comparisonEligible
        ? [
            h('strong', sampleSize === 0 ? 'Starting rating' : 'Low-confidence estimate'),
            ` — n = ${sampleSize} rated results; rating deviation ±${ratingDeviation}. Treat changes cautiously.`,
          ]
        : [
            h('strong', 'More stable rating estimate'),
            ` — n = ${sampleSize} rated results; rating deviation ±${ratingDeviation}. A rating trend alone does not prove improvement.`,
          ],
    );

  renderEndgameStatistics = () =>
    h('section.card.mb-4', [
      h('div.card-body', [
        h('h2.h4', 'Endgame progress'),
        h(
          'p.text-body-secondary',
          'Cumulative results from recorded endgame challenges in this app; this summary has no date filter.',
        ),
        this.endgameProgressError
          ? h('div.alert.alert-warning', { attrs: { role: 'alert' } }, [
              h('span.me-2', this.endgameProgressError),
              h(
                'button.btn.btn-sm.btn-outline-primary',
                { on: { click: () => void this.loadEndgameProgress() } },
                'Retry',
              ),
            ])
          : this.endgameProgress
            ? this.renderEndgameProgress(this.endgameProgress)
            : h(
                'div.text-body-secondary',
                { attrs: { role: 'status', 'aria-live': 'polite' } },
                'Loading endgame progress…',
              ),
      ]),
    ]);

  renderEndgameProgress = (data: EndgameProgressResponse) => {
    const attempts = data.families.reduce((sum, family) => sum + family.attempts, 0);
    const solved = data.families.reduce((sum, family) => sum + family.solved, 0);
    const positionsAttempted = data.families.reduce((sum, family) => sum + family.positionsAttempted, 0);
    const positionsSolved = data.families.reduce((sum, family) => sum + family.positionsSolved, 0);

    return h('div', [
      h('div.row.g-3', [
        statCard('Attempts', attempts.toLocaleString(), 'col-12 col-sm-4'),
        statCard(
          'Solved attempts',
          `${solved.toLocaleString()} / ${attempts.toLocaleString()}`,
          'col-12 col-sm-4',
        ),
        statCard(
          'Positions solved',
          `${positionsSolved.toLocaleString()} / ${positionsAttempted.toLocaleString()}`,
          'col-12 col-sm-4',
        ),
      ]),
      data.families.length
        ? h('details.mt-3', [
            h('summary', 'Progress by material family'),
            h(
              'ul.list-unstyled.mt-2.mb-0',
              [...data.families]
                .sort((a, b) => b.attempts - a.attempts || a.materialFamily.localeCompare(b.materialFamily))
                .map(family =>
                  h('li.d-flex.flex-wrap.justify-content-between.gap-2.border-top.py-2', [
                    h('span', formatEndgameMaterialFamily(family.materialFamily)),
                    h(
                      'span.text-body-secondary',
                      `${family.solved} / ${family.attempts} attempts solved · ${family.positionsSolved} / ${family.positionsAttempted} positions`,
                    ),
                  ]),
                ),
            ),
          ])
        : h(
            'p.text-body-secondary',
            'No endgame attempts yet. Complete a challenge to start tracking progress.',
          ),
    ]);
  };

  renderControls = () => {
    const data = this.data;
    return h('div.d-flex.flex-wrap.align-items-center.gap-2.mb-3', [
      h('label.form-label.mb-0', { attrs: { for: 'stats-days' } }, 'Period'),
      h(
        'select.form-select.w-auto',
        {
          attrs: { id: 'stats-days', ...(this.busy ? { disabled: 'disabled' } : {}) },
          on: {
            change: (e: Event) => this.changeDays(Number((e.target as HTMLSelectElement).value)),
          },
        },
        LICHESS_DASHBOARD_DAYS.map(d =>
          h(
            'option',
            { attrs: { value: d, ...(d === this.days ? { selected: 'selected' } : {}) } },
            `${d} days`,
          ),
        ),
      ),
      h(
        'button.btn.btn-outline-primary',
        {
          attrs: this.busy ? { disabled: 'disabled' } : {},
          on: { click: () => this.load(true) },
        },
        this.busy ? 'Loading...' : 'Refresh',
      ),
      data
        ? h(
            'span.text-body-secondary.small.ms-2',
            `Last updated ${timeFormat(new Date(data.fetchedAt))}${data.cached ? ' (cached)' : ''}`,
          )
        : undefined,
    ]);
  };

  renderReconnect = () =>
    h('div.alert.alert-warning', { attrs: { role: 'alert' } }, [
      h(
        'div.mb-2',
        this.reconnectMessage ?? 'Reconnect Lichess to grant puzzle:read and puzzle:write access.',
      ),
      h('a.btn.btn-primary', { attrs: { href: apiUrl('/api/auth/login') } }, 'Reconnect Lichess'),
    ]);

  renderDashboard = (data: StatsDashboard) => {
    const dashboard = data.dashboard;
    const g = dashboard.global;
    const themes: ThemeRow[] = Object.entries(dashboard.themes).map(([key, entry]) => ({
      key,
      theme: entry.theme || themeLabel(key),
      results: entry.results,
    }));
    const improvement = themes
      .filter(t => t.results.nb >= 5 && failed(t.results) >= 3 && t.results.performance < g.performance)
      .sort((a, b) => a.results.performance - b.results.performance || b.results.nb - a.results.nb)
      .slice(0, 5);

    return h('div', [
      h('p.small.text-body-secondary', `Lichess puzzles · last ${dashboard.days} days`),
      g.nb === 0 ? h('div.alert.alert-info', 'No puzzles played in this period.') : undefined,
      h('div.row.g-3.mb-3', [
        statCard('Attempts', g.nb.toLocaleString(), 'col-12 col-sm-6'),
        statCard(
          'First-try wins',
          g.nb
            ? `${g.firstWins.toLocaleString()} / ${g.nb.toLocaleString()} (${formatPercent(accuracy(g))})`
            : '—',
          'col-12 col-sm-6',
        ),
      ]),
      this.renderThemeSignals(improvement),
      improvement.length
        ? h(
            'section.card.mb-4',
            h('div.card-body', [
              h('h3.h5', 'Practice these themes'),
              h(
                'p.text-body-secondary',
                `Create one Woodpecker set for each of these ${improvement.length} practice signals.`,
              ),
              h('div.row.g-3.mb-3', [
                h('div.col-12.col-md-6', [
                  h('label.form-label', { attrs: { for: 'improvement-difficulty' } }, 'Difficulty'),
                  h(
                    'select.form-select',
                    {
                      attrs: {
                        id: 'improvement-difficulty',
                        ...(this.creatingSet ? { disabled: 'disabled' } : {}),
                      },
                      on: {
                        change: (event: Event) => {
                          this.improvementDifficulty = (event.target as HTMLSelectElement)
                            .value as WoodpeckerDifficulty;
                        },
                      },
                    },
                    WOODPECKER_DIFFICULTIES.map(option =>
                      h(
                        'option',
                        {
                          attrs: {
                            value: option.id,
                            ...(option.id === this.improvementDifficulty ? { selected: 'selected' } : {}),
                          },
                        },
                        option.label,
                      ),
                    ),
                  ),
                ]),
                h('div.col-12.col-md-6', [
                  h('label.form-label', { attrs: { for: 'improvement-puzzle-count' } }, 'Puzzles per set'),
                  h('input.form-control', {
                    attrs: {
                      id: 'improvement-puzzle-count',
                      type: 'number',
                      min: 1,
                      max: 500,
                      step: 1,
                      required: 'required',
                      value: this.improvementPuzzleCount,
                      ...(this.creatingSet ? { disabled: 'disabled' } : {}),
                      'aria-describedby': 'improvement-puzzle-count-help',
                      ...(this.improvementPuzzleCountInvalid ? { 'aria-invalid': 'true' } : {}),
                    },
                    on: {
                      input: (event: Event) => {
                        this.improvementPuzzleCount = (event.target as HTMLInputElement).value;
                        this.improvementPuzzleCountInvalid = false;
                        this.creationError = undefined;
                        this.redrawSoon();
                      },
                    },
                  }),
                  h('div#improvement-puzzle-count-help.form-text', 'Choose 1–500 puzzles for each set.'),
                ]),
              ]),
              this.creationError
                ? h('div.alert.alert-danger', { attrs: { role: 'alert' } }, this.creationError)
                : undefined,
              h(
                'button.btn.btn-success',
                {
                  attrs: this.creatingSet ? { disabled: 'disabled' } : {},
                  on: { click: () => this.createImprovementSets(improvement) },
                },
                this.creatingSet
                  ? 'Creating Woodpecker sets...'
                  : 'Create Woodpecker sets from possible practice areas',
              ),
              h(
                'div.visually-hidden',
                { attrs: { 'aria-live': 'polite', role: 'status' } },
                this.creatingSet ? 'Creating Woodpecker sets.' : '',
              ),
            ]),
          )
        : undefined,
    ]);
  };

  renderThemeSignals = (signals: ThemeRow[]) =>
    h('section.mb-3', [
      h('h3.h5', 'Possible practice areas'),
      h(
        'p.small.text-body-secondary',
        'Signals use lower Lichess theme performance than your period average, with at least 5 attempts and 3 first-try misses. Puzzle mix and difficulty vary; these comparisons are not proof of a weakness.',
      ),
      signals.length
        ? h(
            'ul.list-group.mb-0',
            signals.map(theme =>
              h('li.list-group-item.d-flex.flex-wrap.justify-content-between.gap-2', [
                h('strong', theme.theme),
                h(
                  'span.text-body-secondary',
                  `${theme.results.firstWins} / ${theme.results.nb} first-try wins (${formatPercent(accuracy(theme.results))}; n = ${theme.results.nb})`,
                ),
              ]),
            ),
          )
        : h(
            'p.text-body-secondary.mb-0',
            'No themes met the minimum sample and signal thresholds for this period.',
          ),
    ]);
}
