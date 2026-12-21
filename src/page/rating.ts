import { h } from 'snabbdom';
import { App } from '../app';
import { apiFetch } from '../auth';
import type { AppRatingOverview, RatingModule } from '../../shared/rating';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';

const MODULE_NAMES: Record<RatingModule, string> = {
  dailyPlan: 'Daily plan',
  solve: 'Puzzle solving',
  woodpecker: 'Woodpecker training',
  review: 'Puzzle review',
  hanging: "Don't hang your pieces",
};

export class RatingPage {
  readonly app: App;
  data?: AppRatingOverview;
  loading = true;
  error?: string;

  constructor(app: App) {
    this.app = app;
    void this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      const response = await apiFetch('/api/rating/overview');
      if (!response.ok) throw new Error('Could not load your app rating.');
      this.data = (await response.json()) as AppRatingOverview;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.loading = false;
    this.redraw();
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'App rating' }]),
        h('h1.mt-3', 'App puzzle rating'),
        h('p.lead', 'A separate Glicko-2 rating, updated from accepted results across all training modules.'),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.loading
          ? h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }))
          : this.data
            ? this.renderOverview(this.data)
            : undefined,
      ]),
    );

  renderOverview = (data: AppRatingOverview) =>
    h('div', [
      h('div.row.mb-3', [
        statCard('Rating', String(data.rating)),
        statCard('Rating deviation', `±${data.ratingDeviation}`),
        statCard('Rated puzzles', data.games.toLocaleString()),
        statCard('Solved', `${data.wins.toLocaleString()} / ${data.games.toLocaleString()}`),
      ]),
      data.games === 0
        ? h('div.alert.alert-info', 'Your rating starts at 1500 and will update as you solve puzzles.')
        : undefined,
      h('h2', 'By module'),
      h('div.table-responsive', [
        h('table.table.table-sm.table-striped', [
          h(
            'thead',
            h(
              'tr',
              ['Module', 'Rated puzzles', 'Solved', 'Failed'].map(name => h('th', name)),
            ),
          ),
          h(
            'tbody',
            data.modules.map(module =>
              h('tr', [
                h('td', MODULE_NAMES[module.module]),
                h('td', String(module.games)),
                h('td', String(module.wins)),
                h('td', String(module.losses)),
              ]),
            ),
          ),
        ]),
      ]),
      h(
        'p.text-body-secondary.small',
        'This rating is stored by this app and does not change your Lichess rating. Puzzle difficulty and uncertainty use the imported Lichess puzzle ratings.',
      ),
    ]);
}

const statCard = (label: string, value: string) =>
  h(
    'div.col-6.col-md-3.mb-2',
    h(
      'div.card.text-center',
      h('div.card-body', [h('div.display-6', value), h('div.text-body-secondary', label)]),
    ),
  );
