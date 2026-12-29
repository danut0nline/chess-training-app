import { h } from 'snabbdom';
import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Key } from '@lichess-org/chessground/types';
import type { App } from '../app';
import { apiFetch } from '../auth';
import { errorMessage } from '../util';
import { loadBoardSize } from '../board/size';
import { boardAppearanceStyle, loadBoardTheme, loadPieceSet } from '../board/themes';
import type {
  ChessComTrainerAnswerResponse,
  ChessComTrainerPosition,
  ChessComTrainerPositionResponse,
  ChessComTrainerRevealResponse,
} from '../../shared/chesscomAnalysis';
import { trainingBreadcrumbs } from '../view/breadcrumbs';
import layout from '../view/layout';
import { href } from '../view/util';

const exercises = [
  {
    title: 'Puzzle solving',
    description: 'Find the best moves in puzzles selected for your rating.',
    path: '/endpoint/solve',
  },
  {
    title: 'Blind tactics',
    description: 'Practice visualization with a frozen board and a live move list.',
    path: '/endpoint/blind',
  },
  {
    title: "Don't hang your pieces",
    description: 'Spot hanging and undefended pieces or find the move that wins material.',
    path: '/endpoint/hanging',
  },
  {
    title: 'Attacked pieces',
    description: 'Identify attacked pieces and how many times each is attacked.',
    path: '/endpoint/attacked-pieces',
  },
  {
    title: 'Endgame training',
    description: 'Play a generated endgame checked against the Syzygy tablebase.',
    path: '/endpoint/endgame',
  },
];

type PendingPromotion = { from: Key; to: Key };

export class Trainer360 {
  readonly app: App;
  private active = true;
  position?: ChessComTrainerPosition;
  loading = true;
  busy = false;
  solved = false;
  revealed?: ChessComTrainerRevealResponse;
  feedback?: { kind: 'success' | 'danger' | 'info'; text: string };
  error?: string;
  private chess?: Chess;
  private pendingPromotion?: PendingPromotion;
  private ground?: Api;
  private boardEl?: HTMLElement;
  private boardTheme = loadBoardTheme();
  private pieceSet = loadPieceSet();
  private boardSize = loadBoardSize();

  constructor(app: App) {
    this.app = app;
    void this.loadNext();
  }

  redraw = () => {
    if (this.active) this.app.redraw(this.render());
  };

  destroy = () => {
    this.active = false;
  };

  private loadNext = async () => {
    if (!this.active) return;
    this.loading = true;
    this.busy = false;
    this.position = undefined;
    this.chess = undefined;
    this.pendingPromotion = undefined;
    this.solved = false;
    this.revealed = undefined;
    this.error = undefined;
    this.feedback = undefined;
    this.redraw();
    try {
      const res = await apiFetch('/api/chesscom/trainer/random');
      const body = (await res.json().catch(() => ({}))) as ChessComTrainerPositionResponse & {
        error?: string;
      };
      if (!this.active) return;
      if (!res.ok) throw new Error(body.error || `Could not load a position (${res.status})`);
      this.position = body.position ?? undefined;
      this.chess = this.position ? new Chess(this.position.fen) : undefined;
    } catch (err) {
      if (!this.active) return;
      this.error = errorMessage(err);
    } finally {
      if (!this.active) return;
      this.loading = false;
      this.redraw();
      this.syncBoard();
    }
  };

  private legalDests = (): Map<Key, Key[]> => {
    const destinations = new Map<Key, Key[]>();
    for (const move of this.chess?.moves({ verbose: true }) ?? []) {
      const from = move.from as Key;
      const to = move.to as Key;
      const existing = destinations.get(from) ?? [];
      if (!existing.includes(to)) existing.push(to);
      destinations.set(from, existing);
    }
    return destinations;
  };

