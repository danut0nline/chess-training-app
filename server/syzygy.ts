import { Chess } from 'chess.js';
import type { SyzygyWdl } from '../shared/endgame.ts';

const SYZYGY_ENDPOINT = 'https://tablebase.lichess.ovh/standard';
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_MOVES = 256;
const MAX_CACHE_ENTRIES = 256;
const CACHE_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 3_000;

const WDL_BY_CATEGORY: Record<string, SyzygyWdl> = {
  win: 2,
  'cursed-win': 1,
  draw: 0,
  'blessed-loss': -1,
  loss: -2,
};

export interface SyzygyMove {
  uci: string;
  san: string;
  wdl: SyzygyWdl;
  dtz: number;
}

export interface SyzygyEvaluation {
  source: 'syzygy';
  wdl: SyzygyWdl;
  dtz: number;
  bestMove: SyzygyMove | null;
  moves: SyzygyMove[];
}

export type SyzygyQueryResult =
  | { kind: 'supported'; evaluation: SyzygyEvaluation }
  | { kind: 'unsupported' }
  | { kind: 'timeout' }
  | { kind: 'failure' };

interface CacheEntry {
  expiresAt: number;
  evaluation: SyzygyEvaluation;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapCategory(category: unknown): SyzygyWdl | undefined {
  return typeof category === 'string' && Object.prototype.hasOwnProperty.call(WDL_BY_CATEGORY, category)
    ? WDL_BY_CATEGORY[category]
    : undefined;
}

function mapMove(value: unknown): SyzygyMove | undefined {
  if (!isRecord(value)) return undefined;
  const wdl = mapCategory(value.category);
  if (
    typeof value.uci !== 'string' ||
    !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(value.uci) ||
    typeof value.san !== 'string' ||
    value.san.length === 0 ||
    value.san.length > 32 ||
    wdl === undefined ||
    typeof value.dtz !== 'number' ||
    !Number.isSafeInteger(value.dtz)
  ) {
    return undefined;
  }
  return { uci: value.uci, san: value.san, wdl, dtz: value.dtz };
}

export function mapSyzygyResponse(value: unknown, fen: string): SyzygyEvaluation | undefined {
  if (!isRecord(value)) return undefined;
  const wdl = mapCategory(value.category);
  if (
    wdl === undefined ||
    typeof value.dtz !== 'number' ||
    !Number.isSafeInteger(value.dtz) ||
    !Array.isArray(value.moves) ||
    value.moves.length > MAX_MOVES
  ) {
    return undefined;
  }
  const moves = value.moves.map(mapMove);
  if (moves.some(move => move === undefined)) return undefined;
  const validMoves = moves as SyzygyMove[];
  let legalMoves: Map<string, string>;
  try {
    legalMoves = new Map(
      new Chess(fen)
        .moves({ verbose: true })
        .map(move => [`${move.from}${move.to}${move.promotion ?? ''}`, move.san]),
    );
  } catch {
    return undefined;
  }
  if (validMoves.some(move => !legalMoves.has(move.uci))) return undefined;
  const normalizedMoves = validMoves.map(move => ({ ...move, san: legalMoves.get(move.uci)! }));
  return {
    source: 'syzygy',
    wdl,
    dtz: value.dtz,
    bestMove: normalizedMoves[0] ?? null,
    moves: normalizedMoves,
  };
}

async function readJsonLimited(response: Response): Promise<unknown> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > MAX_RESPONSE_BYTES) {
    throw new Error('Response too large');
  }
  if (!response.body) throw new Error('Missing response body');

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Response too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}

function isTimeout(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
  );
}

export function createSyzygyClient(
  fetchImpl: typeof fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): (fen: string) => Promise<SyzygyQueryResult> {
  const cache = new Map<string, CacheEntry>();

  return async fen => {
    const now = Date.now();
    const cached = cache.get(fen);
    if (cached && cached.expiresAt > now) {
      cache.delete(fen);
      cache.set(fen, cached);
      return { kind: 'supported', evaluation: cached.evaluation };
    }
    if (cached) cache.delete(fen);

    const url = new URL(SYZYGY_ENDPOINT);
    url.searchParams.set('fen', fen);
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetchImpl(url.toString(), {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal,
      });
      if (response.status === 404) return { kind: 'unsupported' };
      if (!response.ok) return { kind: 'failure' };

      const evaluation = mapSyzygyResponse(await readJsonLimited(response), fen);
      if (!evaluation) return { kind: 'failure' };

      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(fen, { expiresAt: Date.now() + CACHE_TTL_MS, evaluation });
      return { kind: 'supported', evaluation };
    } catch (error) {
      return isTimeout(error, signal) ? { kind: 'timeout' } : { kind: 'failure' };
    }
  };
}
