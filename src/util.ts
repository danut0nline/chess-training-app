const normalizeBasePath = (pathname: string): string => {
  const path = pathname.replace(/^\/+|\/+$/g, '');
  return path ? `/${path}` : '';
};

export const BASE_PATH = normalizeBasePath(location.pathname);

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Coalesces repeated redraw requests into one call per microtask batch.
 *
 * Async loads that settle together then patch the page once instead of once
 * per request. Interaction handlers keep calling redraw synchronously.
 */
export const coalesceRedraw = (redraw: () => void): (() => void) => {
  let scheduled = false;
  return () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      redraw();
    });
  };
};
