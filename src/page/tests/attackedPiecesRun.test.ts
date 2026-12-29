// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttackedRunState } from '../../../shared/attackedPieces';
import type { App } from '../../app';
import { apiGet } from '../../attackedPieces/api';
import { AttackedPiecesRunPage } from '../attackedPiecesRun';

const board = vi.hoisted(() => ({ create: vi.fn(), destroy: vi.fn(), setShapes: vi.fn() }));

vi.mock('@lichess-org/chessground', () => ({
  Chessground: (element: HTMLElement) => {
    board.create(element);
    return { destroy: board.destroy, setShapes: board.setShapes };
  },
}));

vi.mock('../../attackedPieces/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const state: AttackedRunState = {
  run: { id: 'run1', mode: 'untimed', status: 'active', score: 17, solved: 2, wrong: 3, startedAt: 0 },
  exercise: {
    id: 'exercise1',
    position: 1,
    fen: '8/8/8/8/8/8/4K3/7k w - - 0 1',
    orientation: 'white',
  },
  progress: { level: 1, found: [], targetCount: 1 },
};

describe('AttackedPiecesRunPage layout', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;
  let page: AttackedPiecesRunPage;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };

  beforeEach(async () => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(apiGet).mockResolvedValue(state);
    const app = { auth: { me: null }, redraw } as unknown as App;
    page = new AttackedPiecesRunPage(app, state.run.id);
    await vi.waitFor(() => expect(page.loading).toBe(false));
  });

  afterEach(() => {
    page.destroy();
    redraw(h('div'));
    vi.clearAllMocks();
  });

  it('places Chessground inside the responsive square board wrapper', () => {
    const wrapper = document.querySelector<HTMLElement>('.col-lg-7 .woodpecker-board');
    const ground = wrapper?.querySelector<HTMLElement>('.cg-wrap');

    expect(wrapper).toBeTruthy();
    expect(wrapper?.style.width).toBe(`${page.boardSize}px`);
    expect(wrapper?.style.maxWidth).toBe('100%');
    expect(ground?.parentElement).toBe(wrapper);
    expect(board.create).toHaveBeenCalledWith(ground);
  });

  it('renders the counters as direct columns with their values', () => {
    const row = document.querySelector('.col-lg-5 .row.g-2');
    expect(row?.children).toHaveLength(3);
    for (const [index, [label, value]] of [
      ['Score', '17'],
      ['Solved', '2'],
      ['Wrong clicks', '3'],
    ].entries()) {
      const column = row!.children[index];
      expect(column.classList.contains('col-4')).toBe(true);
      expect(column.querySelector('.col-4, .col-md-3')).toBeNull();
      expect(column.querySelector('.card .display-6')?.textContent).toBe(value);
      expect(column.querySelector('.card .text-body-secondary')?.textContent).toBe(label);
    }
  });
});
