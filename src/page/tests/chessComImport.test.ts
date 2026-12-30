// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, init, h } from 'snabbdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import { apiFetch } from '../../auth';
import { ChessComImportPage } from '../chessComImport';

vi.mock('../../auth', () => ({ apiFetch: vi.fn() }));
vi.mock('../../chesscom/engine', () => ({
  DEFAULT_ANALYSIS_DEPTH: 12,
  STOCKFISH_NAME: 'stockfish',
  StockfishEngine: class {
    evaluate = vi.fn(async () => ({ cp: 0, mate: null, bestUci: 'e2e4' }));
    destroy = vi.fn();
  },
}));

const patch = init([classModule, attributesModule, eventListenersModule]);
const game = (id: string, analyzedAt: number | null) => ({
  id,
  analyzedAt,
  gameUrl: `https://chess.com/${id}`,
  endTime: 1,
  timeClass: 'rapid',
  rated: true,
  whiteUsername: id,
  whiteResult: 'win',
  blackUsername: 'opponent',
  blackResult: 'lost',
  pgn: '[Event "Test"]\n\n1. e4 *',
  importedAt: 1,
});
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.resetAllMocks());

describe('Games force reanalysis', () => {
  it('queues every game behind active analysis, runs sequentially and reports failures', async () => {
    const calls: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>(resolve => {
      release = resolve;
    });
    vi.mocked(apiFetch).mockImplementation(async (path, init) => {
      if (path === '/api/chesscom/games')
        return response({ games: [game('one', 1), game('two', 1), game('three', null)] });
      const id = String(path).split('/')[4]!;
      calls.push(`${id}:${JSON.parse(String(init?.body)).forceReanalysis === true}`);
      if (calls.length === 1) await blocked;
      if (id === 'two') return response({ error: 'engine save failed' }, 500);
      return response({ analysis: { analyzedAt: 42 } });
    });
    const page = new ChessComImportPage({ auth: { me: {} }, redraw: vi.fn() } as unknown as App);
    await vi.waitFor(() => expect(calls).toEqual(['three:false']));
    let vnode = patch(document.createElement('div'), page.render());
    const button = Array.from((vnode.elm as HTMLElement).querySelectorAll('button')).find(
      el => el.textContent === 'Force reanalysis of all games',
    )!;
    button.click();
    expect(page.bgStatus).toContain('3 game(s)');
    expect(calls).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(page.bgRunning).toBe(false));
    expect(calls).toEqual(['three:false', 'one:true', 'two:true', 'three:true']);
    expect(page.bgStatus).toContain('3/3 processed, 1 failed');
    vnode = patch(vnode, page.render());
    expect((vnode.elm as HTMLElement).textContent).toContain('two vs opponent: engine save failed');
    patch(vnode, h('div'));
  });

  it('stops before the next queued game when the page is destroyed', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => {
      release = resolve;
    });
    const saves: string[] = [];
    vi.mocked(apiFetch).mockImplementation(async path => {
      if (path === '/api/chesscom/games') return response({ games: [game('one', 1), game('two', 1)] });
      saves.push(String(path));
      await blocked;
      return response({ analysis: { analyzedAt: 42 } });
    });
    const page = new ChessComImportPage({ auth: { me: {} }, redraw: vi.fn() } as unknown as App);
    await vi.waitFor(() => expect(page.loading).toBe(false));
    const root = document.createElement('div');
    document.body.appendChild(root);
    const vnode = patch(root, page.render());
    page.forceReanalysis();
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    patch(vnode, h('div'));
    release();
    await vi.waitFor(() => expect(page.bgRunning).toBe(false));
    expect(saves).toHaveLength(1);
  });
});
