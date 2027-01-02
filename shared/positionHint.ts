import { Chess, type Square } from 'chess.js';

export interface PositionHintOptions {
  objective?: 'win' | 'draw';
  sideToTrain?: 'white' | 'black';
}

type Color = 'w' | 'b';

const FILES = 'abcdefgh';
const squareOf = (file: number, rank: number): Square => `${FILES[file]}${rank + 1}` as Square;
const colorName = (c: Color): string => (c === 'w' ? 'White' : 'Black');
const pieceName: Record<string, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

const pieceValue: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const materialSummary = (game: Chess): { w: number; b: number; text: string } => {
  const counts: Record<Color, Record<string, number>> = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0 },
  };
  let w = 0;
  let b = 0;
  for (const row of game.board()) {
    for (const p of row) {
      if (!p || p.type === 'k') continue;
      counts[p.color][p.type] = (counts[p.color][p.type] ?? 0) + 1;
      const v = pieceValue[p.type] ?? 0;
      if (p.color === 'w') w += v;
      else b += v;
    }
  }
  const part = (c: Color): string => {
    const items = (['q', 'r', 'b', 'n', 'p'] as const)
      .filter(t => counts[c][t] > 0)
      .map(t => `${counts[c][t]} ${pieceName[t]}${counts[c][t] > 1 ? 's' : ''}`);
    return items.length ? items.join(', ') : 'king only';
  };
  const diff = w - b;
  const balance =
    diff === 0
      ? 'Material is equal.'
      : diff > 0
        ? `White is up ${diff} point${diff === 1 ? '' : 's'} of material.`
        : `Black is up ${-diff} point${-diff === 1 ? '' : 's'} of material.`;
  return { w, b, text: `Material: White has ${part('w')}; Black has ${part('b')}. ${balance}` };
};

const pawnsByFile = (game: Chess, color: Color): number[] => {
  const files = Array(8).fill(0) as number[];
  for (let file = 0; file < 8; file++) {
    for (let rank = 0; rank < 8; rank++) {
      const p = game.get(squareOf(file, rank));
      if (p?.type === 'p' && p.color === color) files[file]++;
    }
  }
  return files;
};

const hasPawnOnFile = (files: number[], file: number): boolean => (files[file] ?? 0) > 0;

const passedPawns = (game: Chess, color: Color): string[] => {
  const res: string[] = [];
  for (let file = 0; file < 8; file++) {
    for (let rank = 0; rank < 8; rank++) {
      const sq = squareOf(file, rank);
      const p = game.get(sq);
      if (p?.type !== 'p' || p.color !== color) continue;
      let blocked = false;
      for (let df = -1; df <= 1; df++) {
        const f = file + df;
        if (f < 0 || f > 7) continue;
        const start = color === 'w' ? rank + 1 : 0;
        const end = color === 'w' ? 7 : rank - 1;
        for (let r = start; r <= end; r++) {
          const ep = game.get(squareOf(f, r));
          if (ep?.type === 'p' && ep.color !== color) blocked = true;
        }
      }
      if (!blocked) res.push(sq);
    }
  }
  return res;
};

const isolatedPawns = (files: number[]): number[] => {
  const res: number[] = [];
  for (let f = 0; f < 8; f++) {
    if (files[f] <= 0) continue;
    const left = f > 0 ? files[f - 1] : 0;
    const right = f < 7 ? files[f + 1] : 0;
    if (left === 0 && right === 0) res.push(f);
  }
  return res;
};

const doubledFiles = (files: number[]): number[] => files.map((n, f) => (n > 1 ? f : -1)).filter(f => f >= 0);

const badBishops = (game: Chess, color: Color): string[] => {
  const notes: string[] = [];
  for (let file = 0; file < 8; file++) {
    for (let rank = 0; rank < 8; rank++) {
      const sq = squareOf(file, rank);
      const p = game.get(sq);
      if (p?.type !== 'b' || p.color !== color) continue;
      const bishopIsLight = (file + rank) % 2 !== 0;
      let same = 0;
      let total = 0;
      for (let f = 0; f < 8; f++) {
        for (let r = 0; r < 8; r++) {
          const pawn = game.get(squareOf(f, r));
          if (pawn?.type !== 'p' || pawn.color !== color) continue;
          total++;
          const pawnIsLight = (f + r) % 2 !== 0;
          if (pawnIsLight === bishopIsLight) same++;
        }
      }
      if (total >= 3 && same >= 3 && same >= Math.ceil(total * 0.6)) {
        notes.push(
          `${colorName(color)}'s ${bishopIsLight ? 'light' : 'dark'}-squared bishop is limited by its own pawns`,
        );
      }
    }
  }
  return notes;
};

const kingSafety = (game: Chess, color: Color): string | undefined => {
  let kingSq: Square | undefined;
  for (let file = 0; file < 8; file++) {
    for (let rank = 0; rank < 8; rank++) {
      const sq = squareOf(file, rank);
      const p = game.get(sq);
      if (p?.type === 'k' && p.color === color) kingSq = sq;
    }
  }
  if (!kingSq) return undefined;
  const file = FILES.indexOf(kingSq[0]!);
  const rank = Number(kingSq[1]) - 1;
  const homeRank = color === 'w' ? 0 : 7;
  const pawnRank = color === 'w' ? rank + 1 : rank - 1;
  if (rank === homeRank && (file <= 2 || file >= 6) && pawnRank >= 0 && pawnRank <= 7) {
    let shield = 0;
    for (let df = -1; df <= 1; df++) {
      const f = file + df;
      if (f < 0 || f > 7) continue;
      const p = game.get(squareOf(f, pawnRank));
      if (p?.type === 'p' && p.color === color) shield++;
    }
    if (shield <= 1) return `${colorName(color)}'s king has a thin pawn cover.`;
  }
  if (file >= 2 && file <= 5 && (color === 'w' ? rank >= 2 : rank <= 5))
    return `${colorName(color)}'s king is exposed in the center/open.`;
  return undefined;
};

