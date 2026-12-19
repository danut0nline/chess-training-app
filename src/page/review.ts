import { h } from 'snabbdom';
import page from 'page';
import { App } from '../app';
import type { Me } from '../auth';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { timeFormat } from '../view/util';
import { apiGet } from '../review/api';
import { themeLabel } from '../woodpecker/util';
import type { ReviewCard, ReviewOverview } from '../../shared/review';

const dueLabel = (dueAt: number): string => (dueAt <= Date.now() ? 'Due now' : timeFormat(new Date(dueAt)));

const intervalLabel = (days: number): string => {
  if (days <= 0) return '-';
  if (days < 1) return `${Math.round(days * 24)}h`;
  return `${Math.round(days * 10) / 10}d`;
};

export class Review {
  readonly app: App;
  readonly me: Me;
  overview?: ReviewOverview;
  error?: string;

  constructor(app: App, me: Me) {
    this.app = app;
    this.me = me;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      this.overview = await apiGet<ReviewOverview>('/overview');
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.redraw();
  };

  start = () => page('/endpoint/review/run');

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Puzzle review' }]),
        h('h1.mt-3', 'Puzzle review'),
        h(
          'p.lead',
          'Puzzles you failed come back on a spaced-repetition schedule adapted to how you solve them: a first success schedules the next review in 1 day, then 6 days, then at growing intervals.',
        ),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.renderOverview(),
      ]),
    );

  renderOverview = () => {
    const overview = this.overview;
    if (!overview) return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    return h('div', [
      h('div.row.mb-4', [
        statCard('Due now', String(overview.due)),
        statCard('Cards', String(overview.total)),
        statCard('Next review', overview.nextDueAt ? dueLabel(overview.nextDueAt) : '-'),
      ]),
      h('div.d-flex.flex-wrap.gap-2.mb-4', [
        h(
          'button.btn.btn-primary.btn-lg',
          {
            attrs: overview.due ? {} : { disabled: 'disabled' },
            on: { click: this.start },
          },
          overview.due ? `Start review (${overview.due})` : 'Nothing due',
        ),
      ]),
      h('h2', 'Review cards'),
      this.renderCards(overview.cards),
    ]);
  };

  renderCards = (cards: ReviewCard[]) => {
    if (!cards.length)
      return h(
        'p.text-body-secondary',
        'No failed puzzles yet. Cards appear here when a Woodpecker attempt fails.',
      );
    return h('table.table.table-sm.table-striped.align-middle', [
      h(
        'thead',
        h(
          'tr',
          ['Puzzle', 'Themes', 'Due', 'Interval', 'Ease', 'Lapses', 'Last result'].map(x => h('th', x)),
        ),
      ),
      h(
        'tbody',
        cards.map(card =>
          h('tr', [
            h(
              'td',
              h(
                'a',
                {
                  attrs: {
                    href: `https://lichess.org/training/${card.puzzleId}`,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                  },
                },
                [card.puzzleId, h('span.text-body-secondary.ms-2', `(${card.rating})`)],
              ),
            ),
            h(
              'td',
              card.themes.length
                ? card.themes.map(t => h('span.badge.text-bg-secondary.me-1', themeLabel(t)))
                : '-',
            ),
            h(
              'td',
              card.dueAt <= Date.now() ? h('span.badge.text-bg-primary', 'Due now') : dueLabel(card.dueAt),
            ),
            h('td', intervalLabel(card.intervalDays)),
            h('td', card.ease.toFixed(2)),
            h('td', String(card.lapses)),
            h('td', card.lastResult ?? '-'),
          ]),
        ),
      ),
    ]);
  };
}

const statCard = (label: string, value: string) =>
  h(
    'div.col-md-4.mb-2',
    h(
      'div.card.text-center',
      h('div.card-body', [h('div.display-6', value), h('div.text-body-secondary', label)]),
    ),
  );
