// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { input, submit } from '../form';

describe('form helpers', () => {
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

  it('defaults inputs to type text', () => {
    redraw(input('name'));

    expect(document.querySelector('input#name')?.getAttribute('type')).toBe('text');
  });

  it('keeps an explicit input type', () => {
    redraw(input('puzzleCount', { tpe: 'number' }));

    expect(document.querySelector('input#puzzleCount')?.getAttribute('type')).toBe('number');
  });

  it('renders submit buttons with a submit type attribute', () => {
    redraw(submit('Create set'));

    const button = document.querySelector('button.btn-primary')!;
    expect(button.getAttribute('type')).toBe('submit');
    expect(button.textContent).toBe('Create set');
  });
});
