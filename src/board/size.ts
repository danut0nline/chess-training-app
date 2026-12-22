const BOARD_SIZE_STORAGE_KEY = 'woodpecker.boardSize';
export const DEFAULT_BOARD_SIZE = 720;
const MIN_BOARD_SIZE = 240;
const MAX_BOARD_SIZE = 720;
export const BOARD_SIZE_STEP = 20;

export const clampBoardSize = (size: number): number =>
  Math.max(MIN_BOARD_SIZE, Math.min(MAX_BOARD_SIZE, Math.round(size)));

export const loadBoardSize = (): number => {
  try {
    const raw = localStorage.getItem(BOARD_SIZE_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) return clampBoardSize(parsed);
    }
  } catch {
    // Storage may be unavailable (private mode); fall back to the default.
  }
  return DEFAULT_BOARD_SIZE;
};

export const saveBoardSize = (size: number): void => {
  try {
    localStorage.setItem(BOARD_SIZE_STORAGE_KEY, String(size));
  } catch {
    // Ignore storage errors; resizing still works for this page.
  }
};
