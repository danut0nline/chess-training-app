import { h } from 'snabbdom';
import type { App } from '../app';
import { endpoints, trainingGroups } from '../endpoints';
import { breadcrumbs } from '../view/breadcrumbs';
import layout from '../view/layout';
import { href } from '../view/util';

const PRIMARY_PATHS = new Set([
  '/endpoint/daily-plan',
  '/endpoint/solve',
  '/endpoint/review',
  '/endpoint/review-mistakes',
  '/endpoint/games',
]);

export class TrainingRoom {
  constructor(privateApp: App) {
    this.app = privateApp;
  }

  readonly app: App;

  render = () => {
    const primary = trainingGroups.flatMap(group => group.paths).filter(path => PRIMARY_PATHS.has(path));
    const advanced = trainingGroups.flatMap(group => group.paths).filter(path => !PRIMARY_PATHS.has(path));
    return layout(
      this.app,
      h('main.training-room', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Training Room' }]),
        h('header.training-room-header', [
          h('h1', 'Training Room'),
          h('p.lead', 'Start with the essentials or choose another training mode.'),
        ]),
        h('section.training-room-section', [
          h('h2.h4', 'Start here'),
          h(
            'div.training-room-grid',
            primary.map(path => this.renderCard(path)),
          ),
        ]),
        h('section.training-room-section', [
          h('h2.h4.mb-0', 'More training'),
          h(
            'p.text-body-secondary.mt-2.mb-0',
            'Extra practice modes and specialized tools. Your main routine stays in Daily plan.',
          ),
          h(
            'div.training-room-grid.mt-3',
            advanced.map(path => this.renderCard(path)),
          ),
        ]),
      ]),
    );
  };

  renderCard = (path: string) => {
    const endpoint = endpoints.find(entry => entry.path === path);
    if (!endpoint) return undefined;
    return h('a.training-room-card', { attrs: href(endpoint.path) }, [
      h('strong', endpoint.name),
      h('span', endpoint.desc),
    ]);
  };

  redraw = () => this.app.redraw(this.render());
}
