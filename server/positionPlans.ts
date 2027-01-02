import { createRequire } from 'node:module';
import { Chess } from 'chess.js';
import { Hono } from 'hono';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import type { PositionPlansRequest, PositionPlansResponse } from '../shared/positionPlans.ts';
import { buildPlans as buildPlansFromLines } from '../shared/positionPlans.ts';

export const buildPlans = (fen: string, lines: PvLine[], limit: number) =>
  buildPlansFromLines(
    fen,
    lines.map(l => ({ multipv: l.multipv, cp: l.score.cp, mate: l.score.mate, pv: l.pv })),
    limit,
  );

const require = createRequire(import.meta.url);

const DEFAULT_DEPTH = 14;
const DEFAULT_MULTIPV = 6;
const MAX_MULTIPV = 8;
const MAX_DEPTH = 20;
const ENGINE_TIMEOUT_MS = 20_000;
const ENGINE_NAME = 'stockfish-19-lite-single';

type Score = { cp: number | null; mate: number | null };

type PvLine = {
  multipv: number;
  score: Score;
  pv: string[];
};

type StockfishEngine = {
  listener?: (line: string) => void;
  processCommand?: (cmd: string) => void;
  terminate?: () => void;
  ccall?: (...args: unknown[]) => unknown;
};

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
};

const parseScore = (line: string): Score | null => {
  const mate = line.match(/\bscore\s+mate\s+(-?\d+)/);
  if (mate) return { cp: null, mate: parseInt(mate[1]!, 10) };
  const cp = line.match(/\bscore\s+cp\s+(-?\d+)/);
  if (cp) return { cp: parseInt(cp[1]!, 10), mate: null };
  return null;
};

const parseInfoLine = (line: string): PvLine | null => {
  if (!line.startsWith('info ')) return null;
  const pvMatch = line.match(/\bpv\s+(.+)$/);
  if (!pvMatch) return null;
  const moves = pvMatch[1]!.trim().split(/\s+/).filter(Boolean);
  if (!moves.length) return null;
  const multipv = parseInt(line.match(/\bmultipv\s+(\d+)/)?.[1] ?? '1', 10);
  const depth = parseInt(line.match(/\bdepth\s+(\d+)/)?.[1] ?? '0', 10);
  if (!Number.isFinite(depth) || depth <= 0) return null;
  const score = parseScore(line) ?? { cp: null, mate: null };
  return { multipv: Number.isFinite(multipv) ? multipv : 1, score, pv: moves };
};

// Engine is created per request and terminated in finally.

export const analyzePositionPlans = async (
  fen: string,
  options?: { multiPv?: number; depth?: number; timeoutMs?: number },
): Promise<{ lines: PvLine[]; depth: number; multiPv: number }> => {
  const depth = clampInt(options?.depth, DEFAULT_DEPTH, 1, MAX_DEPTH);
  const multiPv = clampInt(options?.multiPv, DEFAULT_MULTIPV, 1, MAX_MULTIPV);
  const timeoutMs = options?.timeoutMs ?? ENGINE_TIMEOUT_MS;

  const initEngine = require('stockfish') as (
    name?: string,
    listener?: (line: string) => void,
  ) => StockfishEngine;
  const linesByPv = new Map<number, PvLine>();
  let readyResolve: (() => void) | null = null;
  let bestMoveResolve: (() => void) | null = null;

  const instance: StockfishEngine = initEngine('stockfish-19-lite-single.js', (line: string) => {
    if (line === 'uciok') readyResolve?.();
    const parsed = parseInfoLine(line);
    if (parsed) linesByPv.set(parsed.multipv, parsed);
    if (line.startsWith('bestmove ')) bestMoveResolve?.();
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Stockfish startup timed out')),
        Math.min(timeoutMs, 10_000),
      );
      readyResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      try {
        instance.processCommand?.('uci');
      } catch (err) {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          instance.processCommand?.('stop');
        } catch {
          // ignore
        }
        setTimeout(() => resolve(), 500);
      }, timeoutMs);
      bestMoveResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      try {
        instance.processCommand?.('setoption name Threads value 1');
        instance.processCommand?.('setoption name Hash value 16');
        instance.processCommand?.(`setoption name MultiPV value ${multiPv}`);
        instance.processCommand?.(`position fen ${fen}`);
        instance.processCommand?.(`go depth ${depth}`);
      } catch (err) {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    return { lines: [...linesByPv.values()], depth, multiPv };
  } finally {
    try {
      instance.terminate?.();
    } catch {
      // ignore
    }
  }
};

export const positionPlansRoutes = (deps: { db: Db }): Hono<Env> => {
  const app = new Hono<Env>();
  app.use('*', requireUser(deps.db));

  app.post('/', async c => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<PositionPlansRequest>;
    const fen = typeof body.fen === 'string' ? body.fen.trim() : '';
    if (!fen) return c.json({ error: 'FEN is required' }, 400);
    if (fen.length > 120) return c.json({ error: 'FEN is too long' }, 400);

    let chess: Chess;
    try {
      chess = new Chess(fen);
    } catch {
      return c.json({ error: 'Invalid FEN' }, 400);
    }

    const normalizedFen = chess.fen();
    const turn = chess.turn() === 'w' ? 'white' : 'black';
    const depth = clampInt(body.depth, DEFAULT_DEPTH, 1, MAX_DEPTH);
    const multiPv = clampInt(body.multiPv, DEFAULT_MULTIPV, 1, MAX_MULTIPV);

    try {
      const { lines } = await analyzePositionPlans(normalizedFen, { depth, multiPv });
      const plans = buildPlans(normalizedFen, lines, multiPv);
      if (!plans.length) return c.json({ error: 'No legal engine plans found for this position' }, 422);
      const response: PositionPlansResponse = {
        fen: normalizedFen,
        turn,
        plans,
        depth,
        multiPv,
        engine: ENGINE_NAME,
      };
      return c.json(response);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Engine analysis failed';
      return c.json({ error: message }, 500);
    }
  });

  return app;
};
