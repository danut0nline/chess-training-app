import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { h } from 'snabbdom';
import type { EndgameChallenge, EndgamePositionEvaluation, SyzygyWdl } from '../../shared/endgame';
import { EndgameApiError, evaluateEndgamePosition, fetchEndgameChallenge } from '../endgame/api';
import { boardAppearanceStyle } from '../board/themes';
import { playBoardSound, setSoundEnabled } from '../board/sounds';
import type { App } from '../app';
import layout from '../view/layout';
import { breadcrumbs } from '../view/breadcrumbs';
import { turnIndicator } from '../view/turnIndicator';
import { href } from '../view/util';
import { BoardSettingsCore } from './boardSettings';

type PendingStep = 'user' | 'opponent' | undefined;
type ChallengeResult = { kind: 'solved' | 'failed' | 'abandoned'; message: string };

const PROMOTIONS = [
  { piece: 'q', label: 'Queen' },
  { piece: 'r', label: 'Rook' },
  { piece: 'b', label: 'Bishop' },
  { piece: 'n', label: 'Knight' },
] as const;

const negateWdl = (wdl: SyzygyWdl): SyzygyWdl => -wdl as SyzygyWdl;

const uciOf = (move: { from: string; to: string; promotion?: string }): string =>
  `${move.from}${move.to}${move.promotion ?? ''}`;

export class EndgameRunPage extends BoardSettingsCore {
  readonly app: App;
  readonly challengeId: string;
  challenge?: EndgameChallenge;
  chess?: Chess;
  board?: Api;
  boardEl?: HTMLElement;
  rootEvaluation?: EndgamePositionEvaluation;
  positionEvaluation?: EndgamePositionEvaluation;
  orientation: 'white' | 'black' = 'white';
  loading = true;
  busy = false;
  error?: string;
  feedback?: { kind: 'info' | 'success' | 'danger'; text: string };
  result?: ChallengeResult;
  pendingStep: PendingStep;
  pendingPromotion?: { from: string; to: string };
  isActive = true;

  constructor(app: App, challengeId: string) {
    super();
    this.app = app;
    this.challengeId = challengeId;
    setSoundEnabled(this.soundOn);
    void this.load();
  }

  redraw = () => {
    if (this.isActive) this.app.redraw(this.render());
  };

  destroy = () => {
    this.isActive = false;
    this.stopBoardResize();
  };

  load = async () => {
    this.loading = true;
    this.error = undefined;
    this.redraw();
    try {
      const challenge = await fetchEndgameChallenge(this.challengeId);
      if (!this.isActive) return;
      this.challenge = challenge;
      this.orientation = challenge.sideToTrain;
      const game = new Chess(challenge.normalizedFen);
      this.chess = game;
      if (!this.finishIfTerminal(game)) {
        this.pendingStep = 'user';
        const evaluation = await evaluateEndgamePosition(game.fen());
        if (!this.isActive || this.chess !== game) return;
        if (evaluation.wdl !== challenge.tablebase.wdl || evaluation.dtz !== challenge.tablebase.dtz) {
          throw new EndgameApiError(
            'challenge-mismatch',
            'The saved challenge no longer matches the current Syzygy tablebase result. Please restart from Endgame training.',
          );
        }
        this.rootEvaluation = evaluation;
        this.acceptUserEvaluation(game, evaluation);
      }
    } catch (error) {
      if (!this.isActive) return;
      this.error = this.errorText(error);
    }
    if (!this.isActive) return;
    this.loading = false;
    this.redraw();
  };

  legalDests = (): Dests => {
    const destinations: Dests = new Map();
    for (const move of this.chess?.moves({ verbose: true }) ?? []) {
      const list = destinations.get(move.from) ?? [];
      if (!list.includes(move.to)) list.push(move.to);
      destinations.set(move.from, list);
    }
    return destinations;
  };

