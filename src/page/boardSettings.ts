import { h } from 'snabbdom';
import {
  BOARD_THEMES,
  PIECE_SETS,
  isBoardTheme,
  isPieceSet,
  loadBoardTheme,
  loadPieceSet,
  saveBoardTheme,
  savePieceSet,
} from '../board/themes';
import { BOARD_SIZE_STEP, clampBoardSize, loadBoardSize, saveBoardSize } from '../board/size';
import { loadSoundEnabled, saveSoundEnabled, setSoundEnabled } from '../board/sounds';

/** Element ids used by the board settings panel, so each page keeps its own DOM contract. */
export interface BoardSettingsIds {
  toggle: string;
  panel: string;
  theme: string;
  pieceSet: string;
  sounds: string;
}

const DEFAULT_BOARD_SETTINGS_IDS: BoardSettingsIds = {
  toggle: 'board-settings-toggle',
  panel: 'board-settings',
  theme: 'board-theme',
  pieceSet: 'piece-set',
  sounds: 'board-sounds',
};

/**
 * Shared board appearance state and controls: size (drag handle + keyboard),
 * theme, piece set and sound. Pages only provide redraw and (optionally) their
 * own element ids.
 */
export abstract class BoardSettingsCore {
  abstract redraw: () => void;

  boardWrapEl?: HTMLElement;
  boardSize = loadBoardSize();
  boardTheme = loadBoardTheme();
  pieceSet = loadPieceSet();
  soundOn = loadSoundEnabled();
  boardSettingsOpen = false;
  resizing?: { onMove: (event: Event) => void; onEnd: () => void };

  protected boardSettingsIds(): BoardSettingsIds {
    return DEFAULT_BOARD_SETTINGS_IDS;
  }

  applyBoardSize = () => {
    if (this.boardWrapEl) this.boardWrapEl.style.width = `${this.boardSize}px`;
  };

  setBoardSize = (size: number) => {
    const next = clampBoardSize(size);
    if (next === this.boardSize) return;
    this.boardSize = next;
    saveBoardSize(next);
    this.applyBoardSize();
    this.redraw();
  };

  setBoardTheme = (theme: string) => {
    if (!isBoardTheme(theme) || theme === this.boardTheme) return;
    this.boardTheme = theme;
    saveBoardTheme(theme);
    this.redraw();
  };

  setPieceSet = (set: string) => {
    if (!isPieceSet(set) || set === this.pieceSet) return;
    this.pieceSet = set;
    savePieceSet(set);
    this.redraw();
  };

  toggleBoardSettings = () => {
    this.boardSettingsOpen = !this.boardSettingsOpen;
    this.redraw();
  };

  toggleSound = () => {
    this.soundOn = !this.soundOn;
    setSoundEnabled(this.soundOn);
    saveSoundEnabled(this.soundOn);
    this.redraw();
  };

  resizePoint = (event: Event): { clientX: number } | undefined => {
    if (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) {
      const touch = event.touches[0] ?? event.changedTouches[0];
      return touch ? { clientX: touch.clientX } : undefined;
    }
    return event instanceof MouseEvent ? { clientX: event.clientX } : undefined;
  };

  startBoardResize = (event: Event) => {
    if (this.resizing) return;
    const point = this.resizePoint(event);
    if (!point) return;
    event.preventDefault();
    const startX = point.clientX;
    const startSize = this.boardSize;
    const onMove = (ev: Event) => {
      const current = this.resizePoint(ev);
      if (!current) return;
      if (ev.cancelable) ev.preventDefault();
      this.boardSize = clampBoardSize(startSize + current.clientX - startX);
      this.applyBoardSize();
    };
    const onEnd = () => {
      this.stopBoardResize();
      this.redraw();
    };
    this.resizing = { onMove, onEnd };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onEnd);
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
    document.addEventListener('touchcancel', onEnd);
  };

  stopBoardResize = () => {
    const resizing = this.resizing;
    if (!resizing) return;
    this.resizing = undefined;
    document.removeEventListener('mousemove', resizing.onMove);
    document.removeEventListener('mouseup', resizing.onEnd);
    document.removeEventListener('touchmove', resizing.onMove);
    document.removeEventListener('touchend', resizing.onEnd);
    document.removeEventListener('touchcancel', resizing.onEnd);
    saveBoardSize(this.boardSize);
  };

  resizeBoardKey = (event: Event) => {
    const key = (event as KeyboardEvent).key;
    let delta = 0;
    if (key === 'ArrowLeft' || key === 'ArrowDown') delta = -BOARD_SIZE_STEP;
    else if (key === 'ArrowRight' || key === 'ArrowUp') delta = BOARD_SIZE_STEP;
    else return;
    event.preventDefault();
    this.setBoardSize(this.boardSize + delta);
  };

  renderBoardSettingsButton = () => {
    const ids = this.boardSettingsIds();
    return h('div.d-flex.justify-content-end.mb-2', [
      h(
        `button#${ids.toggle}.btn.btn-sm.btn-outline-secondary.board-settings-toggle`,
        {
          class: { active: this.boardSettingsOpen },
          attrs: {
            type: 'button',
            title: 'Board settings',
            'aria-label': 'Board settings',
            'aria-expanded': this.boardSettingsOpen ? 'true' : 'false',
            'aria-controls': ids.panel,
          },
          on: { click: this.toggleBoardSettings },
        },
        h('span.board-settings-icon', { attrs: { 'aria-hidden': 'true' } }),
      ),
    ]);
  };

  renderBoardSettings = () => {
    if (!this.boardSettingsOpen) return undefined;
    const ids = this.boardSettingsIds();
    return h(
      `div#${ids.panel}.card.mb-4`,
      { attrs: { role: 'region', 'aria-label': 'Board settings' } },
      h('div.card-body', [
        h('h4.card-title.h6.mb-3', 'Board settings'),
        h('div.mb-3', [
          h('label.form-label.small.mb-1', { attrs: { for: ids.theme } }, 'Board color'),
          h(
            `select#${ids.theme}.form-select.form-select-sm`,
            {
              attrs: { 'aria-label': 'Board theme' },
              on: {
                change: (e: Event) => this.setBoardTheme((e.target as HTMLSelectElement).value),
              },
            },
            BOARD_THEMES.map(theme =>
              h(
                'option',
                {
                  attrs: {
                    value: theme.id,
                    ...(theme.id === this.boardTheme ? { selected: 'selected' } : {}),
                  },
                },
                theme.label,
              ),
            ),
          ),
        ]),
        h('div.mb-3', [
          h('label.form-label.small.mb-1', { attrs: { for: ids.pieceSet } }, 'Pieces'),
          h(
            `select#${ids.pieceSet}.form-select.form-select-sm`,
            {
              attrs: { 'aria-label': 'Piece set' },
              on: {
                change: (e: Event) => this.setPieceSet((e.target as HTMLSelectElement).value),
              },
            },
            PIECE_SETS.map(set =>
              h(
                'option',
                {
                  attrs: {
                    value: set.id,
                    ...(set.id === this.pieceSet ? { selected: 'selected' } : {}),
                  },
                },
                set.label,
              ),
            ),
          ),
        ]),
        h('div.form-check', [
          h(`input#${ids.sounds}.form-check-input`, {
            attrs: { type: 'checkbox', ...(this.soundOn ? { checked: 'checked' } : {}) },
            on: { change: this.toggleSound },
          }),
          h('label.form-check-label.small', { attrs: { for: ids.sounds } }, 'Board sounds'),
        ]),
      ]),
    );
  };
}
