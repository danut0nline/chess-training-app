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

describe('ReviewMistakesPage', () => {
  it('registers the endpoint', () => {
    expect(endpoints.find(e => e.path === '/endpoint/review-mistakes')?.name).toBe('Review mistakes');
  });

  it('lists saved mistakes with classification and best move', async () => {
    vi.mocked(apiFetch).mockImplementation(
      async () => new Response(JSON.stringify({ items }), { status: 200 }),
    );
    const app = { auth: { me: { username: 'alice' } }, redraw: vi.fn() } as unknown as App;
    const page = new ReviewMistakesPage(app);
    await page.load();
    const container = document.createElement('div');
    const vnode = patch(container, page.render());
    const root = vnode.elm as HTMLElement;
    const html = root.innerHTML;
    expect(html).toContain('Review mistakes');
    expect(html).toContain('Blunder');
    expect(html).toContain('Qh5');
    expect(html).toContain('g1f3');
    expect(html).toContain('/endpoint/review/run');
  });

  it('shows empty state', async () => {
    vi.mocked(apiFetch).mockImplementation(
      async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
    );
    const app = { auth: { me: { username: 'alice' } }, redraw: vi.fn() } as unknown as App;
    const page = new ReviewMistakesPage(app);
    await page.load();
    const container = document.createElement('div');
    const vnode = patch(container, page.render());
    expect((vnode.elm as HTMLElement).textContent).toContain('No saved mistakes yet');
  });
});
