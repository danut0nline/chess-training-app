import { h } from 'snabbdom';
import page from 'page';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { App } from '../app';
import type { Me } from '../auth';
import layout from '../view/layout';
import { href } from '../view/util';
import { PuzzleSession } from '../puzzle/session';
import { apiGet, apiPost } from '../woodpecker/api';
import { formatDuration, formatPercent, themeLabel } from '../woodpecker/util';
import type { NextPuzzle, Report, Run, WoodpeckerSet } from '../../shared/woodpecker';

export class WoodpeckerRunPage {
  readonly app: App;
  readonly me: Me;
  readonly runId: string;
  next?: NextPuzzle;
  session?: PuzzleSession;
  board?: Api;
  boardEl?: HTMLElement;
  timerEl?: HTMLElement;
  timer?: ReturnType<typeof setInterval>;
  startedAt = 0;
  promotion = 'q';
  feedback?: { kind: 'success' | 'danger' | 'info'; text: string };
  attemptSent = false;
  report?: Report;
  error?: string;

  constructor(app: App, me: Me, runId: string) {
    this.app = app;
    this.me = me;
    this.runId = runId;
    this.load();
  }

  redraw = () => this.app.redraw(this.render());

  load = async () => {
    try {
      this.next = await apiGet<NextPuzzle>(`/runs/${this.runId}/next`);
      if (this.next.done) await this.loadReport();
      else this.beginPuzzle();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.redraw();
  };

  loadReport = async () => {
    try {
      this.report = await apiGet<Report>(`/runs/${this.runId}/report`);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  };

  beginPuzzle = () => {
    const puzzle = this.next?.puzzle;
    if (!puzzle) return;
    this.session = new PuzzleSession(puzzle.fen, puzzle.moves);
    this.startedAt = Date.now();
    this.feedback = undefined;
    this.attemptSent = false;
    this.startTimer();
    this.syncBoard();
  };

  startTimer = () => {
    this.stopTimer();
    this.timer = setInterval(() => {
      if (this.timerEl && !this.attemptSent)
        this.timerEl.textContent = formatDuration(Date.now() - this.startedAt);
    }, 250);
  };

  stopTimer = () => {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  };

  boardConfig = (): Config => {
    const session = this.session!;
    return {
      fen: session.fen(),
      orientation: session.orientation(),
      turnColor: session.turn() === 'w' ? 'white' : 'black',
      movable: {
        color: session.turn() === 'w' ? 'white' : 'black',
        free: false,
        dests: session.dests() as Dests,
        events: { after: (orig, dest) => this.onMove(orig, dest) },
      },
      lastMove: session.lastMove ? [session.lastMove.orig as Key, session.lastMove.dest as Key] : undefined,
      animation: { enabled: true, duration: 200 },
      highlight: { lastMove: true, check: true },
      draggable: { enabled: true, showGhost: true },
    };
  };

  syncBoard = () => {
    if (!this.session) return;
    if (this.board) this.board.set(this.boardConfig());
    else if (this.boardEl) this.board = Chessground(this.boardEl, this.boardConfig());
  };

  onMove = (orig: Key, dest: Key) => {
    const session = this.session;
    if (!session || this.attemptSent) return;
    const promotion = session.needsPromotion(orig, dest) ? this.promotion : undefined;
    const result = session.play(orig, dest, promotion);
    if (result === 'illegal') {
      this.syncBoard();
      return;
    }
    if (result === 'wrong') {
      this.finishAttempt('failed');
      return;
    }
    this.syncBoard();
    if (result === 'solved') this.finishAttempt('solved');
  };

  finishAttempt = async (result: 'solved' | 'failed') => {
    const puzzle = this.next?.puzzle;
    if (this.attemptSent || !puzzle || !this.session) return;
    this.attemptSent = true;
    this.stopTimer();
    const durationMs = Math.min(Date.now() - this.startedAt, 60 * 60 * 1000);
    this.feedback =
      result === 'solved'
        ? { kind: 'success', text: `Solved in ${formatDuration(durationMs)}.` }
        : { kind: 'danger', text: 'Wrong move - puzzle failed for this round.' };
    this.board?.set({ movable: { color: undefined, dests: new Map() } });
    try {
      const run = await apiPost<Run>(`/runs/${this.runId}/attempts`, {
        puzzleId: puzzle.id,
        round: puzzle.round,
        durationMs,
        result,
        movesPlayed: this.session.userMovesPlayed,
        ...(result === 'failed' ? { failedAtMove: this.session.userMovesPlayed + 1 } : {}),
      });
      if (this.next) this.next.run = run;
    } catch (err) {
      this.feedback = { kind: 'danger', text: err instanceof Error ? err.message : String(err) };
    }
    this.redraw();
  };

  nextPuzzle = () => this.load();

  createFollowUp = async () => {
    const report = this.report;
    if (!report || !report.weaknesses.length) return;
    try {
      const data = await apiGet<{ set: WoodpeckerSet; runs: Run[] }>(`/sets/${report.setId}`);
      const set = await apiPost<WoodpeckerSet>('/sets', {
        name: `${data.set.name} - focus`,
        themes: report.weaknesses.slice(0, 3).map(w => w.theme),
        ratingMin: data.set.ratingMin,
        ratingMax: data.set.ratingMax,
        puzzleCount: data.set.puzzleCount,
        repetitions: data.set.repetitions,
      });
      page(`/endpoint/woodpecker/sets/${set.id}`);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.redraw();
    }
  };

  render = () =>
    layout(
      this.app,
      h('div', [
        this.renderHeader(),
        this.error ? h('div.alert.alert-danger', this.error) : undefined,
        this.next?.done ? this.renderReport() : this.renderPuzzle(),
      ]),
    );

  renderHeader = () => {
    const run = this.next?.run;
    if (!run) return h('h1.mt-5', 'Woodpecker run');
    const total = run.setSize * run.rounds;
    const done = run.solved + run.failed;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return h('div', [
      h('h1.mt-5', 'Woodpecker run'),
      h(
        'p.lead',
        `Round ${run.round} of ${run.rounds} · ${done} of ${total} puzzles · ${formatPercent(run.total ? run.solved / run.total : 0)} accuracy`,
      ),
      h(
        'div.progress.mb-4',
        { attrs: { style: 'height: 8px' } },
        h('div.progress-bar', { attrs: { style: `width: ${pct}%` } }),
      ),
    ]);
  };

  renderPuzzle = () => {
    const puzzle = this.next?.puzzle;
    return h('div.row', [
      h('div.col-md-6.mb-4', [
        h(
          'div.woodpecker-board',
          h('div.cg-wrap', {
            hook: {
              insert: vnode => {
                this.boardEl = vnode.elm as HTMLElement;
                if (this.session) this.board = Chessground(this.boardEl, this.boardConfig());
              },
              destroy: () => {
                this.stopTimer();
                this.board?.destroy();
                this.board = undefined;
                this.boardEl = undefined;
              },
            },
          }),
        ),
        this.renderPromotion(),
      ]),
      h('div.col-md-6', [
        h(
          'div.card.mb-3',
          h('div.card-body', [
            h('h3.card-title', puzzle ? `Puzzle ${puzzle.index} / ${puzzle.roundTotal}` : 'Loading...'),
            puzzle
              ? h('div.mb-3', [
                  h('span.badge.text-bg-secondary.me-1', `Rating ${puzzle.rating}`),
                  ...puzzle.themes.map(t => h('span.badge.text-bg-secondary.me-1', themeLabel(t))),
                ])
              : undefined,
            h('div.display-6.mb-3', {
              hook: {
                insert: vnode => {
                  this.timerEl = vnode.elm as HTMLElement;
                },
                destroy: () => {
                  this.timerEl = undefined;
                },
              },
            }),
            this.feedback
              ? h(`div.alert.alert-${this.feedback.kind}`, this.feedback.text)
              : h('p.text-body-secondary', 'Find the best move for the side to move.'),
          ]),
        ),
        this.feedback
          ? h('button.btn.btn-primary.btn-lg', { on: { click: this.nextPuzzle } }, 'Next puzzle')
          : undefined,
      ]),
    ]);
  };

  renderPromotion = () =>
    h('div.mt-2', [
      h('label.form-label', { attrs: { for: 'promotion' } }, 'Promotion piece'),
      h(
        'select#promotion.form-select.form-select-sm',
        {
          on: {
            change: (e: Event) => {
              this.promotion = (e.target as HTMLSelectElement).value;
            },
          },
        },
        [
          ['q', 'Queen'],
          ['r', 'Rook'],
          ['b', 'Bishop'],
          ['n', 'Knight'],
        ].map(([value, label]) => h('option', { attrs: { value, selected: value === 'q' } }, label)),
      ),
    ]);

  renderReport = () => {
    const report = this.report;
    if (!report) return h('div.m-5', h('div.spinner-border', { attrs: { role: 'status' } }));
    return h('div', [
      h('h2', 'Run complete'),
      h('div.row.mb-4', [
        statCard('Accuracy', formatPercent(report.accuracy)),
        statCard('Solved', `${report.solved}`),
        statCard('Failed', `${report.failed}`),
        statCard('Total time', formatDuration(report.totalMs)),
      ]),
      h('h3', 'Rounds'),
      table(
        ['Round', 'Puzzles', 'Accuracy', 'Avg time'],
        report.rounds.map(r => [
          String(r.round),
          String(r.attempts),
          formatPercent(r.accuracy),
          formatDuration(r.avgMs),
        ]),
      ),
      h('h3', 'Themes'),
      report.themes.length
        ? table(
            ['Theme', 'Attempts', 'Accuracy', 'Avg time'],
            report.themes.map(t => [
              themeLabel(t.theme),
              String(t.attempts),
              formatPercent(t.accuracy),
              formatDuration(t.avgMs),
            ]),
          )
        : h('p.text-body-secondary', 'No theme data yet.'),
      h('h3', 'Areas for improvement'),
      this.renderWeaknesses(),
      h(
        'a.btn.btn-outline-secondary',
        { attrs: href(`/endpoint/woodpecker/sets/${report.setId}`) },
        'Back to set',
      ),
    ]);
  };

  renderWeaknesses = () => {
    const report = this.report!;
    if (!report.weaknesses.length)
      return h('p.text-body-secondary', 'Not enough attempts per theme to rank weaknesses yet.');
    return h('div.mb-3', [
      h(
        'ol.list-group.mb-3',
        report.weaknesses
          .slice(0, 5)
          .map(w =>
            h('li.list-group-item.d-flex.justify-content-between', [
              themeLabel(w.theme),
              h('span.badge.text-bg-danger', w.score.toFixed(1)),
            ]),
          ),
      ),
      h(
        'button.btn.btn-success',
        { on: { click: this.createFollowUp } },
        'Create follow-up set from weakest themes',
      ),
    ]);
  };
}

const statCard = (label: string, value: string) =>
  h(
    'div.col-md-3.mb-2',
    h(
      'div.card.text-center',
      h('div.card-body', [h('div.display-6', value), h('div.text-body-secondary', label)]),
    ),
  );

const table = (headers: string[], rows: string[][]) =>
  h('table.table.table-sm.table-striped.mb-4', [
    h(
      'thead',
      h(
        'tr',
        headers.map(x => h('th', x)),
      ),
    ),
    h(
      'tbody',
      rows.map(row =>
        h(
          'tr',
          row.map(cell => h('td', cell)),
        ),
      ),
    ),
  ]);
