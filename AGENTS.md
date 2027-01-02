# AGENTS.md

## Token Efficiency (Required)

Apply to every task and skill.

- **RTK for shell commands**: prefix external commands with `rtk` (`rtk git status`, `rtk pnpm test`, `rtk tsc`, `rtk prettier --check .`, `rtk read <file>`, `rtk rg <pattern>`) and keep the prefix inside chains (`rtk git add . && rtk git commit -m "msg"`). Do not prefix shell builtins/keywords (`cd`, `echo`, `export`, `test`, `[`, `read`, `printf`, `eval`, `source`). Programs without an RTK filter pass through unchanged. If condensed output is unusable (empty when output was expected, garbled, or contradicts its exit code), rerun with `rtk bypass <cmd>`. The OpenCode RTK plugin also rewrites commands automatically; still prefer explicit `rtk` prefixes.
- **Caveman for chat replies**: answer first, terse, no filler/narration. Use short sentences/bullets; no greetings, recaps, or closers. Keep technical payload verbatim (code, commands, paths, numbers, errors). Never perform caveman ("me fix code"). Code, docs, issues, PRs, commits, and other persisted text stay clear, standard prose. Expand to plain sentences for security warnings, irreversible actions, or when compression could cause ambiguity; ask questions in full sentences.
- **Context discipline**: grep/search for symbols and line numbers before reading; read only relevant ranges. Never read lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`), build outputs (`dist/`, `build/`), minified files, or full logs unless explicitly requested. During iteration run only the specific relevant test/command; reserve the full suite for final verification. Do not echo diffs, paste unchanged code, or summarize edits you just made—state only what changed and the verification result. Batch independent tool calls in parallel. When delegating broad exploration to a sub-agent, return only a concise summary and exact `file:line` references. If a command fails twice for the same reason, stop and report the exact error.

## Session flow & token budget

Apply to every session; keeps runs scoped and cheap.

- **One thread = one issue/feature.** Never reuse a long thread for unrelated work; start a fresh thread per issue. (Observed 800+ item mega-threads and context-replay cost.)
- **Item budget.** If a thread exceeds ~150 items without a merged PR, summarize findings into the issue/PR and start fresh. Avoid mega-threads.
- **Dedup before starting.** Search existing threads/issues for the topic before creating a new one; consolidate instead of duplicating.
- **Model routing.** Prefer paid (non-zero-cost) models while their limits remain: `gpt-6-luna` / `deepseek-*` for implementation and review. Fall back to free (zero-cost) models — currently `iceman-contributor-free`, `beam-contributor` — only when paid limits are blocked. Verify the current free set at session start (`opencode` models with cost 0); do not hardcode stale IDs.
- **Fan-out policy.** Spawn subagents only for genuinely independent parallel work. Combine code + security review into one pass for small changes; skip review subagents for docs/trivial edits. Each subagent is a full thread — budget accordingly.
- **Read discipline.** Grep first, then targeted line ranges; never whole files unless required. Prefix shell commands with `rtk`. No full logs/diffs in output.
- **Minimize tool payloads.** Use `minimal_output`/pagination for GitHub tools; request only needed fields.
- **Persist durable findings.** Store conventions, decisions, and gotchas in the `project` memory block so later sessions don't re-derive them.
- **Background long work.** Run long commands in background with timeouts; don't let sessions stall/interrupt.
- **Mobile prompts.** Include issue number + acceptance criteria to reduce back-and-forth.

Cross-reference: RTK/caveman rules above remain authoritative; do not duplicate.

## Request-to-Issue Workflow

- At session start and before work, use the `self-improving-agents` skill: read `project` memory for lessons learned; after verified work, capture durable lessons in project memory.
- For every user request that changes code (and for any code change), always create a GitHub issue first, framed as a user story where applicable, with context and acceptance criteria. Check for an existing issue first to avoid duplicates. If issue creation is blocked by missing access or tooling, explain the blocker and wait rather than silently proceeding. Do not start code changes until the issue exists or the blocker is reported.
- If requirements are unclear, use the `grill-me` skill to clarify them before proceeding. If that skill is unavailable, ask one focused clarifying question at a time. Ask only one question at a time, wait for the answer, and do not start work until everything is clear.
- After creating the issue, assess its size and scope. If it is too large or contains independently deliverable work, split it into linked sub-issues with clear scope and acceptance criteria before implementation. Split work into distinct, small, independent changes (one issue/branch/worktree/PR per change) and sequence or parallelize only when scope does not overlap.
- For each issue/code change, always open a dedicated pull request that references the issue (for example, `Closes #123`). Review the full diff and run relevant checks; merge only after required checks pass and repository rules allow it. Do not bundle unrelated issue fixes into one PR. In every handoff, always state whether the PR was merged (with commit/URL) or not merged. If the PR is not merged and checks/rules allow merging, ask the user for permission to merge; do not merge without explicit permission.
- Complete and present an implementation plan, including dependencies and verification, then ask the user to confirm before starting implementation.
- After confirmation, use the `code-conductor` skill for parallel backlog/issue fan-out (self-contained) or `parallel-issue-fanout` when appropriate; follow the selected skill's prerequisites and merge gates. For a single small issue, implement directly in an isolated worktree/branch. If prerequisites do not fit the work, ask before choosing another execution approach.
- After a PR is confirmed merged, delete its feature branch locally and remotely if it still exists, and remove every local worktree used for that PR. First ensure each worktree has no uncommitted work that must be preserved; never remove the primary checkout, unrelated worktrees or branches, or branches/worktrees belonging to unmerged work.

