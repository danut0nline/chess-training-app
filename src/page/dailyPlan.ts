import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import { apiUrl, type Me } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { apiGet } from '../dailyPlan/api';
import { formatPercent, themeLabel } from '../woodpecker/util';
import { HANG_EXERCISE_LABELS } from '../../shared/hanging';
import {
  DAILY_PLAN_RANDOM_COUNT,
  localPlanDate,
  type DailyPlan,
  type DailyPlanItem,
} from '../../shared/dailyPlan';

export class DailyPlanPage {
  readonly app: App;
  readonly me: Me;
  date = localPlanDate();
  plan?: DailyPlan;
  error?: string;

  constructor(app: App, me: Me) {
    this.app = app;
    this.me = me;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    this.error = undefined;
    this.date = localPlanDate();
    try {
      this.plan = await apiGet<DailyPlan>(`/overview?date=${encodeURIComponent(this.date)}`);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.redraw();
  };

  start = () => page('/endpoint/daily-plan/run');

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Daily plan' }]),
        h('h1.mt-3', 'Daily plan'),
        h(
          'p.lead',
          'Work through today’s review puzzles, five random rating puzzles, five complete-calculation puzzles, and five randomized hanging-piece exercises.',
        ),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.plan
          ? this.renderPlan(this.plan)
          : h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } })),
      ]),
    );

  renderPlan = (plan: DailyPlan) => {
    const counts = plan.counts;
    const pending = counts.completed < counts.total;
    const complete = !pending && counts.total > 0 && !plan.randomError;
    const accuracy = counts.completed ? counts.solved / counts.completed : 0;
    const pct = counts.total ? Math.round((counts.completed / counts.total) * 100) : 0;
    return h('div', [
      this.renderStatus(plan),
      h('div.card.mb-4', [
        h('div.card-body', [
          h('div.d-flex.flex-wrap.justify-content-between.align-items-center.gap-2.mb-2', [
            h('h2.h5.mb-0', `Local day ${plan.date}`),
            plan.puzzleRating !== undefined
              ? h(
                  'span.text-body-secondary',
                  `Lichess rating ${plan.puzzleRating} · range ${plan.ratingMin}-${plan.ratingMax}`,
                )
              : undefined,
          ]),
          h(
            'p.mb-3',
            `${counts.completed} of ${counts.total} tasks complete · ${counts.solved} solved · ${counts.failed} failed · ${formatPercent(accuracy)} accuracy`,
          ),
          h(
            'div.progress.mb-3',
            { attrs: { style: 'height: 8px' } },
            h('div.progress-bar', { attrs: { style: `width: ${pct}%` } }),
          ),
          h('div.d-flex.flex-wrap.gap-2', [
            h(
              'button.btn.btn-primary.btn-lg',
              {
                attrs: pending ? { type: 'button' } : { type: 'button', disabled: 'disabled' },
                on: { click: this.start },
              },
              pending
                ? counts.completed
                  ? `Continue plan (${counts.completed}/${counts.total})`
                  : 'Start plan'
                : complete
                  ? 'Plan complete'
                  : plan.needsReconnect
                    ? 'Reconnect to continue'
                    : 'Nothing to start yet',
            ),
            plan.needsReconnect
              ? h(
                  'a.btn.btn-outline-primary.btn-lg',
                  { attrs: { href: apiUrl('/api/auth/login') } },
                  'Reconnect Lichess',
                )
              : undefined,
            h(
              'button.btn.btn-outline-secondary',
              { attrs: { type: 'button' }, on: { click: this.load } },
              'Refresh',
            ),
          ]),
        ]),
      ]),
      h('div.row.mb-4', [
        sectionCard(
          'Review due now',
          `${counts.review.completed} / ${counts.review.total}`,
          'Every review card that was due when this plan was created.',
        ),
        sectionCard(
          'Rating puzzles',
          `${counts.rating.completed} / ${counts.rating.total}`,
          `Five random normal puzzles around your Lichess puzzle rating.`,
        ),
        sectionCard(
          'Full calculation',
          `${counts.calculation.completed} / ${counts.calculation.total}`,
          'Five random puzzles in Complete calculation mode: unlimited time before move 1, then 3 seconds per move.',
        ),
        sectionCard(
          'Hanging pieces',
          `${counts.hanging.completed} / ${counts.hanging.total}`,
          'Five randomized exercises to spot and punish hanging pieces.',
        ),
      ]),
      this.renderSection(
        'Review due now',
        plan.items.filter(item => item.kind === 'review'),
        'No review puzzles were due when this plan was created.',
      ),
      this.renderSection(
        'Rating puzzles',
        plan.items.filter(item => item.kind === 'rating'),
        `${
          plan.randomError ?? 'Random sections are not available yet.'
        } The planned count is ${DAILY_PLAN_RANDOM_COUNT}.`,
      ),
      this.renderSection(
        'Full calculation',
        plan.items.filter(item => item.kind === 'calculation'),
        `${
          plan.randomError ?? 'Random sections are not available yet.'
        } The planned count is ${DAILY_PLAN_RANDOM_COUNT}.`,
      ),
      this.renderSection(
        'Hanging pieces',
        plan.items.filter(item => item.kind === 'hanging'),
        'Five hanging-piece exercises are planned for the daily run.',
      ),
    ]);
  };

  renderStatus = (plan: DailyPlan) => {
    if (!plan.randomError) return undefined;
    return h('div.alert.alert-warning', [
      h('div.mb-2', plan.randomError),
      plan.needsReconnect
        ? h('div.text-body-secondary.small', 'Review puzzles still work while Lichess is unavailable.')
        : undefined,
    ]);
  };

  renderSection = (title: string, items: DailyPlanItem[], emptyText: string) =>
    h('div.mb-4', [
      h('h2.h5', title),
      items.length ? this.renderItems(items) : h('p.text-body-secondary', emptyText),
    ]);

  renderItems = (items: DailyPlanItem[]) =>
    h('table.table.table-sm.table-striped.align-middle', [
      h(
        'thead',
        h(
          'tr',
          ['#', 'Puzzle', 'Rating', 'Themes', 'Status'].map(label => h('th', label)),
        ),
      ),
      h(
        'tbody',
        items.map(item =>
          h('tr', [
            h('td', String(item.position + 1)),
            h(
              'td',
              item.kind === 'hanging'
                ? item.hangingType
                  ? HANG_EXERCISE_LABELS[item.hangingType]
                  : 'Hanging-piece exercise'
                : h(
                    'a',
                    {
                      attrs: {
                        href: `https://lichess.org/training/${item.puzzleId}`,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                      },
                    },
                    item.puzzleId,
                  ),
            ),
            h('td', item.kind === 'hanging' ? '—' : String(item.rating)),
            h(
              'td',
              item.themes.length
                ? item.themes.map(theme => h('span.badge.text-bg-secondary.me-1', themeLabel(theme)))
                : '-',
            ),
            h('td', this.renderItemStatus(item)),
          ]),
        ),
      ),
    ]);

  renderItemStatus = (item: DailyPlanItem) => {
    if (!item.completed) return h('span.badge.text-bg-secondary', 'Pending');
    if (item.result === 'solved') return h('span.badge.text-bg-success', 'Solved');
    if (item.result === 'failed') return h('span.badge.text-bg-danger', 'Failed');
    return h('span.badge.text-bg-success', 'Done');
  };
}

const sectionCard = (title: string, value: string, description: string) =>
  h(
    'div.col-md-3.mb-2',
    h(
      'div.card.h-100.text-center',
      h('div.card-body', [
        h('div.display-6', value),
        h('div.fw-semibold', title),
        h('div.text-body-secondary.small.mt-1', description),
      ]),
    ),
  );
