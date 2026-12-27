import { describe, expect, it, vi } from 'vitest';
import { syncAttemptExtras } from '../attemptSync';

describe('syncAttemptExtras', () => {
  it('refreshes submissions and ratings in the background and notifies as each settles', async () => {
    let resolveSubmissions!: () => void;
    let resolveRating!: () => void;
    const loadSubmissions = vi.fn(
      () =>
        new Promise<void>(resolve => {
          resolveSubmissions = resolve;
        }),
    );
    const auth = {
      refreshPuzzleRating: vi.fn(
        () =>
          new Promise<void>(resolve => {
            resolveRating = resolve;
          }),
      ),
    };
    const onUpdate = vi.fn();

    syncAttemptExtras(auth, loadSubmissions, onUpdate);

    expect(loadSubmissions).toHaveBeenCalledWith(false);
    expect(auth.refreshPuzzleRating).toHaveBeenCalledTimes(1);
    expect(onUpdate).not.toHaveBeenCalled();

    resolveSubmissions();
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(auth.refreshPuzzleRating).toHaveBeenCalledTimes(1);

    resolveRating();
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(2));
  });

  it('does not throw when background refreshes reject', async () => {
    const loadSubmissions = vi.fn(async () => {
      throw new Error('submissions failed');
    });
    const auth = {
      refreshPuzzleRating: vi.fn(async () => {
        throw new Error('rating failed');
      }),
    };
    const onUpdate = vi.fn();

    expect(() => syncAttemptExtras(auth, loadSubmissions, onUpdate)).not.toThrow();

    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(2));
  });
});
