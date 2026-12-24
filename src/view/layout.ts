import { h, type VNode } from 'snabbdom';
import type { Me } from '../auth';
import { App } from '../app';
import { type MaybeVNodes } from '../interfaces';
import { endpoints } from '../endpoints';
import { href } from './util';
import { APP_VERSION, BUILD_DATE } from '../version';

interface Chrome {
  signature: string;
  header: VNode;
  footerLinks: VNode;
  footer: VNode;
}

const chromeCache = new WeakMap<App, Chrome>();

// The navbar shows the account's ratings, so it is rebuilt only when one of
// the rendered values changes. Otherwise every redraw reuses the same vnodes
// and snabbdom skips diffing the chrome entirely.
const chromeSignature = (app: App): string => {
  const me = app.auth.me;
  return me ? `${me.username}|${me.puzzleRating ?? ''}|${me.localRating ?? ''}` : 'anonymous';
};

const chromeFor = (app: App): Chrome => {
  const signature = chromeSignature(app);
  const cached = chromeCache.get(app);
  if (cached?.signature === signature) return cached;
  const footerLinks = renderFooterLinks();
  const chrome: Chrome = {
    signature,
    header: renderNavBar(app),
    footerLinks,
    footer: renderFooter(footerLinks),
  };
  chromeCache.set(app, chrome);
  return chrome;
};

export default function (app: App, body: MaybeVNodes, footer?: MaybeVNodes): VNode {
  const chrome = chromeFor(app);
  return h('div#page', [
    chrome.header,
    h('div.container', body),
    footer ? renderFooter(chrome.footerLinks, footer) : chrome.footer,
  ]);
}

const renderNavBar = (app: App) =>
  h('header.navbar.navbar-expand-md.lichess-navbar', [
    h('div.container.d-flex.align-items-center', [
      h(
        'a.navbar-brand',
        {
          attrs: href('/'),
        },
        [
          h('img.brand-logo-mark.me-2', {
            attrs: {
              src: '/logo_woodpecker_lichess_white.png',
              alt: '',
              'aria-hidden': 'true',
            },
          }),
          h('span.d-none.d-sm-inline', 'Puzzles with Woodpecker sets'),
        ],
      ),
      endpointNav(),
      h('ul.navbar-nav.flex-row.align-items-center.ms-auto', [
        app.auth.me ? userNav(app.auth.me) : anonNav(),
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
        navItem('/endpoint/endgame', 'Endgame training'),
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
            '/endpoint/endgame',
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
      [h('span.nav-user-name', me.username), h('span.nav-user-icon', { attrs: { 'aria-hidden': 'true' } })],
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
        navItem('/endpoint/stats', 'Ratings & stats'),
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

const renderFooterLinks = () =>
  h('div.row', [
    h('div.col.mb-3', [
      h('h5', 'Links'),
      h('ul.list-unstyled.d-flex.flex-wrap.gap-3', [
        linkLi('https://lichess.org/api', 'Lichess API documentation'),
        linkLi('https://database.lichess.org', 'Lichess database'),
        linkLi('https://github.com/lichess-org/api-ui', 'Lichess provided sample source code'),
        linkLi('https://github.com/danut0nline/lichess-api-ui', 'Source code of this website'),
        linkLi('https://lichess.org', 'lichess.org'),
        h('li.mb-2', h('a', { attrs: href('/endpoint/help') }, 'Help')),
      ]),
    ]),
  ]);

const renderFooter = (links: VNode, extra?: MaybeVNodes) =>
  h(
    'footer.bd-footer.py-4.py-md-5.mt-5.bg-body-tertiary',
    h('div.container.py-4.py-md-5.px-4.px-md-3.text-body-secondary', [
      links,
      extra ? h('div.mt-3', extra) : undefined,
      h('div.mt-3.small.text-center', [
        h('span', { attrs: { 'data-app-version': APP_VERSION } }, `Version ${APP_VERSION}`),
        h('span.ms-2', { attrs: { 'data-deployment-date': BUILD_DATE } }, `Deployed ${BUILD_DATE}`),
      ]),
    ]),
  );

const linkLi = (href: string, text: string) => h('li', h('a', { attrs: { href } }, text));
