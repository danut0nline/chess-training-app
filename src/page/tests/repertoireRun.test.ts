// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import page from 'page';
import type { Config } from '@lichess-org/chessground/config';
import type { App } from '../../app';
import { apiFetch } from '../../auth';
import { apiGet as dailyPlanGet, apiPost as dailyPlanPost } from '../../dailyPlan/api';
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
vi.mock('page', () => ({ default: vi.fn() }));
vi.mock('../../dailyPlan/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

const mount = (date?: string, sessionId?: string) => {
  document.body.innerHTML = '<div id="app"></div>';
  const patch = init([attributesModule, eventListenersModule, classModule]);
  let tree: VNode | Element = document.getElementById('app')!;
  const app = {
    auth: { me: { username: 'Alice' } },
    redraw: (next: VNode) => {
      tree = patch(tree, next);
    },
  } as unknown as App;
  const runPage = new RepertoireRunPage(app, date, sessionId);
  runPage.redraw();
  return { app, page: runPage };
};

const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!;

describe('opening training page', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    ground.config = undefined;
    vi.clearAllMocks();
  });

  it('recovers the exact opening returned by the failing trainer request', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      Response.json({ pending: 0, games: [], ineligible: 0, ineligibleGames: [] }),
    );
    vi.mocked(dailyPlanGet).mockResolvedValue({
      task: null,
      openingRecovery: { error: 'Study changed', taskId: 'original-task' },
    } as never);
    vi.mocked(dailyPlanPost).mockResolvedValue({ skipped: true } as never);
    mount('2026-12-30', 'session-1');
    await vi.waitFor(() => expect(button('Skip unavailable opening')).toBeTruthy());
    button('Skip unavailable opening').click();
    await vi.waitFor(() => expect(page).toHaveBeenCalledWith('/endpoint/daily-plan/run'));
    expect(dailyPlanPost).toHaveBeenCalledWith('/openings/skip', {
      date: '2026-12-30',
      taskId: 'original-task',
      sessionId: 'session-1',
    });
  });

  it('reveals escaped corrective notes after a legal incorrect move and only links HTTP URLs', async () => {
    vi.mocked(apiFetch).mockImplementation(async path => {
      if (path.endsWith('/status'))
        return Response.json({ pending: 0, games: [], ineligible: 0, ineligibleGames: [] });
      if (path.endsWith('/next'))
        return Response.json({
          task: {
            attemptId: 'attempt1',
            color: 'white',
            fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
            studyId: 'study001',
            chapterId: 'chapter1',
            priority: 'new',
            remaining: 1,
            sources: [],
          },
          unresolved: [],
        });
      return Response.json({
        outcome: 'off-repertoire',
        usedHint: false,
        dueAt: 100,
        fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        opponentSan: null,
        moves: [
          { san: 'e4', notes: ['<img src=x onerror=alert(1)> javascript:alert(1) https://example.org/note'] },
        ],
      });
    });
    mount();
    button('Train White').click();
    await vi.waitFor(() => expect(ground.config?.orientation).toBe('white'));
    expect(document.body.textContent).not.toContain('example.org/note');
    ground.config!.movable!.events!.after!('g1', 'f3', {} as never);
    await vi.waitFor(() => expect(document.body.textContent).toContain('outside your saved repertoire'));
    expect(document.querySelector('main img')).toBeNull();
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(document.querySelector('a[href="https://example.org/note"]')?.getAttribute('rel')).toContain(
      'noopener',
    );
  });

  it('orients black, hides notes until hint, resets them, and destroys the board on exit', async () => {
    let taskNumber = 0;
    vi.mocked(apiFetch).mockImplementation(async path => {
      if (path.endsWith('/status'))
        return Response.json({ pending: 0, games: [], ineligible: 0, ineligibleGames: [] });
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

      it('uses the same hint-only disclosure in a daily run and returns to the daily plan', async () => {
        vi.mocked(apiFetch).mockResolvedValue(
          Response.json({ pending: 0, games: [], ineligible: 0, ineligibleGames: [] }),
        );
        vi.mocked(dailyPlanGet).mockResolvedValue({
          task: {
            attemptId: 'daily-opening-1',
            decisionKey: 'white|root',
            color: 'white',
            fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
            studyId: 'study001',
            chapterId: 'chapter1',
            priority: 'new',
            remaining: 1,
            sources: [],
            position: 0,
            index: 1,
            total: 1,
          },
          plan: { date: '2026-12-30' },
        } as never);
        vi.mocked(dailyPlanPost).mockImplementation(async path =>
          path.endsWith('/hint')
            ? ({ moves: [{ san: 'e4', notes: ['Daily note'] }] } as never)
            : ({
                result: {
                  outcome: 'correct',
                  usedHint: false,
                  dueAt: 100,
                  fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
                  opponentSan: null,
                  moves: [],
                },
              } as never),
        );
        const { page: run } = mount('2026-12-30', 'session-1');
        await vi.waitFor(() => expect(ground.config?.orientation).toBe('white'));
        expect(document.body.textContent).not.toContain('Daily note');
        button('Show hint').click();
        await vi.waitFor(() => expect(document.body.textContent).toContain('Daily note'));
        ground.config!.movable!.events!.after!('e2', 'e4', {} as never);
        await vi.waitFor(() => expect(document.body.textContent).toContain('Saved repertoire move'));
        expect(dailyPlanPost).toHaveBeenLastCalledWith(
          '/openings/daily-opening-1/attempt',
          expect.objectContaining({ date: '2026-12-30', sessionId: 'session-1', uci: 'e2e4' }),
        );
        button('Continue daily plan').click();
        expect(page).toHaveBeenCalledWith('/endpoint/daily-plan/run');
        expect(run.dailyPlanDate).toBe('2026-12-30');
      });
    });
    const { app } = mount();
    button('Train Black').click();
    await vi.waitFor(() => expect(ground.config?.orientation).toBe('black'));
    expect(document.body.textContent).not.toContain('Secret note');
    const calls = vi.mocked(apiFetch).mock.calls.length;
    ground.config!.movable!.events!.after!('a8', 'a1', {} as never);
    expect(vi.mocked(apiFetch)).toHaveBeenCalledTimes(calls);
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
    vi.mocked(apiFetch).mockImplementation(async path =>
      path.endsWith('/status')
        ? Response.json({ pending: 0, games: [], ineligible: 0, ineligibleGames: [] })
        : Response.json({
            task: null,
            unresolved: [
              {
                gameId: 'game',
                gameUrl: 'https://lichess.org/game',
                ply: 16,
                kind: 'missing_opponent_branch',
                classification: '<img src=x>',
              },
            ],
          }),
    );
    mount();
    button('Train White').click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Unresolved game positions'));
    expect(document.body.textContent).toContain('at ply 16');
    expect(document.querySelector('main img')).toBeNull();
    expect(document.querySelector('main a[href="https://lichess.org/game"]')?.getAttribute('rel')).toContain(
      'noopener',
    );
    expect(document.querySelector('.cg-wrap')).toBeNull();
  });

  it('shows pending failures and ineligible reasons on setup without blocking training', async () => {
    vi.mocked(apiFetch).mockImplementation(async path =>
      path.endsWith('/status')
        ? Response.json({
            pending: 2,
            games: [{ game_id: 'failed-game', error: 'Study access failed.' }],
            ineligible: 1,
            ineligibleGames: [{ game_id: 'unknown-game', error: 'Cannot identify your side.' }],
          })
        : Response.json({ task: null, unresolved: [], processingWarning: null }),
    );
    mount();
    await vi.waitFor(() => expect(document.body.textContent).toContain('2 pending, 1 ineligible'));
    expect(document.body.textContent).toContain('Failed, pending retry — failed-game: Study access failed.');
    expect(document.body.textContent).toContain('Ineligible — unknown-game: Cannot identify your side.');
    button('Train White').click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('No more decisions'));
  });
});
