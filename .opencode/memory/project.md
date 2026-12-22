---
description: >-
  The project block: Stores durable, high-signal information about this codebase: commands, architecture notes,
  conventions, and gotchas.
label: project
limit: 5000
read_only: false
---
# lichess-api-ui (Woodpecker puzzles)
Stack: TypeScript SPA (Vite + Snabbdom + Bootstrap 5 SCSS subset) + Hono API, served together by Node (server/index.ts; --dev uses Vite middleware) or as Vercel function (api/index.ts + vercel.json). Node 24, pnpm@10.17.1.

Commands (repo root): pnpm tsc (frontend + server tsconfigs), pnpm check-format (prettier --check .), pnpm test (vitest run; jsdom default, server tests use // @vitest-environment node), pnpm build. Dev: pnpm dev (http://localhost:8080). Prod: pnpm start. DB: pnpm migrate, pnpm import-puzzles (--file/--limit/--db).

Frontend (src/): init() uses only snabbdom attributesModule/eventListenersModule/classModule (no props/style modules) — use attrs for DOM attrs/styles; selector for static classes, class for dynamic. Pages are stateful classes (render/redraw/layout), clean up timers/streams in hook.destroy; chessground lives in a childless vnode (init in insert, destroy in destroy). Routing via page.js hashbang with BASE_PATH (src/routing.ts, src/util.ts); build links with href()/url() from src/view/util.ts. New endpoint UI must be registered in BOTH src/endpoints.ts and src/routing.ts (wrap with withAuth for OAuth). Config in src/app.ts; auth state in src/auth.ts (apiFetch adds X-Requested-With: fetch).

Backend (server/): Hono app in server/app.ts (CSP/security headers, CSRF header guard on mutating /api/*, rate limits). Auth is server-side Lichess OAuth PKCE (server/auth.ts); tokens AES-GCM encrypted in DB (TOKEN_ENCRYPTION_KEY), HttpOnly liu_session cookie; browser never gets Lichess token (Lichess calls proxied via /api/lichess). Always scope user-owned queries by session user id; never trust client user id. DB is libSQL/Turso via @libsql/client (file:local.db local; TURSO_* in prod). Schema in server/schema.ts (idempotent); migrate() also adds legacy sets.mode. Shared DTOs in shared/*.ts.

Features: Woodpecker sets/runs/attempts (server/woodpecker.ts, src/page/woodpecker*.ts), daily plan (server/dailyPlan.ts) with five per-date hanging-piece exercises interleaved randomly after due reviews; order is persisted and answers remain server-side, solve sessions (server/solve.ts), blind tactics at `/endpoint/blind` (frozen board, SAN/UCI move entry, live move list and final-position reveal; reuses solve-session tracking), spaced-review queue (server/review.ts, SM-2-ish; failed attempts queue review), hanging-piece drill (server/hanging*.ts), Lichess dashboard/stats + result submission sync (server/stats.ts, server/submissions.ts, server/lichess.ts). App-owned parallel puzzle rating uses Glicko-2 and an append-only `app_rating_events` ledger (server/rating.ts, shared/rating.ts); authenticated UI at `/endpoint/rating` pools accepted results from daily plan, solve, Woodpecker (first puzzle attempt per run), review, and hanging drill (source puzzle difficulty). Initial rating 1500, RD 350, volatility 0.06; distinct from Lichess rating. Navbar Training dropdown groups Daily and calculation links; Help is in the site footer. Profile dropdown shows Lichess and app-local ratings (local rating from authenticated `/api/rating/overview`), refreshed after results; both stats destinations (Lichess stats and Local rating) are linked there and omitted from main/home navigation. Lichess stats and local rating pages include CSS progress-bar visualizations. Puzzle moves validated server-side against solution (server/puzzleValidation.ts, SEC-16); attempts include played UCI moves.

Conventions/gotchas: tsconfig uses erasableSyntaxOnly/verbatimModuleSyntax/noUnusedLocals/noUnusedParameters — no enums/namespaces/parameter properties; use import type; prefix unused args with _. Frontend imports extensionless; server/scripts run on Node directly so keep .ts extensions in relative imports. Only selected Bootstrap SCSS partials/JS (dropdown, collapse) are loaded. index.html has CSP meta connect-src 'self' (server also sets stricter CSP header) — add origins there if browser fetches new external URLs. Puzzle import handles zstd skippable frame (server/zstd.ts).

Workflow: For implementing changes, always use/follow `.agents/skills/team-orchestration/SKILL.md`.
