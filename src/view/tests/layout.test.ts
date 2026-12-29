// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import { endpoints } from '../../endpoints';
import { breadcrumbs } from '../breadcrumbs';
import layout from '../layout';
import { url } from '../util';

const me: Me = { id: 'u1', username: 'User' } as Me;

const app = (user: Me = me) =>
  ({
    auth: { me: user },
  }) as unknown as App;

describe('layout navigation', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };

  beforeEach(() => {
    history.replaceState(null, '', location.pathname);
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
  });

  afterEach(() => {
    redraw(h('div'));
    history.replaceState(null, '', location.pathname);
  });

  it('groups all existing destinations in the workspace drawer', () => {
    redraw(layout(app(), h('div#content', 'content')));

    const header = document.querySelector('header.navbar')!;
    const drawer = header.querySelector('nav[aria-label="Workspace"]')!;
    expect([...drawer.querySelectorAll('h2')].map(heading => heading.textContent)).toEqual([
      'Training Room',
      'Games',
      'Progress',
      'Settings',
      'Help',
    ]);
    expect(drawer.querySelector('a')?.getAttribute('href')).toBe(url('/'));
    for (const endpoint of endpoints)
      expect([...drawer.querySelectorAll('a')].some(a => a.getAttribute('href') === url(endpoint.path))).toBe(
        true,
      );
    expect([...document.querySelectorAll('footer a')].some(a => a.textContent === 'Help')).toBe(true);
    expect(
      [...document.querySelectorAll('footer a')].some(
        a => a.textContent === 'lichess.org' && a.getAttribute('href') === 'https://lichess.org',
      ),
    ).toBe(true);
    expect(document.querySelector('footer')?.textContent).not.toContain('Configuration');
    expect(document.querySelector('footer ul')?.classList.contains('d-flex')).toBe(true);
    expect(document.querySelector('footer ul')?.classList.contains('flex-wrap')).toBe(true);
  });

  it.each([
    ['/', '/'],
    ['/endpoint/solve/runs/123?mode=full', '/endpoint/solve'],
    ['/endpoint/review-mistakes', '/endpoint/review-mistakes'],
    ['/endpoint/training-room', '/endpoint/training-room'],
    ['/endpoint/woodpecker/sets/123', '/endpoint/woodpecker'],
    ['/endpoint/chesscom/games/123', '/endpoint/games'],
    ['/endpoint/rating', '/endpoint/stats'],
    ['/settings', '/settings'],
  ])('marks %s as current using %s', (path, expected) => {
    history.replaceState(null, '', `#!${path}`);
    redraw(layout(app(), h('div#content')));
    const current = document.querySelectorAll('nav[aria-label="Workspace"] [aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute('href')).toBe(url(expected));
    expect(document.querySelector('summary.workspace-toggle')?.textContent).toContain(current[0].textContent);
  });

  it('updates the current destination on navigation without recreating the content', () => {
    const application = app();
    redraw(layout(application, h('div#content', 'board')));
    const content = document.querySelector('#content');
    const menu = document.querySelector('details.workspace-menu') as HTMLDetailsElement;
    menu.open = true;
    redraw(layout(application, h('div#content', 'board')));
    expect(menu.open).toBe(true);
    history.replaceState(null, '', '#!/endpoint/solve/runs/123');
    redraw(layout(application, h('div#content', 'board')));
    expect(menu.open).toBe(false);
    expect(document.querySelector('#content')).toBe(content);
    expect(document.querySelector('nav[aria-label="Workspace"] [aria-current]')?.getAttribute('href')).toBe(
      url('/endpoint/solve'),
    );
  });

  it('opens the native drawer and closes it with Escape, returning focus', () => {
    redraw(layout(app(), h('div#content')));
    const menu = document.querySelector('details.workspace-menu') as HTMLDetailsElement;
    const summary = menu.querySelector('summary')!;
    summary.click();
    expect(menu.open).toBe(true);
    const link = menu.querySelector('a')!;
    link.focus();
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    summary.click();
    link.click();
    expect(menu.open).toBe(false);
  });

  it('offers the Training Room hub inside the keyboard-accessible drawer', () => {
    redraw(layout(app(), h('div#content')));
    const menu = document.querySelector('details.workspace-menu') as HTMLDetailsElement;
    menu.querySelector('summary')!.click();
    const group = [...menu.querySelectorAll('section')].find(
      section => section.querySelector('h2')?.textContent === 'Training Room',
    )!;
    const link = group.querySelector<HTMLAnchorElement>(`a[href="${url('/endpoint/training-room')}"]`)!;
    link.focus();
    expect(menu.open).toBe(true);
    expect(document.activeElement).toBe(link);
    expect(link.textContent).toBe('Training Room');
  });

  it('keeps the chrome while patching only the page content', () => {
    const application = app();
    redraw(layout(application, h('div#content', 'one')));
    const header = document.querySelector('header.navbar');
    const footer = document.querySelector('footer');
    expect(header).toBeTruthy();
    expect(footer).toBeTruthy();
    expect(document.querySelector('body body')).toBeNull();

    redraw(layout(application, h('div#content', 'two')));

    expect(document.querySelector('header.navbar')).toBe(header);
    expect(document.querySelector('footer')).toBe(footer);
    expect(document.querySelector('#content')?.textContent).toBe('two');
  });

  it('keeps the navbar menu compact on small screens', () => {
    redraw(layout(app(), h('div#content', 'content')));

    const header = document.querySelector('header.navbar')!;
    const brandText = header.querySelector('.navbar-brand .d-none.d-sm-inline');
    expect(brandText?.textContent).toBe('Puzzles with Woodpecker sets');
    expect(header.querySelector('.brand-logo-mark')?.getAttribute('src')).toBe(
      '/logo_woodpecker_lichess_white.png',
    );
    expect(header.querySelector('.lichess-brand')).toBeNull();
    expect(header.querySelector('details.workspace-menu > summary')).toBeTruthy();
    expect(header.querySelector('.nav-user-icon')).toBeTruthy();
    const dropdown = header.querySelector('#navbarDropdown + .dropdown-menu');
    expect(dropdown?.classList.contains('dropdown-menu-end')).toBe(true);
  });

  it('shows both ratings in the user profile dropdown', () => {
    redraw(layout(app({ ...me, puzzleRating: 1500, localRating: 1620 }), h('div#content', 'content')));

    const menu = document.querySelector('header.navbar .ms-auto')!;
    expect(menu.textContent).toContain('User');
    expect(menu.textContent).toContain('1500');
    expect(menu.textContent).toContain('Lichess rating: 1500');
    expect(menu.textContent).toContain('Local rating: 1620');
    expect(menu.querySelector('a.dropdown-item[href*="endpoint/rating"]')?.textContent).toBe(
      'Local rating: 1620',
    );
    expect(menu.querySelector('a.dropdown-item[href*="endpoint/stats"]')?.textContent).toBe(
      'Ratings & stats',
    );
  });

  it('preserves login and logout links', () => {
    redraw(layout(app(), h('div#content')));
    expect(document.querySelector(`a[href="${url('/logout')}"]`)?.textContent).toBe('Log out');
    const anonymous = { auth: { me: undefined } } as unknown as App;
    redraw(layout(anonymous, h('div#content')));
    expect(document.querySelector(`a[href="${url('/login')}"]`)?.textContent).toBe('Login with Lichess');
  });

  it('renders breadcrumb links and marks the current page', () => {
    redraw(
      breadcrumbs([
        { label: 'Home', path: '/' },
        { label: 'Woodpecker training', path: '/endpoint/woodpecker' },
        { label: 'Set name' },
      ]),
    );

    const nav = document.querySelector('nav[aria-label="breadcrumb"]')!;
    const links = [...nav.querySelectorAll('a')];
    expect(links.map(anchor => anchor.textContent)).toEqual(['Home', 'Woodpecker training']);
    expect(links[0].getAttribute('href')).toBe(url('/'));
    expect(links[1].getAttribute('href')).toBe(url('/endpoint/woodpecker'));
    const items = [...nav.querySelectorAll('.breadcrumb-item')];
    const current = items[items.length - 1];
    expect(current.classList.contains('active')).toBe(true);
    expect(current.getAttribute('aria-current')).toBe('page');
    expect(current.textContent).toBe('Set name');
  });
});
