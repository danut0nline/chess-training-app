import { Chess } from 'chess.js';

export interface PositionPlanArrow {
  orig: string;
  dest: string;
  brush: string;
}

export interface PositionPlan {
  multipv: number;
  uci: string;
  san: string;
  from: string;
  to: string;
  piece: string;
  captured?: string;
  promotion?: string;
  evalCp: number | null;
  mate: number | null;
  pv: string[];
  arrows: PositionPlanArrow[];
  text: string;
}

export interface PositionPlansResponse {
  fen: string;
  turn: 'white' | 'black';
  plans: PositionPlan[];
  depth: number;
  multiPv: number;
  engine: string;
}

export interface PositionPlansRequest {
  fen: string;
  multiPv?: number;
  depth?: number;
}

export type EngineLine = {
  multipv: number;
  cp: number | null;
  mate: number | null;
  pv: string[];
};

const pieceNames: Record<string, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

export const buildPlans = (fen: string, lines: EngineLine[], limit: number): PositionPlan[] => {
  const sorted = [...lines].sort((a, b) => a.multipv - b.multipv).slice(0, limit);
  const plans: PositionPlan[] = [];
  for (const line of sorted) {
    const uci = line.pv[0];
    if (!uci) continue;
    const chess = new Chess(fen);
    let move;
    try {
      move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: (uci.slice(4, 5) || undefined) as 'q' | 'r' | 'b' | 'n' | undefined,
      });
    } catch {
      continue;
    }
    if (!move) continue;

    const mover = pieceNames[move.piece] ?? move.piece;
    const arrows: PositionPlanArrow[] = [{ orig: move.from, dest: move.to, brush: 'green' }];
    const followUps: string[] = [];
    const planChess = new Chess(fen);
    planChess.move({ from: move.from, to: move.to, promotion: move.promotion });
    const movingColor = move.color;
    let lastMove = move;
    for (const nextUci of line.pv.slice(1, 6)) {
      let next;
      try {
        next = planChess.move({
          from: nextUci.slice(0, 2),
          to: nextUci.slice(2, 4),
          promotion: (nextUci.slice(4, 5) || undefined) as 'q' | 'r' | 'b' | 'n' | undefined,
        });
      } catch {
        break;
      }
      if (!next) break;
      if (next.color === movingColor) {
        followUps.push(`${pieceNames[next.piece] ?? next.piece} to ${next.to}`);
        arrows.push({ orig: next.from, dest: next.to, brush: arrows.length === 1 ? 'yellow' : 'blue' });
      }
      lastMove = next;
      if (followUps.length >= 2) break;
    }

    let text = '';
    if (move.flags.includes('k') || move.flags.includes('q')) {
      text = `Castle ${move.flags.includes('k') ? 'kingside' : 'queenside'} to improve king safety and connect rooks`;
    } else if (move.captured) {
      const captured = pieceNames[move.captured] ?? move.captured;
      text = `The ${mover} on ${move.from} captures the ${captured} on ${move.to}`;
    } else if (move.promotion) {
      const promoted = pieceNames[move.promotion] ?? move.promotion;
      text = `Push the pawn from ${move.from} to ${move.to} and promote to a ${promoted}`;
    } else {
      text = `Move the ${mover} from ${move.from} to ${move.to}`;
    }
    if (followUps.length) text += `, then plan ${followUps.join(' and ')}`;
    if (lastMove.san.includes('#')) text += ', threatening mate';
    else if (lastMove.san.includes('+')) text += ', with check';

    plans.push({
      multipv: line.multipv,
      evalCp: line.cp,
      mate: line.mate,
      uci,
      san: move.san,
      from: move.from,
      to: move.to,
      piece: move.piece,
      ...(move.captured ? { captured: move.captured } : {}),
      ...(move.promotion ? { promotion: move.promotion } : {}),
      pv: line.pv,
      arrows,
      text,
    });
  }
  return plans;
};
