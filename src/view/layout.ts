import { h, type VNode } from 'snabbdom';
import type { Me } from '../auth';
import { App } from '../app';
import { type MaybeVNodes } from '../interfaces';
import { endpoints } from '../endpoints';
import { href } from './util';

interface Chrome {
  signature: string;
  header: VNode;
  footerLinks: VNode;
  footer: VNode;
}

const chromeCache = new WeakMap<App, Chrome>();

// The navbar shows the account's ratings, so it is rebuilt only when one of
// the rendered values or location changes. Otherwise every redraw reuses the
// same vnodes and snabbdom skips diffing the chrome entirely.
const currentPath = (): string => {
  const hash = location.hash;
  const path = hash.startsWith('#!') ? hash.slice(2) : '/';
  return path.split('?')[0] || '/';
};

const chromeSignature = (app: App): string => {
  const me = app.auth.me;
  return `${currentPath()}|${me ? `${me.username}|${me.puzzleRating ?? ''}|${me.localRating ?? ''}` : 'anonymous'}`;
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
      endpointNav(currentPath()),
      h('ul.navbar-nav.flex-row.align-items-center.ms-auto', [
        app.auth.me ? userNav(app.auth.me) : anonNav(),
      ]),
    ]),
  ]);

const trainingPaths = [
  '/endpoint/daily-plan',
  '/endpoint/solve',
  '/endpoint/blind',
  '/endpoint/woodpecker',
  '/endpoint/review',
  '/endpoint/review-mistakes',
  '/endpoint/hanging',
  '/endpoint/attacked-pieces',
  '/endpoint/endgame',
];

const isCurrent = (path: string, current: string) => {
  if (path === '/endpoint/stats' && current === '/endpoint/rating') return true;
  if (
    path === '/endpoint/games' &&
    (current === '/endpoint/chesscom' || current.startsWith('/endpoint/chesscom/'))
  )
    return true;
  return current === path || (path !== '/' && current.startsWith(`${path}/`));
};

const endpointNav = (current: string) => {
  const currentLabel =
    current === '/' ? 'Home' : endpoints.find(endpoint => isCurrent(endpoint.path, current))?.name;
  const link = (path: string, label: string, title?: string) =>
    h(
      'li',
      h(
        'a.workspace-link',
        {
          attrs: {
            ...href(path),
            ...(title ? { title } : {}),
            ...(isCurrent(path, current) ? { 'aria-current': 'page' } : {}),
          },
        },
        label,
      ),
    );
  const section = (label: string, links: VNode[]) =>
    h('section.workspace-group', [h('h2.workspace-heading', label), h('ul', links)]);
  const endpoint = (path: string) => {
    const item = endpoints.find(entry => entry.path === path)!;
    return link(item.path, item.name, item.desc);
  };

  return h(
    'details.workspace-menu',
    {
      attrs: { 'data-current-path': current },
      hook: {
        update: (previous, next) => {
          if (previous.data?.attrs?.['data-current-path'] !== next.data?.attrs?.['data-current-path'])
            (next.elm as HTMLDetailsElement).open = false;
        },
      },
      on: {
        keydown: (event: KeyboardEvent) => {
          if (event.key !== 'Escape') return;
          const menu = event.currentTarget as HTMLDetailsElement;
          if (!menu.open) return;
          event.preventDefault();
          menu.open = false;
          menu.querySelector('summary')?.focus();
        },
        click: (event: MouseEvent) => {
          if ((event.target as Element).closest('a'))
            (event.currentTarget as HTMLDetailsElement).open = false;
        },
      },
    },
    [
      h(
        'summary.nav-link.workspace-toggle',
        {
          attrs: {
            'aria-label': currentLabel
              ? `Workspace navigation, current: ${currentLabel}`
              : 'Workspace navigation',
          },
        },
        [h('span', 'Menu'), currentLabel ? h('span.workspace-current', ` · ${currentLabel}`) : undefined],
      ),
      h('nav.workspace-drawer', { attrs: { 'aria-label': 'Workspace' } }, [
        h('ul.workspace-home', [link('/', 'Home')]),
        section('Training Room', trainingPaths.map(endpoint)),
        section('Games', [endpoint('/endpoint/games')]),
        section('Progress', [endpoint('/endpoint/stats')]),
        section('Settings', [endpoint('/settings')]),
        section('Help', [endpoint('/endpoint/help')]),
      ]),
    ],
  );
};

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
    ]),
  );

const linkLi = (href: string, text: string) => h('li', h('a', { attrs: { href } }, text));
