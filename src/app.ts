import { h } from 'snabbdom';
import { Auth } from './auth';
import type { Redraw } from './interfaces';
import layout from './view/layout';
import { breadcrumbs } from './view/breadcrumbs';
import { href } from './view/util';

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
          h('p.lead', 'That page does not exist.'),
          h('div.d-flex.gap-2.flex-wrap.mt-3', [
            h('a.btn.btn-primary', { attrs: href('/endpoint/daily-plan') }, 'Open daily plan'),
            h('a.btn.btn-outline-secondary', { attrs: href('/') }, 'Go home'),
          ]),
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
          h('div.d-flex.gap-2.flex-wrap.mt-3', [
            h('a.btn.btn-primary', { attrs: href('/endpoint/daily-plan') }, 'Open daily plan'),
            h('a.btn.btn-outline-secondary', { attrs: href('/') }, 'Go home'),
          ]),
        ]),
      ),
    );
}
