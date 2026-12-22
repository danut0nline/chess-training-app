import type { Auth } from '../auth';

/**
 * Refreshes the supplementary state shown after an attempt (Lichess
 * submissions and the profile ratings) without redrawing.
 *
 * Both refreshes only update page fields, so the caller can patch once for
 * the whole result instead of once per request.
 */
export const syncAttemptExtras = async (
  auth: Auth,
  loadSubmissions: (redraw?: boolean) => Promise<void>,
): Promise<void> => {
  // Extras are supplementary: a failed refresh must never abort the attempt flow.
  await Promise.allSettled([loadSubmissions(false), auth.refreshPuzzleRating()]);
};