  boardConfig = (): Config => {
    const game = this.chess!;
    const userTurn = game.turn() === (this.challenge?.sideToTrain === 'white' ? 'w' : 'b');
    const canMove = userTurn && !this.busy && !this.pendingStep && !this.result && !this.error;
    const history = game.history({ verbose: true });
    const lastMove = history.at(-1);
    return {
      fen: game.fen(),
      orientation: this.orientation,
      turnColor: game.turn() === 'w' ? 'white' : 'black',
      lastMove: lastMove ? [lastMove.from as Key, lastMove.to as Key] : undefined,
      movable: {
        free: false,
        color: canMove ? this.orientation : undefined,
        dests: canMove ? this.legalDests() : new Map(),
        events: { after: (from, to) => this.onMove(from, to) },
      },
      draggable: { enabled: canMove, showGhost: true },
      animation: { enabled: true, duration: 200 },
      highlight: { lastMove: true, check: true },
    };
  };

  syncBoard = () => {
    if (!this.chess) return;
    if (this.board) this.board.set(this.boardConfig());
    else if (this.boardEl) this.board = Chessground(this.boardEl, this.boardConfig());
  };

  onMove = (from: Key, to: Key) => {
    const game = this.chess;
    if (!game || this.busy || this.pendingStep || this.pendingPromotion || this.result || this.error) return;
    if (game.turn() !== (this.challenge?.sideToTrain === 'white' ? 'w' : 'b')) return;

    const needsPromotion = game
      .moves({ verbose: true })
      .some(move => move.from === from && move.to === to && move.promotion);
    if (needsPromotion) {
      this.pendingPromotion = { from, to };
      this.syncBoard();
      this.redraw();
      return;
    }
    this.applyUserMove(game, from, to);
  };

  choosePromotion = (piece: string) => {
    const pending = this.pendingPromotion;
    const game = this.chess;
    if (!pending || !game || !PROMOTIONS.some(choice => choice.piece === piece)) return;
    this.pendingPromotion = undefined;
    this.redraw();
    this.applyUserMove(game, pending.from, pending.to, piece);
  };

  cancelPromotion = () => {
    this.pendingPromotion = undefined;
    this.syncBoard();
    this.redraw();
  };

  applyUserMove = (game: Chess, from: string, to: string, promotion?: string) => {
    if (game !== this.chess || this.busy || this.result) return;
    let move;
    try {
      move = game.move({ from, to, ...(promotion ? { promotion } : {}) });
    } catch {
      this.syncBoard();
      return;
    }
    if (!move) {
      this.syncBoard();
      return;
    }
    this.feedback = undefined;
    this.error = undefined;
    playBoardSound(move.captured ? 'capture' : 'move');
    if (this.finishIfTerminal(game)) return;
    this.pendingStep = 'opponent';
    this.syncBoard();
    this.redraw();
    void this.retryTablebase();
  };

  retryTablebase = async () => {
    const game = this.chess;
    const step = this.pendingStep;
    if (!game || !step || this.busy || this.result) return;
    this.busy = true;
    this.error = undefined;
    this.syncBoard();
    this.redraw();
    try {
      if (step === 'opponent') await this.playOpponentMove(game);
      else await this.loadUserEvaluation(game);
    } catch (error) {
      if (this.isActive && this.chess === game) this.error = this.errorText(error);
    }
    if (!this.isActive || this.chess !== game) return;
    this.busy = false;
    this.syncBoard();
    this.redraw();
  };

  playOpponentMove = async (game: Chess) => {
    const evaluation = await evaluateEndgamePosition(game.fen());
    if (!this.isActive || this.chess !== game) return;
    const userWdl = negateWdl(evaluation.wdl);
    if (!this.objectiveStillPossible(userWdl)) {
      this.pendingStep = undefined;
      this.result = {
        kind: 'failed',
        message: 'Syzygy confirms the selected objective is no longer achievable from this position.',
      };
      this.feedback = { kind: 'danger', text: this.result.message };
      this.syncBoard();
      return;
    }

    const bestMove = evaluation.bestMove;
    if (!bestMove || !game.moves({ verbose: true }).some(move => uciOf(move) === bestMove.uci)) {
      throw new EndgameApiError(
        'invalid-tablebase-move',
        'Syzygy did not return a legal opponent move for this position. No fallback engine was used.',
      );
    }
    const move = game.move(
      {
        from: bestMove.uci.slice(0, 2),
        to: bestMove.uci.slice(2, 4),
        ...(bestMove.uci.length === 5 ? { promotion: bestMove.uci[4] } : {}),
      },
      { strict: true },
    );
    if (!move) {
      throw new EndgameApiError(
        'invalid-tablebase-move',
        'The Syzygy opponent move could not be applied legally. No fallback engine was used.',
      );
    }
    playBoardSound(move.captured ? 'capture' : 'move');
    this.pendingStep = 'user';
    this.syncBoard();
    if (this.finishIfTerminal(game)) return;

    await this.loadUserEvaluation(game);
  };

