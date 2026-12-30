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

  it('surfaces incomplete note publication during explicit refresh', async () => {
    vi.mocked(apiFetch).mockImplementation(async path => {
      if (path.endsWith('/notes/refresh'))
        return Response.json({
          complete: false,
          moves: 2,
          annotated: 0,
          remainingChapters: 1,
          receipts: [],
          errors: ['Reconcile the pending operation.'],
        });
      if (path.endsWith('/operations')) return Response.json([]);
      if (path.endsWith('/generation')) return Response.json(null);
      return Response.json({ settings: DEFAULT_REPERTOIRE_SETTINGS, receipts: [], studies: [] });
    });
    mount();
    await vi.waitFor(() => {
      expect(vi.mocked(apiFetch).mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(
        [...document.querySelectorAll<HTMLButtonElement>('button')].find(
          b => b.textContent === 'Refresh from Lichess',
        )?.disabled,
      ).toBe(false);
    });
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent === 'Refresh from Lichess')!
      .click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Notes incomplete'));
    expect(document.body.textContent).toContain('Reconcile the pending operation.');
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
        path.endsWith('/generation')
          ? null
          : path.endsWith('/operations')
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
      path.endsWith('/generation')
        ? Response.json(null)
        : path.endsWith('/operations')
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

  it('saves advanced settings, generates, and displays unresolved publication coverage', async () => {
    let generated = false;
    vi.mocked(apiFetch).mockImplementation(async path => {
      if (path.endsWith('/operations')) return Response.json([]);
      if (path.endsWith('/settings')) return Response.json({});
      if (path.endsWith('/generate') || (path.endsWith('/generation') && generated)) {
        generated = true;
        return Response.json({
          selectedGames: 3,
          unidentifiedGames: 1,
          coverage: [
            {
              color: 'white',
              games: 2,
              nodes: 4,
              repairs: 1,
              explorerLookups: 2,
              publication: { state: 'pending', error: 'Reconcile later' },
              unresolved: ['Sparse explorer sample'],
            },
          ],
        });
      }
      if (path.endsWith('/generation')) return Response.json(null);
      return Response.json({
        settings: DEFAULT_REPERTOIRE_SETTINGS,
        receipts: [],
        studies: [
          { color: 'white', id: 'study001', chapters: [] },
          { color: 'black', id: 'study002', chapters: [] },
        ],
      });
    });
    mount();
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll<HTMLButtonElement>('button')].find(
          b => b.textContent === 'Generate repertoire',
        )?.disabled,
      ).toBe(false),
    );
    const inputs = document.querySelectorAll<HTMLInputElement>('input[type=number]');
    inputs[0]!.value = '12';
    inputs[0]!.dispatchEvent(new Event('input'));
    inputs[1]!.value = '7';
    inputs[1]!.dispatchEvent(new Event('input'));
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent === 'Generate repertoire')!
      .click();
    await vi.waitFor(() =>
      expect(document.querySelector('main')?.textContent).toContain('Sparse explorer sample'),
    );
    expect(document.querySelector('main')?.textContent).toContain('Publication: pending');
    const settingsCall = vi.mocked(apiFetch).mock.calls.find(([path]) => path.endsWith('/settings'))!;
    expect(JSON.parse(String(settingsCall[1]?.body))).toMatchObject({
      depthFullMoves: 12,
      opponentFrequencyPercent: 7,
    });
    expect(vi.mocked(apiFetch).mock.calls.some(([path]) => path.endsWith('/generate'))).toBe(true);
  });
});
