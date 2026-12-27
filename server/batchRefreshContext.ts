import { AsyncLocalStorage } from 'node:async_hooks';
import type { BatchDifficulty } from './lichessPuzzleBatch.ts';

export interface BatchRefreshHint {
  angle: string;
  difficulty?: BatchDifficulty;
  nb: number;
}

interface BatchRefreshStore {
  hints: BatchRefreshHint[];
}

const storage = new AsyncLocalStorage<BatchRefreshStore>();

export const runWithBatchRefreshContext = <T>(fn: () => Promise<T>): Promise<T> =>
  storage.run({ hints: [] }, fn);

export const recordBatchRefreshHint = (hint: BatchRefreshHint): void => {
  const store = storage.getStore();
  if (!store) return;
  const key = `${hint.angle}|${hint.difficulty ?? ''}|${hint.nb}`;
  if (store.hints.some(existing => `${existing.angle}|${existing.difficulty ?? ''}|${existing.nb}` === key))
    return;
  store.hints.push(hint);
};

export const currentBatchRefreshHints = (): BatchRefreshHint[] => storage.getStore()?.hints ?? [];

export const encodeBatchRefreshHints = (hints: BatchRefreshHint[]): string =>
  Buffer.from(JSON.stringify(hints)).toString('base64url');

const DIFFICULTIES: readonly BatchDifficulty[] = ['easiest', 'easier', 'normal', 'harder', 'hardest'];
const ANGLE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const decodeBatchRefreshHints = (value: unknown): BatchRefreshHint[] | undefined => {
  if (typeof value !== 'string' || !value || value.length > 2048) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 5) return undefined;
  const hints: BatchRefreshHint[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const rec = entry as Record<string, unknown>;
    const angle = typeof rec.angle === 'string' ? rec.angle.trim() : '';
    const nb = typeof rec.nb === 'number' && Number.isFinite(rec.nb) ? Math.floor(rec.nb) : NaN;
    const difficulty = rec.difficulty;
    if (!ANGLE_PATTERN.test(angle) || !Number.isInteger(nb) || nb < 1 || nb > 500) return undefined;
    if (difficulty !== undefined && !DIFFICULTIES.includes(difficulty as BatchDifficulty)) return undefined;
    hints.push({
      angle,
      nb,
      ...(difficulty === undefined ? {} : { difficulty: difficulty as BatchDifficulty }),
    });
  }
  return hints;
};
