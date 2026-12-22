import { h } from 'snabbdom';
import { Auth } from './auth';
import type { Redraw } from './interfaces';
import layout from './view/layout';
import { breadcrumbs } from './view/breadcrumbs';

export class App {
  auth: Auth;
  redraw: Redraw;

  constructor(redraw: Redraw) {
    this.redraw = redraw;
    this.auth = new Auth();
  }

  notFound = () =>
    this.redraw(
      layout(
        this,
        h('div', [
          breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Not found' }]),
          h('h1.mt-3', 'Not Found'),
        ]),
      ),
    );

  tooManyRequests = () =>
    this.redraw(
      layout(
        this,
        h('div', [
          breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Too many requests' }]),
          h('h1.mt-3', 'Too many requests'),
          h('p.lead', 'Please wait a little then try again.'),
        ]),
      ),
    );
}