  loadUserEvaluation = async (game: Chess) => {
    const evaluation = await evaluateEndgamePosition(game.fen());
    if (!this.isActive || this.chess !== game) return;
    if (!this.rootEvaluation && game.history().length === 0 && this.challenge) {
      if (
        evaluation.wdl !== this.challenge.tablebase.wdl ||
        evaluation.dtz !== this.challenge.tablebase.dtz
      ) {
        throw new EndgameApiError(
          'challenge-mismatch',
          'The saved challenge no longer matches the current Syzygy tablebase result. Please restart from Endgame training.',
        );
      }
      this.rootEvaluation = evaluation;
    }
    this.acceptUserEvaluation(game, evaluation);
  };

  acceptUserEvaluation = (game: Chess, evaluation: EndgamePositionEvaluation) => {
    if (game.turn() !== (this.challenge?.sideToTrain === 'white' ? 'w' : 'b')) {
      throw new EndgameApiError(
        'invalid-turn',
        'The board turn no longer matches the selected training side.',
      );
    }
    if (!this.objectiveStillPossible(evaluation.wdl)) {
      this.pendingStep = undefined;
      this.result = {
        kind: 'failed',
        message: 'Syzygy confirms the selected objective is no longer achievable from this position.',
      };
      this.feedback = { kind: 'danger', text: this.result.message };
      this.syncBoard();
      return;
    }
    if (game.moves().length > 0 && !evaluation.bestMove) {
      throw new EndgameApiError(
        'invalid-tablebase-result',
        'Syzygy did not return a best move for a position with legal moves.',
      );
    }
    this.positionEvaluation = evaluation;
    this.pendingStep = undefined;
    this.feedback = undefined;
    this.syncBoard();
  };

  objectiveStillPossible = (userWdl: SyzygyWdl): boolean => {
    if (this.challenge?.objective === 'win') return userWdl === 2;
    return userWdl >= -1;
  };

  finishIfTerminal = (game: Chess): boolean => {
    if (!game.isGameOver()) return false;
    this.pendingStep = undefined;
    this.positionEvaluation = undefined;
    if (game.isCheckmate()) {
      const winner = game.turn() === 'w' ? 'black' : 'white';
      const won = winner === this.challenge?.sideToTrain;
      this.result = {
        kind: won ? 'solved' : 'failed',
        message: won ? 'Checkmate — objective achieved!' : 'Checkmate — the opponent won this game.',
      };
    } else {
      const drew = game.isDraw();
      const objective = this.challenge?.objective;
      const success = drew && objective === 'draw';
      this.result = {
        kind: success ? 'solved' : 'failed',
        message: drew
          ? objective === 'draw'
            ? 'The game is drawn — objective achieved!'
            : 'The game is drawn, but this challenge requires a win.'
          : 'The game has ended before the selected objective was achieved.',
      };
    }
    this.feedback = {
      kind: this.result.kind === 'solved' ? 'success' : 'danger',
      text: this.result.message,
    };
    this.syncBoard();
    return true;
  };

  revealBestMove = () => {
    const game = this.chess;
    const bestMove = this.positionEvaluation?.bestMove;
    if (!game || !bestMove || this.busy || this.pendingStep || this.result) return;
    const legal = game.moves({ verbose: true }).find(move => uciOf(move) === bestMove.uci);
    if (!legal) {
      this.error = 'The Syzygy best move did not match a legal move in the current position.';
      this.redraw();
      return;
    }
    this.feedback = { kind: 'info', text: `Syzygy best move: ${legal.san}` };
    this.redraw();
  };

