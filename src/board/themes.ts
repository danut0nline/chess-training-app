export interface BoardTheme {
  id: string;
  label: string;
  file: string;
}

export interface PieceSet {
  id: string;
  label: string;
}

export const BOARD_THEMES: readonly BoardTheme[] = [
  { id: 'brown', label: 'Brown', file: 'brown.png' },
  { id: 'blue', label: 'Blue', file: 'blue.png' },
  { id: 'purple', label: 'Purple', file: 'purple.png' },
  { id: 'green', label: 'Green', file: 'green.png' },
  { id: 'green-plastic', label: 'Green Plastic', file: 'green-plastic.png' },
  { id: 'wood', label: 'Wood', file: 'wood.jpg' },
  { id: 'wood2', label: 'Wood 2', file: 'wood2.jpg' },
  { id: 'wood3', label: 'Wood 3', file: 'wood3.jpg' },
  { id: 'wood4', label: 'Wood 4', file: 'wood4.jpg' },
  { id: 'maple', label: 'Maple', file: 'maple.jpg' },
  { id: 'maple2', label: 'Maple 2', file: 'maple2.jpg' },
  { id: 'blue2', label: 'Blue 2', file: 'blue2.jpg' },
  { id: 'blue3', label: 'Blue 3', file: 'blue3.jpg' },
  { id: 'blue-marble', label: 'Blue Marble', file: 'blue-marble.jpg' },
  { id: 'canvas2', label: 'Canvas', file: 'canvas2.jpg' },
  { id: 'leather', label: 'Leather', file: 'leather.jpg' },
  { id: 'marble', label: 'Marble', file: 'marble.jpg' },
  { id: 'grey', label: 'Grey', file: 'grey.jpg' },
  { id: 'metal', label: 'Metal', file: 'metal.jpg' },
  { id: 'olive', label: 'Olive', file: 'olive.jpg' },
  { id: 'pink-pyramid', label: 'Pink Pyramid', file: 'pink-pyramid.png' },
  { id: 'purple-diag', label: 'Purple Diag', file: 'purple-diag.png' },
  { id: 'ic', label: 'IC', file: 'ic.png' },
  { id: 'horsey', label: 'Horsey', file: 'horsey.jpg' },
  { id: 'newspaper', label: 'Newspaper', file: 'svg/newspaper.svg' },
  { id: 'chessboart', label: 'Chessboart', file: 'svg/chessboart.svg' },
];

export const PIECE_SETS: readonly PieceSet[] = [
  { id: 'cburnett', label: 'Cburnett' },
  { id: 'merida', label: 'Merida' },
  { id: 'alpha', label: 'Alpha' },
  { id: 'staunty', label: 'Staunty' },
  { id: 'maestro', label: 'Maestro' },
  { id: 'dubrovny', label: 'Dubrovny' },
  { id: 'cardinal', label: 'Cardinal' },
  { id: 'fresca', label: 'Fresca' },
  { id: 'gioco', label: 'Gioco' },
  { id: 'california', label: 'California' },
  { id: 'anarcandy', label: 'Anarcandy' },
  { id: 'caliente', label: 'Caliente' },
  { id: 'celtic', label: 'Celtic' },
  { id: 'chess7', label: 'Chess 7' },
  { id: 'chessboart', label: 'Chessboart' },
  { id: 'chessnut', label: 'Chessnut' },
  { id: 'companion', label: 'Companion' },
  { id: 'cooke', label: 'Cooke' },
  { id: 'fantasy', label: 'Fantasy' },
  { id: 'firi', label: 'Firi' },
  { id: 'governor', label: 'Governor' },
  { id: 'horsey', label: 'Horsey' },
  { id: 'icpieces', label: 'ICpieces' },
  { id: 'kiwen-suwi', label: 'Kiwen Suwi' },
  { id: 'kosal', label: 'Kosal' },
  { id: 'leipzig', label: 'Leipzig' },
  { id: 'letter', label: 'Letter' },
  { id: 'minimal-warmth', label: 'Minimal Warmth' },
  { id: 'mpchess', label: 'MPchess' },
  { id: 'papercut', label: 'Papercut' },
  { id: 'pirouetti', label: 'Pirouetti' },
  { id: 'pixel', label: 'Pixel' },
  { id: 'reillycraig', label: 'Reillycraig' },
  { id: 'rhosgfx', label: 'Rhosgfx' },
  { id: 'riohacha', label: 'Riohacha' },
  { id: 'shahi-ivory-brown', label: 'Shahi Ivory Brown' },
  { id: 'shapes', label: 'Shapes' },
  { id: 'spatial', label: 'Spatial' },
  { id: 'tatiana', label: 'Tatiana' },
  { id: 'totoy', label: 'Totoy' },
  { id: 'xkcd', label: 'XKCD' },
];

export const DEFAULT_BOARD_THEME = 'brown';
export const DEFAULT_PIECE_SET = 'cburnett';

const BOARD_THEME_STORAGE_KEY = 'woodpecker.boardTheme';
const PIECE_SET_STORAGE_KEY = 'woodpecker.pieceSet';
const LICHESS_ASSET_BASE = 'https://lichess1.org/assets';

const PIECE_ROLES: readonly [string, string][] = [
  ['pawn', 'P'],
  ['knight', 'N'],
  ['bishop', 'B'],
  ['rook', 'R'],
  ['queen', 'Q'],
  ['king', 'K'],
];

const loadChoice = (key: string, validIds: readonly string[], fallback: string): string => {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null && validIds.includes(raw)) return raw;
  } catch {
    // Storage may be unavailable (private mode); fall back to the default.
  }
  return fallback;
};

const saveChoice = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors; the choice still applies for this page.
  }
};

const boardThemeIds = BOARD_THEMES.map(theme => theme.id);
const pieceSetIds = PIECE_SETS.map(set => set.id);

export const isBoardTheme = (id: string): boolean => boardThemeIds.includes(id);
export const isPieceSet = (id: string): boolean => pieceSetIds.includes(id);

export const loadBoardTheme = (): string =>
  loadChoice(BOARD_THEME_STORAGE_KEY, boardThemeIds, DEFAULT_BOARD_THEME);

export const loadPieceSet = (): string => loadChoice(PIECE_SET_STORAGE_KEY, pieceSetIds, DEFAULT_PIECE_SET);

export const saveBoardTheme = (id: string): void => saveChoice(BOARD_THEME_STORAGE_KEY, id);
export const savePieceSet = (id: string): void => saveChoice(PIECE_SET_STORAGE_KEY, id);

// The board image and piece images are supplied as CSS custom properties so
// the stylesheet only needs one rule per square/piece color combination.
export const boardAppearanceStyle = (themeId: string, pieceSetId: string): string => {
  const theme = BOARD_THEMES.find(t => t.id === themeId) ?? BOARD_THEMES[0];
  const set = PIECE_SETS.find(p => p.id === pieceSetId) ?? PIECE_SETS[0];
  return [
    `--woodpecker-board-image: url('${LICHESS_ASSET_BASE}/images/board/${theme.file}')`,
    ...PIECE_ROLES.flatMap(([role, code]) => [
      `--woodpecker-piece-${role}-white: url('${LICHESS_ASSET_BASE}/piece/${set.id}/w${code}.svg')`,
      `--woodpecker-piece-${role}-black: url('${LICHESS_ASSET_BASE}/piece/${set.id}/b${code}.svg')`,
    ]),
  ].join('; ');
};
