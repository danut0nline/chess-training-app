// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import navigate from 'page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { WoodpeckerSet } from '../../../shared/woodpecker';
import { apiGet, apiPost } from '../../woodpecker/api';
import { Woodpecker } from '../woodpecker';

vi.mock('page', () => ({ default: vi.fn() }));
vi.mock('../../woodpecker/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

describe('Woodpecker set form', () => {
  let vnode: VNode;
  let patch: ReturnType<typeof init>;

  const redraw = (ui: VNode) => {
    vnode = patch(vnode, ui);
  };

  const app = () =>
    ({
      auth: { me },
      config: { lichessHost: 'https://lichess.org' },
      redraw,
    }) as unknown as App;

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(apiGet).mockReset();
    vi.mocked(apiPost).mockReset();
    vi.mocked(navigate).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('defaults to normal mode and creates a complete calculation set', async () => {
    vi.mocked(apiGet)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce({ puzzles: 10, themes: [] } as never);
    vi.mocked(apiPost).mockResolvedValueOnce({ id: 'set1' } as WoodpeckerSet);

    new Woodpecker(app(), me);
    await vi.waitFor(() => expect(document.querySelector('#endpoint-form')).toBeTruthy());

    const pageText = document.body.textContent ?? '';
    expect(pageText.indexOf('Your sets')).toBeLessThan(pageText.indexOf('Create a set'));

    const form = document.querySelector<HTMLFormElement>('#endpoint-form')!;
    const mode = form.querySelector<HTMLSelectElement>('select[name="mode"]')!;
    expect(mode.value).toBe('normal');
    expect([...mode.options].map(option => option.textContent)).toContain('Complete calculation');

    form.querySelector<HTMLInputElement>('input[name="name"]')!.value = 'Calculation set';
    mode.value = 'completeCalculation';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/sets',
      expect.objectContaining({
        name: 'Calculation set',
        mode: 'completeCalculation',
        puzzleCount: 20,
        repetitions: 4,
      }),
    );
    expect(navigate).toHaveBeenCalledWith('/endpoint/woodpecker/sets/set1');
  });
});
