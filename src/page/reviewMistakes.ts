import { h } from 'snabbdom';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href } from '../view/util';
import { apiFetch } from '../auth';
import { errorMessage } from '../util';
import type { GameMistakeListResponse, GameMistakePuzzle } from '../../shared/mistakes';

const sourceLabel = (source: GameMistakePuzzle['source']): string =>
  source === 'chesscom' ? 'Chess.com' : 'Lichess';

const classificationLabel = (value: GameMistakePuzzle['classification']): string =>
  value === 'blunder' ? 'Blunder' : 'Mistake';

const formatDate = (ms: number): string => new Date(ms).toLocaleString();

export class ReviewMistakesPage {
  readonly app: App;
  items: GameMistakePuzzle[] = [];
  error?: string;
  loading = true;

  constructor(app: App) {
    this.app = app;
    void this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    this.loading = true;
    this.error = undefined;
    this.redraw();
    try {
      const res = await apiFetch('/api/mistakes');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as GameMistakeListResponse;
      this.items = data.items;
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.loading = false;
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        breadcrumbs([{ label: 'Home', path: '/' }, { label: 'Review mistakes' }]),
        h('h1.mt-3', 'Review mistakes'),
        h(
          'p.lead',
          'Mistakes and blunders from your analyzed games are saved automatically and queued for spaced review.',
        ),
        h('div.mb-3', [
          h('a.btn.btn-primary', { attrs: href('/endpoint/review/run') }, 'Practice due reviews'),
          ' ',
          h('a.btn.btn-outline-secondary', { attrs: href('/endpoint/review') }, 'Open Puzzle review'),
        ]),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.renderBody(),
      ]),
    );

  renderBody = () => {
    if (this.loading) return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    if (!this.items.length)
      return h(
        'div.alert.alert-secondary',
        'No saved mistakes yet. Analyze your Chess.com games to auto-extract mistakes and blunders.',
      );
    return h('div.card', [
      h('div.card-body', [
        h('p.text-body-secondary', [
          'These positions are also in your Review queue. ',
          h('a', { attrs: href('/endpoint/review') }, 'Open Puzzle review'),
          '.',
        ]),
        h(
          'div.table-responsive',
          h('table.table.table-sm.align-middle.mb-0', [
            h(
              'thead',
              h('tr', [
                h('th', 'Date'),
                h('th', 'Source'),
                h('th', 'Type'),
                h('th', 'Played'),
                h('th', 'Best'),
                h('th', 'Game'),
              ]),
            ),
            h(
              'tbody',
              this.items.map(item =>
                h('tr', { key: item.id }, [
                  h('td', formatDate(item.createdAt)),
                  h('td', sourceLabel(item.source)),
                  h('td', [
                    h(
                      'span.badge',
                      {
                        class: {
                          'text-bg-danger': item.classification === 'blunder',
                          'text-bg-warning': item.classification === 'mistake',
                        },
                      },
                      classificationLabel(item.classification),
                    ),
                  ]),
                  h('td', item.playedSan),
                  h('td', item.bestUci ?? '—'),
                  h(
                    'td',
                    item.gameUrl
                      ? h(
                          'a',
                          { attrs: { href: item.gameUrl, target: '_blank', rel: 'noopener noreferrer' } },
                          'Open',
                        )
                      : '—',
                  ),
                ]),
              ),
            ),
          ]),
        ),
      ]),
    ]);
  };
}
