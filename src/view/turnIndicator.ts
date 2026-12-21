import { h } from 'snabbdom';

export const turnIndicator = (color: 'white' | 'black') =>
  h(
    'div.d-flex.align-items-center.small.mb-2',
    { attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } },
    h(
      'span.badge.rounded-pill',
      { class: { 'text-bg-light': color === 'white', 'text-bg-dark': color === 'black' } },
      `${color === 'white' ? 'White' : 'Black'} to move`,
    ),
  );
