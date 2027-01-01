import { Chess } from 'chess.js';
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Dests, Key } from '@lichess-org/chessground/types';
import { h } from 'snabbdom';
import type {
  EndgameAttemptSubmission,
  EndgameChallenge,
  EndgamePositionEvaluation,
  SyzygyWdl,
} from '../../shared/endgame';
import {
  EndgameApiError,
  evaluateEndgamePosition,
  fetchEndgameChallenge,
  submitEndgameAttempt,
} from '../endgame/api';
import { boardAppearanceStyle } from '../board/themes';
import { playBoardSound, setSoundEnabled } from '../board/sounds';
import type { App } from '../app';
import layout from '../view/layout';
import { trainingBreadcrumbs as breadcrumbs } from '../view/breadcrumbs';
import { turnIndicator } from '../view/turnIndicator';
import { href } from '../view/util';
import { BoardSettingsCore } from './boardSettings';
import { PROMOTION_PIECES } from '../puzzle/ui';
import { positionHint } from '../puzzle/positionHint';

type PendingStep = 'user' | 'opponent' | undefined;
type ChallengeResult = { kind: 'solved' | 'failed' | 'abandoned'; message: string };

const negateWdl = (wdl: SyzygyWdl): SyzygyWdl => -wdl as SyzygyWdl;

const uciOf = (move: { from: string; to: string; promotion?: string }): string =>
  `${move.from}${move.to}${move.promotion ?? ''}`;

