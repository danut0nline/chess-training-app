# AGENTS.md

## Commands

Uses `pnpm` (`pnpm@10.17.1`, Node 24 in CI; run via `corepack pnpm` if `pnpm` is not on `PATH`).

CI runs all four checks in `.github/workflows/ci.yml`:

- `pnpm tsc` — typecheck the frontend (`tsc --noEmit`) **and** the server (`tsc --noEmit -p tsconfig.server.json`)
- `pnpm check-format` — `prettier --check .` across the **entire repo** (only `/pnpm-lock.yaml` is ignored, so Markdown, HTML, SCSS, JSON, and TS are all checked; fix with `pnpm format`)
- `pnpm test` — run Vitest once (`vitest run`; frontend tests in `jsdom`, server tests declare `// @vitest-environment node`)
- `pnpm build` — `tsc && vite build` (production deploys with `pnpm build --base=/api/ui`)

Dev and data scripts:

- `pnpm dev` — Vite UI (`/api` is proxied to `localhost:8080`)
- `pnpm dev:server` — Hono API on `localhost:8080` (Node 24 runs the TypeScript directly)
- `pnpm migrate` — apply the SQLite schema to `DATABASE_URL`
- `pnpm import-puzzles` — import the Lichess puzzle dump (supports `--file`, `--limit`, `--db`)

Focused test runs (always run from the repository root—tests read fixtures via root-relative paths):

- Single file: `pnpm test src/scraper/tests/scrape.test.ts`
- Single test by name: `pnpm test -t "team swiss"`

## Architecture & Conventions

- **Snabbdom VDOM modules (`src/main.ts`)**:
  - `init()` loads **only** `attributesModule`, `eventListenersModule`, and `classModule` (`propsModule` and `styleModule` are **not** loaded).
  - Put DOM attributes and inline styles under `attrs: { ... }` (including `value`, `checked`, `type`, `readonly`, `required`, and `style`), static classes in the selector (`h('div.card.mb-5', ...)`), and dynamic classes in `class: { ... }`. Passing `props` or `style` keys on VNode data silently does nothing.
  - Pages in `src/page/` are stateful classes with `render()` and `redraw = () => this.app.redraw(this.render())`, wrapped in `layout(this.app, ...)` (`src/view/layout.ts`, which patches `<body>`). Clean up active streams, timers or polling loops in a Snabbdom `hook: { destroy: () => ... }` (see `src/page/bulkShow.ts` and `src/page/woodpeckerRun.ts`).
  - Third-party widgets that own their DOM (chessground in `src/page/woodpeckerRun.ts`) must live in a VNode with no children; initialize in `hook.insert` and destroy in `hook.destroy`.
- **Routing & base path (`src/routing.ts`, `src/util.ts`)**:
  - `BASE_PATH` comes from `location.pathname`; `page` is configured with `page.base(BASE_PATH)` and `hashbang: true`.
  - Build internal `<a>` links with `href('/path')` or `url('/path')` from `src/view/util.ts` so `BASE_PATH` is preserved; navigate programmatically with `page('/path')`.
  - New endpoint UIs must be registered in both `src/endpoints.ts` (populates the home page and navbar dropdown) and `src/routing.ts` (wrap with `withAuth(me => ...)` if OAuth is required).
- **TypeScript constraints (`tsconfig.json`)**:
  - `erasableSyntaxOnly: true` forbids `enum`, `namespace`, and constructor parameter properties (`constructor(readonly app: App)` fails `tsc`—declare class fields explicitly).
  - `verbatimModuleSyntax: true`, `noUnusedLocals: true`, and `noUnusedParameters: true` are enabled; use `import type` for type-only imports and prefix unused callback parameters with `_`.
  - Frontend imports are extensionless (`./util`). Server/scripts are executed by Node directly, so they must keep the `.ts` extension in relative imports (`./db.ts`).
- **Selective Bootstrap 5 bundle (`scss/_bootstrap.scss`, `src/main.ts`)**:
  - Only selected Bootstrap SCSS partials are imported in `scss/_bootstrap.scss`, and only `dropdown.js` and `collapse.js` are loaded in `src/main.ts`. Using other Bootstrap components (modals, tooltips, tabs, toasts) requires explicitly importing their SCSS partial and JS plugin.

## Backend, Auth & Data

- **Server (`server/`, `api/index.ts`)**:
  - Hono app assembled in `server/app.ts`; `api/index.ts` is the Vercel entry (via `@hono/vercel`), `server/index.ts` the local Node dev server.
  - Database is SQLite-compatible libSQL via `@libsql/client`: `file:local.db` locally, Turso in production (`DATABASE_URL`/`DATABASE_AUTH_TOKEN`). Schema lives in `server/schema.ts` and is applied with `pnpm migrate`.
  - DTOs shared by server and frontend live in `shared/`.
- **Auth (`server/auth.ts`, `server/lichess.ts`, `src/auth.ts`)**:
  - OAuth PKCE runs **server-side**; tokens are AES-GCM encrypted in the `users` table (`TOKEN_ENCRYPTION_KEY`) and never sent to the browser. The browser gets an HttpOnly session cookie (`liu_session`).
  - All authenticated Lichess calls go through `/api/lichess/*`, an allowlisted proxy. Add new Lichess paths to `ALLOWED` in `server/lichess.ts`.
  - Mutating API requests must carry `X-Requested-With: fetch` (CSRF guard). `apiFetch` in `src/auth.ts` sets it.
  - Every user-owned query must be scoped by the session user id; never trust a client-supplied user id.
- **CSP `connect-src` (`index.html`)**: `index.html` enforces a `<meta http-equiv="Content-Security-Policy" content="connect-src ...">` policy. Any new fetch origin (or non-default local Lila host/port) must be added there or browser requests will fail.
- **Chess-Results scraper (`src/scraper/`)**:
  - `src/scraper/scraper.ts` fetches external tournament pages in the browser via `https://corsproxy.io/?...` (adding a `cachebust` query param) and parses HTML tables with `cheerio`.
  - `src/scraper/tests/scrape.test.ts` mocks `global.fetch` to unwrap the proxy URL and read static HTML files from `src/scraper/tests/fixtures/` with `fs.readFileSync`. Add a fixture HTML file when supporting new pairing/player table layouts.
