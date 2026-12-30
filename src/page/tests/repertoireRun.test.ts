// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@lichess-org/chessground/config';
import type { App } from '../../app';
import { apiFetch } from '../../auth';
import { RepertoireRunPage } from '../repertoireRun';

const ground = vi.hoisted(() => ({ config: undefined as Config | undefined, destroy: vi.fn() }));
vi.mock('@lichess-org/chessground', () => ({
  Chessground: (_element: HTMLElement, config: Config) => {
    ground.config = config;
    return {
      set: (next: Config) => {
        ground.config = next;
      },
      destroy: ground.destroy,
    };
  },
}));
vi.mock('../../auth', () => ({ apiFetch: vi.fn(), apiUrl: (path: string) => path }));

const mount = () => {
  document.body.innerHTML = '<div id="app"></div>';
  const patch = init([attributesModule, eventListenersModule, classModule]);
  let tree: VNode | Element = document.getElementById('app')!;
  const app = {
    auth: { me: { username: 'Alice' } },
    redraw: (next: VNode) => {
      tree = patch(tree, next);
    },
  } as unknown as App;
  const page = new RepertoireRunPage(app);
  page.redraw();
  return { app, page };
};

const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!;

describe('opening training page', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('orients black, hides notes until hint, resets them, and destroys the board on exit', async () => {
    let taskNumber = 0;
    vi.mocked(apiFetch).mockImplementation(async path => {
      if (path.endsWith('/next')) {
        taskNumber++;
        return Response.json({
          task: {
            attemptId: `attempt${taskNumber}`,
            decisionKey: `black|${taskNumber}`,
            color: 'black',
            fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
            studyId: 'study001',
            chapterId: 'chapter1',
            priority: 'new',
            remaining: 2,
            sources: [],
          },
          unresolved: [],
        });
      }
      if (path.endsWith('/hint')) return Response.json({ moves: [{ san: 'e5', notes: ['Secret note'] }] });
      return Response.json({
        outcome: 'correct',
        usedHint: true,
        dueAt: 100,
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
        opponentSan: null,
        moves: [{ san: 'e5', notes: ['Secret note'] }],
      });
    });
    const { app } = mount();
    button('Train Black').click();
    await vi.waitFor(() => expect(ground.config?.orientation).toBe('black'));
    expect(document.body.textContent).not.toContain('Secret note');
    button('Show hint').click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Secret note'));
    ground.config!.movable!.events!.after!('e7', 'e5', {} as never);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Saved repertoire move'));
    button('Next decision').click();
    await vi.waitFor(() => expect(taskNumber).toBe(2));
    expect(document.body.textContent).not.toContain('Secret note');
    app.redraw(h('main', 'Other page'));
    expect(ground.destroy).toHaveBeenCalled();
  });

  it('aborts in-flight requests when navigating away', async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(apiFetch).mockImplementation(
      async (_path, options) =>
        new Promise<Response>((_resolve, reject) => {
          signal = options?.signal as AbortSignal;
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    const { app } = mount();
    button('Train White').click();
    expect(signal?.aborted).toBe(false);
    app.redraw(h('main', 'Other page'));
    expect(signal?.aborted).toBe(true);
    await Promise.resolve();
    expect(document.body.textContent).toContain('Other page');
  });

  it('displays unresolved game positions without presenting them as playable decisions', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      Response.json({
        task: null,
        unresolved: [
          {
            gameId: 'game',
            gameUrl: 'https://lichess.org/game',
            kind: 'missing_opponent_branch',
            classification: '<img src=x>',
          },
        ],
      }),
    );
    mount();
    button('Train White').click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Unresolved game positions'));
    expect(document.querySelector('main img')).toBeNull();
    expect(document.querySelector('main a[href="https://lichess.org/game"]')?.getAttribute('rel')).toContain(
      'noopener',
    );
    expect(document.querySelector('.cg-wrap')).toBeNull();
  });
});
