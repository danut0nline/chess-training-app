import { h } from 'snabbdom';
import { BASE_PATH } from '../util';

export const loadingBody = () => h('div.loading', spinner());

export const spinner = () =>
  h(
    'div.spinner-border.text-primary',
    { attrs: { role: 'status' } },
    h('span.visually-hidden', 'Loading...'),
  );

const timeFormatOptions: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
};

const createTimeFormatter = (): Intl.DateTimeFormat => {
  const lang = typeof document === 'undefined' ? '' : document.documentElement.lang;
  if (!lang) return new Intl.DateTimeFormat('en', timeFormatOptions);
  try {
    return new Intl.DateTimeFormat(lang, timeFormatOptions);
  } catch {
    return new Intl.DateTimeFormat('en', timeFormatOptions);
  }
};

let timeFormatter: Intl.DateTimeFormat | undefined;

export const timeFormat = (date: Date): string => (timeFormatter ??= createTimeFormatter()).format(date);

export const url = (path: string) => `${BASE_PATH}${path}`;
export const href = (path: string) => ({ href: url(path) });