  private boardConfig = (): Config => {
    const chess = this.chess;
    const canMove = !!chess && !this.loading && !this.busy && !this.solved && !this.revealed;
    const turn = chess?.turn() === 'b' ? 'black' : 'white';
    return {
      fen: chess?.fen(),
      orientation: turn,
      turnColor: turn,
      movable: {
        free: false,
        color: canMove ? turn : undefined,
        dests: canMove ? this.legalDests() : new Map(),
        events: { after: (from, to) => this.onBoardMove(from, to) },
      },
      draggable: { enabled: canMove, showGhost: true },
      animation: { enabled: true, duration: 200 },
      highlight: { lastMove: true, check: true },
    };
  };

  private syncBoard = () => {
    if (!this.chess || !this.boardEl) return;
    const config = this.boardConfig();
    if (this.ground) this.ground.set(config);
    else this.ground = Chessground(this.boardEl, config);
  };

  private onBoardMove = (from: Key, to: Key) => {
    const chess = this.chess;
    if (!this.active || !chess || this.busy || this.solved || this.revealed) return;
    const matches = chess.moves({ verbose: true }).filter(move => move.from === from && move.to === to);
    if (matches.some(move => move.promotion)) {
      this.pendingPromotion = { from, to };
      this.redraw();
      this.syncBoard();
      return;
    }
    const move = matches[0];
    if (move) void this.submitMove(`${move.from}${move.to}`);
  };

