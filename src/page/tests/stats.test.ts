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

  it('shows focused rating and Lichess practice signals without duplicate breakdowns', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('15 / 20 (75%)'));
    expect(fetchStatsDashboard).toHaveBeenCalledWith(30, false);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Lichess puzzles · last 30 days');
    expect(text).toContain('Attempts');
    expect(text).toContain('First-try wins');
    expect(text).toContain('15 / 20 (75%)');
    expect(text).toContain('(cached)');
    expect(text).toContain('Possible practice areas');
    expect(text).toContain('Puzzle mix and difficulty vary');
    expect(text).toContain('App puzzle rating');
    expect(text).toContain('1662');
    expect(text).toContain('20 rated resultsRated sample');
    expect(text).toContain('30-day trend: 1640 to 1662; n = 4 rated results in this period.');
    expect(document.querySelector('.card-body .row.g-3 .col-12.col-sm-4')).toBeTruthy();
    expect(document.querySelector('.row.g-3 .col-12.col-sm-6')).toBeTruthy();
    expect(document.querySelector('label[for="stats-days"]')?.textContent).toBe('Period');
    expect(text).not.toContain('Theme accuracy');
    expect(text).not.toContain('Rated results by source module');
    expect(text).not.toContain('Rated results by puzzle skill');
    expect(text).not.toContain('Median attempt time');
    expect(text).not.toContain('Recent attempt time');
    expect(text).toContain('Pin');
    expect(text).not.toContain('Fork');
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

  it('explains empty rating and trend states without showing a zero-percent solve rate', async () => {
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
    expect(document.body.textContent).toContain('No rated results in the last 30 days.');
    expect(document.body.textContent).toContain('0 rated resultsRated sample');
    expect(document.body.textContent).not.toContain('0 / 0 (0%)');
    expect(document.body.textContent).toContain('15 / 20 (75%)');
  });

  it('shows compact endgame totals and expandable family progress', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(fetchEndgameProgress).mockResolvedValueOnce(sampleEndgameProgress);
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Progress by material family'));
    expect(fetchEndgameProgress).toHaveBeenCalledOnce();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Endgame progress');
    expect(text).toContain('no date filter');
    expect(text).toContain('Attempts');
    expect(text).toContain('4');
    expect(text).toContain('Solved attempts');
    expect(text).toContain('3 / 4');
    expect(text).toContain('Positions solved');
    expect(text).toContain('2 / 3');
    expect(document.querySelector('details summary')?.textContent).toContain('Progress by material family');
    expect(document.querySelector('details')?.textContent).toContain('KPvK');
    expect(document.querySelector('details')?.textContent).toContain('KQvK');
    expect(text).not.toContain('Recent attempt time');
  });

  it('offers retry if endgame progress fails to load', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(sampleStats());
    vi.mocked(fetchEndgameProgress)
      .mockRejectedValueOnce(new Error('Could not load endgame progress.'))
      .mockResolvedValueOnce(sampleEndgameProgress);
    await render();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Could not load endgame progress.'));
    document.querySelector<HTMLButtonElement>('.alert-warning button')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Progress by material family'));
    expect(fetchEndgameProgress).toHaveBeenCalledTimes(2);
  });

  it('offers a retry action when Lichess stats fail to load', async () => {
    vi.mocked(fetchStatsDashboard)
      .mockRejectedValueOnce(new Error('Lichess unavailable'))
      .mockResolvedValueOnce(sampleStats());
    await render();

    const alert = await vi.waitFor(() => {
      const found = document.querySelector('[role="alert"]');
      expect(found?.textContent).toContain('Lichess unavailable');
      return found!;
    });
    const retry = [...alert.querySelectorAll('button')].find(button => button.textContent === 'Retry');
    expect(retry).toBeTruthy();
    retry!.click();
    await vi.waitFor(() => expect(fetchStatsDashboard).toHaveBeenCalledWith(30, true));
    await vi.waitFor(() => expect(document.body.textContent).toContain('15 / 20 (75%)'));
  });

  it('announces the Lichess loading state', async () => {
    vi.mocked(fetchStatsDashboard).mockReturnValueOnce(new Promise(() => {}));
    await render();

    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      'Loading Lichess puzzle statistics…',
    );
  });

  it('does not surface a theme signal below the minimum sample threshold', async () => {
    vi.mocked(fetchStatsDashboard).mockResolvedValueOnce(
      sampleStats({
        dashboard: {
          days: 30,
          global: { nb: 20, firstWins: 15, replayWins: 2, puzzleRatingAvg: 1500, performance: 1750 },
          themes: {
            lowSample: {
              theme: 'Low sample',
              results: { nb: 4, firstWins: 0, replayWins: 0, puzzleRatingAvg: 1500, performance: 1000 },
            },
          },
        },
      }),
    );
    await render();

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('No themes met the minimum sample and signal thresholds'),
    );
    expect(document.body.textContent).not.toContain('Low sample');
    expect(
      [...document.querySelectorAll('button')].some(button =>
        button.textContent?.includes('Create Woodpecker sets'),
      ),
    ).toBe(false);
  });

  it('refreshes on demand and changes the lookback period', async () => {
    vi.mocked(fetchStatsDashboard)
      .mockResolvedValueOnce(sampleStats({ cached: true }))
      .mockResolvedValueOnce(
        sampleStats({
          cached: false,
          dashboard: {
            ...sampleDashboard,
            global: { ...sampleDashboard.global, firstWins: 18 },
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
    await vi.waitFor(() => expect(document.body.textContent).toContain('15 / 20 (75%)'));

    const refresh = document.querySelector<HTMLButtonElement>('button.btn-outline-primary')!;
    refresh.click();
    await vi.waitFor(() => expect(fetchStatsDashboard).toHaveBeenCalledWith(30, true));
    await vi.waitFor(() => expect(document.body.textContent).toContain('18 / 20 (90%)'));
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

    await vi.waitFor(() => expect(document.body.textContent).toContain('Possible practice areas'));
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
    await vi.waitFor(() => expect(document.body.textContent).toContain('15 / 20 (75%)'));
    expect(document.body.textContent).not.toContain('Reconnect Lichess to grant');
  });
});
