import { App } from '../app';
import { h } from 'snabbdom';
import layout from '../view/layout';
import { href } from '../view/util';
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
  dailyPlan?: DailyPlanNext;
  planError = false;
  isActive = true;

  constructor(app: App) {
    this.app = app;
    if (app.auth.me) void this.loadDailyPlan();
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
            h('p.home-intro', me ? 'A simple place to train.' : 'Sign in to start your daily training plan.'),
          ]),
          me ? this.renderDashboard() : this.renderGuestWelcome(),
        ],
      ),
    );
  };

  redraw = () => this.app.redraw(this.render());

  loadDailyPlan = async () => {
    try {
      this.dailyPlan = await dailyPlanApiGet<DailyPlanNext>(
        `/next?date=${encodeURIComponent(localPlanDate())}`,
      );
      this.planError = false;
    } catch {
      this.planError = true;
    }
    if (this.isActive) this.redraw();
  };

  planPanel = (): PlanPanel => {
    const next = this.dailyPlan;
    if (!next) {
      return {
        title: 'Ready when you are',
        description: 'Start your focused daily training plan.',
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
        title: 'Today’s plan complete',
        description: `All ${total} ${total === 1 ? 'task' : 'tasks'} done.`,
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

  renderDashboard = () =>
    h('div.home-dashboard', [
      h('div.home-feature-grid', [this.renderPlanPanel(), this.renderTrainingRoomPanel()]),
    ]);

  renderPlanPanel = () => {
    const panel = this.planPanel();
    return h('section.home-panel.home-plan-panel', [
      h('div.home-panel-kicker', 'TODAY’S PLAN'),
      h('h2', panel.title),
      h('p', panel.description),
      this.planError && !this.dailyPlan
        ? h('p.text-body-secondary.small.mb-2', 'Could not load today’s plan status. You can still open it.')
        : undefined,
      h('a.home-primary-action', { attrs: href(panel.path) }, [
        panel.action,
        h('span', { attrs: { 'aria-hidden': 'true' } }, '→'),
      ]),
    ]);
  };

  renderTrainingRoomPanel = () =>
    h('section.home-panel.home-progress-panel', [
      h('div.home-panel-kicker', 'TRAINING'),
      h('h2', 'Training room'),
      h('p', 'Open the training room when you want to choose a specific exercise.'),
      h('a.home-primary-action', { attrs: href('/endpoint/training-room') }, [
        'Open training room',
        h('span', { attrs: { 'aria-hidden': 'true' } }, '→'),
      ]),
    ]);

  renderGuestWelcome = () =>
    h('div.home-guest-grid', [
      h('section.home-panel.home-plan-panel', [
        h('div.home-panel-kicker', 'WELCOME'),
        h('h2', 'Start training'),
        h('p', 'Sign in with Lichess to access your daily plan and training room.'),
        h('a.home-primary-action', { attrs: href('/login') }, ['Login with Lichess', h('span', '→')]),
      ]),
    ]);
}

const greeting = (): string => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
};