const newAttemptId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `endgame-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;

export class EndgameRunPage extends BoardSettingsCore {
  readonly app: App;
  readonly challengeId: string;
  readonly dailyPlanDate?: string;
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
  attemptId = newAttemptId();
  attemptStartedAt = Date.now();
  pendingSubmission?: EndgameAttemptSubmission;
  submissionBusy = false;
  submissionSaved = false;
  submissionError?: string;
  hintShown = false;
  isActive = true;

  constructor(app: App, challengeId: string, dailyPlanDate?: string) {
    super();
    this.app = app;
    this.challengeId = challengeId;
    this.dailyPlanDate = dailyPlanDate;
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
    if (!pending || !game || !PROMOTION_PIECES.some(([role]) => role === piece)) return;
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
      void this.submitResult();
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
      void this.submitResult();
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
    void this.submitResult();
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
    if (
      !challenge ||
      !evaluation ||
      this.busy ||
      this.submissionBusy ||
      (this.result && !this.submissionSaved)
    )
      return;
    const game = new Chess(challenge.normalizedFen);
    this.chess = game;
    this.startNewAttempt();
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
    void this.submitResult();
    this.redraw();
  };

  startNewAttempt = () => {
    this.attemptId = newAttemptId();
    this.attemptStartedAt = Date.now();
    this.pendingSubmission = undefined;
    this.submissionBusy = false;
    this.submissionSaved = false;
    this.submissionError = undefined;
  };

  submitResult = async () => {
    if (!this.result || this.submissionBusy || this.submissionSaved) return;
    if (!this.pendingSubmission) {
      const moves = this.chess?.history({ verbose: true }) ?? [];
      this.pendingSubmission = {
        id: this.attemptId,
        challengeId: this.challengeId,
        moves: moves.map(uciOf),
        durationMs: Math.min(Math.max(0, Date.now() - this.attemptStartedAt), 60 * 60 * 1000),
        abandoned: this.result.kind === 'abandoned',
      };
    }
    this.submissionBusy = true;
    this.submissionError = undefined;
    this.redraw();
    try {
      const response = await submitEndgameAttempt(this.pendingSubmission, this.dailyPlanDate);
      if (response.result !== this.result.kind) {
        const messages = {
          solved: 'Syzygy-verified objective achieved.',
          failed: 'Syzygy confirms the objective was not achieved.',
          abandoned: 'Challenge abandoned.',
        } as const;
        this.result = { kind: response.result, message: messages[response.result] };
        this.feedback = {
          kind: response.result === 'solved' ? 'success' : response.result === 'failed' ? 'danger' : 'info',
          text: messages[response.result],
        };
      }
      if (this.dailyPlanDate && response.result === 'solved') {
        const message = response.optimal
          ? 'Optimal Syzygy line achieved — the weekly challenge is complete.'
          : 'Objective achieved — the weekly challenge is complete. The line was not Syzygy-optimal.';
        this.result = { kind: 'solved', message };
        this.feedback = { kind: response.optimal ? 'success' : 'info', text: message };
      }
      this.submissionSaved = true;
    } catch (error) {
      this.submissionError =
        error instanceof Error ? error.message : 'The attempt could not be saved. Please retry.';
    }
    this.submissionBusy = false;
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
      'div.position-relative.woodpecker-board',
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
        this.renderPromotionOverlay(),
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

  renderPromotionOverlay = () => {
    const pending = this.pendingPromotion;
    const game = this.chess;
    if (!pending || !game) return undefined;

    const file = pending.to.charCodeAt(0) - 97;
    const rank = Number(pending.to[1]) - 1;
    const x = this.orientation === 'white' ? file : 7 - file;
    const y = this.orientation === 'white' ? 7 - rank : rank;
    const color = game.turn() === 'w' ? 'white' : 'black';
    const step = (color === 'white') === (this.orientation === 'white') ? 1 : -1;

    return h(
      'div.cg-wrap.promotion-overlay',
      {
        key: 'endgame-promotion-overlay',
        attrs: {
          role: 'group',
          'aria-label': 'Choose a promotion piece. Press Escape to cancel.',
          style: 'position: absolute; inset: 0; z-index: 12;',
        },
        on: {
          click: (event: MouseEvent) => {
            if (event.target === event.currentTarget) this.cancelPromotion();
          },
          keydown: (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              this.cancelPromotion();
            }
          },
        },
      },
      PROMOTION_PIECES.map(([role, name], index) => {
        const backdrop = (file + rank + index) % 2 === 0 ? '#b58863' : '#f0d9b5';
        const label = `${name[0]!.toUpperCase()}${name.slice(1)}`;
        return h(`piece.${name}.${color}`, {
          attrs: {
            role: 'button',
            tabindex: '0',
            'aria-label': `Promote to ${label}`,
            style: `transform: translate(${x * 100}%, ${(y + step * index) * 100}%); background-color: ${backdrop}; pointer-events: auto; cursor: pointer;`,
          },
          on: {
            click: () => this.choosePromotion(role),
            keydown: (event: KeyboardEvent) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                this.choosePromotion(role);
              }
            },
          },
        });
      }),
    );
  };

  renderMoves = () => {
    const history = this.chess?.history({ verbose: true }) ?? [];
    if (!history.length)
      return h(
        'p.text-body-secondary.mb-0',
        { attrs: { style: 'min-height: 6rem;' } },
        'Moves will appear here.',
      );
    return h(
      'ol.endgame-move-list.mb-0',
      { attrs: { style: 'min-height: 6rem; max-height: 16rem; overflow: auto;' } },
      history.map((move, index) =>
        h('li', [
          h('span.text-body-secondary.me-2', `${Math.floor(index / 2) + 1}${index % 2 === 0 ? '.' : '...'}`),
          move.san,
        ]),
      ),
    );
  };

  renderHint = () => {
    if (!this.hintShown || !this.challenge || !this.chess) return undefined;
    const message = positionHint(this.chess.fen(), {
      objective: this.challenge.objective,
      sideToTrain: this.challenge.sideToTrain,
    });
    return h('div.alert.alert-secondary.mb-3', [
      h('strong.d-block.mb-1', 'Position details (hint)'),
      h('div.small', message),
    ]);
  };

  renderActions = () => {
    if (this.loading) return undefined;
    const actions = [
      h(
        'button.btn.btn-outline-secondary',
        {
          attrs: {
            type: 'button',
            ...(this.busy ||
            this.submissionBusy ||
            (this.result && !this.submissionSaved) ||
            !this.rootEvaluation
              ? { disabled: 'disabled' }
              : {}),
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
          'button.btn.btn-outline-secondary',
          {
            attrs: { type: 'button', 'aria-pressed': this.hintShown ? 'true' : 'false' },
            on: {
              click: () => {
                this.hintShown = !this.hintShown;
                this.redraw();
              },
            },
          },
          this.hintShown ? 'Hide hint' : 'Hint',
        ),
      );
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
          this.dailyPlanDate
            ? { label: 'Daily plan', path: '/endpoint/daily-plan' }
            : { label: 'Endgame training', path: '/endpoint/endgame' },
          { label: 'Run' },
        ]),
        h('h1.mt-3', this.dailyPlanDate ? 'Weekly endgame challenge' : 'Endgame training'),
        this.loading
          ? h('div.alert.alert-info', { attrs: { role: 'status', 'aria-live': 'polite' } }, [
              h('span.spinner-border.spinner-border-sm.me-2', { attrs: { 'aria-hidden': 'true' } }),
              'Loading challenge and checking Syzygy...',
            ])
          : undefined,
        this.error ? h('div.alert.alert-danger', { attrs: { role: 'alert' } }, this.error) : undefined,
        this.challenge
          ? h('div', [
              h('p.lead.mb-2', [
                `${this.challenge.materialFamily} · ${this.challenge.objective === 'win' ? 'Win' : 'Draw or better'} · `,
                `${this.challenge.sideToTrain === 'white' ? 'White' : 'Black'} to train`,
              ]),
              h('div.endgame-status-slot', { attrs: { style: 'min-height: 4.5rem;' } }, [
                this.feedback
                  ? h(
                      `div.alert.mb-2.alert-${this.feedback.kind === 'success' ? 'success' : this.feedback.kind === 'danger' ? 'danger' : 'info'}`,
                      {
                        attrs: {
                          role: this.feedback.kind === 'danger' ? 'alert' : 'status',
                          'aria-live': 'polite',
                        },
                      },
                      this.feedback.text,
                    )
                  : h(
                      'div.alert.alert-light.border.mb-2.invisible',
                      { attrs: { 'aria-hidden': 'true' } },
                      'Status',
                    ),
                this.submissionBusy
                  ? h(
                      'div.text-body-secondary.small.mb-2',
                      { attrs: { role: 'status', 'aria-live': 'polite' } },
                      'Saving this attempt and verifying its result…',
                    )
                  : undefined,
                this.submissionSaved
                  ? h(
                      'div.alert.alert-success.mb-2',
                      { attrs: { role: 'status' } },
                      'Attempt saved to your progress.',
                    )
                  : undefined,
                this.submissionError
                  ? h('div.alert.alert-warning.mb-2', { attrs: { role: 'alert' } }, [
                      h('p.mb-2', `Attempt could not be saved: ${this.submissionError}`),
                      h(
                        'button.btn.btn-warning.btn-sm',
                        {
                          attrs: { type: 'button', ...(this.submissionBusy ? { disabled: 'disabled' } : {}) },
                          on: { click: this.submitResult },
                        },
                        'Retry saving attempt',
                      ),
                    ])
                  : undefined,
              ]),
              h('div.d-flex.flex-wrap.gap-4.align-items-start.mt-2', [
                h('div', { attrs: { style: 'max-width: 100%; min-width: min(100%, 320px);' } }, [
                  h('div', { attrs: { style: 'min-height: 2.75rem;' } }, [
                    this.chess && !this.result
                      ? turnIndicator(this.chess.turn() === 'w' ? 'white' : 'black')
                      : h('div.mb-2', { attrs: { 'aria-hidden': 'true' } }),
                  ]),
                  this.renderBoard(),
                  h('div.d-flex.flex-wrap.align-items-center.gap-2.mt-2', [
                    this.renderBoardSettingsButton(),
                    h(
                      'span.text-body-secondary.small.endgame-tablebase-status',
                      { attrs: { role: 'status', 'aria-live': 'polite', style: 'min-height: 1.25rem;' } },
                      this.busy ? 'Checking Syzygy…' : '',
                    ),
                  ]),
                  this.renderBoardSettings(),
                ]),
                h(
                  'section.card.flex-grow-1',
                  { attrs: { style: 'min-width: min(100%, 16rem); max-width: 30rem;' } },
                  [
                    h('div.card-body', [
                      h('h2.h5', 'Move list'),
                      this.renderHint(),
                      this.renderMoves(),
                      this.renderActions(),
                      this.dailyPlanDate
                        ? h(
                            'a.btn.btn-primary.mt-2',
                            { attrs: href('/endpoint/daily-plan/run') },
                            'Continue daily plan',
                          )
                        : h(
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
