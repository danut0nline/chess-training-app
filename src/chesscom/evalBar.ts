import { winPercentWhite } from '../../shared/chesscomAnalysis';

export interface EvalBarState {
  whitePercent: number;
  label: string;
  available: boolean;
}

export const formatEval = (cp: number | null, mate: number | null): string => {
  if (mate !== null) return `${mate > 0 ? '+' : ''}M${mate}`;
  if (cp === null) return '0.0';
  const v = cp / 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
};

export const evalBarState = (cp: number | null, mate: number | null): EvalBarState => {
  if (cp === null && mate === null) {
    return { whitePercent: 50, label: '—', available: false };
  }
  const whitePercent = Math.max(0, Math.min(100, winPercentWhite(cp, mate)));
  return { whitePercent, label: formatEval(cp, mate), available: true };
};
