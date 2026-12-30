// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, init, type VNode } from 'snabbdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import { apiFetch } from '../../auth';
import { RepertoirePage } from '../repertoire';
import { DEFAULT_REPERTOIRE_SETTINGS } from '../../../shared/repertoire';

vi.mock('../../auth', () => ({
  apiFetch: vi.fn(),
  apiUrl: (path: string) => `/base${path}`,
}));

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
  const page = new RepertoirePage(app);
  page.redraw();
  return { app, page };
};

describe('study display', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('reads current studies, escapes private notes, preserves base-path reconnect, and refreshes direct edits', async () => {
    const root = {
      path: '',
      ply: 0,
      fen: '',
      positionKey: '',
      comments: [],
      leadingComments: [],
      nags: [],
      children: [
        {
          path: '0',
          ply: 1,
          fen: '',
          positionKey: '',
          san: 'e4',
          uci: 'e2e4',
          comments: ['<img src=x onerror=alert(1)>'],
          leadingComments: [],
          nags: [],
          children: [],
        },
      ],
    };
    vi.mocked(apiFetch).mockImplementation(async path =>
      Response.json(
        path.endsWith('/operations')
          ? []
          : {
              settings: DEFAULT_REPERTOIRE_SETTINGS,
              receipts: [],
              studies: [
                {
                  color: 'white',
                  id: 'study001',
                  name: 'White repertoire',
                  revision: 'revision1',
                  chapters: [
                    {
                      id: 'chapter1',
                      name: 'Center',
                      revision: 'revision1',
                      treeRevision: 'tree1',
                      tags: {},
                      pgn: '1. e4 *',
                      root,
                    },
                  ],
                },
              ],
            },
      ),
    );
    mount();
    await vi.waitFor(() => expect(document.querySelector('pre')?.textContent).toBe('1. e4 *'));
    expect(document.querySelector('main img')).toBeNull();
    expect(document.querySelector('main')?.textContent).toContain('<img src=x onerror=alert(1)>');
    const reconnect = document.querySelector<HTMLAnchorElement>('main a.btn-primary')!;
    expect(reconnect.getAttribute('href')).toBe(
      '/base/api/auth/login?repertoire=1&redirect=%2Fbase%2F%23%2Fendpoint%2Frepertoire',
    );
    expect(
      document.querySelector('a[href="https://lichess.org/study/study001"]')?.getAttribute('rel'),
    ).toContain('noopener');
    root.children[0]!.comments = ['Edited directly on Lichess'];
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent === 'Refresh from Lichess')!
      .click();
    await vi.waitFor(() =>
      expect(document.querySelector('main')?.textContent).toContain('Edited directly on Lichess'),
    );
  });

  it('keeps pending receipts visible during lost consent and prevents creation before a successful read', async () => {
    vi.mocked(apiFetch).mockImplementation(async path =>
      path.endsWith('/operations')
        ? Response.json([
            {
              id: 'pending1',
              color: 'white',
              kind: 'create',
              state: 'pending',
              chapterId: null,
              error: 'Reconcile later',
            },
          ])
        : Response.json(
            { error: 'Reconnect Lichess and grant study:read and study:write.' },
            { status: 403 },
          ),
    );
    mount();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('study:read'),
    );
    expect(document.querySelector('main')?.textContent).toContain('Reconcile remote outcome');
    expect(
      [...document.querySelectorAll<HTMLButtonElement>('button')].find(
        b => b.textContent === 'Create private white study',
      )!.disabled,
    ).toBe(true);
  });
});
