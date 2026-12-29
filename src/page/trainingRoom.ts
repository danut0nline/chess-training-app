import { h } from 'snabbdom';
import type { App } from '../app';
import { endpoints, trainingGroups } from '../endpoints';
import { breadcrumbs } from '../view/breadcrumbs';
import layout from '../view/layout';
import { href } from '../view/util';

export class TrainingRoom {
  constructor(privateApp: App) {
    this.app = privateApp;
  }

  readonly app: App;

  render = () =>
    layout(
      this.app,
      h('main.training-room', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Training Room' }]),
        h('header.training-room-header', [
          h('h1', 'Training Room'),
          h('p.lead', 'Choose a way to train, review, or practice.'),
        ]),
        ...trainingGroups.map(group =>
          h('section.training-room-section', [
            h('h2.h4', group.title),
            h(
              'div.training-room-grid',
              group.paths.map(path => {
                const endpoint = endpoints.find(entry => entry.path === path)!;
                return h('a.training-room-card', { attrs: href(endpoint.path) }, [
                  h('strong', endpoint.name),
                  h('span', endpoint.desc),
                ]);
              }),
            ),
          ]),
        ),
      ]),
    );

  redraw = () => this.app.redraw(this.render());
}
