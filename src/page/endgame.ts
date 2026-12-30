import { h } from 'snabbdom';
import page from 'page';
import type { EndgameGenerationRequest, GeneratedMaterialFamily } from '../../shared/endgame';
import { ENDGAME_GENERATED_MATERIAL_FAMILIES, formatEndgameMaterialFamily } from '../../shared/endgame';
import type { App } from '../app';
import type { EndgameProgressResponse } from '../../shared/endgame';
import { EndgameGenerationError, fetchEndgameProgress, generateEndgameChallenge } from '../endgame/api';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href, timeFormat } from '../view/util';
import { formatDuration } from '../woodpecker/util';

const FAMILIES_BY_PIECE_COUNT = ENDGAME_GENERATED_MATERIAL_FAMILIES.reduce((groups, family) => {
  const pieceCount = family.replace('v', '').length;
  const families = groups.get(pieceCount) ?? [];
  families.push(family);
  groups.set(pieceCount, families);
  return groups;
}, new Map<number, string[]>());

const formatMoveMedian = (count: number): string =>
  Number.isInteger(count) ? String(count) : count.toFixed(1);

export class EndgamePage {
  readonly app: App;
  request: EndgameGenerationRequest = {
    materialFamily: 'KPvK',
    sideToTrain: 'white',
    objective: 'win',
  };
  busy = false;
  error?: { kind: 'no-candidate' | 'error'; message: string };
  progress?: EndgameProgressResponse;
  progressLoading = true;
  progressError?: string;
  isActive = true;
  showOptions = false;
  showProgress = false;

  constructor(app: App) {
    this.app = app;
    void this.loadProgress();
  }

  redraw = () => {
    if (this.isActive) this.app.redraw(this.render());
  };

  loadProgress = async () => {
    try {
      this.progress = await fetchEndgameProgress();
    } catch (error) {
      this.progressError = error instanceof Error ? error.message : 'Could not load endgame progress.';
    }
    this.progressLoading = false;
    this.redraw();
  };

  toggleOptions = () => {
    this.showOptions = !this.showOptions;
    this.redraw();
  };

  toggleProgress = () => {
    this.showProgress = !this.showProgress;
    this.redraw();
  };

