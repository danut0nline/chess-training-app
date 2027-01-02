import type { EngineEval } from '../../shared/chesscomAnalysis';

export const STOCKFISH_NAME = 'stockfish-19-lite-single';
// Safe default for typical machines: single-threaded lite NNUE, depth 12 per position, sequential.
export const DEFAULT_ANALYSIS_DEPTH = 12;

type Resolver = (value: EngineEval) => void;

export interface MultiPvLine {
  multipv: number;
  cp: number | null;
  mate: number | null;
  pv: string[];
  depth: number;
}

const parseScore = (line: string): Pick<EngineEval, 'cp' | 'mate'> | null => {
  // Example: "info depth 12 ... score cp 34 ..." or "score mate -2"
  const mate = line.match(/\bscore\s+mate\s+(-?\d+)/);
  if (mate) return { cp: null, mate: parseInt(mate[1]!, 10) };
  const cp = line.match(/\bscore\s+cp\s+(-?\d+)/);
  if (cp) return { cp: parseInt(cp[1]!, 10), mate: null };
  return null;
};

const parseBestMove = (line: string): string | null => {
  const m = line.match(/^bestmove\s+(\S+)/);
  if (!m) return null;
  const uci = m[1]!;
  return uci === '(none)' ? null : uci;
};

const parsePvLine = (line: string): MultiPvLine | null => {
  if (!line.startsWith('info ')) return null;
  const pvMatch = line.match(/\bpv\s+(.+)$/);
  if (!pvMatch) return null;
  const pv = pvMatch[1]!.trim().split(/\s+/).filter(Boolean);
  if (!pv.length) return null;
  const depth = parseInt(line.match(/\bdepth\s+(\d+)/)?.[1] ?? '0', 10);
  if (!Number.isFinite(depth) || depth <= 0) return null;
  const multipv = parseInt(line.match(/\bmultipv\s+(\d+)/)?.[1] ?? '1', 10);
  const score = parseScore(line) ?? { cp: null, mate: null };
  return { multipv: Number.isFinite(multipv) ? multipv : 1, cp: score.cp, mate: score.mate, pv, depth };
};

export class StockfishEngine {
  private worker: Worker;
  private ready: Promise<void>;
  private current: {
    resolve: Resolver;
    reject: (error: Error) => void;
    score: Pick<EngineEval, 'cp' | 'mate'> | null;
  } | null = null;
  private multiCurrent: {
    resolve: (lines: MultiPvLine[]) => void;
    reject: (error: Error) => void;
    lines: Map<number, MultiPvLine>;
  } | null = null;
  private waiters: Array<{
    test: (line: string) => boolean;
    resolve: () => void;
    reject: (e: Error) => void;
  }> = [];
  private dead = false;

  constructor(url: string) {
    this.worker = new Worker(url);
    this.worker.onmessage = (e: MessageEvent) => this.onLine(String(e.data ?? ''));
    this.worker.onerror = () => this.onError(new Error('Stockfish worker error'));
    this.worker.onmessageerror = () => this.onError(new Error('Stockfish worker message error'));
    this.ready = this.init();
  }

  private onError(err: Error): void {
    this.dead = true;
    if (this.current) {
      const c = this.current;
      this.current = null;
      c.reject(err);
    }
    if (this.multiCurrent) {
      const c = this.multiCurrent;
      this.multiCurrent = null;
      c.reject(err);
    }
    for (const w of this.waiters) w.reject(err);
    this.waiters = [];
  }

  private onLine(line: string): void {
    for (let i = 0; i < this.waiters.length; i++) {
      const w = this.waiters[i]!;
      if (w.test(line)) {
        this.waiters.splice(i, 1);
        w.resolve();
        break;
      }
    }
    if (this.multiCurrent) {
      const pv = parsePvLine(line);
      if (pv) this.multiCurrent.lines.set(pv.multipv, pv);
      if (line.startsWith('bestmove ')) {
        const c = this.multiCurrent;
        this.multiCurrent = null;
        c.resolve([...c.lines.values()].sort((a, b) => a.multipv - b.multipv));
      }
      return;
    }
    if (!this.current) return;
    const score = parseScore(line);
    if (score) this.current.score = score;
    const best = parseBestMove(line);
    if (best !== null || line.startsWith('bestmove ')) {
      const c = this.current;
      this.current = null;
      c.resolve({ cp: c.score?.cp ?? null, mate: c.score?.mate ?? null, bestUci: best });
    }
  }

  private send(cmd: string): void {
    this.worker.postMessage(cmd);
  }

  private waitFor(test: (line: string) => boolean): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.waiters.push({ test, resolve, reject });
    });
  }

  private async init(): Promise<void> {
    this.send('uci');
    await this.waitFor(l => l === 'uciok');
    // Keep engine light/safe.
    this.send('setoption name Threads value 1');
    this.send('setoption name Hash value 16');
    this.send('isready');
    await this.waitFor(l => l === 'readyok');
  }

  async evaluate(fen: string, depth: number): Promise<EngineEval> {
    await this.ready;
    if (this.dead) throw new Error('Engine is not available');
    this.send('ucinewgame');
    this.send(`position fen ${fen}`);
    this.send('isready');
    await this.waitFor(l => l === 'readyok');
    const result = new Promise<EngineEval>((resolve, reject) => {
      this.current = { resolve, reject, score: null };
    });
    this.send(`go depth ${depth}`);
    return result;
  }

  async evaluateMultiPv(fen: string, depth: number, multiPv: number): Promise<MultiPvLine[]> {
    await this.ready;
    if (this.dead) throw new Error('Engine is not available');
    this.send('ucinewgame');
    this.send(`setoption name MultiPV value ${multiPv}`);
    this.send(`position fen ${fen}`);
    this.send('isready');
    await this.waitFor(l => l === 'readyok');
    const result = new Promise<MultiPvLine[]>((resolve, reject) => {
      this.multiCurrent = { resolve, reject, lines: new Map() };
    });
    this.send(`go depth ${depth}`);
    const lines = await result;
    // Reset to single PV for normal analysis callers.
    this.send('setoption name MultiPV value 1');
    return lines;
  }

  stop(): void {
    if (!this.dead) this.send('stop');
  }

  destroy(): void {
    this.dead = true;
    try {
      this.send('quit');
    } catch {
      // ignore
    }
    try {
      this.worker.terminate();
    } catch {
      // ignore
    }
    if (this.current) {
      const c = this.current;
      this.current = null;
      c.resolve({ cp: c.score?.cp ?? null, mate: c.score?.mate ?? null, bestUci: null });
    }
    if (this.multiCurrent) {
      const c = this.multiCurrent;
      this.multiCurrent = null;
      c.resolve([...c.lines.values()]);
    }
    for (const w of this.waiters) w.reject(new Error('Engine stopped'));
    this.waiters = [];
  }
}
