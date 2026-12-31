---
description: >-
  The project block: Stores durable, high-signal information about this codebase: commands, architecture notes,
  conventions, and gotchas.
label: project
limit: 5000
read_only: false
---

---

description: Durable architecture, commands, conventions, and behavior for chess-training-app.
label: project
limit: 5000
read_only: false

---

# chess-training-app (Woodpecker puzzles)

Stack: TypeScript SPA (Vite + Snabbdom + selected Bootstrap 5 SCSS) plus Hono API. pnpm@10.17.1; Node version is pinned in Dockerfile.dev. Served by Node (server/index.ts; Vite middleware in dev) or Vercel (api/index.ts + vercel.json). README live URL: https://chess-training-app-vert.vercel.app.

Development is Docker Compose-only for agents: use the `app` service (Node from Dockerfile.dev, pnpm) plus PostgreSQL; run app, package, test, typecheck, build, and format commands inside the container. Prefix shell commands with `rtk`. Start with `rtk docker compose up --build -d`, run checks with `rtk docker compose exec app pnpm ...`, stop with `rtk docker compose down` (preserves DB volume). CI remains unchanged. DB is PostgreSQL via Drizzle + pg (local Docker Postgres; Neon in production via DATABASE_URL; DATABASE_URL_UNPOOLED may be used for migrations). Schema: server/schema.ts; SQL migrations: server/drizzle/.

Frontend: src/main.ts loads only Snabbdom attributesModule/eventListenersModule/classModule (no props/style modules): use attrs for DOM attributes/styles, selector for static classes, class for dynamic. Pages are stateful classes with render/redraw/layout; clean up timers/streams in hook.destroy. Chessground widgets own a childless vnode and initialize/destroy in insert/destroy hooks. Frontend imports are extensionless. Routes use page.js hashbang and BASE_PATH; build links with href()/url() from src/view/util.ts. New endpoint UIs need both src/endpoints.ts and src/routing.ts (withAuth for OAuth).

Board UX: shared puzzle-solving pages use src/page/puzzleRunCore.ts. Blind puzzles and hanging variation/loose-piece exercises must disable dragging while preserving square-click answers; hanging `oneMoveBlunder` requires move input. Ordinary puzzle-solving phases keep legal moves enabled. `SolveRunPage` should render “Finish session” once in the persistent header, not repeat it in phase-specific actions. Cover frozen-state regressions when changing board config.

Backend/security: Hono app in server/app.ts sets CSP/security headers, CSRF header guard for mutating /api/\* and rate limits. Auth is server-side Lichess OAuth PKCE; AES-GCM encrypted tokens (TOKEN_ENCRYPTION_KEY), HttpOnly liu_session cookie; browser never receives Lichess tokens. Mutations need X-Requested-With: fetch (src/auth.ts apiFetch). Scope user-owned DB queries to session user id. Shared DTOs are in shared/. CSP source is shared/csp.ts; add browser fetch origins there.

Features: Woodpecker sets/runs, daily plan, puzzle solve sessions, SM-2-ish review queue, hanging-piece drills, blind tactics, Lichess stats/submissions, and app-owned Glicko-2 rating (append-only app_rating_events). Daily plan interleaves rating, calculation, game-backed blind puzzles, hanging-piece exercises, and due reviews; order is persisted and answers remain server-side. Blind game PGNs use authenticated/rate-limited routes with 512 KiB response cap and ownership/URL checks. Hidden blind plies default to 4 in localStorage. Puzzle moves are validated server-side against the solution (server/puzzleValidation.ts); attempts retain played UCI moves.

TypeScript: erasableSyntaxOnly/verbatimModuleSyntax/noUnusedLocals/noUnusedParameters; no enums/namespaces/parameter properties; use import type and underscore unused args. Server/scripts run directly on Node, so keep .ts extensions in relative imports. Only Bootstrap dropdown/collapse JS and selected SCSS partials are loaded. Shared app styles are in scss/style.scss; board default size is 720px (src/board/size.ts). Puzzle dump import handles the zstd skippable frame (server/zstd.ts).

Workflow: follow .agents/skills/team-orchestration/SKILL.md for implementation changes.
Session flow: see AGENTS.md 'Session flow & token budget' section.

UI design rules (#145, W2000/IFML): Home = primary Daily plan + secondary Training room hub; keep advanced modes reachable behind progressive disclosure; no global nav/stats clutter. Review screens by W2000 (information, navigation/access, operations, visibility) and IFML (view, event, action, navigation flow). Dense setup screens: recommended default + primary CTA first; advanced options/history behind toggles. Run screens: consistent setup -> run -> result -> next/exit chrome. Use contextual links/naming cleanup; avoid duplicate overlapping modes. Preserve each screen's main function and existing routes.