  restart = () => {
    const challenge = this.challenge;
    const evaluation = this.rootEvaluation;
    if (!challenge || !evaluation || this.busy) return;
    const game = new Chess(challenge.normalizedFen);
    this.chess = game;
    this.error = undefined;
    this.result = undefined;
    this.feedback = undefined;
    this.pendingStep = undefined;
    this.pendingPromotion = undefined;
    this.positionEvaluation = evaluation;
    this.syncBoard();
    this.redraw();
  };

  giveUp = () => {
    if (this.busy || this.result || !this.challenge) return;
    this.pendingStep = undefined;
    this.pendingPromotion = undefined;
    this.result = { kind: 'abandoned', message: 'Challenge abandoned.' };
    this.feedback = { kind: 'info', text: this.result.message };
    this.syncBoard();
    this.redraw();
  };

  errorText = (error: unknown): string =>
    error instanceof EndgameApiError
      ? error.message
      : error instanceof Error
        ? `The Syzygy tablebase request failed: ${error.message}. Please retry; no other engine was used.`
        : 'The Syzygy tablebase request failed. Please retry; no other engine was used.';

  renderBoard = () => {
    if (!this.chess) return undefined;
    return h(
      'div.position-relative',
      {
        attrs: {
          style: `width: ${this.boardSize}px; max-width: 100%; ${boardAppearanceStyle(this.boardTheme, this.pieceSet)};`,
          'data-board': this.boardTheme,
          'data-piece-set': this.pieceSet,
        },
        hook: {
          insert: vnode => {
            this.boardWrapEl = vnode.elm as HTMLElement;
            this.applyBoardSize();
          },
          destroy: () => {
            this.stopBoardResize();
            this.boardWrapEl = undefined;
          },
        },
      },
      [
        h('div.cg-wrap', {
          hook: {
            insert: vnode => {
              this.boardEl = vnode.elm as HTMLElement;
              if (this.chess) this.board = Chessground(this.boardEl, this.boardConfig());
            },
            destroy: () => {
              this.board?.destroy();
              this.board = undefined;
              this.boardEl = undefined;
            },
          },
        }),
        this.renderResizeHandle(),
      ],
    );
  };

  renderResizeHandle = () =>
    h('button.board-resize-handle', {
      attrs: {
        type: 'button',
        title: 'Drag to resize board',
        'aria-label': 'Resize board',
      },
      on: {
        mousedown: this.startBoardResize,
        touchstart: this.startBoardResize,
        keydown: this.resizeBoardKey,
      },
    });

  renderPromotionPicker = () =>
    this.pendingPromotion
      ? h('div.mt-3', [
          h('p.mb-2', { attrs: { id: 'endgame-promotion-label' } }, 'Choose a promotion piece:'),
          h(
            'div.d-flex.flex-wrap.gap-2',
            { attrs: { role: 'group', 'aria-labelledby': 'endgame-promotion-label' } },
            PROMOTIONS.map(choice =>
              h(
                'button.btn.btn-outline-secondary',
                { attrs: { type: 'button' }, on: { click: () => this.choosePromotion(choice.piece) } },
                choice.label,
              ),
            ),
          ),
          h(
            'button.btn.btn-link.p-0.mt-2',
            { attrs: { type: 'button' }, on: { click: this.cancelPromotion } },
            'Cancel promotion',
          ),
        ])
      : undefined;

  renderMoves = () => {
    const history = this.chess?.history({ verbose: true }) ?? [];
    if (!history.length) return h('p.text-body-secondary', 'Moves will appear here.');
    return h(
      'ol.endgame-move-list',
      history.map((move, index) =>
        h('li', [
          h('span.text-body-secondary.me-2', `${Math.floor(index / 2) + 1}${index % 2 === 0 ? '.' : '...'}`),
          move.san,
        ]),
      ),
    );
  };

