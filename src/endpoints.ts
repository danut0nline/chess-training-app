interface Endpoint {
  name: string;
  desc: string;
  path: string;
}

export const endpoints: Endpoint[] = [
  {
    name: 'Daily plan',
    desc: 'Review due puzzles plus ten random puzzles in your rating range',
    path: '/endpoint/daily-plan',
  },
  {
    name: 'Puzzle solving',
    desc: 'Random or weakness-focused sessions with normal or full calculation',
    path: '/endpoint/solve',
  },
  {
    name: 'Blind tactics',
    desc: 'Solve puzzles with a frozen board and a live move list',
    path: '/endpoint/blind',
  },
  {
    name: 'Woodpecker training',
    desc: 'Repeat puzzles in cycles and track theme weaknesses',
    path: '/endpoint/woodpecker',
  },
  {
    name: 'Puzzle review',
    desc: 'Rework failed puzzles with spaced repetition',
    path: '/endpoint/review',
  },
  {
    name: "Don't hang your pieces",
    desc: 'Timed drill to spot hanging and undefended pieces',
    path: '/endpoint/hanging',
  },
  {
    name: 'App rating',
    desc: 'Your separate Glicko-2 puzzle rating across every training module',
    path: '/endpoint/rating',
  },
  {
    name: 'Lichess stats',
    desc: 'Your Lichess puzzle dashboard performance by theme',
    path: '/endpoint/stats',
  },
  {
    name: 'Help',
    desc: 'What each section does and how to use it',
    path: '/endpoint/help',
  },
];

export const homeEndpoints = endpoints.filter(
  endpoint => !['/endpoint/rating', '/endpoint/stats', '/endpoint/help'].includes(endpoint.path),
);
