import { h } from 'snabbdom';
import { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { href } from '../view/util';
import { apiFetch } from '../auth';
import { errorMessage } from '../util';
import type { GameMistakeListResponse, GameMistakePuzzle, GameMistakeReport } from '../../shared/mistakes';

const sourceLabel = (source: GameMistakePuzzle['source']): string =>
  source === 'chesscom' ? 'Chess.com' : 'Lichess';

const classificationLabel = (value: GameMistakePuzzle['classification']): string =>
  value === 'blunder' ? 'Blunder' : 'Mistake';

const formatDate = (ms: number): string => new Date(ms).toLocaleString();
const countLabel = (count: number, label: string): string => `${count} ${label}${count === 1 ? '' : 's'}`;

export class ReviewMistakesPage {
  readonly app: App;
  items: GameMistakePuzzle[] = [];
  error?: string;
  loading = true;
  report?: GameMistakeReport;
  reportError?: string;
  reportLoading = true;

  constructor(app: App) {
    this.app = app;
    void this.load();
    void this.loadReport();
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

  loadReport = async () => {
    this.reportLoading = true;
    this.reportError = undefined;
    this.report = undefined;
    this.redraw();
    try {
      const res = await apiFetch('/api/mistakes/report');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.report = (await res.json()) as GameMistakeReport;
    } catch (err) {
      this.reportError = errorMessage(err);
    } finally {
      this.reportLoading = false;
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
        this.renderReport(),
        this.error ? h('div.alert.alert-danger', `Could not load saved mistakes: ${this.error}`) : undefined,
        this.renderBody(),
      ]),
    );

  renderBody = () => {
    if (this.loading) return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    if (this.error) return undefined;
    if (!this.items.length)
      return h(
        'div.alert.alert-secondary',
        'No saved mistakes yet. Analyze your Chess.com or Lichess games to save mistakes and blunders.',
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

  renderReport = () => {
    const report = this.report;
    return h('section.card.mb-4', [
      h('div.card-body', [
        h('h2.h4', 'Game mistake report'),
        h(
          'p.text-body-secondary',
          'Based on saved mistakes and blunders with a best move from your latest 100 analyzed Chess.com and Lichess games at most, ordered by game date. Games without saved mistakes count toward this window; older games, unanalyzed moves and inaccuracies are excluded. Counts are not mistake rates; move ranges are not chess phases.',
        ),
        this.reportLoading
          ? h('p', { attrs: { role: 'status' } }, 'Loading report…')
          : this.reportError
            ? h('div.alert.alert-danger', [
                `Could not load game mistake report: ${this.reportError} `,
                h('button.btn.btn-sm.btn-outline-danger', { on: { click: this.loadReport } }, 'Retry report'),
              ])
            : !report?.total
              ? h(
                  'p',
                  'Not enough saved mistakes for a report. Analyze games to save eligible mistakes and blunders.',
                )
              : this.renderReportContent(report),
      ]),
    ]);
  };

  renderReportContent = (report: GameMistakeReport) => {
    const top = report.areas[0]!;
    const blunders = report.areas.reduce((sum, area) => sum + area.blunders, 0);
    return h('div', [
      h(
        'p',
        `${report.total} saved mistakes and blunders across ${report.games} affected games in your latest ${report.analyzedGames} analyzed games (100 at most).`,
      ),
      report.games < 2
        ? h('p', 'Only one affected game is represented; findings are preliminary, not recurring patterns.')
        : undefined,
      h('p', 'Ranges ranked by saved count, then blunders; equal counts use the earlier range first.'),
      h(
        'ol',
        report.areas.map(area => {
          const example = area.example;
          const moveNumber = Math.ceil(example.ply / 2);
          return h('li', { key: area.startMove }, [
            `Moves ${area.startMove}–${area.endMove}: ${countLabel(area.mistakes, 'mistake')}, ${countLabel(area.blunders, 'blunder')} in ${countLabel(area.games, 'affected game')}. `,
            `Example: ${sourceLabel(example.source)} move ${moveNumber}${example.ply % 2 === 0 ? ' (Black)' : ' (White)'}, ${example.playedSan} (${classificationLabel(example.classification).toLowerCase()})`,
            example.bestUci ? `; best ${example.bestUci}` : '',
            example.gameUrl
              ? h(
                  'a',
                  { attrs: { href: example.gameUrl, target: '_blank', rel: 'noopener noreferrer' } },
                  ' — open game',
                )
              : '',
            '.',
          ]);
        }),
      ),
      h('h3.h5', 'Suggested actions'),
      h('ul', [
        h(
          'li',
          `Review saved positions from moves ${top.startMove}–${top.endMove}; compare your move with the suggested move before replaying the game.`,
        ),
        blunders
          ? h('li', 'For saved blunders, check forcing replies and undefended pieces before choosing a move.')
          : undefined,
        h(
          'li',
          'Analyze more games and revisit this report; saved positions alone cannot show how often mistakes occur.',
        ),
      ]),
    ]);
  };
}
