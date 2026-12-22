import { h, type VNode } from 'snabbdom';
import type { Me } from '../auth';
import { App } from '../app';
import { type MaybeVNodes } from '../interfaces';
import { endpoints } from '../endpoints';
import { href } from './util';

export default function (app: App, body: MaybeVNodes, footer?: MaybeVNodes): VNode {
  return h('body', [renderNavBar(app), h('div.container', body), renderFooter(app, footer)]);
}

const renderNavBar = (app: App) =>
  h('header.navbar.navbar-expand-md.bg-body-tertiary', [
    h('div.container.flex-wrap', [
      h(
        'a.navbar-brand',
        {
          attrs: href('/'),
        },
        [
          h('img.lichess-logo-white.me-3', {
            attrs: logoAttrs,
          }),
          h('span.d-none.d-sm-inline', 'Puzzles with Woodpecker sets'),
        ],
      ),
      h('div.ms-auto.d-flex.flex-wrap.align-items-center.gap-2', [
        endpointNav(),
        h('ul.navbar-nav.flex-row.align-items-center', [app.auth.me ? userNav(app.auth.me) : anonNav()]),
      ]),
    ]),
  ]);

const endpointNav = () =>
  h('ul.navbar-nav.endpoint-nav.flex-row.align-items-center', [
    h('li.nav-item.dropdown', [
      h(
        'a#trainingDropdown.nav-link.dropdown-toggle',
        {
          attrs: {
            href: '#',
            role: 'button',
            'data-bs-toggle': 'dropdown',
            'aria-expanded': false,
          },
        },
        'Training',
      ),
      h('ul.dropdown-menu', { attrs: { 'aria-labelledby': 'trainingDropdown' } }, [
        navItem('/endpoint/daily-plan', 'Daily'),
        h('li', h('h6.dropdown-header', 'Calculation')),
        navItem('/endpoint/solve', 'Puzzle solving'),
        navItem('/endpoint/blind', 'Blind tactics'),
        navItem('/endpoint/review', 'Puzzle review'),
        navItem('/endpoint/hanging', "Don't hang your pieces"),
      ]),
    ]),
    ...endpoints
      .filter(
        e =>
          ![
            '/endpoint/daily-plan',
            '/endpoint/solve',
            '/endpoint/blind',
            '/endpoint/review',
            '/endpoint/hanging',
            '/endpoint/rating',
            '/endpoint/stats',
            '/endpoint/help',
          ].includes(e.path),
      )
      .map(e => h('li.nav-item', h('a.nav-link', { attrs: { ...href(e.path), title: e.desc } }, e.name))),
  ]);

const userNav = (me: Me) =>
  h('li.nav-item.dropdown', [
    h(
      'a#navbarDropdown.nav-link.dropdown-toggle',
      {
        attrs: {
          href: '#',
          role: 'button',
          'data-bs-toggle': 'dropdown',
          'aria-expanded': false,
        },
      },
      me.username,
    ),
    h(
      'ul.dropdown-menu.dropdown-menu-end',
      {
        attrs: {
          'aria-labelledby': 'navbarDropdown',
        },
      },
      [
        h('li', h('h6.dropdown-header', me.username)),
        h('li', h('h6.dropdown-header', 'Ratings & stats')),
        h(
          'li',
          h(
            'span.dropdown-item-text',
            `Lichess rating: ${me.puzzleRating === undefined ? '—' : me.puzzleRating}`,
          ),
        ),
        h(
          'li',
          h(
            'a.dropdown-item',
            { attrs: href('/endpoint/rating') },
            `Local rating: ${me.localRating === undefined ? '—' : me.localRating}`,
          ),
        ),
        navItem('/endpoint/stats', 'Lichess stats'),
        h('li', h('hr.dropdown-divider')),
        h(
          'li',
          h(
            'a.dropdown-item',
            {
              attrs: href('/logout'),
            },
            'Log out',
          ),
        ),
      ],
    ),
  ]);

const navItem = (path: string, label: string) => h('li', h('a.dropdown-item', { attrs: href(path) }, label));

const anonNav = () =>
  h(
    'li.nav-item',
    h(
      'a.btn.btn-primary.text-nowrap',
      {
        attrs: href('/login'),
      },
      'Login with Lichess',
    ),
  );

const renderFooter = (app: App, extra?: MaybeVNodes) =>
  h(
    'footer.bd-footer.py-4.py-md-5.mt-5.bg-body-tertiary',
    h('div.container.py-4.py-md-5.px-4.px-md-3.text-body-secondary', [
      h('div.row', [
        h('div.col.mb-3', [
          h('h5', 'Links'),
          h('ul.list-unstyled', [
            linkLi('https://lichess.org/api', 'Lichess API documentation'),
            linkLi('https://database.lichess.org', 'Lichess database'),
            linkLi('https://github.com/lichess-org/api-ui', 'Lichess provided sample source code'),
            linkLi('https://github.com/danut0nline/lichess-api-ui', 'Source code of this website'),
            linkLi('https://lichess.org', 'The best chess server'),
            h('li.mb-2', h('a', { attrs: href('/endpoint/help') }, 'Help')),
          ]),
        ]),
        h('div.col.mb-3', [h('h5', 'Configuration'), h('code', JSON.stringify(app.config, null, 2))]),
      ]),
      extra ? h('div.mt-3', extra) : undefined,
    ]),
  );
const linkLi = (href: string, text: string) => h('li.mb-2', h('a', { attrs: { href } }, text));

const logoAttrs = {
  src: 'https://lichess1.org/assets/logo/lichess-white.svg',
  alt: 'Lichess logo',
};
