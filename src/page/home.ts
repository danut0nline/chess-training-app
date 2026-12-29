import { App } from '../app';
import { h } from 'snabbdom';
import layout from '../view/layout';
import type { Me } from '../auth';
import { apiGet as reviewApiGet } from '../review/api';
import type { ReviewOverview } from '../../shared/review';
import { href } from '../view/util';
import { apiGet as woodpeckerApiGet } from '../woodpecker/api';
import type { WoodpeckerSetListItem } from '../../shared/woodpecker';
import { formatPace, formatPercent, themeLabel } from '../woodpecker/util';
import { fetchStatsDashboard } from '../stats/api';
import type { StatsDashboard } from '../../shared/lichess';
import { renderThemeRadar } from '../view/themeRadar';
import { progressBar } from '../view/components';
import { coalesceRedraw } from '../util';
import { apiGet as dailyPlanApiGet } from '../dailyPlan/api';
import { localPlanDate, type DailyPlanNext } from '../../shared/dailyPlan';

interface PlanPanel {
  title: string;
  description: string;
  action: string;
  path: string;
}

export class Home {
  readonly app: App;
  reviewOverview?: ReviewOverview;
  reviewUnavailable = false;
  woodpeckerSets?: WoodpeckerSetListItem[];
  woodpeckerSetsUnavailable = false;
  dailyPlan?: DailyPlanNext;
  stats?: StatsDashboard;
  isActive = true;

  constructor(app: App) {
    this.app = app;
    if (app.auth.me) {
      void this.loadReviewOverview();
      void this.loadWoodpeckerSets();
      void this.loadDailyPlan();
      void this.loadStats();
    }
  }

  render = () => {
    const me = this.app.auth.me;
    return layout(
      this.app,
      h(
        'main.app-home',
        {
          hook: {
            destroy: () => {
              this.isActive = false;
            },
          },
        },
        [
          h('header.home-welcome', [
            h('p.home-eyebrow', greeting()),
            h('h1', me ? `Welcome back, ${me.username}` : 'Make every puzzle count'),
            h(
              'p.home-intro',
              me
                ? 'Build a steady training habit with a plan made for you.'
                : 'Train with Lichess puzzles, build repeatable sets, and keep track of your progress.',
            ),
          ]),
          me ? this.renderDashboard(me) : this.renderGuestWelcome(),
        ],
      ),
    );
  };

  redraw = () => this.app.redraw(this.render());
  redrawSoon = coalesceRedraw(() => {
    if (this.isActive) this.redraw();
  });

  loadReviewOverview = async () => {
    try {
      this.reviewOverview = await reviewApiGet<ReviewOverview>('/overview');
    } catch {
      this.reviewUnavailable = true;
    }
    this.redrawSoon();
  };

  loadWoodpeckerSets = async () => {
    try {
      this.woodpeckerSets = await woodpeckerApiGet<WoodpeckerSetListItem[]>('/sets');
    } catch {
      this.woodpeckerSetsUnavailable = true;
    }
    this.redrawSoon();
  };

  loadStats = async () => {
    try {
      this.stats = await fetchStatsDashboard(30, false);
    } catch {
      // The progress graph is optional on the home page.
    }
    this.redrawSoon();
  };

  loadDailyPlan = async () => {
    try {
      this.dailyPlan = await dailyPlanApiGet<DailyPlanNext>(
        `/next?date=${encodeURIComponent(localPlanDate())}`,
      );
    } catch {
      // The static prompt below is the fallback when the plan cannot be loaded.
    }
    this.redrawSoon();
  };

  // While the plan loads (or when the request fails) the panel keeps the
  // generic prompt. Once loaded it reflects the plan's actual state.
  planPanel = (): PlanPanel => {
    const next = this.dailyPlan;
    if (!next) {
      return {
        title: 'Ready when you are',
        description: 'A focused mix of review, rating puzzles, full calculation, and hanging-piece drills.',
        action: 'Start today’s plan',
        path: '/endpoint/daily-plan',
      };
    }
    const { total, completed } = next.plan.counts;
    if (total === 0) {
      return {
        title: 'No plan for today yet',
        description: 'Set up today’s training mix and it will be ready to start.',
        action: 'Start today’s plan',
        path: '/endpoint/daily-plan',
      };
    }
    if (next.done) {
      return {
        title: 'Today’s plan complete ✓',
        description: `All ${total} ${total === 1 ? 'task' : 'tasks'} done. Nicely played.`,
        action: 'View today’s plan',
        path: '/endpoint/daily-plan',
      };
    }
    if (completed === 0) {
      return {
        title: 'Today’s plan is ready',
        description: `${total} ${total === 1 ? 'task' : 'tasks'} waiting for you.`,
        action: 'Start today’s plan',
        path: '/endpoint/daily-plan/run',
      };
    }
    const remaining = total - completed;
    return {
      title: `${completed} of ${total} done`,
      description: `${remaining} ${remaining === 1 ? 'task' : 'tasks'} left in today’s plan.`,
      action: 'Continue today’s plan',
      path: '/endpoint/daily-plan/run',
    };
  };

