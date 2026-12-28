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
import { difficultyLabel, formatDuration, formatPercent, themeLabel } from '../woodpecker/util';
import { fetchStatsDashboard, StatsApiError } from '../stats/api';
import { LICHESS_DASHBOARD_DAYS } from '../../shared/lichess';
import type { PuzzlePerformance, StatsDashboard } from '../../shared/lichess';
import {
  WOODPECKER_DIFFICULTIES,
  type WoodpeckerDifficulty,
  type WoodpeckerSet,
} from '../../shared/woodpecker';
import { fetchAppRatingOverview } from '../rating/api';
import type { AppRatingOverview, RatingModule } from '../../shared/rating';
import { renderThemeRadar } from '../view/themeRadar';
import { coalesceRedraw } from '../util';
import { fetchEndgameProgress } from '../endgame/api';
import {
  formatEndgameMaterialFamily,
  type EndgameAttemptResult,
  type EndgameProgressResponse,
} from '../../shared/endgame';

interface ThemeRow {
  key: string;
  theme: string;
  results: PuzzlePerformance;
}

const accuracy = (results: PuzzlePerformance): number =>
  results.nb > 0 ? results.firstWins / results.nb : 0;

const failed = (results: PuzzlePerformance): number => Math.max(0, results.nb - results.firstWins);

const MODULE_NAMES: Record<RatingModule, string> = {
  dailyPlan: 'Daily plan',
  solve: 'Puzzle solving',
  woodpecker: 'Woodpecker training',
  review: 'Puzzle review',
  hanging: "Don't hang your pieces",
  attackedPieces: 'Attacked pieces',
};

