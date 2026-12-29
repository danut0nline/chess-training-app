import { h } from 'snabbdom';
import type { App } from '../app';
import { trainingBreadcrumbs } from '../view/breadcrumbs';
import layout from '../view/layout';
import { href } from '../view/util';

const exercises = [
  {
    title: 'Puzzle solving',
    description: 'Find the best moves in puzzles selected for your rating.',
    path: '/endpoint/solve',
  },
  {
    title: 'Blind tactics',
    description: 'Practice visualization with a frozen board and a live move list.',
    path: '/endpoint/blind',
  },
  {
    title: "Don't hang your pieces",
    description: 'Spot hanging and undefended pieces or find the move that wins material.',
    path: '/endpoint/hanging',
  },
  {
    title: 'Attacked pieces',
    description: 'Identify attacked pieces and how many times each is attacked.',
    path: '/endpoint/attacked-pieces',
  },
  {
    title: 'Endgame training',
    description: 'Play a generated endgame checked against the Syzygy tablebase.',
    path: '/endpoint/endgame',
  },
];

export class Trainer360 {
  readonly app: App;

  constructor(app: App) {
    this.app = app;
  }

  render = () =>
    layout(
      this.app,
      h('main.trainer-360', [
        trainingBreadcrumbs([{ label: 'Home', path: '/' }, { label: '360 Trainer' }]),
        h('header.training-room-header', [
          h('h1', '360 Trainer'),
          h(
            'p.lead',
            'Explore a circuit of skills, from tactics and visualization to piece safety and endgames.',
          ),
          h(
            'p',
            'Choose any exercise below and start a session there. Follow the suggested order or train in any order, then return here from the Training Room or workspace menu.',
          ),
          h(
            'p.text-body-secondary',
            'Each activity provides its own feedback and progress. This circuit has no separate score or completion tracking.',
          ),
        ]),
        h('h2.h4', 'Choose an exercise'),
        h(
          'ol.training-room-grid.trainer-360-list',
          exercises.map((exercise, index) =>
            h('li', [
              h('a.training-room-card', { attrs: href(exercise.path) }, [
                h('span', `Exercise ${index + 1}`),
                h('strong', exercise.title),
                h('span', exercise.description),
                h('span.trainer-360-action', `Open ${exercise.title}`),
              ]),
            ]),
          ),
        ),
      ]),
    );

  redraw = () => this.app.redraw(this.render());
}
