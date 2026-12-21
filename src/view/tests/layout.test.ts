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
    config: { lichessHost: 'https://lichess.org' },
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

  it('displays every endpoint link expanded in the navbar', () => {
    redraw(layout(app(), h('div#content', 'content')));

    const header = document.querySelector('header.navbar')!;
    expect(header.querySelector('.collapse')).toBeNull();
    const menu = header.querySelector('.ms-auto');
    expect(menu).toBeTruthy();
    expect(menu!.textContent).toContain('User');
    const navLinks = [...menu!.querySelectorAll('a.nav-link')];
    for (const endpoint of endpoints) {
      const link = navLinks.find(anchor => anchor.textContent === endpoint.name);
      expect(link).toBeTruthy();
      expect(link?.getAttribute('href')).toBe(url(endpoint.path));
    }
    expect([...header.querySelectorAll('a')].some(a => a.textContent === 'Endpoints')).toBe(false);
  });

  it('keeps the navbar menu compact on small screens', () => {
    redraw(layout(app(), h('div#content', 'content')));

    const header = document.querySelector('header.navbar')!;
    const brandText = header.querySelector('.navbar-brand .d-none.d-sm-inline');
    expect(brandText?.textContent).toBe('Puzzles with Woodpecker sets');
    expect(header.querySelector('.endpoint-nav')).toBeTruthy();
    const dropdown = header.querySelector('.dropdown-menu');
    expect(dropdown?.classList.contains('dropdown-menu-end')).toBe(true);
  });

  it('shows the puzzle rating next to the username', () => {
    redraw(layout(app({ ...me, puzzleRating: 1500 }), h('div#content', 'content')));

    const menu = document.querySelector('header.navbar .ms-auto')!;
    expect(menu.textContent).toContain('User');
    expect(menu.textContent).toContain('1500');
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