const SKILL_NAMES: Record<AppRatingOverview['skillTypes'][number]['skillType'], string> = {
  normalTactics: 'Standard tactics',
  fullCalculation: 'Full calculation',
  blindTactics: 'Blind tactics',
  hangingAfterMove: 'After-your-move refutations',
  hangingAfterVariation: 'Variation exercises',
  undefendedPieces: 'Undefended pieces',
  attackedPieces: 'Attacked pieces',
};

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
          h('p.lead', 'Your local app rating and Lichess puzzle performance, together in one place.'),
          this.appRatingError
            ? this.renderAppRatingError()
            : this.appRating
              ? this.renderAppRating(this.appRating)
              : this.renderAppRatingLoading(),
          this.renderEndgameStatistics(),
          h('h2.mt-4', 'Lichess puzzle stats'),
          h(
            'p.text-body-secondary',
            'Review your Lichess puzzle performance and identify themes to improve.',
          ),
          this.renderControls(),
          this.needsReconnect ? this.renderReconnect() : undefined,
          this.error ? h('div.alert.alert-danger', this.error) : undefined,
          this.data
            ? this.renderDashboard(this.data)
            : this.busy
              ? h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }))
              : undefined,
        ],
      ),
    );

  renderAppRatingLoading = () =>
    h('div.d-flex.align-items-center.gap-2.text-body-secondary.mb-4', [
      h('div.spinner-border.spinner-border-sm', { attrs: { role: 'status' } }),
      'Loading app rating…',
    ]);

  renderAppRatingError = () =>
    h('div.alert.alert-warning.mb-4', [
      h('div.mb-2', `Could not load your app rating: ${this.appRatingError}`),
      h('button.btn.btn-sm.btn-outline-primary', { on: { click: () => void this.loadAppRating() } }, 'Retry'),
    ]);

  renderAppRating = (data: AppRatingOverview) =>
    h('section.card.mb-4', [
      h('div.card-body', [
        h('h2.h4', 'App puzzle rating'),
        h(
          'p.text-body-secondary',
          'A separate Glicko-2 rating, updated from accepted results across all training modules.',
        ),
        h('div.row.mb-3', [
          statCard('App rating', String(data.rating), 'col-6 col-md-3'),
          statCard('Rating deviation', `±${data.ratingDeviation}`, 'col-6 col-md-3'),
          statCard('Rated puzzles', data.games.toLocaleString(), 'col-6 col-md-3'),
          statCard(
            'Solved',
            `${data.wins.toLocaleString()} / ${data.games.toLocaleString()}`,
            'col-6 col-md-3',
          ),
        ]),
        this.renderConfidence(data.provisional, data.comparisonEligible, data.sampleSize),
        h('div.row.mb-3', [
          statCard(
            'First-try solve rate',
            data.firstTrySolveRate === null ? '—' : formatPercent(data.firstTrySolveRate),
            'col-6 col-md-3',
          ),
          statCard(
            'Median attempt time',
            data.medianResponseTimeMs === null ? '—' : formatDuration(data.medianResponseTimeMs),
            'col-6 col-md-3',
          ),
          statCard('Time samples', data.responseTimeSampleSize.toLocaleString(), 'col-6 col-md-3'),
          statCard('Rated sample size', data.sampleSize.toLocaleString(), 'col-6 col-md-3'),
        ]),
        data.games === 0
          ? h('div.alert.alert-info', 'Your rating starts at 1500 and will update as you solve puzzles.')
          : undefined,
        h('h3.h5', 'Overall rating trend'),
        this.renderRatingTrends(data.trends),
        h('h3.h5.mt-4', 'Rated results by puzzle skill'),
        h(
          'p.text-body-secondary.small',
          'Each skill has its own rating and sample. Practice and ineligible retries or repetitions do not count as rated attempts.',
        ),
        this.renderSkillRatings(data),
        this.renderUnclassifiedResults(data.legacyUnclassified),
        this.renderModuleChart(data),
        h('h3.h5', 'Rated results by source module'),
        this.renderModuleTable(data),
        h(
          'p.text-body-secondary.small.mb-0',
          'Solve rate is wins divided by rated attempts; each rating event records the first eligible result. Median attempt time uses only rated results with a recorded duration (the hanging exercises currently do not record one). The 30- and 90-day trends compare the rolling-window starting rating with today; all-time compares with the initial rating. Source modules describe where results came from and do not change skill attribution. This app rating is separate from your unchanged Lichess rating.',
        ),
      ]),
    ]);

  renderUnclassifiedResults = (legacy: AppRatingOverview['legacyUnclassified']) =>
    legacy.games > 0
      ? h('div.alert.alert-info', [
          h('strong', 'Unclassified legacy results'),
          ` — ${legacy.games} rated results (${legacy.wins} wins, ${legacy.losses} ${legacy.losses === 1 ? 'loss' : 'losses'}) are included in overall metrics but are not assigned to a puzzle skill.`,
        ])
      : undefined;

  renderConfidence = (provisional: boolean, comparisonEligible: boolean, sampleSize: number) =>
    h(
      `div.alert.${provisional ? 'alert-warning' : 'alert-success'}.py-2`,
      provisional || !comparisonEligible
        ? [
            h('strong', sampleSize === 0 ? 'Starting rating' : 'Provisional / low confidence'),
            ` — sample size ${sampleSize}. Avoid cross-skill comparisons until there are at least 10 rated results and rating deviation is 100 or lower.`,
          ]
        : [
            h('strong', 'Sample is sufficient for cautious comparison'),
            ` — ${sampleSize} rated results; rating deviation meets the confidence threshold.`,
          ],
    );

  renderRatingTrends = (trends: AppRatingOverview['trends']) =>
    h('div.table-responsive.mb-3', [
      h('table.table.table-sm.mb-0', [
        h(
          'thead',
          h(
            'tr',
            ['Period', 'Rating change', 'Rated results'].map(label => h('th', label)),
          ),
        ),
        h(
          'tbody',
          [
            { label: '30 days', value: trends.days30 },
            { label: '90 days', value: trends.days90 },
            { label: 'All time', value: trends.allTime },
          ].map(({ label, value }) =>
            h('tr', [
              h('th', label),
              h(
                'td',
                value.ratedAttempts
                  ? `${value.ratingChange > 0 ? '+' : ''}${value.ratingChange} (${value.startRating} → ${value.currentRating})`
                  : 'No rated results in this period',
              ),
              h('td', String(value.ratedAttempts)),
            ]),
          ),
        ),
      ]),
    ]);

  renderSkillRatings = (data: AppRatingOverview) =>
    h(
      'div.row.g-3.mb-4',
      data.skillTypes.map(skill => {
        const label = SKILL_NAMES[skill.skillType];
        return h('div.col-12.col-lg-6', [
          h('section.card.h-100', [
            h('div.card-body', [
              h('h4.h6', label),
              h('div.d-flex.flex-wrap.align-items-baseline.gap-2.mb-2', [
                h('strong.fs-4', String(skill.rating)),
                h('span.text-body-secondary', `±${skill.ratingDeviation} RD`),
                skill.provisional
                  ? h('span.badge.text-bg-warning', 'Provisional')
                  : h('span.badge.text-bg-success', 'Comparison-ready sample'),
              ]),
              skill.games === 0
                ? h('p.text-body-secondary.small', 'No rated attempts yet; this is the starting rating.')
                : undefined,
              h('div.small.mb-2', [
                `${skill.attempts} rated attempts · ${skill.wins} wins · ${skill.losses} losses`,
              ]),
              h('div.small.mb-2', [
                'First-try solve rate: ',
                skill.firstTrySolveRate === null ? '—' : formatPercent(skill.firstTrySolveRate),
                ` (n = ${skill.sampleSize})`,
              ]),
              h(
                'div.small.mb-2',
                `Median attempt time: ${
                  skill.medianResponseTimeMs === null
                    ? 'not available'
                    : formatDuration(skill.medianResponseTimeMs)
                } (n = ${skill.responseTimeSampleSize})`,
              ),
              skill.provisional
                ? h(
                    'p.text-body-secondary.small',
                    'Avoid comparing this rating with other skills until the sample and rating deviation meet the confidence threshold.',
                  )
                : undefined,
              h('div.small.text-body-secondary', [
                'Trend: ',
                this.formatTrend(skill.trends.days30, '30d'),
                ' · ',
                this.formatTrend(skill.trends.days90, '90d'),
                ' · ',
                this.formatTrend(skill.trends.allTime, 'all-time'),
              ]),
            ]),
          ]),
        ]);
      }),
    );

  formatTrend = (item: AppRatingOverview['trends']['days30'], label: string) =>
    `${label} ${item.ratedAttempts ? `${item.ratingChange > 0 ? '+' : ''}${item.ratingChange} (${item.ratedAttempts} rated)` : '— (no rated results)'}`;

  renderEndgameStatistics = () =>
    h('section.card.mb-4', [
      h('div.card-body', [
        h('h2.h4', 'Endgame training'),
        h('p.text-body-secondary', 'Track your solve rate by material family and recent attempt times.'),
        this.endgameProgressError
          ? h('div.alert.alert-warning', [
              h('span.me-2', this.endgameProgressError),
              h(
                'button.btn.btn-sm.btn-outline-primary',
                { on: { click: () => void this.loadEndgameProgress() } },
                'Retry',
              ),
            ])
          : this.endgameProgress
            ? this.renderEndgameProgress(this.endgameProgress)
            : h('div.text-body-secondary', { attrs: { role: 'status' } }, 'Loading endgame statistics…'),
      ]),
    ]);

  renderEndgameProgress = (data: EndgameProgressResponse) => {
    const attempts = data.families.reduce((sum, family) => sum + family.attempts, 0);
    const solved = data.families.reduce((sum, family) => sum + family.solved, 0);
    const positionsAttempted = data.families.reduce((sum, family) => sum + family.positionsAttempted, 0);
    const positionsSolved = data.families.reduce((sum, family) => sum + family.positionsSolved, 0);
    const recentAttempts = [...data.recentAttempts].slice(0, 12).reverse();
    const maxDuration = Math.max(1, ...recentAttempts.map(attempt => attempt.durationMs));

    return h('div', [
      h('div.row.mb-3', [
        statCard('Attempts', attempts.toLocaleString(), 'col-6 col-md-3'),
        statCard('Solved', `${solved.toLocaleString()} / ${attempts.toLocaleString()}`, 'col-6 col-md-3'),
        statCard('Solve rate', formatPercent(attempts ? solved / attempts : 0), 'col-6 col-md-3'),
        statCard(
          'Positions solved',
          `${positionsSolved.toLocaleString()} / ${positionsAttempted.toLocaleString()}`,
          'col-6 col-md-3',
        ),
      ]),
      data.families.length
        ? h('section.mb-4', [
            h('h3.h5', 'Solve rate by material family'),
            h(
              'div.d-grid.gap-2',
              [...data.families]
                .sort((a, b) => b.attempts - a.attempts || a.materialFamily.localeCompare(b.materialFamily))
                .map(family => {
                  const familySolved = Math.min(family.solved, family.attempts);
                  const solvedPercent = family.attempts ? (familySolved / family.attempts) * 100 : 0;
                  return h('div.row.align-items-center.g-2', [
                    h(
                      'div.col-4.col-md-3.text-truncate',
                      {
                        attrs: {
                          title: formatEndgameMaterialFamily(family.materialFamily),
                        },
                      },
                      family.materialFamily,
                    ),
                    h(
                      'div.col',
                      h(
                        'div.progress',
                        {
                          attrs: {
                            role: 'img',
                            'aria-label': `${family.materialFamily}: ${familySolved} solved, ${family.attempts - familySolved} not solved`,
                          },
                        },
                        [
                          h('div.progress-bar.bg-success', {
                            attrs: { style: `width: ${solvedPercent}%` },
                          }),
                          h('div.progress-bar.bg-secondary', {
                            attrs: { style: `width: ${100 - solvedPercent}%` },
                          }),
                        ],
                      ),
                    ),
                    h(
                      'div.col-auto.small.text-body-secondary',
                      `${familySolved} / ${family.attempts} · ${family.positionsSolved}/${family.positionsAttempted} positions`,
                    ),
                  ]);
                }),
            ),
          ])
        : h(
            'p.text-body-secondary',
            'No endgame attempts yet. Complete a challenge to start tracking progress.',
          ),
      this.renderEndgameAttemptChart(recentAttempts, maxDuration),
    ]);
  };

  renderEndgameAttemptChart = (attempts: EndgameProgressResponse['recentAttempts'], maxDuration: number) => {
    if (!attempts.length) return undefined;
    const resultClass: Record<EndgameAttemptResult, string> = {
      solved: 'bg-success',
      failed: 'bg-danger',
      abandoned: 'bg-secondary',
    };
    const labels: Record<EndgameAttemptResult, string> = {
      solved: 'solved',
      failed: 'failed',
      abandoned: 'abandoned',
    };
    return h('section', [
      h('h3.h5', 'Recent attempt time'),
      h(
        'p.small.text-body-secondary',
        'Up to 12 latest attempts, shown oldest to newest. Bar height is duration; color shows the result.',
      ),
      h(
        'div.d-flex.align-items-end.gap-2',
        {
          attrs: {
            role: 'group',
            'aria-label': 'Recent endgame attempt duration chart',
            style: 'height: 8rem',
          },
        },
        attempts.map((attempt, index) => {
          const date = timeFormat(new Date(attempt.startedAt));
          const duration = Math.max(0, attempt.durationMs);
          const heightPercent = Math.max(6, (duration / maxDuration) * 100);
          const label = `Attempt ${index + 1}: ${attempt.challenge.materialFamily}, ${labels[attempt.result]}, ${formatDuration(duration)} on ${date}`;
          return h(
            'div.d-flex.flex-column.align-items-center.justify-content-end.h-100',
            {
              attrs: {
                role: 'img',
                'aria-label': label,
                title: label,
                style: 'flex: 1 1 0; min-width: 1rem',
              },
            },
            [
              h(`div.w-100.rounded-top.${resultClass[attempt.result]}`, {
                attrs: { style: `height: ${heightPercent}%` },
              }),
              h('span.small.text-body-secondary', String(index + 1)),
            ],
          );
        }),
      ),
      h('div.d-flex.flex-wrap.gap-3.small.text-body-secondary.mt-2', [
        h('span', [h('span.badge.bg-success.me-1', ' '), 'Solved']),
        h('span', [h('span.badge.bg-danger.me-1', ' '), 'Failed']),
        h('span', [h('span.badge.bg-secondary.me-1', ' '), 'Abandoned']),
      ]),
    ]);
  };

  renderModuleTable = (data: AppRatingOverview) =>
    h('div.table-responsive', [
      h('table.table.table-sm.table-striped.mb-0', [
        h(
          'thead',
          h(
            'tr',
            ['Module', 'Rated puzzles', 'Solved', 'Failed'].map(name => h('th', name)),
          ),
        ),
        h(
          'tbody',
          data.modules.map(module =>
            h('tr', [
              h('td', MODULE_NAMES[module.module]),
              h('td', String(module.games)),
              h('td', String(module.wins)),
              h('td', String(module.losses)),
            ]),
          ),
        ),
      ]),
    ]);

  renderModuleChart = (data: AppRatingOverview) =>
    data.modules.some(module => module.games > 0)
      ? h(
          'div.d-grid.gap-2.mb-3',
          data.modules
            .filter(module => module.games > 0)
            .map(module => {
              const wins = Math.max(0, Math.min(module.wins, module.games));
              const losses = Math.max(0, module.games - wins);
              const winPercent = (wins / module.games) * 100;
              return h('div.row.align-items-center.g-2', [
                h('div.col-4.col-md-3.text-truncate', MODULE_NAMES[module.module]),
                h(
                  'div.col',
                  h(
                    'div.progress',
                    {
                      attrs: {
                        role: 'img',
                        'aria-label': `${MODULE_NAMES[module.module]}: ${wins} solved, ${losses} failed`,
                      },
                    },
                    [
                      h('div.progress-bar.bg-success', {
                        attrs: { style: `width: ${winPercent}%` },
                      }),
                      h('div.progress-bar.bg-danger', {
                        attrs: { style: `width: ${100 - winPercent}%` },
                      }),
                    ],
                  ),
                ),
                h('div.col-auto.small.text-body-secondary', `${wins} / ${module.games} solved`),
              ]);
            }),
        )
      : undefined;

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
    h('div.alert.alert-warning', [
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
    const ranked = themes
      .filter(t => t.results.nb > g.nb / 40)
      .sort((a, b) => a.results.performance - b.results.performance || b.results.nb - a.results.nb);
    const improvement = ranked
      .filter(t => failed(t.results) >= 3 && t.results.performance < g.performance)
      .slice(0, 8);
    const strengths = ranked
      .filter(t => t.results.firstWins >= 3 && t.results.performance > g.performance)
      .slice(-8)
      .reverse();

    return h('div', [
      g.nb === 0 ? h('div.alert.alert-info', 'No puzzles played in this period.') : undefined,
      this.renderThemePerformance(data),
      h('div.row.mb-3', [
        statCard('Performance', String(g.performance), 'col-6 col-md-3'),
        statCard('Puzzles played', g.nb.toLocaleString(), 'col-6 col-md-3'),
        statCard('First-try wins', g.firstWins.toLocaleString(), 'col-6 col-md-3'),
        statCard('Failed', failed(g).toLocaleString(), 'col-6 col-md-3'),
        statCard('Accuracy', formatPercent(accuracy(g)), 'col-6 col-md-3'),
        statCard('Avg puzzle rating', String(g.puzzleRatingAvg), 'col-6 col-md-3'),
        statCard('Replay wins', g.replayWins.toLocaleString(), 'col-6 col-md-3'),
      ]),
      renderAccuracyChart(themes),
      h('h2', 'Strengths'),
      renderThemeList(strengths, 'text-bg-success', 'Not enough theme data to identify strengths yet.'),
      h('h2', 'Improvement areas'),
      renderThemeList(
        improvement,
        'text-bg-danger',
        'Not enough theme data to identify improvement areas yet.',
      ),
      improvement.length
        ? h(
            'section.card.mb-4',
            h('div.card-body', [
              h('h3.h5', 'Create improvement sets'),
              h(
                'p.text-body-secondary',
                `Create one set for each of the top ${Math.min(improvement.length, 5)} improvement areas.`,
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
                  : 'Create Woodpecker sets from top 5 improvement areas',
              ),
              h(
                'div.visually-hidden',
                { attrs: { 'aria-live': 'polite', role: 'status' } },
                this.creatingSet ? 'Creating Woodpecker sets.' : '',
              ),
            ]),
          )
        : undefined,
      h('h2', 'Themes'),
      this.renderThemes(themes),
    ]);
  };

  renderThemePerformance = (data: StatsDashboard) => {
    const radar = renderThemeRadar(data.dashboard);
    return radar
      ? h('section.card.mb-4', [
          h('div.card-body', [
            h('h3.h5', 'Areas to improve by theme'),
            h('p.text-body-secondary', 'Only themes below your overall performance are shown.'),
            radar,
          ]),
        ])
      : undefined;
  };

  renderThemes = (themes: ThemeRow[]) => {
    if (!themes.length) return h('p.text-body-secondary', 'No theme data for this period.');
    const rows = [...themes].sort(
      (a, b) => accuracy(b.results) - accuracy(a.results) || b.results.nb - a.results.nb,
    );
    return h('table.table.table-sm.table-striped.mb-4', [
      h(
        'thead',
        h(
          'tr',
          ['Theme', 'Played', 'First-try wins', 'Failed', 'Replay wins', 'Accuracy', 'Performance'].map(
            label => h('th', label),
          ),
        ),
      ),
      h(
        'tbody',
        rows.map(t =>
          h('tr', [
            h('td', t.theme),
            h('td', String(t.results.nb)),
            h('td', String(t.results.firstWins)),
            h('td', String(failed(t.results))),
            h('td', String(t.results.replayWins)),
            h('td', formatPercent(accuracy(t.results))),
            h('td', String(t.results.performance)),
          ]),
        ),
      ),
    ]);
  };
}

