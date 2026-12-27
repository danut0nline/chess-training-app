import type { Config } from './config.ts';
import { LICHESS_GAME_TIMEOUT_MS } from './lichess.ts';

const MAX_GAME_PGN_BYTES = 512_000;

const lichessGameId = (gameUrl: unknown): string | undefined => {
  if (typeof gameUrl !== 'string') return undefined;
  try {
    const url = new URL(gameUrl);
    if (url.protocol !== 'https:' || !['lichess.org', 'www.lichess.org'].includes(url.hostname))
      return undefined;
    const path = url.pathname.split('/').filter(Boolean);
    const id = path[0] === 'game' ? path[1] : path[0];
    return id && /^[A-Za-z0-9]{8}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
};

const readBoundedText = async (response: Response): Promise<string | undefined> => {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength <= MAX_GAME_PGN_BYTES ? text : undefined;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_GAME_PGN_BYTES) {
        await reader.cancel();
        return undefined;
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
  return new TextDecoder().decode(bytes);
};

export type LichessGamePgnResult = { pgn: string } | { error: string; status: 404 | 502 };

const gamePgnCache = new Map<string, string>();

export async function fetchLichessGamePgn(
  gameUrl: unknown,
  config: Config,
  fetchImpl: typeof fetch,
): Promise<LichessGamePgnResult> {
  const gameId = lichessGameId(gameUrl);
  if (!gameId) return { error: 'The full Lichess game is unavailable for this puzzle', status: 404 };
  const cached = gamePgnCache.get(gameId);
  if (cached !== undefined) return { pgn: cached };
  try {
    const url = new URL(`/game/export/${gameId}`, config.lichessHost);
    url.searchParams.set('clocks', 'false');
    url.searchParams.set('evals', 'false');
    url.searchParams.set('opening', 'false');
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/x-chess-pgn' },
      redirect: 'error',
      signal: AbortSignal.timeout(LICHESS_GAME_TIMEOUT_MS),
    });
    if (!response.ok) return { error: 'Could not retrieve the full Lichess game', status: 502 };
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_GAME_PGN_BYTES)
      return { error: 'The Lichess game is too large to load', status: 502 };
    const pgn = await readBoundedText(response);
    if (pgn === undefined) return { error: 'The Lichess game is too large to load', status: 502 };
    gamePgnCache.set(gameId, pgn);
    return { pgn };
  } catch {
    return { error: 'Could not retrieve the full Lichess game', status: 502 };
  }
}
