// @vitest-environment jsdom
import { attributesModule, classModule, eventListenersModule, h, init, type VNode } from 'snabbdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import page from 'page';
import type { App } from '../../app';
import type { Me } from '../../auth';
import type { EndgameGenerationResponse } from '../../../shared/endgame';
import { ENDGAME_GENERATED_MATERIAL_FAMILIES } from '../../../shared/endgame';
import { EndgameGenerationError, fetchEndgameProgress, generateEndgameChallenge } from '../../endgame/api';
import { EndgamePage } from '../endgame';

vi.mock('../../endgame/api', () => ({
  EndgameGenerationError: class EndgameGenerationError extends Error {
    code: string;

    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  fetchEndgameProgress: vi.fn(),
  generateEndgameChallenge: vi.fn(),
}));
vi.mock('page', () => ({ default: vi.fn() }));

const me: Me = { id: 'u1', username: 'User' } as Me;
const response: EndgameGenerationResponse = {
  challenge: {
    challengeId: 'eg1:KPvK:draw:white:4k3%2F8%2F8%2F8%2F8%2F8%2FP7%2F4K3%20w%20-%20-%200%201',
    materialFamily: 'KPvK',
    normalizedFen: '4k3/8/8/8/8/8/P7/4K3 w - - 0 1',
    objective: 'draw',
    sideToTrain: 'white',
    tablebase: { source: 'syzygy', wdl: 0, dtz: 0 },
  },
};

describe('endgame challenge setup', () => {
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

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    patch = init([attributesModule, eventListenersModule, classModule]);
    vnode = patch(document.getElementById('app')!, h('div'));
    vi.mocked(generateEndgameChallenge).mockReset();
    vi.mocked(fetchEndgameProgress).mockReset();
    vi.mocked(fetchEndgameProgress).mockResolvedValue({
      families: [],
      breakdowns: [],
      positions: [],
      recentAttempts: [],
    });
    vi.mocked(page).mockReset();
  });

  afterEach(() => {
    redraw(h('div'));
  });

  it('offers the supported families, side, and objective', () => {
    new EndgamePage(app()).redraw();
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.includes('Customize'))!
      .click();

    const familyOptions = [...document.querySelectorAll<HTMLOptionElement>('#endgame-family option')].map(
      option => option.value,
    );
    expect(familyOptions).toHaveLength(3_002);
    expect(familyOptions).toEqual(ENDGAME_GENERATED_MATERIAL_FAMILIES);
    expect(familyOptions).toContain('KQvK');
    expect(familyOptions).toContain('KQRBNPvK');
    expect(document.querySelectorAll('#endgame-family optgroup')).toHaveLength(5);
    expect(
      [...document.querySelectorAll<HTMLOptionElement>('#endgame-side option')].map(option => option.value),
    ).toEqual(['white', 'black']);
    expect(
      [...document.querySelectorAll<HTMLOptionElement>('#endgame-objective option')].map(
        option => option.value,
      ),
    ).toEqual(['win', 'draw']);
  });

  it('sends the selected family, side, and objective to generation', async () => {
    vi.mocked(generateEndgameChallenge).mockResolvedValue(response);
    const challengePage = new EndgamePage(app());
    challengePage.redraw();
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.includes('Customize'))!
      .click();

    const selections = [
      ['#endgame-family', 'KvKP'],
      ['#endgame-side', 'black'],
      ['#endgame-objective', 'draw'],
    ] as const;
    for (const [selector, value] of selections) {
      const select = document.querySelector<HTMLSelectElement>(selector)!;
      select.value = value;
      select.dispatchEvent(new Event('change'));
    }
    challengePage.redraw();
    expect(document.querySelector<HTMLSelectElement>('#endgame-family')?.value).toBe('KvKP');
    expect(document.querySelector<HTMLSelectElement>('#endgame-side')?.value).toBe('black');
    expect(document.querySelector<HTMLSelectElement>('#endgame-objective')?.value).toBe('draw');

    document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(() =>
      expect(generateEndgameChallenge).toHaveBeenCalledWith({
        materialFamily: 'KvKP',
        sideToTrain: 'black',
        objective: 'draw',
      }),
    );
  });

  it('shows accessible progress while generating and navigates to the documented run URL', async () => {
    let resolve: (value: EndgameGenerationResponse) => void = () => undefined;
    vi.mocked(generateEndgameChallenge).mockReturnValue(
      new Promise<EndgameGenerationResponse>(done => {
        resolve = done;
      }),
    );
    const challengePage = new EndgamePage(app());
    challengePage.redraw();

    document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    expect(document.querySelector('[role="status"][aria-live="polite"]')?.textContent).toContain(
      'This may take up to 24 seconds',
    );
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    expect(generateEndgameChallenge).toHaveBeenCalledWith({
      materialFamily: 'KPvK',
      sideToTrain: 'white',
      objective: 'win',
    });

    resolve(response);
    await vi.waitFor(() =>
      expect(page).toHaveBeenCalledWith(
        `/endpoint/endgame/runs/${encodeURIComponent(response.challenge.challengeId)}`,
      ),
    );
  });

  it('shows a useful no-candidate state and allows retry', async () => {
    vi.mocked(generateEndgameChallenge)
      .mockRejectedValueOnce(
        new EndgameGenerationError(
          'no-candidate',
          'No supported position was found. Try again for a new sample.',
        ),
      )
      .mockResolvedValueOnce(response);
    const challengePage = new EndgamePage(app());
    challengePage.redraw();

    document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('Try again'),
    );
    expect(document.querySelector('.alert-warning')).toBeTruthy();
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);

    document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(() => expect(page).toHaveBeenCalled());
  });

  it('renders generation failures as an error with a retryable form', async () => {
    vi.mocked(generateEndgameChallenge).mockRejectedValueOnce(new Error('Service unavailable'));
    const challengePage = new EndgamePage(app());
    challengePage.redraw();

    document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(() =>
      expect(document.querySelector('.alert-danger')?.textContent).toContain('Service unavailable'),
    );
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });

  it('shows per-family progress, positions, and recent session history', async () => {
    vi.mocked(fetchEndgameProgress).mockResolvedValue({
      families: [
        {
          materialFamily: 'KPvK',
          positionsAttempted: 2,
          positionsSolved: 1,
          attempts: 3,
          solved: 1,
        },
      ],
      breakdowns: [
        {
          materialFamily: 'KPvK',
          objective: 'draw',
          positionsAttempted: 2,
          positionsSolved: 1,
          attempts: 3,
          solved: 1,
          solveRate: 1 / 3,
          retainedAttempts: 2,
          abandoned: 1,
          abandonRate: 0.5,
          medianSolvedDurationMs: 8_000,
          solvedDurationSampleSize: 1,
          medianSolvedTrainingMoveCount: 1,
          medianSolvedOptimalMoveCount: 2,
          moveComparisonSampleSize: 1,
        },
      ],
      positions: [
        {
          challenge: response.challenge,
          attempts: 2,
          solved: 1,
          firstAttemptedAt: 1_000,
          lastAttemptedAt: 2_000,
          lastResult: 'failed',
        },
      ],
      recentAttempts: [
        {
          id: 'attempt-1',
          challenge: response.challenge,
          result: 'solved',
          startedAt: 2_000,
          durationMs: 8_000,
          trainingMoveCount: undefined as unknown as number,
          optimalMoveCount: 1,
          moves: ['a2a3'],
        },
      ],
    });
    const challengePage = new EndgamePage(app());
    challengePage.redraw();
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.includes('Show progress'))!
      .click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('1 of 2 positions solved'));
    expect(document.body.textContent).toContain('Progress by material family and objective');
    expect(document.body.textContent).toContain('33% solve rate');
    expect(document.body.textContent).toContain('Abandon rate: 50%');
    expect(document.body.textContent).toContain('Median solve duration: 0:08');
    expect(document.body.textContent).toContain(
      'Median trainee moves: 1 · median canonical Syzygy reference: 2',
    );
    expect(document.body.textContent).toContain('reveal actions are not tracked separately');
    expect(document.body.textContent).toContain('Recent position progress');
    expect(document.body.textContent).toContain('Recent sessions');
    expect(document.body.textContent).toContain('last failed');
    expect(document.body.textContent).toContain('0:08');
    expect(document.body.textContent).toContain('1 move by you · optimal Syzygy line: 1 move');
    expect(
      document.querySelector<HTMLAnchorElement>(
        `a[href*="${encodeURIComponent(response.challenge.challengeId)}"]`,
      ),
    ).toBeTruthy();
  });
});
