// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../app';
import { Help } from '../help';

describe('Help page', () => {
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

  it('documents Syzygy-only endgame practice, saved progress, and attempt limits', () => {
    const app = { auth: { me: null }, redraw } as unknown as App;
    new Help(app).redraw();

    const heading = [...document.querySelectorAll('h2')].find(
      item => item.textContent === 'Endgame training',
    );
    expect(heading).toBeTruthy();
    expect(heading?.closest('.card')?.querySelector('a')?.getAttribute('href')).toBe('/endpoint/endgame');
    expect(document.body.textContent).toContain('Syzygy only');
    expect(document.body.textContent).toContain('32 plies');
    expect(document.body.textContent).toContain('position progress and recent sessions');
  });
});
