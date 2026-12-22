import { h, type VNode } from 'snabbdom';

const columnSelector = (classes: string): string =>
  classes
    .split(/\s+/)
    .filter(Boolean)
    .map(name => `.${name}`)
    .join('');

export const statCard = (label: string, value: string, columns = 'col-md-3') =>
  h(
    `div${columnSelector(columns)}.mb-2`,
    h(
      'div.card.text-center',
      h('div.card-body', [h('div.display-6', value), h('div.text-body-secondary', label)]),
    ),
  );

export const table = (headers: string[], rows: (string | VNode)[][], alignMiddle = false) =>
  h(`table.table.table-sm.table-striped${alignMiddle ? '.align-middle' : ''}.mb-4`, [
    h(
      'thead',
      h(
        'tr',
        headers.map(header => h('th', header)),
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