  renderPlanPanel = () => {
    const panel = this.planPanel();
    return h('section.home-panel.home-plan-panel', [
      h('div.home-panel-kicker', 'TODAY’S PLAN'),
      h('h2', panel.title),
      h('p', panel.description),
      h('a.home-primary-action', { attrs: href(panel.path) }, [
        panel.action,
        h('span', { attrs: { 'aria-hidden': 'true' } }, '→'),
      ]),
    ]);
  };

  activeSet = (): WoodpeckerSetListItem | undefined => this.recentSets()[0];

  recentSets = (): WoodpeckerSetListItem[] =>
    [...(this.woodpeckerSets ?? [])].sort(
      (a, b) => (b.progress.lastPlayedAt ?? 0) - (a.progress.lastPlayedAt ?? 0) || b.createdAt - a.createdAt,
    );

  renderDashboard = (me: Me) => {
    const activeSet = this.activeSet();
    return h('div.home-dashboard', [
      h('div.home-feature-grid', [
        this.renderPlanPanel(),
        h('section.home-panel.home-progress-panel', [
          h('div.home-panel-kicker', 'YOUR PROGRESS'),
          h('h2', 'Ratings & stats'),
          h('p', 'Track your ratings and spot themes to improve.'),
          this.renderMiniRadar(),
          h('div.home-progress-links', [
            h('a', { attrs: href('/endpoint/stats') }, 'View ratings & stats →'),
          ]),
        ]),
      ]),
      h('section.home-stat-grid', { attrs: { 'aria-label': 'Training progress' } }, [
        this.statCard('App puzzle rating', metric(me.localRating), 'home-stat-rating'),
        this.statCard('Lichess puzzle rating', metric(me.puzzleRating), 'home-stat-blue'),
        this.statCard(
          'Active cycle accuracy',
          activeSet?.progress.activeCycleAccuracy === undefined
            ? '—'
            : formatPercent(activeSet.progress.activeCycleAccuracy),
          'home-stat-violet',
        ),
        this.statCard(
          'Avg sec/puzzle',
          activeSet?.progress.activeCycleAvgMs === undefined
            ? '—'
            : formatPace(activeSet.progress.activeCycleAvgMs),
          'home-stat-orange',
        ),
      ]),
      h('section.home-training-options', [
        h('div.home-section-heading', [h('h2', 'Training options')]),
        h('div.home-action-stack', [
          this.actionCard(
            'Review queue',
            this.reviewOverview
              ? `${this.reviewOverview.due} ${this.reviewOverview.due === 1 ? 'puzzle' : 'puzzles'} due now`
              : this.reviewUnavailable
                ? 'Review your saved puzzles'
                : 'Checking your queue…',
            'Review',
            '/endpoint/review',
            'home-icon-blue',
          ),
          this.actionCard(
            'Puzzle solving',
            'Practice random puzzles or focus on a theme.',
            'Solve',
            '/endpoint/solve',
            'home-icon-violet',
          ),
          this.actionCard(
            'Woodpecker training',
            'Repeat a set of puzzles in focused cycles.',
            'Explore',
            '/endpoint/woodpecker',
            'home-icon-orange',
          ),
        ]),
      ]),
      h('div.home-lower-grid', [
        this.renderWoodpeckerSets(),
        h('section.home-panel.home-explore-panel', [
          h('div.home-section-heading', [
            h('h2', 'Training room'),
            h('span', 'Pick a session that fits your focus'),
            h('a.home-text-link', { attrs: href('/endpoint/training-room') }, 'Open Training Room →'),
          ]),
          h('div.home-training-grid', [
            this.trainingLink(
              'Don’t hang your pieces',
              'Spot undefended pieces in a quick timed drill.',
              '/endpoint/hanging',
              '♟',
              'home-icon-green',
            ),
            this.trainingLink(
              'Blind tactics',
              'Calculate the line with a frozen board and live move list.',
              '/endpoint/blind',
              '◉',
              'home-icon-violet',
            ),
            this.trainingLink(
              'Puzzle review',
              'Revisit missed puzzles with spaced repetition.',
              '/endpoint/review',
              '↻',
              'home-icon-blue',
            ),
            this.trainingLink(
              'Endgame training',
              'Practice Syzygy-checked endgames from 3 to 7 pieces.',
              '/endpoint/endgame',
              '♚',
              'home-icon-orange',
            ),
          ]),
        ]),
      ]),
    ]);
  };

