// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { StockfishEngine } from './engine';

afterEach(() => vi.unstubAllGlobals());

it('rejects an active evaluation when the worker fails', async () => {
  class FailingWorker {
    onmessage?: (event: { data: string }) => void;
    onerror?: () => void;
    postMessage(command: string) {
      if (command === 'uci') queueMicrotask(() => this.onmessage?.({ data: 'uciok' }));
      if (command === 'isready') queueMicrotask(() => this.onmessage?.({ data: 'readyok' }));
      if (command.startsWith('go ')) queueMicrotask(() => this.onerror?.());
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', FailingWorker);
  const engine = new StockfishEngine('stockfish.js');
  await expect(engine.evaluate('fen', 12)).rejects.toThrow('Stockfish worker error');
  engine.destroy();
});