const openFilesForRooks = (game: Chess): string[] => {
  const wf = pawnsByFile(game, 'w');
  const bf = pawnsByFile(game, 'b');
  const notes: string[] = [];
  for (let file = 0; file < 8; file++) {
    for (let rank = 0; rank < 8; rank++) {
      const sq = squareOf(file, rank);
      const p = game.get(sq);
      if (p?.type !== 'r') continue;
      const own = p.color === 'w' ? wf : bf;
      const enemy = p.color === 'w' ? bf : wf;
      if (!hasPawnOnFile(own, file) && !hasPawnOnFile(enemy, file))
        notes.push(`${colorName(p.color)} has a rook on the open ${FILES[file]}-file`);
      else if (!hasPawnOnFile(own, file) && hasPawnOnFile(enemy, file))
        notes.push(`${colorName(p.color)} has a rook on the semi-open ${FILES[file]}-file`);
    }
  }
  return [...new Set(notes)].slice(0, 2);
};

const pawnMajority = (game: Chess): string | undefined => {
  const w = pawnsByFile(game, 'w');
  const b = pawnsByFile(game, 'b');
  const wKing = w.slice(0, 4).reduce((a, n) => a + n, 0);
  const wQueen = w.slice(4).reduce((a, n) => a + n, 0);
  const bKing = b.slice(0, 4).reduce((a, n) => a + n, 0);
  const bQueen = b.slice(4).reduce((a, n) => a + n, 0);
  if (wKing > bKing && wQueen <= bQueen) return 'White has a queenside pawn majority.';
  if (wQueen > bQueen && wKing <= bKing) return 'White has a kingside pawn majority.';
  if (bKing > wKing && bQueen <= wQueen) return 'Black has a queenside pawn majority.';
  if (bQueen > wQueen && bKing <= wKing) return 'Black has a kingside pawn majority.';
  return undefined;
};

const analyzePosition = (fen: string): { turn: Color; parts: string[] } | undefined => {
  let game: Chess;
  try {
    game = new Chess(fen);
  } catch {
    return undefined;
  }
  const turn = game.turn();
  const parts: string[] = [];
  parts.push(materialSummary(game).text);

  const wf = pawnsByFile(game, 'w');
  const bf = pawnsByFile(game, 'b');
  const structure: string[] = [];
  const wPassed = passedPawns(game, 'w');
  const bPassed = passedPawns(game, 'b');
  if (wPassed.length)
    structure.push(`White has a passed pawn${wPassed.length > 1 ? 's' : ''} on ${wPassed.join(', ')}`);
  if (bPassed.length)
    structure.push(`Black has a passed pawn${bPassed.length > 1 ? 's' : ''} on ${bPassed.join(', ')}`);
  const wIso = isolatedPawns(wf);
  const bIso = isolatedPawns(bf);
  if (wIso.length)
    structure.push(
      `White has isolated pawn${wIso.length > 1 ? 's' : ''} on the ${wIso.map(f => FILES[f]).join(', ')}-file${wIso.length > 1 ? 's' : ''}`,
    );
  if (bIso.length)
    structure.push(
      `Black has isolated pawn${bIso.length > 1 ? 's' : ''} on the ${bIso.map(f => FILES[f]).join(', ')}-file${bIso.length > 1 ? 's' : ''}`,
    );
  const wDoubled = doubledFiles(wf);
  const bDoubled = doubledFiles(bf);
  if (wDoubled.length)
    structure.push(
      `White has doubled pawns on the ${wDoubled.map(f => FILES[f]).join(', ')}-file${wDoubled.length > 1 ? 's' : ''}`,
    );
  if (bDoubled.length)
    structure.push(
      `Black has doubled pawns on the ${bDoubled.map(f => FILES[f]).join(', ')}-file${bDoubled.length > 1 ? 's' : ''}`,
    );
  const majority = pawnMajority(game);
  if (majority) structure.push(majority);
  if (structure.length) parts.push(`Pawn structure: ${structure.join('. ')}.`);

  const pieceNotes: string[] = [
    ...badBishops(game, 'w'),
    ...badBishops(game, 'b'),
    ...openFilesForRooks(game),
  ];
  const wk = kingSafety(game, 'w');
  const bk = kingSafety(game, 'b');
  if (wk) pieceNotes.push(wk);
  if (bk) pieceNotes.push(bk);
  if (pieceNotes.length) parts.push(`Piece placement: ${pieceNotes.slice(0, 4).join('. ')}.`);

  return { turn, parts };
};

export const positionPlanSummary = (fen: string): string | undefined => {
  const analysis = analyzePosition(fen);
  if (!analysis) return undefined;
  return analysis.parts.join(' ');
};

export const positionHint = (fen: string, opts: PositionHintOptions = {}): string => {
  const analysis = analyzePosition(fen);
  if (!analysis) {
    return 'Inspect the position: compare material, king safety, pawn structure, and the most active pieces before choosing a plan.';
  }

  const side = colorName(analysis.turn);
  const parts: string[] = [];
  parts.push(`${side} to move.`);

  if (opts.sideToTrain) {
    const train = opts.sideToTrain === 'white' ? 'White' : 'Black';
    const goal = opts.objective === 'draw' ? 'hold a draw (or better)' : 'convert the advantage';
    parts.push(
      `You are training ${train}; aim to ${goal} without rushing into a move that changes the position's character.`,
    );
  }

  parts.push(...analysis.parts);
  parts.push('Use these clues to choose a plan; the hint does not show the solution move.');
  return parts.join(' ');
};