const renderThemeList = (items: ThemeRow[], badgeClass: string, empty: string) =>
  items.length
    ? h(
        'div.list-group.mb-4',
        items.map(t =>
          h('div.list-group-item.d-flex.justify-content-between', [
            h('span', t.theme),
            h('span', [
              h(`span.badge.${badgeClass}.me-2`, String(t.results.performance)),
              h(
                'span.text-body-secondary.small',
                `${formatPercent(accuracy(t.results))} · ${t.results.nb} played`,
              ),
            ]),
          ]),
        ),
      )
    : h('p.text-body-secondary.mb-4', empty);

const renderAccuracyChart = (themes: ThemeRow[]) => {
  const rows = [...themes]
    .filter(theme => theme.results.nb > 0)
    .sort((a, b) => b.results.nb - a.results.nb)
    .slice(0, 8);
  if (!rows.length) return undefined;
  return h('section.card.mb-4', [
    h('div.card-body', [
      h('h2.h5', 'Theme accuracy'),
      h(
        'div.d-grid.gap-2',
        rows.map(theme =>
          h('div.row.align-items-center.g-2', [
            h('div.col-4.col-md-3.text-truncate', theme.theme),
            h(
              'div.col',
              h(
                'div.progress',
                {
                  attrs: {
                    role: 'img',
                    'aria-label': `${theme.theme}: ${formatPercent(accuracy(theme.results))}`,
                  },
                },
                h('div.progress-bar.bg-primary', {
                  attrs: { style: `width: ${Math.min(100, accuracy(theme.results) * 100)}%` },
                }),
              ),
            ),
            h('div.col-auto.small.text-body-secondary', formatPercent(accuracy(theme.results))),
          ]),
        ),
      ),
    ]),
  ]);
};