## Development and verification environment (required)

Use the Docker Compose `app` service for all local app development and verification. It runs Node 24 with pnpm 10.17.1 and connects to the Compose PostgreSQL 16 `postgres` service. The app is bind-mounted from the repository, starts the development watcher, and runs migrations on startup; open the dev UI/API at `http://localhost:8080`.

Host Git commands, editing files, and Docker Compose commands are allowed. Run all app/runtime, package-manager, build, test, typecheck, and formatting commands inside `app`, not on host Node or pnpm. If Docker is unavailable, stop and ask for help; do not fall back to host Node or pnpm.

From the repository root, start the development environment:

```sh
rtk docker compose up --build -d
```

Compose publishes PostgreSQL on `127.0.0.1:5432` by default. If that host port is occupied, set `POSTGRES_PORT` to a free port in your shell before starting (for example, `$env:POSTGRES_PORT = '15432'` in PowerShell or `export POSTGRES_PORT=15432` in POSIX shells), then prefix the Docker command with `rtk`. The app still connects to the Compose database on `postgres:5432`.

Run commands in the running app container from the repository root, for example:

```sh
rtk docker compose exec app pnpm test src/page/tests/woodpeckerRun.test.ts
rtk docker compose exec app pnpm test -t "promotion"
```

Stop the containers when finished. This preserves the `woodpecker_pgdata` database volume; do not use `down -v`:

```sh
rtk docker compose down
```

### Docker cleanup

After completing a task, identify disposable Docker images and build artifacts created by that task and confirmed disposable builds from completed issue worktrees. Docker may use a shared daemon: a worktree name, an unused or untagged image, or an inactive cache entry alone does not establish ownership or make a resource safe to delete.

- Positively verify each resource's provenance, ownership, references, and disposable status before cleanup. Preserve resources used or referenced by other work, active worktrees, unmerged PRs, or shared services. Preserve persistent data and volumes, including the Compose PostgreSQL volume; never use `down -v`.
- Automatically delete only individually identified, verified disposable resources when higher-level permissions allow it. Ask before deleting any other resources; do not override permission requirements. If ownership, references, or disposable status cannot be established, stop and ask.
- For images, inspect image IDs, tags, and container references, and use targeted removal only after verifying that all affected tags and references are disposable. Do not force removal or remove an image used or referenced by other work.
- For build cache, delete only individually identified entries when their ownership and disposable status are proven and the builder supports selective deletion without affecting other entries. Otherwise stop and ask; do not infer safety from cache age or unused status.
- Never run blanket image, builder, system, or volume prune commands on the shared daemon.

## Commands

The commands below run in the `app` service for local development. CI is intentionally unchanged and continues to run the same underlying `pnpm` commands directly in its runner, as configured in `.github/workflows/ci.yml`.

Run all checks from the repository root:

```sh
rtk docker compose exec app pnpm tsc
rtk docker compose exec app pnpm check-format
rtk docker compose exec app pnpm test
rtk docker compose exec app pnpm build
```

- `pnpm tsc` — typecheck the frontend (`tsc --noEmit`) **and** the server (`tsc --noEmit -p tsconfig.server.json`)
- `pnpm check-format` — `prettier --check .` across the **entire repo** (only `/pnpm-lock.yaml` is ignored, so Markdown, HTML, SCSS, JSON, and TS are all checked; fix with `rtk docker compose exec app pnpm format`)
- `pnpm test` — run Vitest once (`vitest run`; frontend tests in `jsdom`, server tests declare `// @vitest-environment node`)
- `pnpm build` — `tsc && vite build`

The Compose `app` service already runs the development watcher; do not start a second `pnpm dev` process. Run data scripts inside `app`:

- `rtk docker compose exec app pnpm migrate` — apply Drizzle migrations to `DATABASE_URL` (local Postgres / Neon)
- `rtk docker compose exec app pnpm import-puzzles` — import the Lichess puzzle dump (supports `--file`, `--limit`, `--db`)

To run the production server instead of the development watcher, build it, stop the watcher to free port 8080, and run a one-off app container with its port published:

```sh
rtk docker compose exec app pnpm build
rtk docker compose stop app
rtk docker compose run --rm --service-ports app pnpm start
```

Focused test runs (always from the repository root, inside `app`):

- Single file: `rtk docker compose exec app pnpm test src/page/tests/woodpeckerRun.test.ts`
- Single test by name: `rtk docker compose exec app pnpm test -t "promotion"`

## UI Design Rules (#145)

When changing UI, apply the #145 W2000/IFML review recommendations:

- **IA/navigation (W2000):** Home gives one primary path (Daily plan) and one secondary hub (Training room). Keep advanced modes reachable but behind progressive disclosure; avoid adding global nav links/stats clutter.
- **Screen review lenses:** W2000 = information structure, navigation/access, operations, visibility/presentation per user-task context. IFML = view containers, events, actions, navigation flows.
- **Progressive disclosure:** dense setup screens show a recommended default + primary CTA first; advanced options/config/history behind toggles or secondary panels.
- **Consistent run chrome:** puzzle/endgame/exercise flows use clear setup → run → result → next/exit actions; keep mode-specific content below shared chrome.
- **Contextual links/naming:** expose Settings/Help/Stats only where relevant (contextual), not in global nav. Keep naming consistent and avoid overlapping duplicate modes.
- **Safety:** preserve each screen's main function and existing routes; do not break existing functionality.

## Architecture & Conventions

- **Snabbdom VDOM modules (`src/main.ts`)**:
  - `init()` loads **only** `attributesModule`, `eventListenersModule`, and `classModule` (`propsModule` and `styleModule` are **not** loaded).
  - Put DOM attributes and inline styles under `attrs: { ... }` (including `value`, `checked`, `type`, `readonly`, `required`, and `style`), static classes in the selector (`h('div.card.mb-5', ...)`), and dynamic classes in `class: { ... }`. Passing `props` or `style` keys on VNode data silently does nothing.
  - Pages in `src/page/` are stateful classes with `render()` and `redraw = () => this.app.redraw(this.render())`, wrapped in `layout(this.app, ...)` (`src/view/layout.ts`, which patches `<body>`). Clean up active streams, timers or polling loops in a Snabbdom `hook: { destroy: () => ... }` (see `src/page/woodpeckerRun.ts`).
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
  - Hono API app assembled in `server/app.ts`; `server/index.ts` serves the UI and API together in Node (Vite middleware in dev, `dist/` in production), while `api/index.ts` adapts Vercel's Node request/response with `@hono/node-server`.
  - Database is PostgreSQL via Drizzle ORM + `pg`: local Postgres in dev (Docker Compose), Neon in production (`DATABASE_URL`, optional `DATABASE_URL_UNPOOLED` for migrations). Schema lives in `server/schema.ts`; Drizzle SQL migrations live in `server/drizzle/` and are applied with `pnpm migrate`.
  - DTOs shared by server and frontend live in `shared/`.
  - Feature modules: the Woodpecker trainer (`server/woodpecker.ts` API, `server/puzzles.ts` set selection, `server/evaluation.ts` theme weakness report, `src/page/woodpecker*.ts`) and puzzle review (`server/review.ts` SM-2 scheduling API, `src/page/review*.ts`), with Lichess submission helpers shared in `server/submissions.ts`.
- **Auth (`server/auth.ts`, `src/auth.ts`)**:
  - OAuth PKCE runs **server-side**; tokens are AES-GCM encrypted in the `users` table (`TOKEN_ENCRYPTION_KEY`) and never sent to the browser. The browser gets an HttpOnly session cookie (`liu_session`).
  - Mutating API requests must carry `X-Requested-With: fetch` (CSRF guard). `apiFetch` in `src/auth.ts` sets it.
  - Every user-owned query must be scoped by the session user id; never trust a client-supplied user id.
- **Content-Security-Policy (`shared/csp.ts`)**: the policy is defined once in `shared/csp.ts` (`CSP_HEADER` for HTTP headers, `CSP_META` for the `index.html` meta tag, which cannot express `frame-ancestors`). `server/app.ts` imports it, and `server/tests/csp.test.ts` fails if the copies in `index.html` or `vercel.json` drift. Any new fetch origin must be added there or browser requests will fail.
- **Puzzle import (`scripts/import-puzzles.ts`, `server/puzzleImport.ts`)**: the official dump starts with a zstd skippable frame that Node's decompressor ignores, hence `server/zstd.ts`.