  renderWoodpeckerSets = () => {
    const sets = this.recentSets().slice(0, 2);
    return h('section.home-panel.home-woodpecker-panel', [
      h('div.home-section-heading', [
        h('div', [h('div.home-panel-kicker', 'WOODPECKER TRAINING'), h('h2', 'Your training sets')]),
        h('a.home-text-link', { attrs: href('/endpoint/woodpecker') }, 'Manage sets →'),
      ]),
      this.woodpeckerSets === undefined
        ? this.woodpeckerSetsUnavailable
          ? h('p.text-body-secondary.mb-0', 'Your training sets are unavailable right now.')
          : h('p.text-body-secondary.mb-0', 'Loading your training sets…')
        : this.woodpeckerSets.length
          ? h(
              'div.home-set-list',
              sets.map(set =>
                h('a.home-set-link', { attrs: href(`/endpoint/woodpecker/sets/${set.id}`) }, [
                  h('span.home-set-copy', [
                    h('strong', set.name),
                    h(
                      'span',
                      `${set.puzzleCount} puzzles × ${set.repetitions} repetitions · ${
                        set.themes.length ? set.themes.map(themeLabel).join(', ') : 'All themes'
                      }`,
                    ),
                    h('span.home-set-progress', [
                      h(
                        'span',
                        `Set: ${set.progress.puzzlesCompleted} / ${set.progress.totalPuzzles} puzzles`,
                      ),
                      h(
                        'span',
                        `Cycle ${set.progress.activeCycle ?? 1} / ${set.progress.totalCycles}: ${
                          set.progress.activeCycleCompleted ?? 0
                        } / ${set.puzzleCount}`,
                      ),
                      h(
                        'span',
                        `Accuracy: ${
                          set.progress.performance === undefined
                            ? '—'
                            : formatPercent(set.progress.performance)
                        }`,
                      ),
                    ]),
                    h('div.home-set-meter', [
                      progressBar(
                        set.progress.totalPuzzles
                          ? set.progress.puzzlesCompleted / set.progress.totalPuzzles
                          : 0,
                        { label: 'Set progress', height: 4, variant: 'bg-success' },
                      ),
                      progressBar(
                        set.puzzleCount ? (set.progress.activeCycleCompleted ?? 0) / set.puzzleCount : 0,
                        { label: 'Active cycle progress', height: 4, variant: 'bg-primary' },
                      ),
                    ]),
                  ]),
                  h('span.home-training-arrow', { attrs: { 'aria-hidden': 'true' } }, '→'),
                ]),
              ),
            )
          : h('p.text-body-secondary.mb-0', [
              'No training sets yet. ',
              h('a', { attrs: href('/endpoint/woodpecker') }, 'Create your first set'),
              '.',
            ]),
    ]);
  };

  renderMiniRadar = () => {
    if (!this.stats) return undefined;
    const radar = renderThemeRadar(this.stats.dashboard, true);
    return radar ? h('div.home-mini-radar', radar) : undefined;
  };

  renderGuestWelcome = () =>
    h('div.home-guest-grid', [
      h('section.home-panel.home-plan-panel', [
        h('div.home-panel-kicker', 'YOUR TRAINING SPACE'),
        h('h2', 'A better way to build puzzle habits'),
        h(
          'p',
          'Sign in with Lichess to create daily plans, save puzzles for review, and track your separate app rating.',
        ),
        h('a.home-primary-action', { attrs: href('/login') }, ['Login with Lichess', h('span', '→')]),
      ]),
      h('section.home-panel.home-progress-panel', [
        h('div.home-panel-kicker', 'GET STARTED'),
        h('h2', 'Train your way'),
        h('p', 'Explore guided daily practice, Woodpecker sets, puzzle solving, and hanging-piece drills.'),
        h('a.home-text-link', { attrs: href('/endpoint/help') }, 'See how it works →'),
      ]),
    ]);

  actionCard = (title: string, description: string, action: string, path: string, iconClass: string) =>
    h('a.home-action-card', { attrs: href(path) }, [
      h(`span.home-icon.${iconClass}`, { attrs: { 'aria-hidden': 'true' } }, iconFor(title)),
      h('span.home-action-copy', [h('strong', title), h('span', description)]),
      h('span.home-action-button', action),
    ]);

  statCard = (label: string, value: string, colorClass: string) =>
    h('section.home-stat-card', [
      h('span.home-stat-label', [
        h(`span.home-stat-dot.${colorClass}`, { attrs: { 'aria-hidden': 'true' } }),
        label,
      ]),
      h('strong.home-stat-value', value),
    ]);

  trainingLink = (title: string, description: string, path: string, icon: string, iconClass: string) =>
    h('a.home-training-card', { attrs: href(path) }, [
      h(`span.home-icon.${iconClass}`, { attrs: { 'aria-hidden': 'true' } }, icon),
      h('span.home-training-copy', [h('strong', title), h('span', description)]),
      h('span.home-training-arrow', { attrs: { 'aria-hidden': 'true' } }, '→'),
    ]);
}

const greeting = (): string => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
};

const metric = (value?: number): string => (value === undefined ? '—' : value.toLocaleString());

const iconFor = (title: string): string => {
  if (title === 'Review queue') return '↻';
  if (title === 'Puzzle solving') return '✦';
  return '♞';
};
