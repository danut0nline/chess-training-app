import { h } from 'snabbdom';
import page from 'page';
import type { EndgameGenerationRequest, GeneratedMaterialFamily } from '../../shared/endgame';
import { ENDGAME_GENERATED_MATERIAL_FAMILIES } from '../../shared/endgame';
import type { App } from '../app';
import { EndgameGenerationError, generateEndgameChallenge } from '../endgame/api';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';

const FAMILY_LABELS: Record<GeneratedMaterialFamily, string> = {
  KPvK: 'King and pawn vs. king (pawn with White)',
  KvKP: 'King vs. king and pawn (pawn with Black)',
};

export class EndgamePage {
  readonly app: App;
  request: EndgameGenerationRequest = {
    materialFamily: 'KPvK',
    sideToTrain: 'white',
    objective: 'win',
  };
  busy = false;
  error?: { kind: 'no-candidate' | 'error'; message: string };

  constructor(app: App) {
    this.app = app;
  }

  redraw = () => this.app.redraw(this.render());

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
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Endgame training' }]),
        h('h1.mt-3', 'Endgame training'),
        h(
          'p.lead',
          'Practice generated king-and-pawn endgames. Each challenge is checked against the Syzygy tablebase before it is saved.',
        ),
        h(
          'p.text-body-secondary',
          'Positions are sampled when you start; this is not a catalog of preset positions.',
        ),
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
              h('h2.h5.card-title', 'Choose your challenge'),
              h('div.mb-3', [
                h('label.form-label', { attrs: { for: 'endgame-family' } }, 'Material family'),
                h(
                  'select#endgame-family.form-select',
                  {
                    attrs: {
                      ...(this.busy ? { disabled: 'disabled' } : {}),
                    },
                    on: {
                      change: (event: Event) => {
                        this.request.materialFamily = (event.target as HTMLSelectElement)
                          .value as GeneratedMaterialFamily;
                      },
                    },
                  },
                  ENDGAME_GENERATED_MATERIAL_FAMILIES.map(family =>
                    h(
                      'option',
                      {
                        attrs: {
                          value: family,
                          ...(family === this.request.materialFamily ? { selected: 'selected' } : {}),
                        },
                      },
                      FAMILY_LABELS[family],
                    ),
                  ),
                ),
              ]),
              h('div.mb-3', [
                h('label.form-label', { attrs: { for: 'endgame-side' } }, 'Side to train'),
                h(
                  'select#endgame-side.form-select',
                  {
                    attrs: {
                      ...(this.busy ? { disabled: 'disabled' } : {}),
                    },
                    on: {
                      change: (event: Event) => {
                        const side = (event.target as HTMLSelectElement).value;
                        if (side === 'white' || side === 'black') this.request.sideToTrain = side;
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
              h('div.mb-4', [
                h('label.form-label', { attrs: { for: 'endgame-objective' } }, 'Objective'),
                h(
                  'select#endgame-objective.form-select',
                  {
                    attrs: {
                      ...(this.busy ? { disabled: 'disabled' } : {}),
                    },
                    on: {
                      change: (event: Event) => {
                        const objective = (event.target as HTMLSelectElement).value;
                        if (objective === 'win' || objective === 'draw') this.request.objective = objective;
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
              h(
                'button.btn.btn-primary',
                { attrs: { type: 'submit', ...(this.busy ? { disabled: 'disabled' } : {}) } },
                this.busy ? 'Generating challenge…' : 'Start challenge',
              ),
            ]),
          ],
        ),
        this.busy
          ? h(
              'div.mt-3.d-flex.align-items-center.gap-2',
              { attrs: { role: 'status', 'aria-live': 'polite' } },
              [
                h('div.spinner-border.spinner-border-sm', { attrs: { 'aria-hidden': 'true' } }),
                h('span', 'Checking generated positions with Syzygy. This may take up to 24 seconds…'),
              ],
            )
          : undefined,
      ]),
    );
}
