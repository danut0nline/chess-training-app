export const PROMOTION_PIECES: [string, string][] = [
  ['q', 'queen'],
  ['r', 'rook'],
  ['b', 'bishop'],
  ['n', 'knight'],
];

export const BLIND_HIDDEN_PLIES_KEY = 'blind-hidden-plies';
export const DEFAULT_BLIND_HIDDEN_PLIES = 4;
export const MAX_BLIND_HIDDEN_PLIES = 100;
export const PUZZLE_AUTO_NEXT_KEY = 'puzzle-auto-next';

export const loadPuzzleAutoNext = (): boolean => localStorage.getItem(PUZZLE_AUTO_NEXT_KEY) === 'true';

export const savePuzzleAutoNext = (enabled: boolean): void => {
  localStorage.setItem(PUZZLE_AUTO_NEXT_KEY, String(enabled));
};

export const loadBlindHiddenPlies = (): number => {
  const raw = localStorage.getItem(BLIND_HIDDEN_PLIES_KEY);
  if (raw === null) return DEFAULT_BLIND_HIDDEN_PLIES;
  const saved = Number(raw);
  return Number.isFinite(saved)
    ? Math.max(0, Math.min(MAX_BLIND_HIDDEN_PLIES, Math.floor(saved)))
    : DEFAULT_BLIND_HIDDEN_PLIES;
};

export const uciOf = (move: { from: string; to: string; promotion?: string }): string =>
  `${move.from}${move.to}${move.promotion ?? ''}`;

export const sameSet = (a: string[], b: string[]): boolean => {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
};
