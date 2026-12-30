// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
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

  it('shows only daily plan and training room links in the navbar', () => {
    redraw(layout(app(), h('div#content', 'content')));

    const header = document.querySelector('header.navbar')!;
    const links = [...header.querySelectorAll('nav[aria-label="Primary"] a')].map(a => ({
      text: a.textContent,
      href: a.getAttribute('href'),
    }));
    expect(links).toEqual([
      { text: 'Daily plan', href: url('/endpoint/daily-plan') },
      { text: 'Training room', href: url('/endpoint/training-room') },
    ]);
    expect(header.querySelector('.workspace-menu')).toBeNull();
  });

  it('keeps stats in the profile menu, not primary navigation or the footer', () => {
    redraw(layout(app({ ...me, puzzleRating: 1500, localRating: 1620 }), h('div#content', 'content')));

    const header = document.querySelector('header.navbar')!;
    const footer = document.querySelector('footer')!;
    expect(header.textContent).toContain('Ratings & stats');
    expect(header.querySelector('nav[aria-label="Primary"]')?.textContent).not.toContain('stats');
    expect(header.querySelector('nav[aria-label="Primary"] a[href*="stats"]')).toBeNull();
    expect(header.querySelector('.dropdown-menu a[href*="stats"]')?.textContent).toBe('Ratings & stats');
    expect(header.querySelector('.dropdown-menu')?.getAttribute('aria-labelledby')).toBe(
      header.querySelector('#navbarDropdown')?.id,
    );
    expect(header.textContent).not.toContain('1500');
    expect(header.textContent).not.toContain('1620');
    expect(footer.querySelectorAll('a')).toHaveLength(0);
    expect(footer.textContent).toContain('Chess training');
  });

  it('marks the current primary destination', () => {
    history.replaceState(null, '', '#!/endpoint/daily-plan');
    redraw(layout(app(), h('div#content')));
    const current = document.querySelectorAll('nav[aria-label="Primary"] [aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute('href')).toBe(url('/endpoint/daily-plan'));
  });

  it('keeps the chrome while patching only the page content', () => {
    const application = app();
    redraw(layout(application, h('div#content', 'one')));
    const header = document.querySelector('header.navbar');
    const footer = document.querySelector('footer');
    expect(header).toBeTruthy();
    expect(footer).toBeTruthy();
    redraw(layout(application, h('div#content', 'two')));
    expect(document.querySelector('header.navbar')).toBe(header);
    expect(document.querySelector('footer')).toBe(footer);
    expect(document.querySelector('#content')?.textContent).toBe('two');
  });

  it('preserves login and logout links', () => {
    redraw(layout(app(), h('div#content')));
    expect(document.querySelector(`a[href="${url('/logout')}"]`)?.textContent).toBe('Log out');
    expect(document.querySelector(`.dropdown-menu a[href="${url('/endpoint/stats')}"]`)?.textContent).toBe(
      'Ratings & stats',
    );
    const anonymous = { auth: { me: undefined } } as unknown as App;
    redraw(layout(anonymous, h('div#content')));
    expect(document.querySelector(`a[href="${url('/login')}"]`)?.textContent).toBe('Login with Lichess');
    expect(document.querySelector(`a[href="${url('/endpoint/stats')}"]`)).toBeNull();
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
