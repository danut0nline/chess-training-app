// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init } from 'snabbdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import { url } from '../../view/util';
import { Trainer360 } from '../trainer360';

const api = vi.hoisted(() => ({ fetch: vi.fn() }));
const board = vi.hoisted(() => ({ create: vi.fn(), set: vi.fn(), destroy: vi.fn() }));

vi.mock('../../auth', () => ({ apiFetch: api.fetch }));
vi.mock('@lichess-org/chessground', () => ({
  Chessground: (_element: HTMLElement, config: unknown) => {
    board.create(config);
    return { set: board.set, destroy: board.destroy };
  },
}));

const position = {
  gameId: 'game-1',
  ply: 1,
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  sideToMove: 'w' as const,
};

describe('360 Trainer', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  const mount = () => {
    document.body.innerHTML = '<div id="app"></div>';
    let vnode = undefined as ReturnType<ReturnType<typeof init>> | undefined;
    const redraw = vi.fn((next: ReturnType<ReturnType<typeof init>>) => {
      if (vnode) vnode = patch(vnode, next);
    });
    const app = {
      auth: { me: { username: 'User' } },
      redraw,
    } as unknown as App;
    const patch = init([attributesModule, eventListenersModule, classModule]);
    const page = new Trainer360(app);
    vnode = patch(document.getElementById('app')!, page.render());
    return {
      page,
      redraw,
      unmount: () => {
        vnode = patch(vnode!, h('main.new-route', 'new route'));
      },
    };
  };

  it('shows a best-move prompt and existing training activities', async () => {
    api.fetch.mockResolvedValue(Response.json({ position }));
    mount();

    await vi.waitFor(() => expect(document.querySelector('.trainer-360-board')).toBeTruthy());
    const main = document.querySelector('main.trainer-360')!;
    expect(main.querySelector('h1')?.textContent).toBe('360 Trainer');
    expect(main.textContent).toContain('Find the best move');
    expect(main.textContent).toContain('random position in one of your analyzed imported games');
    const links = [...main.querySelectorAll<HTMLAnchorElement>('.trainer-360-list a')];
    expect(links.map(link => link.getAttribute('href'))).toEqual(
      [
        '/endpoint/solve',
        '/endpoint/blind',
        '/endpoint/hanging',
        '/endpoint/attacked-pieces',
        '/endpoint/endgame',
      ].map(url),
    );
    expect(links.every(link => !!link.querySelector('strong'))).toBe(true);
    expect(api.fetch).toHaveBeenCalledWith('/api/chesscom/trainer/random');
    expect(main.innerHTML).not.toContain('bestUci');
    expect(main.textContent).not.toContain('e2e4');
  });

  it('checks a move without exposing the best move, then supports reveal', async () => {
    api.fetch.mockImplementation((path: string) => {
      if (path === '/api/chesscom/trainer/random') return Promise.resolve(Response.json({ position }));
      if (path === '/api/chesscom/trainer/answer') return Promise.resolve(Response.json({ correct: true }));
      return Promise.resolve(Response.json({ san: 'e4', uci: 'e2e4' }));
    });
    const { page } = mount();
    await vi.waitFor(() => expect(board.create).toHaveBeenCalled());

    const config = board.create.mock.calls[0]?.[0] as {
      movable: { events: { after: (from: string, to: string) => void } };
    };
    config.movable.events.after('e2', 'e4');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Correct!'));
    const answerCall = api.fetch.mock.calls.find(call => call[0] === '/api/chesscom/trainer/answer');
    expect(JSON.parse(answerCall?.[1]?.body as string)).toEqual({
      gameId: 'game-1',
      ply: 1,
      move: 'e2e4',
    });
    expect(page.position).not.toHaveProperty('bestUci');

    api.fetch.mockImplementation((path: string) => {
      if (path === '/api/chesscom/trainer/random') return Promise.resolve(Response.json({ position }));
      return Promise.resolve(Response.json({ san: 'e4', uci: 'e2e4' }));
    });
    // Load a fresh position so the reveal control is available.
    const continueButton = [...document.querySelectorAll('button')].find(button =>
      button.textContent?.includes('Continue to another position'),
    );
    continueButton?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Reveal answer'));
    [...document.querySelectorAll('button')].find(button => button.textContent === 'Reveal answer')?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Best move: e4 (e2e4).'));
  });

  it('explains when no analyzed positions are available', async () => {
    api.fetch.mockResolvedValue(Response.json({ position: null }));
    mount();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('No eligible analyzed positions found'),
    );
  });

  it('does not redraw a newer route when loading finishes after the trainer is destroyed', async () => {
    let resolveRequest!: (response: Response) => void;
    api.fetch.mockReturnValue(
      new Promise<Response>(resolve => {
        resolveRequest = resolve;
      }),
    );
    const mounted = mount();
    mounted.unmount();
    mounted.redraw.mockClear();

    resolveRequest(Response.json({ position }));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(mounted.redraw).not.toHaveBeenCalled();
    expect(document.querySelector('main.new-route')?.textContent).toBe('new route');
  });

  it.each(['answer', 'reveal'] as const)(
    'does not redraw a newer route when the %s request finishes after destroy',
    async action => {
      let resolveRequest!: (response: Response) => void;
      api.fetch.mockImplementation((path: string) => {
        if (path === '/api/chesscom/trainer/random') return Promise.resolve(Response.json({ position }));
        return new Promise<Response>(resolve => {
          resolveRequest = resolve;
        });
      });
      const mounted = mount();
      await vi.waitFor(() => expect(board.create).toHaveBeenCalled());

      if (action === 'answer') {
        const config = board.create.mock.calls[0]?.[0] as {
          movable: { events: { after: (from: string, to: string) => void } };
        };
        config.movable.events.after('e2', 'e4');
      } else {
        [...document.querySelectorAll('button')]
          .find(button => button.textContent === 'Reveal answer')
          ?.click();
      }

      await vi.waitFor(() => expect(resolveRequest).toBeTypeOf('function'));
      mounted.unmount();
      mounted.redraw.mockClear();
      resolveRequest(
        action === 'answer' ? Response.json({ correct: true }) : Response.json({ san: 'e4', uci: 'e2e4' }),
      );
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(mounted.redraw).not.toHaveBeenCalled();
      expect(document.querySelector('main.new-route')?.textContent).toBe('new route');
    },
  );
});
