interface Endpoint {
  name: string;
  desc: string;
  path: string;
}

export const endpoints: Endpoint[] = [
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
    name: 'Lichess stats',
    desc: 'Your Lichess puzzle dashboard performance by theme',
    path: '/endpoint/stats',
  },
];