  renderActions = () => {
    if (this.loading) return undefined;
    const actions = [
      h(
        'button.btn.btn-outline-secondary',
        {
          attrs: {
            type: 'button',
            ...(this.busy || !this.rootEvaluation ? { disabled: 'disabled' } : {}),
          },
          on: { click: this.restart },
        },
        'Restart',
      ),
    ];
    if (this.pendingStep && !this.busy) {
      actions.push(
        h(
          'button.btn.btn-warning',
          { attrs: { type: 'button' }, on: { click: this.retryTablebase } },
          'Retry tablebase request',
        ),
      );
    }
    if (!this.result && !this.pendingStep && this.positionEvaluation?.bestMove) {
      actions.push(
        h(
          'button.btn.btn-outline-primary',
          {
            attrs: { type: 'button', ...(this.busy ? { disabled: 'disabled' } : {}) },
            on: { click: this.revealBestMove },
          },
          'Reveal best move',
        ),
      );
    }
    if (!this.result && this.challenge) {
      actions.push(
        h(
          'button.btn.btn-outline-danger',
          {
            attrs: { type: 'button', ...(this.busy ? { disabled: 'disabled' } : {}) },
            on: { click: this.giveUp },
          },
          'Give up',
        ),
      );
    }
    return h('div.d-flex.flex-wrap.gap-2.mt-3', actions);
  };

  render = () =>
    layout(
      this.app,
      h('div', { hook: { destroy: this.destroy } }, [
        breadcrumbs([
          { label: 'Home', path: '/' },
          { label: 'Endgame training', path: '/endpoint/endgame' },
          { label: 'Run' },
        ]),
        h('h1.mt-3', 'Endgame training'),
        this.loading
          ? h('div.alert.alert-info', { attrs: { role: 'status', 'aria-live': 'polite' } }, [
              h('span.spinner-border.spinner-border-sm.me-2', { attrs: { 'aria-hidden': 'true' } }),
              'Loading challenge and checking Syzygy...',
            ])
          : undefined,
        this.error ? h('div.alert.alert-danger', { attrs: { role: 'alert' } }, this.error) : undefined,
        this.challenge
          ? h('div', [
              h('p.lead', [
                `${this.challenge.materialFamily} · ${this.challenge.objective === 'win' ? 'Win' : 'Draw or better'} · `,
                `${this.challenge.sideToTrain === 'white' ? 'White' : 'Black'} to train`,
              ]),
              this.feedback
                ? h(
                    `div.alert.alert-${this.feedback.kind === 'success' ? 'success' : this.feedback.kind === 'danger' ? 'danger' : 'info'}`,
                    {
                      attrs: {
                        role: this.feedback.kind === 'danger' ? 'alert' : 'status',
                        'aria-live': 'polite',
                      },
                    },
                    this.feedback.text,
                  )
                : undefined,
              this.busy
                ? h(
                    'div.text-body-secondary.mb-2',
                    { attrs: { role: 'status', 'aria-live': 'polite' } },
                    'Checking the position with Syzygy and waiting for the tablebase reply...',
                  )
                : undefined,
              h('div.d-flex.flex-wrap.gap-4.align-items-start.mt-3', [
                h('div', { attrs: { style: 'max-width: 100%;' } }, [
                  this.chess && !this.result
                    ? turnIndicator(this.chess.turn() === 'w' ? 'white' : 'black')
                    : undefined,
                  this.renderBoard(),
                  this.renderBoardSettingsButton(),
                  this.renderBoardSettings(),
                  this.renderPromotionPicker(),
                ]),
                h(
                  'section.card.flex-grow-1',
                  { attrs: { style: 'min-width: min(100%, 16rem); max-width: 30rem;' } },
                  [
                    h('div.card-body', [
                      h('h2.h5', 'Move list'),
                      this.renderMoves(),
                      this.renderActions(),
                      h(
                        'a.btn.btn-link.px-0.mt-2',
                        { attrs: href('/endpoint/endgame') },
                        'Choose another challenge',
                      ),
                    ]),
                  ],
                ),
              ]),
            ])
          : undefined,
      ]),
    );
}
