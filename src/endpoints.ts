interface Endpoint {
  name: string;
  desc: string;
  path: string;
}

export const endpoints: Endpoint[] = [
  {
    name: 'Opening repertoire',
    desc: 'Display and learn from your private Lichess studies',
    path: '/endpoint/repertoire',
  },
  {
    name: 'Training Room',
    desc: 'Explore your training modes',
    path: '/endpoint/training-room',
  },
  {
    name: '360 Trainer',
    desc: 'Explore a guided circuit of chess skills',
    path: '/endpoint/trainer-360',
  },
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
    name: 'Visualization practice',
    desc: 'Visualize hidden moves and solve puzzles on a frozen board',
    path: '/endpoint/visualization',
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
    name: 'Review mistakes',
    desc: 'Practice mistakes and blunders from your analyzed games',
    path: '/endpoint/review-mistakes',
  },
  {
    name: "Don't hang your pieces",
    desc: 'Timed drill to spot hanging and undefended pieces',
    path: '/endpoint/hanging',
  },
  {
    name: 'Blunder prevention',
    desc: 'Test a candidate move and find the reply that wins the hanging material',
    path: '/endpoint/blunder-prevention',
  },
  {
    name: 'Attacked pieces',
    desc: 'Spot how many times each piece is attacked, level by level',
    path: '/endpoint/attacked-pieces',
  },
  {
    name: 'Endgame training',
    desc: 'Generate Syzygy-backed endgame challenges with 3–7 pieces',
    path: '/endpoint/endgame',
  },
  {
    name: 'Ratings & stats',
    desc: 'Your app rating and Lichess puzzle dashboard performance',
    path: '/endpoint/stats',
  },
  {
    name: 'Games',
    desc: 'Sync and review your last 30 days of Chess.com rapid and daily games',
    path: '/endpoint/games',
  },
  {
    name: 'Position plans',
    desc: 'Enter any FEN and see local Stockfish MultiPV candidate plans with arrows',
    path: '/endpoint/position-plans',
  },
  {
    name: 'Settings',
    desc: 'Manage your profile and Chess.com connection',
    path: '/settings',
  },
  {
    name: 'Help',
    desc: 'What each section does and how to use it',
    path: '/endpoint/help',
  },
];

export const homeEndpoints = endpoints.filter(
  endpoint =>
    !['/endpoint/training-room', '/endpoint/stats', '/endpoint/help', '/settings'].includes(endpoint.path),
);

export const trainingGroups = [
  { title: 'Your plan', paths: ['/endpoint/daily-plan', '/endpoint/trainer-360', '/endpoint/repertoire'] },
  { title: 'Puzzles', paths: ['/endpoint/solve', '/endpoint/blind', '/endpoint/woodpecker'] },
  { title: 'Review', paths: ['/endpoint/review', '/endpoint/review-mistakes'] },
  {
    title: 'Exercises',
    paths: [
      '/endpoint/visualization',
      '/endpoint/hanging',
      '/endpoint/blunder-prevention',
      '/endpoint/attacked-pieces',
      '/endpoint/endgame',
    ],
  },
  { title: 'Tools', paths: ['/endpoint/games', '/endpoint/position-plans'] },
];
