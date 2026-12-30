// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, init } from 'snabbdom';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import { endpoints } from '../../endpoints';
import { apiFetch } from '../../auth';
import { ReviewMistakesPage } from '../reviewMistakes';

vi.mock('../../auth', () => ({ apiFetch: vi.fn() }));

const items = [
  {
    id: 'gm:chesscom:g1:3',
    puzzleId: 'gm:chesscom:g1:3',
    source: 'chesscom' as const,
    sourceGameId: 'g1',
    gameUrl: 'https://chess.com/game/1',
    ply: 3,
    classification: 'blunder' as const,
    playedSan: 'Qh5',
    bestUci: 'g1f3',
    fenBefore: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
    createdAt: 1000,
  },
];

const patch = init([classModule, attributesModule, eventListenersModule]);
const report = {
  total: 3,
  games: 2,
  analyzedGames: 100,
  areas: [
    {
      startMove: 1,
      endMove: 10,
      mistakes: 1,
      blunders: 2,
      games: 2,
      example: {
        source: 'chesscom',
        gameUrl: 'https://chess.com/game/1',
        ply: 3,
        playedSan: 'Qh5',
        bestUci: 'g1f3',
        classification: 'blunder',
      },
    },
  ],
};

describe('ReviewMistakesPage', () => {
  it('registers the endpoint', () => {
    expect(endpoints.find(e => e.path === '/endpoint/review-mistakes')?.name).toBe('Review mistakes');
  });

  it('lists saved mistakes with classification and best move', async () => {
    vi.mocked(apiFetch).mockImplementation(
      async path =>
        new Response(JSON.stringify(path === '/api/mistakes/report' ? report : { items }), { status: 200 }),
    );
    const app = { auth: { me: { username: 'alice' } }, redraw: vi.fn() } as unknown as App;
    const page = new ReviewMistakesPage(app);
    await page.load();
    await page.loadReport();
    const container = document.createElement('div');
    const vnode = patch(container, page.render());
    const root = vnode.elm as HTMLElement;
    const html = root.innerHTML;
    expect(html).toContain('Review mistakes');
    expect(html).toContain('Blunder');
    expect(html).toContain('Qh5');
    expect(html).toContain('g1f3');
    expect(html).toContain('/endpoint/review/run');
    expect(html).toContain('Moves 1–10: 1 mistake, 2 blunders in 2 affected games');
    expect(html).toContain('Games without saved mistakes');
    expect(html).toContain('latest 100 analyzed games');
    expect(html).toContain('Suggested actions');
  });

  it('shows empty state', async () => {
    vi.mocked(apiFetch).mockImplementation(
      async path =>
        new Response(
          JSON.stringify(path === '/api/mistakes/report' ? { total: 0, games: 0, areas: [] } : { items: [] }),
          { status: 200 },
        ),
    );
    const app = { auth: { me: { username: 'alice' } }, redraw: vi.fn() } as unknown as App;
    const page = new ReviewMistakesPage(app);
    await page.load();
    await page.loadReport();
    const container = document.createElement('div');
    const vnode = patch(container, page.render());
    expect((vnode.elm as HTMLElement).textContent).toContain('No saved mistakes yet');
    expect((vnode.elm as HTMLElement).textContent).toContain('Not enough saved mistakes for a report');
  });

  it('shows report errors independently of the saved list and supports retry', async () => {
    vi.mocked(apiFetch).mockImplementation(async path =>
      path === '/api/mistakes/report'
        ? new Response(null, { status: 500 })
        : new Response(JSON.stringify({ items }), { status: 200 }),
    );
    const app = { auth: { me: { username: 'alice' } }, redraw: vi.fn() } as unknown as App;
    const page = new ReviewMistakesPage(app);
    await page.load();
    await page.loadReport();
    const vnode = patch(document.createElement('div'), page.render());
    const root = vnode.elm as HTMLElement;
    expect(root.textContent).toContain('Could not load game mistake report: HTTP 500');
    expect(root.textContent).toContain('Retry report');
    expect(root.textContent).toContain('Qh5');
    vi.mocked(apiFetch).mockResolvedValue(
      new Response(JSON.stringify({ ...report, games: 1 }), { status: 200 }),
    );
    await page.loadReport();
    const updated = patch(vnode, page.render());
    expect((updated.elm as HTMLElement).textContent).toContain('findings are preliminary');
    expect((updated.elm as HTMLElement).textContent).not.toContain('Could not load game mistake report');
  });
});
