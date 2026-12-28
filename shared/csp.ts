/**
 * Single source of truth for the app's Content-Security-Policy.
 *
 * The policy reaches the browser three ways:
 * - as an HTTP header set by the Hono app (`server/app.ts`),
 * - as an HTTP header set by Vercel (`vercel.json`),
 * - as a `<meta http-equiv>` tag in the static `index.html` shell (dev/Vite).
 *
 * `server/tests/csp.test.ts` asserts the two static copies match these values,
 * so a change here must be mirrored there or CI fails.
 */

// `'unsafe-inline'` for styles is required because Snabbdom renders inline
// `style` attributes. Origins are limited to the app itself plus Lichess assets.
const DIRECTIVES = [
  "default-src 'self'",
  // Stockfish runs as WebAssembly; Chrome requires 'wasm-unsafe-eval' for it.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://lichess1.org",
  'media-src https://lichess1.org',
  "connect-src 'self' https://api.chess.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
] as const;

// `frame-ancestors` can only be expressed as an HTTP header, never in a meta
// tag, so it is appended to the header policy only.
const FRAME_ANCESTORS = "frame-ancestors 'none'";

/** Full policy for HTTP headers (Hono and Vercel). */
export const CSP_HEADER = [...DIRECTIVES, FRAME_ANCESTORS].join('; ');

/** Policy for the `index.html` meta tag: identical minus `frame-ancestors`. */
export const CSP_META = DIRECTIVES.join('; ');