  start = async () => {
    if (this.busy) return;
    this.busy = true;
    this.error = undefined;
    this.redraw();
    try {
      const { challenge } = await generateEndgameChallenge(this.request);
      page(`/endpoint/endgame/runs/${encodeURIComponent(challenge.challengeId)}`);
    } catch (error) {
      this.error = {
        kind:
          error instanceof EndgameGenerationError && error.code === 'no-candidate' ? 'no-candidate' : 'error',
        message:
          error instanceof Error
            ? error.message
            : 'Could not generate an endgame challenge. Please try again.',
      };
      this.busy = false;
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', { hook: { destroy: () => (this.isActive = false) } }, [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Endgame training' }]),
        h('h1.mt-3', 'Endgame training'),
        h('p.lead', 'Practice a tablebase-checked endgame. Start with the recommended default or customize.'),
        this.error
          ? h(
              `div.alert.alert-${this.error.kind === 'no-candidate' ? 'warning' : 'danger'}`,
              { attrs: { role: 'alert' } },
              this.error.message,
            )
          : undefined,
        h(
          'form.card',
          {
            on: {
              submit: (event: Event) => {
                event.preventDefault();
                void this.start();
              },
            },
          },
          [
            h('div.card-body', [
              h('h2.h5.card-title', 'Start challenge'),
              h(
                'p.text-body-secondary',
                `${formatEndgameMaterialFamily(this.request.materialFamily)} · ${this.request.sideToTrain === 'white' ? 'White' : 'Black'} · ${this.request.objective === 'win' ? 'Win' : 'Draw'}`,
              ),
              h('div.d-flex.gap-2.flex-wrap.align-items-center', [
                h(
                  'button.btn.btn-primary',
                  { attrs: { type: 'submit', ...(this.busy ? { disabled: 'disabled' } : {}) } },
                  this.busy ? 'Generating challenge…' : 'Start challenge',
                ),
                h(
                  'button.btn.btn-outline-secondary',
                  {
                    attrs: { type: 'button', 'aria-expanded': this.showOptions ? 'true' : 'false' },
                    on: { click: this.toggleOptions },
                  },
                  this.showOptions ? 'Hide options' : 'Customize',
                ),
              ]),
              this.showOptions
                ? h('div.mt-4', [
                    h(
                      'p.text-body-secondary',
                      'Positions are sampled when you start (not a preset catalog).',
                    ),
                    h('div.mb-3', [
                      h('label.form-label', { attrs: { for: 'endgame-family' } }, 'Material family'),
                      h(
                        'select#endgame-family.form-select',
                        {
                          attrs: { ...(this.busy ? { disabled: 'disabled' } : {}) },
                          on: {
                            change: (event: Event) => {
                              this.request.materialFamily = (event.target as HTMLSelectElement)
                                .value as GeneratedMaterialFamily;
                              this.redraw();
                            },
                          },
                        },
                        [...FAMILIES_BY_PIECE_COUNT].map(([pieceCount, families]) =>
                          h(
                            'optgroup',
                            { attrs: { label: `${pieceCount} pieces` } },
                            families.map(family =>
                              h(
                                'option',
                                {
                                  attrs: {
                                    value: family,
                                    ...(family === this.request.materialFamily
                                      ? { selected: 'selected' }
                                      : {}),
                                  },
                                },
                                formatEndgameMaterialFamily(family),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ]),
                    h('div.mb-3', [
                      h('label.form-label', { attrs: { for: 'endgame-side' } }, 'Side to train'),
                      h(
                        'select#endgame-side.form-select',
                        {
                          attrs: { ...(this.busy ? { disabled: 'disabled' } : {}) },
                          on: {
                            change: (event: Event) => {
                              const side = (event.target as HTMLSelectElement).value;
                              if (side === 'white' || side === 'black') this.request.sideToTrain = side;
                              this.redraw();
                            },
                          },
                        },
                        [
                          h(
                            'option',
                            {
                              attrs: {
                                value: 'white',
                                ...(this.request.sideToTrain === 'white' ? { selected: 'selected' } : {}),
                              },
                            },
                            'White',
                          ),
                          h(
                            'option',
                            {
                              attrs: {
                                value: 'black',
                                ...(this.request.sideToTrain === 'black' ? { selected: 'selected' } : {}),
                              },
                            },
                            'Black',
                          ),
                        ],
                      ),
                    ]),
                    h('div.mb-0', [
                      h('label.form-label', { attrs: { for: 'endgame-objective' } }, 'Objective'),
                      h(
                        'select#endgame-objective.form-select',
                        {
                          attrs: { ...(this.busy ? { disabled: 'disabled' } : {}) },
                          on: {
                            change: (event: Event) => {
                              const objective = (event.target as HTMLSelectElement).value;
                              if (objective === 'win' || objective === 'draw')
                                this.request.objective = objective;
                              this.redraw();
                            },
                          },
                        },
                        [
                          h(
                            'option',
                            {
                              attrs: {
                                value: 'win',
                                ...(this.request.objective === 'win' ? { selected: 'selected' } : {}),
                              },
                            },
                            'Win',
                          ),
                          h(
                            'option',
                            {
                              attrs: {
                                value: 'draw',
                                ...(this.request.objective === 'draw' ? { selected: 'selected' } : {}),
                              },
                            },
                            'Draw',
                          ),
                        ],
                      ),
                    ]),
                  ])
                : undefined,
            ]),
          ],
        ),
        h(
          'div.mt-3.d-flex.align-items-center.gap-2.text-body-secondary',
          { attrs: { role: 'status', 'aria-live': 'polite', style: 'min-height: 1.5rem;' } },
          this.busy
            ? [
                h('div.spinner-border.spinner-border-sm', { attrs: { 'aria-hidden': 'true' } }),
                h('span', 'Checking generated positions with Syzygy. This may take up to 24 seconds…'),
              ]
            : [],
        ),
        h('div.mt-4', [
          h(
            'button.btn.btn-outline-secondary.btn-sm',
            {
              attrs: { type: 'button', 'aria-expanded': this.showProgress ? 'true' : 'false' },
              on: { click: this.toggleProgress },
            },
            this.showProgress ? 'Hide progress' : 'Show progress',
          ),
        ]),
        this.showProgress ? this.renderProgress() : undefined,
      ]),
    );

  renderProgress = () => {
    if (this.progressLoading) return undefined;
    if (this.progressError) {
      return h('div.mt-4.alert.alert-warning', { attrs: { role: 'status' } }, [
        h('p.mb-2', `Progress is temporarily unavailable: ${this.progressError}`),
        h(
          'button.btn.btn-outline-secondary.btn-sm',
          { attrs: { type: 'button' }, on: { click: this.loadProgress } },
          'Retry loading progress',
        ),
      ]);
    }
    if (!this.progress) return undefined;
    const hasActivity = this.progress.families.length > 0;
    return h('section.mt-4', [
      h('h2.h4', 'Your progress'),
      !hasActivity
        ? h('p.text-body-secondary', 'Complete a challenge to see your progress and recent sessions here.')
        : h(
            'div.row.g-3.mb-3',
            this.progress.families.map(family =>
              h('div.col-12.col-md-6', [
                h('div.card.h-100', [
                  h('div.card-body', [
                    h('h3.h6.card-title', formatEndgameMaterialFamily(family.materialFamily)),
                    h(
                      'p.mb-0',
                      `${family.positionsSolved} of ${family.positionsAttempted} positions solved · ${family.solved} solves in ${family.attempts} attempts (${family.attempts ? Math.round((family.solved / family.attempts) * 100) : 0}% solve rate)`,
                    ),
                  ]),
                ]),
              ]),
            ),
          ),
      this.progress.breakdowns?.length
        ? h('div.card.mb-3', [
            h('div.card-body', [
              h('h3.h6', 'Progress by material family and objective'),
              h(
                'p.text-body-secondary',
                'Solve rate is solved attempts divided by all attempts; position progress counts unique positions. Duration and move medians use valid solved attempts from up to 1,000 retained sessions. The Syzygy reference is the canonical best-play trainee-move count for those exact positions, not a difficulty rating. Abandon rate uses retained attempts; reveal actions are not tracked separately.',
              ),
              h(
                'ul.list-group.list-group-flush',
                this.progress.breakdowns.map(breakdown =>
                  h('li.list-group-item.px-0', [
                    h(
                      'h4.h6',
                      `${formatEndgameMaterialFamily(breakdown.materialFamily)} · ${breakdown.objective === 'win' ? 'Win' : 'Draw'}`,
                    ),
                    h(
                      'p.mb-1',
                      `${breakdown.solved} of ${breakdown.attempts} attempts solved (${Math.round(breakdown.solveRate * 100)}% solve rate) · ${breakdown.positionsSolved} of ${breakdown.positionsAttempted} positions solved`,
                    ),
                    h(
                      'p.mb-1.text-body-secondary',
                      breakdown.abandonRate === undefined
                        ? 'Abandon rate unavailable (no retained attempts).'
                        : `Abandon rate: ${Math.round(breakdown.abandonRate * 100)}% (${breakdown.abandoned} of ${breakdown.retainedAttempts} retained attempts)`,
                    ),
                    h(
                      'p.mb-1.text-body-secondary',
                      breakdown.medianSolvedDurationMs === undefined
                        ? 'Median solve duration unavailable (no valid solved attempts in retained history).'
                        : `Median solve duration: ${formatDuration(breakdown.medianSolvedDurationMs)} (${breakdown.solvedDurationSampleSize} valid solved attempts)`,
                    ),
                    h(
                      'p.mb-0.text-body-secondary',
                      breakdown.moveComparisonSampleSize === 0
                        ? 'Trainee move count vs Syzygy reference unavailable (no valid solved attempts with a canonical reference).'
                        : `Median trainee moves: ${formatMoveMedian(breakdown.medianSolvedTrainingMoveCount!)} · median canonical Syzygy reference: ${formatMoveMedian(breakdown.medianSolvedOptimalMoveCount!)} (${breakdown.moveComparisonSampleSize} valid solved attempts)`,
                    ),
                  ]),
                ),
              ),
            ]),
          ])
        : undefined,
      this.progress.positions.length
        ? h('div.card.mb-3', [
            h('div.card-body', [
              h('h3.h6', 'Recent position progress (up to 100 positions)'),
              h(
                'ul.list-group.list-group-flush',
                this.progress.positions.map(position =>
                  h('li.list-group-item.px-0', [
                    h(
                      'a',
                      {
                        attrs: href(
                          `/endpoint/endgame/runs/${encodeURIComponent(position.challenge.challengeId)}`,
                        ),
                      },
                      `${position.challenge.materialFamily} · ${position.challenge.objective === 'win' ? 'Win' : 'Draw'} · ${position.challenge.sideToTrain}`,
                    ),
                    h(
                      'span.text-body-secondary.ms-2',
                      `${position.solved > 0 ? 'Solved' : 'Not solved yet'} · ${position.attempts} attempt${position.attempts === 1 ? '' : 's'} · last ${position.lastResult}`,
                    ),
                  ]),
                ),
              ),
            ]),
          ])
        : undefined,
      this.progress.recentAttempts.length
        ? h('div.card', [
            h('div.card-body', [
              h('h3.h6', 'Recent sessions (up to 20)'),
              h(
                'ul.list-group.list-group-flush',
                this.progress.recentAttempts.map(attempt => {
                  const trainingMoveCount = attempt.trainingMoveCount ?? Math.ceil(attempt.moves.length / 2);
                  const optimalReference =
                    attempt.optimalMoveCount === undefined
                      ? 'optimal reference not yet established'
                      : `optimal Syzygy line: ${attempt.optimalMoveCount} move${attempt.optimalMoveCount === 1 ? '' : 's'}`;
                  return h('li.list-group-item.px-0', [
                    h(
                      'a',
                      {
                        attrs: href(
                          `/endpoint/endgame/runs/${encodeURIComponent(attempt.challenge.challengeId)}`,
                        ),
                      },
                      `${attempt.challenge.materialFamily} · ${attempt.challenge.objective} · ${attempt.result}`,
                    ),
                    h(
                      'span.text-body-secondary.ms-2',
                      `${timeFormat(new Date(attempt.startedAt))} · ${formatDuration(attempt.durationMs)} · ${trainingMoveCount} move${trainingMoveCount === 1 ? '' : 's'} by you · ${optimalReference}`,
                    ),
                  ]);
                }),
              ),
            ]),
          ])
        : undefined,
    ]);
  };
}
