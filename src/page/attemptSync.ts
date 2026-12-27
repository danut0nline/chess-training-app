import type { Auth } from '../auth';

/**
 * Refreshes the supplementary state shown after an attempt (Lichess
 * submissions and the profile ratings) without blocking the attempt response
 * or loading of the next puzzle.
 *
 * Each refresh runs in the background and invokes `onUpdate` (typically the
 * page redraw) when it settles, so slow or hung requests never delay play.
 */
export const syncAttemptExtras = (
  auth: Pick<Auth, 'refreshPuzzleRating'>,
  loadSubmissions: (redraw?: boolean) => Promise<void>,
  onUpdate: () => void = () => {},
): void => {
  const notify = () => {
    try {
      onUpdate();
    } catch {
      // Supplementary updates must never surface as unhandled rejections.
    }
  };
  const refresh = (task: Promise<void>) => {
    void task.then(notify, notify);
  };
  refresh(loadSubmissions(false));
  refresh(auth.refreshPuzzleRating());
};
