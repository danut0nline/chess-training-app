import { h, type VNode } from 'snabbdom';

const FILES = 'abcdefgh';

export interface BlindSquareControlsOptions {
  orientation: 'white' | 'black';
  canMove: boolean;
  possibleFrom: ReadonlySet<string>;
  selected?: string;
  destinations: readonly string[];
  onClick: (square: string) => void;
}

interface CachedSquare {
  signature: string;
  vnode: VNode;
  click: () => void;
}

// Renders the 64 square buttons used by blind puzzles while reusing the vnodes
// of squares whose state did not change. Snabbdom skips patching a child whose
// new vnode is identical to the previous one, so a redraw only touches the
// buttons whose classes, label or disabled state actually changed.
export class BlindSquareControls {
  private readonly squares = new Map<string, CachedSquare>();
  private onClick?: (square: string) => void;

  render(options: BlindSquareControlsOptions): VNode {
    this.onClick = options.onClick;
    const destinations = new Set(options.destinations);
    const buttons: VNode[] = [];
    for (let index = 0; index < 64; index++) {
      const row = Math.floor(index / 8);
      const col = index % 8;
      const file = options.orientation === 'white' ? col : 7 - col;
      const rank = options.orientation === 'white' ? 7 - row : row;
      const square = `${FILES[file]}${rank + 1}`;
      const isSelected = square === options.selected;
      const isDestination = destinations.has(square);
      const label = isDestination
        ? `Move to ${square}`
        : options.possibleFrom.has(square)
          ? `Select piece on ${square}`
          : `Square ${square}`;
      const signature = `${isSelected ? 1 : 0}${isDestination ? 1 : 0}${options.canMove ? 1 : 0}${label}`;
      const cached = this.squares.get(square);
      if (cached?.signature === signature) {
        buttons.push(cached.vnode);
        continue;
      }
      const click = cached?.click ?? (() => this.onClick?.(square));
      const vnode = h(
        'button.blind-square-control',
        {
          class: {
            'blind-square-selected': isSelected,
            'blind-square-destination': isDestination,
          },
          attrs: {
            type: 'button',
            'aria-label': label,
            ...(options.canMove ? {} : { disabled: 'disabled' }),
          },
          on: { click },
        },
        isDestination ? h('span.blind-square-dot', { attrs: { 'aria-hidden': 'true' } }) : undefined,
      );
      this.squares.set(square, { signature, vnode, click });
      buttons.push(vnode);
    }
    return h(
      'div.blind-square-controls',
      { attrs: { role: 'group', 'aria-label': 'Blind puzzle board move controls' } },
      buttons,
    );
  }
}
