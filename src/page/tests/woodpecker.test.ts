// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import navigate from 'page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { WoodpeckerSet } from '../../../shared/woodpecker';
import { apiGet, apiPost } from '../../woodpecker/api';
import { Woodpecker } from '../woodpecker';
import { url } from '../../view/util';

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
      redraw,
    }) as unknown as App;

  const mockGets = (responses: Record<string, unknown>) => {
    vi.mocked(apiGet).mockImplementation((async (path: string) => {
      if (path in responses) return responses[path];
      throw new Error(`unexpected GET ${path}`);
    }) as never);
  };

  const buttonByText = (text: string): HTMLButtonElement =>
    [...document.querySelectorAll('button')].find(button => button.textContent === text) as HTMLButtonElement;

  const openModal = async () => {
    await vi.waitFor(() => expect(buttonByText('Create a set')).toBeTruthy());
    buttonByText('Create a set').click();
    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeTruthy());
    return document.querySelector('dialog')!;
  };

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

  it('opens the set form in a modal and creates a complete calculation set', async () => {
    mockGets({
      '/sets': [],
      '/library': { puzzles: 10, themes: [] },
      '/weaknesses': { weaknesses: [] },
    });
    vi.mocked(apiPost).mockResolvedValueOnce({ id: 'set1' } as WoodpeckerSet);

    new Woodpecker(app());
    const dialog = await openModal();
    expect(dialog.open).toBe(true);
    expect(document.querySelector('#create-set-title')?.textContent).toBe('Create a training set');
    expect(document.querySelector('h1')?.textContent).toBe('Woodpecker training');
    expect(
      document.querySelector('nav[aria-label="breadcrumb"] a[href*="training-room"]')?.getAttribute('href'),
    ).toBe(url('/endpoint/training-room'));

    const form = document.querySelector<HTMLFormElement>('#endpoint-form')!;
    const mode = form.querySelector<HTMLSelectElement>('select[name="mode"]')!;
    expect(mode.value).toBe('normal');
    expect([...mode.options].map(option => option.textContent)).toContain('Complete calculation');
    const difficulty = form.querySelector<HTMLSelectElement>('select[name="difficulty"]')!;
    expect(difficulty.value).toBe('normal');
    expect([...difficulty.options].map(option => option.textContent)).toEqual([
      'Easiest',
      'Easier',
      'Normal',
      'Harder',
      'Hardest',
    ]);
    expect([...difficulty.options].map(option => option.value)).toEqual([
      'easiest',
      'easier',
      'normal',
      'harder',
      'hardest',
    ]);

    form.querySelector<HTMLInputElement>('input[name="name"]')!.value = 'Calculation set';
    mode.value = 'completeCalculation';
    difficulty.value = 'harder';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/sets',
      expect.objectContaining({
        name: 'Calculation set',
        mode: 'completeCalculation',
        difficulty: 'harder',
        puzzleCount: 20,
        repetitions: 4,
      }),
    );
    expect(navigate).toHaveBeenCalledWith('/endpoint/woodpecker/sets/set1');
  });

  it('lists weaknesses ordered by score and preselects the top five', async () => {
    mockGets({
      '/sets': [],
      '/library': { puzzles: 100, themes: [] },
      '/weaknesses': {
        weaknesses: [
          { theme: 'fork', score: 90 },
          { theme: 'pin', score: 80 },
          { theme: 'skewer', score: 70 },
          { theme: 'hangingPiece', score: 60 },
          { theme: 'discoveredAttack', score: 50 },
          { theme: 'mateIn2', score: 40 },
        ],
        rating: 1500,
      },
    });
    vi.mocked(apiPost).mockResolvedValueOnce({ id: 'set2' } as WoodpeckerSet);

    new Woodpecker(app());
    await openModal();
    buttonByText('Focus on weaknesses').click();

    await vi.waitFor(() =>
      expect(document.querySelectorAll('input[name="themes"][type="checkbox"]')).toHaveLength(6),
    );
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[name="themes"]')];
    expect(boxes.map(box => box.value)).toEqual([
      'fork',
      'pin',
      'skewer',
      'hangingPiece',
      'discoveredAttack',
      'mateIn2',
    ]);
    expect(boxes.slice(0, 5).every(box => box.checked)).toBe(true);
    expect(boxes[5].checked).toBe(false);
    expect(document.querySelector<HTMLSelectElement>('#difficulty')!.value).toBe('normal');
    expect(document.body.textContent).toContain(
      'Lichess difficulty is relative to your puzzle rating (1500).',
    );

    const form = document.querySelector<HTMLFormElement>('#endpoint-form')!;
    form.querySelector<HTMLInputElement>('input[name="name"]')!.value = 'Weakness set';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith(
      '/sets',
      expect.objectContaining({
        name: 'Weakness set',
        themes: ['fork', 'pin', 'skewer', 'hangingPiece', 'discoveredAttack'],
        difficulty: 'normal',
      }),
    );
  });

  it('shows active cycle, set progress and the next cycle target on set cards', async () => {
    mockGets({
      '/sets': [
        {
          id: 'set1',
          name: 'Forks',
          themes: ['fork'],
          difficulty: 'normal',
          puzzleCount: 20,
          repetitions: 4,
          mode: 'normal',
          createdAt: 1,
          progress: {
            puzzlesCompleted: 12,
            totalPuzzles: 80,
            performance: 0.75,
            cyclesCompleted: 1,
            totalCycles: 4,
            activeCycle: 2,
            activeCycleCompleted: 5,
            activeCycleAccuracy: 0.6,
            activeCycleAvgMs: 8000,
            lastCycleAccuracy: 0.6,
          },
        },
      ],
      '/library': { puzzles: 100, themes: [] },
    });

    new Woodpecker(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Active cycle 2 / 4: 5 / 20 puzzles'));
    const text = document.body.textContent ?? '';
    expect(text).toContain('Next cycle target: 60%');
    expect(text).toContain('Set progress: 12 / 80 puzzles · 1 / 4 cycles');
    expect(text).toContain('Accuracy: 75%');
  });

  it('explains when weaknesses cannot be ranked and falls back to manual themes', async () => {
    mockGets({
      '/sets': [],
      '/library': { puzzles: 10, themes: [] },
      '/weaknesses': { weaknesses: [], ratingError: 'Reconnect Lichess' },
    });

    new Woodpecker(app());
    await openModal();
    buttonByText('Focus on weaknesses').click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Not enough solved puzzles yet'));
    expect(document.querySelectorAll('input[name="themes"][type="checkbox"]')).toHaveLength(0);
    expect(document.querySelector<HTMLSelectElement>('#difficulty')!.value).toBe('normal');
    expect(document.body.textContent).toContain('Reconnect Lichess');

    buttonByText('Choose themes').click();
    expect(document.querySelector('select[name="themes"]')).toBeTruthy();
  });
});
