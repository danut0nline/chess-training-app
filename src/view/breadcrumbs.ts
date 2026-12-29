import { h, type VNode } from 'snabbdom';
import { href } from './util';

export interface BreadcrumbItem {
  label: string;
  path?: string;
}

export const breadcrumbs = (items: BreadcrumbItem[], training = false): VNode =>
  h(
    'nav.mt-4',
    { attrs: { 'aria-label': 'breadcrumb' }, class: { 'training-breadcrumb': training } },
    h(
      'ol.breadcrumb.mb-0',
      items.map((item, index) => {
        const current = index === items.length - 1;
        return h(
          'li.breadcrumb-item',
          {
            class: { active: current },
            attrs: current ? { 'aria-current': 'page' } : {},
          },
          item.path && !current ? h('a', { attrs: href(item.path) }, item.label) : item.label,
        );
      }),
    ),
  );

export const trainingBreadcrumbs = (items: BreadcrumbItem[]): VNode =>
  breadcrumbs(
    [items[0]!, { label: 'Training Room', path: '/endpoint/training-room' }, ...items.slice(1)],
    true,
  );
