import { h } from 'snabbdom';
import type { PuzzleDashboard } from '../../shared/lichess';
import { themeLabel } from '../woodpecker/util';

export const renderThemeRadar = (dashboard: PuzzleDashboard, compact = false) => {
  const overallPerformance = Number.isFinite(dashboard.global.performance)
    ? Math.max(0, Math.min(4000, dashboard.global.performance))
    : 0;
  const themes = Object.entries(dashboard.themes)
    .map(([key, entry]) => ({
      label: entry.theme || themeLabel(key),
      performance: Math.max(0, Math.min(4000, entry.results.performance)),
      puzzles: entry.results.nb,
      failed: Math.max(0, entry.results.nb - entry.results.firstWins),
    }))
    .filter(
      theme =>
        theme.puzzles > dashboard.global.nb / 40 &&
        theme.failed >= 3 &&
        theme.performance < overallPerformance &&
        Number.isFinite(theme.performance),
    )
    .sort((a, b) => a.performance - b.performance || b.puzzles - a.puzzles)
    .slice(0, 8)
    .sort((a, b) => a.label.localeCompare(b.label));
  if (!themes.length)
    return h('p.text-body-secondary.mb-0', 'No themes need focused improvement for this period.');

  const width = compact ? 420 : 720;
  const height = compact ? 300 : 560;
  const centerX = width / 2;
  const centerY = height / 2;
  const radius = compact ? 82 : 180;
  const labelRadius = compact ? 120 : 235;
  const fontSize = compact ? 9 : 12;
  const min = Math.max(0, Math.floor((overallPerformance - 500) / 100) * 100);
  const max = Math.max(min + 100, overallPerformance);
  const range = Math.max(100, max - min);
  const point = (index: number, distance: number) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / themes.length;
    return {
      x: centerX + Math.cos(angle) * distance,
      y: centerY + Math.sin(angle) * distance,
    };
  };
  const coordinates = (points: { x: number; y: number }[]) =>
    points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const grid = [1, 2, 3, 4].map(level =>
    h('polygon.radar-grid', {
      attrs: {
        points: coordinates(themes.map((_, index) => point(index, (radius * level) / 4))),
      },
    }),
  );
  const axes = themes.map((_, index) => {
    const end = point(index, radius);
    return h('line.radar-axis', {
      attrs: { x1: centerX, y1: centerY, x2: end.x.toFixed(1), y2: end.y.toFixed(1) },
    });
  });
  const values = themes.map((theme, index) => {
    const distance = Math.max(0, Math.min(1, (theme.performance - min) / range)) * radius;
    return point(index, distance);
  });
  const dots = values.map((value, index) =>
    h(
      'circle.radar-point',
      { attrs: { cx: value.x.toFixed(1), cy: value.y.toFixed(1), r: compact ? 2.5 : 4 } },
      h(
        'title',
        `${themes[index].label}: ${themes[index].performance} performance, ${themes[index].puzzles} puzzles`,
      ),
    ),
  );
  const labels = themes.map((theme, index) => {
    const position = point(index, labelRadius);
    const cos = Math.cos(-Math.PI / 2 + (2 * Math.PI * index) / themes.length);
    return h(
      'text.radar-label',
      {
        attrs: {
          x: position.x.toFixed(1),
          y: position.y.toFixed(1),
          'text-anchor': cos > 0.25 ? 'start' : cos < -0.25 ? 'end' : 'middle',
          'dominant-baseline': 'middle',
          'font-size': fontSize,
        },
      },
      theme.label,
    );
  });
  const scaleLabels = [1, 2, 3, 4].map(level => {
    const position = point(0, (radius * level) / 4);
    const value = Math.round(min + (range * level) / 4);
    return h(
      'text.radar-scale-label',
      {
        attrs: {
          x: (position.x + (compact ? 3 : 5)).toFixed(1),
          y: position.y.toFixed(1),
          'text-anchor': 'start',
          'dominant-baseline': 'middle',
          'font-size': compact ? 8 : 10,
        },
      },
      String(value),
    );
  });

  return h(
    'svg.theme-radar-chart',
    {
      attrs: {
        viewBox: `0 0 ${width} ${height}`,
        role: 'img',
        'aria-label': 'Themes below your overall Lichess puzzle performance',
      },
    },
    [
      h('title', 'Themes to improve compared with overall puzzle performance'),
      ...grid,
      ...axes,
      h('polygon.radar-area', { attrs: { points: coordinates(values) } }),
      ...dots,
      ...scaleLabels,
      ...labels,
    ],
  );
};
