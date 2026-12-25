// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../app';
import { AttackedPiecesPage } from '../attackedPieces';

describe('AttackedPiecesPage', () => {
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

  it('renders mode choices and progression copy', () => {
    const app = { auth: { me: null }, redraw } as unknown as App;
    const page = new AttackedPiecesPage(app);
    // Avoid async load side effects in this smoke test.
    page.overview = { best: [], recent: [] };
    page.redraw();

    expect(document.body.textContent).toContain('Attacked pieces');
    expect(document.body.textContent).toContain('Select every piece attacked once');
    expect(document.body.textContent).toContain('Timed');
    expect(document.body.textContent).toContain('Untimed');
    expect(document.body.textContent).toContain('No personal bests yet');
  });
});