  private submitMove = async (uci: string) => {
    const position = this.position;
    if (!this.active || !position || this.busy || this.solved || this.revealed) return;
    this.pendingPromotion = undefined;
    this.busy = true;
    this.feedback = undefined;
    this.syncBoard();
    this.redraw();
    try {
      const res = await apiFetch('/api/chesscom/trainer/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameId: position.gameId, ply: position.ply, move: uci }),
      });
      const body = (await res.json().catch(() => ({}))) as ChessComTrainerAnswerResponse & {
        error?: string;
      };
      if (!this.active) return;
      if (!res.ok) throw new Error(body.error || `Could not check the move (${res.status})`);
      if (body.correct) {
        this.solved = true;
        this.feedback = { kind: 'success', text: 'Correct! You found the engine’s best move.' };
      } else {
        this.feedback = { kind: 'danger', text: 'Not quite. Try another move or reveal the answer.' };
      }
    } catch (err) {
      if (!this.active) return;
      this.feedback = { kind: 'danger', text: errorMessage(err) };
    } finally {
      if (!this.active) return;
      this.busy = false;
      this.syncBoard();
      this.redraw();
    }
  };

  private choosePromotion = (piece: string) => {
    const pending = this.pendingPromotion;
    const chess = this.chess;
    if (!this.active || !pending || !chess || !['q', 'r', 'b', 'n'].includes(piece)) return;
    const move = chess
      .moves({ verbose: true })
      .find(
        candidate =>
          candidate.from === pending.from && candidate.to === pending.to && candidate.promotion === piece,
      );
    if (move) void this.submitMove(`${move.from}${move.to}${piece}`);
  };

  private reveal = async () => {
    const position = this.position;
    if (!this.active || !position || this.busy || this.revealed) return;
    this.busy = true;
    this.pendingPromotion = undefined;
    this.syncBoard();
    this.redraw();
    try {
      const res = await apiFetch('/api/chesscom/trainer/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameId: position.gameId, ply: position.ply }),
      });
      const body = (await res.json().catch(() => ({}))) as ChessComTrainerRevealResponse & {
        error?: string;
      };
      if (!this.active) return;
      if (!res.ok || !body.uci || !body.san)
        throw new Error(body.error || `Could not reveal the answer (${res.status})`);
      this.revealed = body;
      this.feedback = { kind: 'info', text: `Best move: ${body.san} (${body.uci}).` };
    } catch (err) {
      if (!this.active) return;
      this.feedback = { kind: 'danger', text: errorMessage(err) };
    } finally {
      if (!this.active) return;
      this.busy = false;
      this.syncBoard();
      this.redraw();
    }
  };

  private renderBoard = () => {
    if (!this.position) return undefined;
    return h(
      'div.trainer-360-board.woodpecker-board.position-relative',
      {
        attrs: {
          style: `width: ${this.boardSize}px; max-width: 100%; ${boardAppearanceStyle(this.boardTheme, this.pieceSet)};`,
          'data-board': this.boardTheme,
          'data-piece-set': this.pieceSet,
        },
      },
      [
        h('div.cg-wrap', {
          hook: {
            insert: vnode => {
              this.boardEl = vnode.elm as HTMLElement;
              this.ground = undefined;
              this.syncBoard();
            },
            destroy: () => {
              this.ground?.destroy();
              this.ground = undefined;
              this.boardEl = undefined;
            },
          },
        }),
      ],
    );
  };

  render = () =>
    layout(
      this.app,
      h('main.trainer-360', { hook: { destroy: this.destroy } }, [
        trainingBreadcrumbs([{ label: 'Home', path: '/' }, { label: '360 Trainer' }]),
        h('header.training-room-header', [
          h('h1', '360 Trainer'),
          h(
            'p.lead',
            'Practice a random position from your analyzed games. For a structured daily routine, use the Daily plan.',
          ),
          h('p', [h('a', { attrs: href('/endpoint/daily-plan') }, 'Open Daily plan')]),
          h(
            'p.text-body-secondary',
            'Positions can be tactical or quiet. Your answer is checked privately on the server.',
          ),
        ]),
        h('section.trainer-360-drill.card', [
          h('div.card-body', [
            h('h2.h4', 'Find the best move'),
            this.loading
              ? h('p.text-body-secondary', 'Loading a position from your analyzed games…')
              : this.error
                ? h('div.alert.alert-danger', this.error)
                : !this.position
                  ? h('div.alert.alert-info', [
                      'No eligible analyzed positions found. Import a game and run its engine analysis to start training.',
                    ])
                  : h('div.trainer-360-play', [
                      h(
                        'p',
                        `${this.position.sideToMove === 'w' ? 'White' : 'Black'} to move. Find the engine’s best move.`,
                      ),
                      this.renderBoard(),
                      this.pendingPromotion
                        ? h('div.trainer-360-promotions', [
                            h('span.me-2', 'Promote to:'),
                            ...[
                              ['q', 'Queen'],
                              ['r', 'Rook'],
                              ['b', 'Bishop'],
                              ['n', 'Knight'],
                            ].map(([piece, label]) =>
                              h(
                                'button.btn.btn-outline-primary.btn-sm.me-2',
                                {
                                  attrs: { type: 'button', 'aria-label': label },
                                  on: { click: () => this.choosePromotion(piece!) },
                                },
                                label,
                              ),
                            ),
                          ])
                        : undefined,
                      this.feedback
                        ? h(`div.alert.alert-${this.feedback.kind}.py-2`, this.feedback.text)
                        : undefined,
                      h('div.trainer-360-controls', [
                        !this.solved && !this.revealed
                          ? h(
                              'button.btn.btn-outline-secondary',
                              {
                                attrs: { type: 'button', disabled: this.busy },
                                on: { click: () => void this.reveal() },
                              },
                              this.busy ? 'Checking…' : 'Reveal answer',
                            )
                          : undefined,
                        h(
                          'button.btn.btn-primary',
                          {
                            attrs: { type: 'button', disabled: this.loading || this.busy },
                            on: { click: () => void this.loadNext() },
                          },
                          this.solved || this.revealed ? 'Continue to another position' : 'Skip position',
                        ),
                      ]),
                    ]),
          ]),
        ]),
        h('section.training-room-section.mt-4', [
          h('h2.h4', 'More training'),
          h(
            'ol.training-room-grid.trainer-360-list',
            exercises.map((exercise, index) =>
              h('li', [
                h('a.training-room-card', { attrs: href(exercise.path) }, [
                  h('span', `Exercise ${index + 1}`),
                  h('strong', exercise.title),
                  h('span', exercise.description),
                  h('span.trainer-360-action', `Open ${exercise.title}`),
                ]),
              ]),
            ),
          ),
        ]),
      ]),
    );
}
