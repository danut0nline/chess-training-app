import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { h, type VNode } from 'snabbdom';
import page from 'page';
import type { RepertoireColor } from '../../shared/repertoire';
import type { DailyPlanOpeningNext } from '../../shared/dailyPlan';
import type {
  OpeningHint,
  OpeningNext,
  OpeningProcessingStatus,
  OpeningResult,
  OpeningSource,
  OpeningTask,
} from '../../shared/repertoireTraining';
import type { App } from '../app';
import { boardAppearanceStyle, loadBoardTheme, loadPieceSet } from '../board/themes';
import { openingProcessingStatus, openingRequest } from '../repertoire/api';
import { apiGet as dailyPlanGet, apiPost as dailyPlanPost } from '../dailyPlan/api';
import { breadcrumbs } from '../view/breadcrumbs';
import layout from '../view/layout';
import { href } from '../view/util';

function noteText(note: string): Array<string | VNode> {
  return note.split(/(https?:\/\/[^\s<>"']+)/gi).map(part => {
    try {
      const url = new URL(part);
      if (url.protocol === 'https:' || url.protocol === 'http:')
        return h('a', { attrs: { href: url.href, target: '_blank', rel: 'noopener noreferrer' } }, part);
    } catch {
      // Text that is not a URL remains text.
    }
    return part;
  });
}

export class RepertoireRunPage {
  readonly app: App;
  readonly controller = new AbortController();
  color: RepertoireColor = 'white';
  task?: OpeningTask;
  chess?: Chess;
  board?: Api;
  boardElement?: HTMLElement;
  hint?: OpeningHint;
  result?: OpeningResult;
  error = '';
  busy = false;
  started = false;
  done = false;
  pendingUci?: string;
  promotion?: { from: string; to: string };
  unresolved: OpeningSource[] = [];
  processingStatus?: OpeningProcessingStatus;
  processingWarning = '';
  statusError = '';
  statusRequest = 0;
  dailyPlanDate?: string;
  dailyPlanSessionId?: string;
  dailyOpeningTaskId?: string;

  constructor(app: App, dailyPlanDate?: string, dailyPlanSessionId?: string) {
    this.app = app;
    this.dailyPlanDate = dailyPlanDate;
    this.dailyPlanSessionId = dailyPlanSessionId;
    this.started = !!dailyPlanDate;
    if (dailyPlanDate) void this.next();
  }

  redraw = () => {
    if (!this.controller.signal.aborted) this.app.redraw(this.render());
  };

  boardConfig = (): Config => {
    const chess = this.chess!;
    const canMove = !this.busy && !this.result && !this.pendingUci && !this.promotion && !this.error;
    const dests: Dests = new Map();
    if (canMove)
      for (const move of chess.moves({ verbose: true })) {
        const values = dests.get(move.from) ?? [];
        if (!values.includes(move.to)) values.push(move.to);
        dests.set(move.from, values);
      }
    return {
      fen: chess.fen(),
      orientation: this.color,
      turnColor: chess.turn() === 'w' ? 'white' : 'black',
      movable: {
        free: false,
        color: canMove ? this.color : undefined,
        dests,
        events: { after: (from, to) => this.move(from, to) },
      },
      draggable: { enabled: canMove, showGhost: true },
    };
  };

  syncBoard = () => {
    if (this.chess && this.board) this.board.set(this.boardConfig());
  };

  loadStatus = async () => {
    const request = ++this.statusRequest;
    try {
      const status = await openingProcessingStatus(this.controller.signal);
      if (this.controller.signal.aborted || request !== this.statusRequest) return;
      this.processingStatus = status;
      this.statusError = '';
    } catch {
      if (this.controller.signal.aborted || request !== this.statusRequest) return;
      this.statusError = 'Could not load game processing status.';
    }
    this.redraw();
  };

  next = async () => {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.hint = undefined;
    this.result = undefined;
    this.pendingUci = undefined;
    this.promotion = undefined;
    if (this.dailyPlanDate) this.dailyOpeningTaskId = undefined;
    this.syncBoard();
    this.redraw();
    try {
      let task: OpeningTask | null;
      if (this.dailyPlanDate) {
        const query = new URLSearchParams({ date: this.dailyPlanDate });
        if (this.dailyPlanSessionId) query.set('sessionId', this.dailyPlanSessionId);
        const next = await dailyPlanGet<DailyPlanOpeningNext>(`/openings/next?${query.toString()}`);
        if (next.openingRecovery) {
          this.dailyOpeningTaskId = next.openingRecovery.taskId;
          throw new Error(next.openingRecovery.error);
        }
        task = next.task;
        this.dailyOpeningTaskId = next.task?.taskId;
        this.unresolved = next.unresolved ?? [];
        this.processingWarning = next.error ?? next.processingWarning ?? '';
        if (!task) {
          page('/endpoint/daily-plan/run');
          return;
        }
      } else {
        const next = await openingRequest<OpeningNext>(
          '/next',
          { color: this.color },
          this.controller.signal,
        );
        task = next.task;
        this.unresolved = next.unresolved;
        this.processingWarning = next.processingWarning ?? '';
      }
      if (this.controller.signal.aborted) return;
      this.task = task ?? undefined;
      this.done = !task;
      if (task) this.color = task.color;
      this.chess = task ? new Chess(task.fen) : undefined;
      this.syncBoard();
    } catch (error) {
      if (this.controller.signal.aborted) return;
      this.error = error instanceof Error ? error.message : 'Could not load a decision.';
    }
    this.busy = false;
    this.syncBoard();
    this.redraw();
    void this.loadStatus();
  };

  start = (color: RepertoireColor) => {
    this.color = color;
    this.started = true;
    void this.next();
  };

  move = (from: Key, to: Key) => {
    if (!this.chess || this.busy || this.result || this.pendingUci || this.error) return;
    const candidates = this.chess.moves({ verbose: true }).filter(m => m.from === from && m.to === to);
    if (!candidates.length) {
      this.syncBoard();
      return;
    }
    if (candidates.some(m => m.promotion)) {
      this.promotion = { from, to };
      this.syncBoard();
      this.redraw();
      return;
    }
    this.pendingUci = `${from}${to}`;
    void this.submit();
  };

  submit = async () => {
    if (!this.task || !this.pendingUci || this.busy) return;
    this.busy = true;
    this.error = '';
    this.syncBoard();
    this.redraw();
    try {
      this.result = this.dailyPlanDate
        ? (
            await dailyPlanPost<{ result: OpeningResult }>(
              `/openings/${encodeURIComponent(this.task.attemptId)}/attempt`,
              {
                date: this.dailyPlanDate,
                ...(this.dailyPlanSessionId ? { sessionId: this.dailyPlanSessionId } : {}),
                uci: this.pendingUci,
              },
            )
          ).result
        : await openingRequest<OpeningResult>(
            `/${this.task.attemptId}/attempt`,
            { uci: this.pendingUci },
            this.controller.signal,
          );
      if (this.controller.signal.aborted) return;
      this.chess = new Chess(this.result.fen);
      this.pendingUci = undefined;
    } catch (error) {
      if (this.controller.signal.aborted) return;
      this.error = error instanceof Error ? error.message : 'Could not save your move.';
    }
    this.busy = false;
    this.syncBoard();
    this.redraw();
  };

  showHint = async () => {
    if (!this.task || this.busy || this.result || this.pendingUci) return;
    this.busy = true;
    this.syncBoard();
    this.redraw();
    try {
      this.hint = this.dailyPlanDate
        ? await dailyPlanPost<OpeningHint>(`/openings/${encodeURIComponent(this.task.attemptId)}/hint`, {
            date: this.dailyPlanDate,
            ...(this.dailyPlanSessionId ? { sessionId: this.dailyPlanSessionId } : {}),
          })
        : await openingRequest<OpeningHint>(`/${this.task.attemptId}/hint`, {}, this.controller.signal);
    } catch (error) {
      if (this.controller.signal.aborted) return;
      this.error = error instanceof Error ? error.message : 'Could not load the hint.';
    }
    this.busy = false;
    this.syncBoard();
    this.redraw();
  };

  notes = (value: OpeningHint): VNode =>
    h(
      'ul',
      value.moves.map(move =>
        h('li', [h('strong', move.san), ...move.notes.map(note => h('p.mb-1', noteText(note)))]),
      ),
    );

  sources = (sources: OpeningSource[]): VNode =>
    h(
      'ul',
      sources.map(source =>
        h('li', [
          source.kind === 'mistake'
            ? 'Analyzed game mistake'
            : source.kind === 'off_repertoire'
              ? 'Game move outside the repertoire'
              : 'Missing opponent reply',
          ...(source.ply ? [` at ply ${source.ply}`] : []),
          ...(source.classification ? [` (${source.classification})`] : []),
          ...(source.gameUrl
            ? [
                ' — ',
                h(
                  'a',
                  { attrs: { href: source.gameUrl, target: '_blank', rel: 'noopener noreferrer' } },
                  'Open source game',
                ),
              ]
            : [` — game ${source.gameId}`]),
        ]),
      ),
    );

  refreshDailyOpening = async () => {
    if (!this.dailyPlanDate || !this.dailyOpeningTaskId || this.busy) return;
    this.busy = true;
    this.error = '';
    this.redraw();
    try {
      const result = await dailyPlanPost<{ refreshed?: boolean; skipped?: boolean; error?: string }>(
        '/openings/refresh',
        {
          date: this.dailyPlanDate,
          taskId: this.dailyOpeningTaskId,
          ...(this.dailyPlanSessionId ? { sessionId: this.dailyPlanSessionId } : {}),
        },
      );
      if (!result.refreshed && !result.skipped)
        throw new Error(result.error ?? 'Opening refresh did not complete.');
      page('/endpoint/daily-plan/run');
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not refresh this opening.';
      this.busy = false;
      this.redraw();
    }
  };

  skipDailyOpening = async () => {
    if (!this.dailyPlanDate || !this.dailyOpeningTaskId || this.busy) return;
    this.busy = true;
    this.error = '';
    this.redraw();
    try {
      const result = await dailyPlanPost<{ skipped?: boolean }>('/openings/skip', {
        date: this.dailyPlanDate,
        taskId: this.dailyOpeningTaskId,
        ...(this.dailyPlanSessionId ? { sessionId: this.dailyPlanSessionId } : {}),
      });
      if (!result.skipped) throw new Error('Opening skip did not complete.');
      page('/endpoint/daily-plan/run');
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not skip this opening.';
      this.busy = false;
      this.redraw();
    }
  };

  renderBoard = (): VNode =>
    h(
      'div.position-relative.woodpecker-board',
      {
        attrs: {
          style: `width: 480px; max-width: 100%; ${boardAppearanceStyle(loadBoardTheme(), loadPieceSet())};`,
        },
      },
      [
        h('div.cg-wrap', {
          hook: {
            insert: vnode => {
              this.boardElement = vnode.elm as HTMLElement;
              if (this.chess) this.board = Chessground(this.boardElement, this.boardConfig());
            },
            destroy: () => {
              this.board?.destroy();
              this.board = undefined;
              this.boardElement = undefined;
            },
          },
        }),
      ],
    );

  render = (): VNode =>
    layout(
      this.app,
      h('main', { hook: { insert: () => void this.loadStatus(), destroy: () => this.controller.abort() } }, [
        breadcrumbs([
          { label: 'Home', path: '/' },
          { label: 'Training Room', path: '/endpoint/training-room' },
          { label: 'Opening repertoire', path: '/endpoint/repertoire' },
          { label: 'Opening training' },
        ]),
        h('h1', 'Opening training'),
        h(
          'a.btn.btn-outline-secondary.mb-3',
          { attrs: href(this.dailyPlanDate ? '/endpoint/daily-plan/run' : '/endpoint/repertoire') },
          this.dailyPlanDate ? 'Back to daily plan' : 'Exit',
        ),
        ...(this.processingWarning ? [h('p.alert.alert-warning', this.processingWarning)] : []),
        ...(this.statusError ? [h('p.alert.alert-warning', this.statusError)] : []),
        ...(this.processingStatus
          ? [
              h(
                'p',
                `Game processing: ${this.processingStatus.pending} pending, ${this.processingStatus.ineligible} ineligible.`,
              ),
              ...(this.processingStatus.games.some(game => game.error) ||
              this.processingStatus.ineligibleGames.length
                ? [
                    h('details.mb-3', [
                      h('summary', 'Processing failures and ineligible games'),
                      h('ul', [
                        ...this.processingStatus.games
                          .filter(game => game.error)
                          .map(game => h('li', `Failed, pending retry — ${game.game_id}: ${game.error}`)),
                        ...this.processingStatus.ineligibleGames.map(game =>
                          h('li', `Ineligible — ${game.game_id}: ${game.error ?? 'No reason available.'}`),
                        ),
                      ]),
                    ]),
                  ]
                : []),
            ]
          : []),
        ...(!this.started
          ? [
              h('p', 'Practice game mistakes first, then due reviews and new study decisions.'),
              h(
                'button.btn.btn-primary.me-2',
                { attrs: { type: 'button' }, on: { click: () => this.start('white') } },
                'Train White',
              ),
              h(
                'button.btn.btn-outline-primary',
                { attrs: { type: 'button' }, on: { click: () => this.start('black') } },
                'Train Black',
              ),
            ]
          : []),
        ...(this.error
          ? [
              h('p.alert.alert-warning', { attrs: { role: 'alert' } }, this.error),
              h(
                'button.btn.btn-outline-primary.me-2',
                {
                  attrs: { type: 'button', disabled: this.busy },
                  on: { click: () => (this.pendingUci ? void this.submit() : void this.next()) },
                },
                this.pendingUci ? 'Retry saving move' : 'Retry',
              ),
              h(
                'button.btn.btn-outline-secondary',
                { attrs: { type: 'button', disabled: this.busy }, on: { click: () => void this.next() } },
                'Refresh decision',
              ),
              ...(this.dailyPlanDate && this.dailyOpeningTaskId
                ? [
                    h(
                      'button.btn.btn-outline-primary.ms-2',
                      {
                        attrs: { type: 'button', disabled: this.busy },
                        on: { click: this.refreshDailyOpening },
                      },
                      'Refresh stale opening',
                    ),
                    h(
                      'button.btn.btn-outline-danger.ms-2',
                      {
                        attrs: { type: 'button', disabled: this.busy },
                        on: { click: this.skipDailyOpening },
                      },
                      'Skip unavailable opening',
                    ),
                  ]
                : []),
            ]
          : []),
        ...(this.busy ? [h('p', 'Loading…')] : []),
        ...(this.done
          ? [h('p.alert.alert-info', 'No more decisions are due or unstudied for this color.')]
          : []),
        ...(this.done && this.unresolved.length
          ? [
              h('h2.h5', 'Unresolved game positions'),
              h(
                'p',
                'These positions have no current trainable study decision. Review the source game and repair the study first.',
              ),
              this.sources(this.unresolved),
            ]
          : []),
        ...(this.task && this.chess
          ? [
              h('p', `${this.color} · ${this.task.priority} · ${this.task.remaining} remaining`),
              ...(this.task.sources.length
                ? [
                    h('h2.h5', 'Source games'),
                    this.sources(this.task.sources),
                    h(
                      'p',
                      h(
                        'a',
                        { attrs: href('/endpoint/repertoire') },
                        'Review publication history and guarded undo',
                      ),
                    ),
                  ]
                : []),
              this.renderBoard(),
              ...(this.promotion
                ? [
                    h('p', 'Choose promotion:'),
                    ...['q', 'r', 'b', 'n'].map(piece =>
                      h(
                        'button.btn.btn-outline-secondary.me-1',
                        {
                          attrs: { type: 'button' },
                          on: {
                            click: () => {
                              this.pendingUci = `${this.promotion!.from}${this.promotion!.to}${piece}`;
                              this.promotion = undefined;
                              void this.submit();
                            },
                          },
                        },
                        { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[piece],
                      ),
                    ),
                  ]
                : []),
              ...(!this.result
                ? [
                    h(
                      'button.btn.btn-outline-primary.mt-3',
                      {
                        attrs: { type: 'button', disabled: this.busy || !!this.pendingUci },
                        on: { click: () => void this.showHint() },
                      },
                      'Show hint',
                    ),
                    ...(this.hint ? [this.notes(this.hint)] : []),
                  ]
                : [
                    h(
                      'p.alert.mt-3',
                      this.result.outcome === 'correct'
                        ? `Saved repertoire move.${this.result.usedHint ? ' Hint used.' : ''}`
                        : this.result.outcome === 'game-mistake'
                          ? 'This move matches an engine-identified mistake from an analyzed game.'
                          : 'This legal move is outside your saved repertoire; it is not necessarily a chess mistake.',
                    ),
                    ...(this.result.opponentSan
                      ? [h('p', `Opponent replied ${this.result.opponentSan}.`)]
                      : []),
                    ...(this.result.moves.length ? [this.notes(this.result)] : []),
                    h(
                      'button.btn.btn-primary',
                      {
                        attrs: { type: 'button', disabled: this.busy },
                        on: {
                          click: () =>
                            this.dailyPlanDate ? page('/endpoint/daily-plan/run') : void this.next(),
                        },
                      },
                      this.dailyPlanDate ? 'Continue daily plan' : 'Next decision',
                    ),
                  ]),
              h(
                'p.mt-3',
                h(
                  'a',
                  {
                    attrs: {
                      href: `https://lichess.org/study/${this.task.studyId}/${this.task.chapterId}`,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                    },
                  },
                  'Open current study',
                ),
              ),
            ]
          : []),
      ]),
    );
}
