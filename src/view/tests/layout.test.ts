// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import { endpoints, homeEndpoints } from '../../endpoints';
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
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('groups daily and calculation links in the training dropdown', () => {
    redraw(layout(app(), h('div#content', 'content')));

    const header = document.querySelector('header.navbar')!;
    expect(header.querySelector('.collapse')).toBeNull();
    const menu = header.querySelector('.ms-auto');
    expect(menu).toBeTruthy();
    expect(menu!.textContent).toContain('User');
    const training = header.querySelector('.endpoint-nav .dropdown-menu')!;
    expect(training.textContent).toContain('Daily');
    expect(training.textContent).toContain('Calculation');
    for (const path of [
      '/endpoint/daily-plan',
      '/endpoint/solve',
      '/endpoint/blind',
      '/endpoint/review',
      '/endpoint/hanging',
      '/endpoint/endgame',
    ]) {
      expect(
        [...training.querySelectorAll('a')].some(anchor => anchor.getAttribute('href') === url(path)),
      ).toBe(true);
    }
    expect(
      [...header.querySelectorAll('.endpoint-nav a')].some(
        a => a.getAttribute('href') === url('/endpoint/help'),
      ),
    ).toBe(false);
    expect(
      [...header.querySelectorAll('.endpoint-nav a')].some(
        a => a.getAttribute('href') === url('/endpoint/stats'),
      ),
    ).toBe(false);
    expect([...document.querySelectorAll('footer a')].some(a => a.textContent === 'Help')).toBe(true);
    expect(
      [...document.querySelectorAll('footer a')].some(
        a => a.textContent === 'lichess.org' && a.getAttribute('href') === 'https://lichess.org',
      ),
    ).toBe(true);
    expect(document.querySelector('footer')?.textContent).not.toContain('Configuration');
    expect(document.querySelector('footer ul')?.classList.contains('d-flex')).toBe(true);
    expect(document.querySelector('footer ul')?.classList.contains('flex-wrap')).toBe(true);
    expect(endpoints.some(endpoint => endpoint.path === '/endpoint/help')).toBe(true);
    expect(endpoints.some(endpoint => endpoint.path === '/endpoint/endgame')).toBe(true);
    expect(homeEndpoints.some(endpoint => endpoint.path === '/endpoint/endgame')).toBe(true);
    expect(
      homeEndpoints.some(endpoint => ['/endpoint/rating', '/endpoint/stats'].includes(endpoint.path)),
    ).toBe(false);
    expect(
      endpoints.filter(endpoint => ['/endpoint/rating', '/endpoint/stats'].includes(endpoint.path)),
    ).toEqual([
      {
        name: 'Ratings & stats',
        desc: 'Your app rating and Lichess puzzle dashboard performance',
        path: '/endpoint/stats',
      },
    ]);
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
    expect(header.querySelector('.endpoint-nav')).toBeTruthy();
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
