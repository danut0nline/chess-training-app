import { h, type VNode } from 'snabbdom';
import type { Me } from '../auth';
import { App } from '../app';
import { type MaybeVNodes } from '../interfaces';
import { href } from './util';

interface Chrome {
  signature: string;
  header: VNode;
  footer: VNode;
}

const chromeCache = new WeakMap<App, Chrome>();

const currentPath = (): string => {
  const hash = location.hash;
  const path = hash.startsWith('#!') ? hash.slice(2) : '/';
  return path.split('?')[0] || '/';
};

const chromeSignature = (app: App): string => {
  const me = app.auth.me;
  return `${currentPath()}|${me ? me.username : 'anonymous'}`;
};

const chromeFor = (app: App): Chrome => {
  const signature = chromeSignature(app);
  const cached = chromeCache.get(app);
  if (cached?.signature === signature) return cached;
  const chrome: Chrome = {
    signature,
    header: renderNavBar(app),
    footer: renderFooter(),
  };
  chromeCache.set(app, chrome);
  return chrome;
};

export default function (app: App, body: MaybeVNodes, footer?: MaybeVNodes): VNode {
  const chrome = chromeFor(app);
  return h('div#page', [
    chrome.header,
    h('div.container', body),
    footer ? renderFooter(footer) : chrome.footer,
  ]);
}

const renderNavBar = (app: App) =>
  h('header.navbar.navbar-expand-md.lichess-navbar', [
    h('div.container.d-flex.align-items-center', [
      h('a.navbar-brand', { attrs: href('/') }, [
        h('img.brand-logo-mark.me-2', {
          attrs: { src: '/logo_woodpecker_lichess_white.png', alt: '', 'aria-hidden': 'true' },
        }),
        h('span.d-none.d-sm-inline', 'Chess training'),
      ]),
      h('nav.d-flex.align-items-center.gap-2.gap-md-3.ms-2.ms-md-3', { attrs: { 'aria-label': 'Primary' } }, [
        navLink('/endpoint/daily-plan', 'Daily plan', currentPath()),
        navLink('/endpoint/training-room', 'Training room', currentPath()),
      ]),
      h('ul.navbar-nav.flex-row.align-items-center.ms-auto', [
        app.auth.me ? userNav(app.auth.me) : anonNav(),
      ]),
    ]),
  ]);

const isCurrent = (path: string, current: string) =>
  current === path || (path !== '/' && current.startsWith(`${path}/`));

const navLink = (path: string, label: string, current: string) =>
  h(
    'a.nav-link.px-0',
    {
      class: { active: isCurrent(path, current) },
      attrs: { ...href(path), ...(isCurrent(path, current) ? { 'aria-current': 'page' } : {}) },
    },
    label,
  );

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
    h('ul.dropdown-menu.dropdown-menu-end', { attrs: { 'aria-labelledby': 'navbarDropdown' } }, [
      h('li', h('h6.dropdown-header', me.username)),
      h('li', h('a.dropdown-item', { attrs: href('/endpoint/stats') }, 'Ratings & stats')),
      h('li', h('a.dropdown-item', { attrs: href('/logout') }, 'Log out')),
    ]),
  ]);

const anonNav = () =>
  h('li.nav-item', h('a.btn.btn-primary.text-nowrap', { attrs: href('/login') }, 'Login with Lichess'));

const renderFooter = (extra?: MaybeVNodes) =>
  h(
    'footer.bd-footer.py-4.py-md-5.mt-5.bg-body-tertiary',
    h('div.container.py-4.py-md-5.px-4.px-md-3.text-body-secondary', [
      h('p.mb-0.small', 'Chess training'),
      extra ? h('div.mt-3', extra) : undefined,
    ]),
  );
