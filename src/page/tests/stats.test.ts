// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import navigate from 'page';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { PuzzleDashboard, StatsDashboard } from '../../../shared/lichess';
import type { AppRatingOverview } from '../../../shared/rating';
import type { EndgameProgressResponse } from '../../../shared/endgame';
import type { WoodpeckerSet } from '../../../shared/woodpecker';
import { apiPost } from '../../woodpecker/api';
import { fetchStatsDashboard, StatsApiError } from '../../stats/api';
import { fetchAppRatingOverview } from '../../rating/api';
import { fetchEndgameProgress } from '../../endgame/api';
import { StatsPage } from '../stats';

vi.mock('page', () => ({ default: vi.fn() }));
vi.mock('../../woodpecker/api', () => ({ apiPost: vi.fn() }));
vi.mock('../../stats/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../../stats/api')>();
  return { ...actual, fetchStatsDashboard: vi.fn() };
});
vi.mock('../../rating/api', () => ({ fetchAppRatingOverview: vi.fn() }));
vi.mock('../../endgame/api', () => ({ fetchEndgameProgress: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;

const sampleDashboard: PuzzleDashboard = {
  days: 30,
  global: { nb: 20, firstWins: 15, replayWins: 2, puzzleRatingAvg: 1500, performance: 1750 },
  themes: {
    fork: {
      theme: 'Fork',
      results: { nb: 10, firstWins: 8, replayWins: 1, puzzleRatingAvg: 1400, performance: 1800 },
    },
    pin: {
      theme: 'Pin',
      results: { nb: 10, firstWins: 4, replayWins: 1, puzzleRatingAvg: 1600, performance: 1650 },
    },
  },
};

const sampleStats = (overrides: Partial<StatsDashboard> = {}): StatsDashboard => ({
  dashboard: sampleDashboard,
  fetchedAt: Date.UTC(2026, 0, 1, 12),
  cached: true,
  ...overrides,
});

const trends: AppRatingOverview['trends'] = {
  days30: { periodDays: 30, startRating: 1500, currentRating: 1500, ratingChange: 0, ratedAttempts: 0 },
  days90: { periodDays: 90, startRating: 1500, currentRating: 1500, ratingChange: 0, ratedAttempts: 0 },
  allTime: { periodDays: null, startRating: 1500, currentRating: 1500, ratingChange: 0, ratedAttempts: 0 },
};

const skillSummary = (
  skillType: AppRatingOverview['skillTypes'][number]['skillType'],
): AppRatingOverview['skillTypes'][number] => ({
  skillType,
  rating: 1500,
  ratingDeviation: 350,
  games: 0,
  wins: 0,
  losses: 0,
  attempts: 0,
  sampleSize: 0,
  firstTrySolveRate: null,
  medianResponseTimeMs: null,
  responseTimeSampleSize: 0,
  provisional: true,
  comparisonEligible: false,
  trends,
});

const sampleAppRating: AppRatingOverview = {
  rating: 1662,
  ratingDeviation: 88,
  games: 20,
  wins: 14,
  losses: 6,
  attempts: 20,
  sampleSize: 20,
  firstTrySolveRate: 0.7,
  medianResponseTimeMs: 12000,
  responseTimeSampleSize: 18,
  provisional: false,
  comparisonEligible: true,
  trends: {
    days30: { periodDays: 30, startRating: 1640, currentRating: 1662, ratingChange: 22, ratedAttempts: 4 },
    days90: { periodDays: 90, startRating: 1600, currentRating: 1662, ratingChange: 62, ratedAttempts: 10 },
    allTime: {
      periodDays: null,
      startRating: 1500,
      currentRating: 1662,
      ratingChange: 162,
      ratedAttempts: 20,
    },
  },
  modules: [
    { module: 'dailyPlan', games: 5, wins: 4, losses: 1 },
    { module: 'solve', games: 5, wins: 3, losses: 2 },
    { module: 'woodpecker', games: 4, wins: 3, losses: 1 },
    { module: 'review', games: 3, wins: 2, losses: 1 },
    { module: 'hanging', games: 3, wins: 2, losses: 1 },
  ],
  skillTypes: (
    [
      'normalTactics',
      'fullCalculation',
      'blindTactics',
      'hangingAfterMove',
      'hangingAfterVariation',
      'undefendedPieces',
    ] as const
  ).map(skillSummary),
  legacyUnclassified: { games: 0, wins: 0, losses: 0 },
};

const sampleEndgameProgress: EndgameProgressResponse = {
  families: [
    { materialFamily: 'KPvK', positionsAttempted: 2, positionsSolved: 1, attempts: 3, solved: 2 },
    { materialFamily: 'KQvK', positionsAttempted: 1, positionsSolved: 1, attempts: 1, solved: 1 },
  ],
  breakdowns: [],
  positions: [],
  recentAttempts: [
    {
      id: 'attempt-2',
      challenge: {
        challengeId: 'challenge-2',
        materialFamily: 'KPvK',
        normalizedFen: '4k3/8/8/8/8/8/P7/4K3 w - - 0 1',
        objective: 'draw',
        sideToTrain: 'white',
        tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
      },
      result: 'solved',
      startedAt: Date.UTC(2026, 0, 2),
      durationMs: 20_000,
      trainingMoveCount: 2,
      optimalMoveCount: 2,
      moves: ['a2a3'],
    },
    {
      id: 'attempt-1',
      challenge: {
        challengeId: 'challenge-1',
        materialFamily: 'KPvK',
        normalizedFen: '4k3/8/8/8/8/8/P7/4K3 w - - 0 1',
        objective: 'win',
        sideToTrain: 'white',
        tablebase: { source: 'syzygy', wdl: 2, dtz: 4 },
      },
      result: 'failed',
      startedAt: Date.UTC(2026, 0, 1),
      durationMs: 5_000,
      trainingMoveCount: 1,
      optimalMoveCount: 2,
      moves: ['a2a4'],
    },
  ],
};

describe('Stats page', () => {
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

  const render = async (): Promise<StatsPage> => {
    const page = new StatsPage(app());
    await vi.waitFor(() => expect(document.body.textContent).toContain('Ratings & stats'));
    return page;
  };

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(fetchStatsDashboard).mockReset();
    vi.mocked(fetchAppRatingOverview).mockReset().mockResolvedValue(sampleAppRating);
    vi.mocked(fetchEndgameProgress).mockReset().mockResolvedValue({
      families: [],
      breakdowns: [],
      positions: [],
      recentAttempts: [],
    });
    vi.mocked(apiPost).mockReset();
    vi.mocked(navigate).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('combines the app rating, Lichess dashboard and theme radar chart', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('1750'));
    expect(fetchStatsDashboard).toHaveBeenCalledWith(30, false);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Puzzles played');
    expect(text).toContain('20');
    expect(text).toContain('Accuracy');
    expect(text).toContain('75%');
    expect(text).toContain('(cached)');
    expect(text).toContain('Strengths');
    expect(text).toContain('Improvement areas');
    expect(text).toContain('Theme accuracy');
    expect(text).toContain('App puzzle rating');
    expect(text).toContain('1662');
    expect(text).toContain('Rated results by source module');
    expect(text).toContain('Rated results by puzzle skill');
    expect(text).toContain('First-try solve rate');
    expect(text).toContain('Standard tactics');
    expect(text).toContain('+22 (1640 → 1662)');
    expect(document.querySelector('.theme-radar-chart .radar-area')).toBeTruthy();
    expect(document.querySelector('.theme-radar-chart')?.getAttribute('viewBox')).toBe('0 0 720 560');
    expect(
      [...document.querySelectorAll('.theme-radar-chart .radar-label')].map(label => label.textContent),
    ).toEqual(['Pin']);
    expect(document.querySelectorAll('.progress-bar.bg-primary')).toHaveLength(2);
    expect(text).toContain('Fork');
    expect(text).toContain('Pin');
  });

  it('shows a loading state while the app rating request is pending', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(fetchAppRatingOverview).mockReturnValueOnce(new Promise(() => {}));
    await render();

    expect(document.body.textContent).toContain('Loading app rating…');
    expect(document.querySelector('[role="status"]')).toBeTruthy();
  });

  it('shows a retryable error when the app rating overview fails', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(fetchAppRatingOverview)
      .mockRejectedValueOnce(new Error('Rating service unavailable'))
      .mockResolvedValueOnce(sampleAppRating);
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Rating service unavailable'));
    const retry = [...document.querySelectorAll('button')].find(button => button.textContent === 'Retry');
    expect(retry).toBeTruthy();
    retry!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('App puzzle rating'));
    expect(document.body.textContent).not.toContain('Rating service unavailable');
  });

  it('explains empty rating and skill states without showing a zero-percent solve rate', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(fetchAppRatingOverview).mockResolvedValueOnce({
      ...sampleAppRating,
      rating: 1500,
      ratingDeviation: 350,
      games: 0,
      wins: 0,
      losses: 0,
      attempts: 0,
      sampleSize: 0,
      firstTrySolveRate: null,
      medianResponseTimeMs: null,
      responseTimeSampleSize: 0,
      provisional: true,
      comparisonEligible: false,
      trends,
      skillTypes: sampleAppRating.skillTypes.map(skill => skillSummary(skill.skillType)),
    });
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Your rating starts at 1500'));
    expect(document.body.textContent).toContain('No rated attempts yet');
    expect(document.body.textContent).toContain('First-try solve rate: — (n = 0)');
    expect(document.body.textContent).toContain('No rated results in this period');
  });

  it('explains legacy results that contribute only to the overall rating', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(fetchAppRatingOverview).mockResolvedValueOnce({
      ...sampleAppRating,
      legacyUnclassified: { games: 3, wins: 2, losses: 1 },
    });
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Unclassified legacy results'));
    expect(document.body.textContent).toContain(
      '3 rated results (2 wins, 1 loss) are included in overall metrics but are not assigned to a puzzle skill.',
    );
  });

  it('shows endgame summary cards and family/recent-attempt graphs', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(fetchEndgameProgress).mockResolvedValueOnce(sampleEndgameProgress);
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Recent attempt time'));
    expect(fetchEndgameProgress).toHaveBeenCalledOnce();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Endgame training');
    expect(text).toContain('Attempts');
    expect(text).toContain('4');
    expect(text).toContain('Solved');
    expect(text).toContain('3 / 4');
    expect(text).toContain('Solve rate');
    expect(text).toContain('75%');
    expect(text).toContain('Positions solved');
    expect(text).toContain('2 / 3');
    expect(text).toContain('Solve rate by material family');
    expect(text).toContain('KPvK');
    expect(text).toContain('KQvK');
    expect(document.querySelectorAll('[aria-label^="Attempt "]')).toHaveLength(2);
    expect(document.querySelector('.bg-success')).toBeTruthy();
    expect(document.querySelector('.bg-danger')).toBeTruthy();
  });

  it('offers retry if endgame progress fails to load', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(fetchEndgameProgress)
      .mockRejectedValueOnce(new Error('Could not load endgame progress.'))
      .mockResolvedValueOnce(sampleEndgameProgress);
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Could not load endgame progress.'));
    document.querySelector<HTMLButtonElement>('.alert-warning button')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Recent attempt time'));
    expect(fetchEndgameProgress).toHaveBeenCalledTimes(2);
  });

  it('refreshes on demand and changes the lookback period', async () => {
    vi.mocked(fetchStatsDashboard)
      .mockResolvedValueOnce(sampleStats({ cached: true }))
      .mockResolvedValueOnce(
        sampleStats({
          cached: false,
          dashboard: {
            ...sampleDashboard,
            global: { ...sampleDashboard.global, performance: 1800 },
          },
        }),
      )
      .mockResolvedValueOnce(
        sampleStats({
          cached: false,
          dashboard: { ...sampleDashboard, days: 7 },
        }),
      );
    await render();
    await vi.waitFor(() => expect(document.body.textContent).toContain('1750'));

    const refresh = document.querySelector<HTMLButtonElement>('button.btn-outline-primary')!;
    refresh.click();
    await vi.waitFor(() => expect(fetchStatsDashboard).toHaveBeenCalledWith(30, true));
    await vi.waitFor(() => expect(document.body.textContent).toContain('1800'));
    expect(document.body.textContent).not.toContain('(cached)');

    const select = document.querySelector<HTMLSelectElement>('#stats-days')!;
    select.value = '7';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(fetchStatsDashboard).toHaveBeenCalledWith(7, false));
  });

  it('creates one default 25-puzzle normal Woodpecker set for each of the top five improvement areas', async () => {
    const dashboard: PuzzleDashboard = {
      days: 30,
      global: {
        nb: 100,
        firstWins: 60,
        replayWins: 0,
        puzzleRatingAvg: 1500,
        performance: 2000,
      },
      themes: {
        fork: {
          theme: 'Fork',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1500 },
        },
        pin: {
          theme: 'Pin',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1550 },
        },
        skewer: {
          theme: 'Skewer',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1600 },
        },
        trappedPiece: {
          theme: 'Trapped piece',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1650 },
        },
        kingsideAttack: {
          theme: 'Kingside attack',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1700 },
        },
        endgame: {
          theme: 'Endgame',
          results: { nb: 10, firstWins: 5, replayWins: 0, puzzleRatingAvg: 1400, performance: 1750 },
        },
      },
    };
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats({ dashboard }));
    vi.mocked(apiPost).mockResolvedValueOnce(
      Array.from({ length: 5 }, (_, index) => ({ id: `set${index}` }) as WoodpeckerSet),
    );
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Improvement areas'));
    expect(document.querySelector<HTMLSelectElement>('#improvement-difficulty')?.value).toBe('normal');
    expect(document.querySelector<HTMLInputElement>('#improvement-puzzle-count')?.value).toBe('25');
    const button = [...document.querySelectorAll('button')].find(b =>
      b.textContent?.includes('Create Woodpecker sets'),
    );
    expect(button).toBeTruthy();
    button!.click();

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalledOnce());
    const themes = [
      ['fork', 'Fork'],
      ['pin', 'Pin'],
      ['skewer', 'Skewer'],
      ['trappedPiece', 'Trapped piece'],
      ['kingsideAttack', 'Kingside attack'],
    ] as const;
    expect(apiPost).toHaveBeenCalledWith('/sets/bulk', {
      sets: themes.map(([theme, label]) => ({
        name: `Lichess improvement areas (30 days) - ${label} - Normal`,
        themes: [theme],
        difficulty: 'normal',
        puzzleCount: 25,
        repetitions: 4,
      })),
    });
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/endpoint/woodpecker'));
  });

  it('uses the selected difficulty and puzzle count for each available improvement area', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(apiPost).mockResolvedValueOnce([{ id: 'set1' } as WoodpeckerSet]);
    await render();

    await vi.waitFor(() => expect(document.querySelector('#improvement-difficulty')).toBeTruthy());
    const difficulty = document.querySelector<HTMLSelectElement>('#improvement-difficulty')!;
    difficulty.value = 'hardest';
    difficulty.dispatchEvent(new Event('change'));
    const count = document.querySelector<HTMLInputElement>('#improvement-puzzle-count')!;
    count.value = '42';
    count.dispatchEvent(new Event('input'));

    [...document.querySelectorAll('button')]
      .find(b => b.textContent?.includes('Create Woodpecker sets'))!
      .click();

    await vi.waitFor(() => expect(apiPost).toHaveBeenCalledOnce());
    expect(apiPost).toHaveBeenCalledWith('/sets/bulk', {
      sets: [
        {
          name: 'Lichess improvement areas (30 days) - Pin - Hardest',
          themes: ['pin'],
          difficulty: 'hardest',
          puzzleCount: 42,
          repetitions: 4,
        },
      ],
    });
  });

  it('shows creation errors and prevents duplicate submissions while creating sets', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    let finishRequest!: (sets: WoodpeckerSet[]) => void;
    vi.mocked(apiPost).mockReturnValueOnce(
      new Promise<WoodpeckerSet[]>(resolve => {
        finishRequest = resolve;
      }),
    );
    const page = await render();
    await vi.waitFor(() => expect(document.querySelector('#improvement-difficulty')).toBeTruthy());
    const button = [...document.querySelectorAll('button')].find(b =>
      b.textContent?.includes('Create Woodpecker sets'),
    )!;
    button.click();
    button.click();
    expect(apiPost).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain('Creating Woodpecker sets...');
    finishRequest([{ id: 'set1' } as WoodpeckerSet]);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/endpoint/woodpecker'));

    vi.mocked(navigate).mockReset();
    page.creatingSet = false;
    page.redraw();
    vi.mocked(apiPost).mockRejectedValueOnce(new Error('Could not create sets'));
    [...document.querySelectorAll('button')]
      .find(b => b.textContent?.includes('Create Woodpecker sets'))!
      .click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Could not create sets'));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not create sets');
  });

  it('does not offer Woodpecker set creation without improvement areas', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(
      sampleStats({
        dashboard: {
          days: 30,
          global: {
            nb: 0,
            firstWins: 0,
            replayWins: 0,
            puzzleRatingAvg: 0,
            performance: 0,
          },
          themes: {},
        },
      }),
    );
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('No puzzles played in this period.'));
    expect(
      [...document.querySelectorAll('button')].some(b => b.textContent?.includes('Create Woodpecker set')),
    ).toBe(false);
  });

  it('prompts to reconnect Lichess when the dashboard reports reconnect', async () => {
    vi.mocked(fetchStatsDashboard)
      .mockRejectedValueOnce(new StatsApiError('Reconnect Lichess to grant puzzle access.', 401, 'reconnect'))
      .mockResolvedValueOnce(sampleStats());
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Reconnect Lichess'));
    const reconnect = document.querySelector<HTMLAnchorElement>('a.btn.btn-primary');
    expect(reconnect?.getAttribute('href')).toContain('/api/auth/login');
    expect(document.body.textContent).toContain('Reconnect Lichess to grant puzzle access.');

    document.querySelector<HTMLButtonElement>('button.btn-outline-primary')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('1750'));
    expect(document.body.textContent).not.toContain('Reconnect Lichess to grant');
  });
});
