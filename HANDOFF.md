# Issue #78 handoff

## Summary

Implemented and documented the shared, validated Syzygy-backed endgame
challenge contract. It covers canonical material families and FENs, side to
train and allowed objectives, the seven-piece limit, legal special-state
checks, Syzygy WDL/DTZ metadata, objective mapping, and deterministic challenge
identity. No generator, Syzygy adapter, API, UI, persistence, runner, external
corpus, or evaluation fallback was added.

## Changed paths

- `shared/endgame.ts` — contract types, validation and stable v1 challenge ID.
- `shared/tests/endgame.test.ts` — valid win/draw and validation fixtures.
- `docs/endgame-challenge-contract.md` — contract rules, WDL table and identity
  / storage decision.
- `HANDOFF.md` — this handoff.

## Tests and checks

- `corepack pnpm test shared/tests/endgame.test.ts` — passed, 18 tests.
- `corepack pnpm test` — passed, 40 files / 288 tests.
- `corepack pnpm tsc` — passed (frontend and server TypeScript projects).
- `corepack pnpm exec prettier --check --end-of-line auto shared/endgame.ts shared/tests/endgame.test.ts docs/endgame-challenge-contract.md`
  — passed. This handoff was formatted separately with the same Prettier
  `--end-of-line auto` setting.
- `git diff --cached --check` — passed for the implementation commit.

## Decisions and assumptions

- Material names use canonical White-first notation, e.g. `KQvK`, with piece
  order `Q`, `R`, `B`, `N`, `P`.
- Side to train must equal the FEN side to move.
- Syzygy WDL is interpreted from side-to-move perspective: `2` meets `win`;
  `-1`, `0`, and `1` meet `draw` under the 50-move-rule semantics; `-2` meets
  neither.
- Identity is the deterministic, URI-encoded `eg1` key over material family,
  objective, side, and normalized FEN. Halfmove clock is retained; fullmove
  number is normalized to `1`. Store the normalized FEN and tablebase result
  with the challenge so attempt checks use the exact served state rather than
  depending on generator-seed reproduction.
- Existing `chess.js` is used for parsing; no dependency was added.

## Risks and blockers

- Contract fixtures specify representative KQvK win and KBvK draw results, but
  no live Syzygy service/tablebase file was queried. The later Syzygy adapter
  must obtain and verify actual WDL/DTZ responses.
- Validation checks FEN syntax, king/check state, castling/en-passant
  consistency, and piece count; it cannot prove the position's full historical
  reachability or independently authenticate tablebase metadata.
- A focused security review of the new validator found no new sink or
  dependency surface: input is bounded before parsing, and this change adds no
  route, persistence, network, shell, or DOM behavior. No repository-wide
  dependency audit was run because dependencies and deployment configuration
  were unchanged.
- No blockers. Generator, tablebase integration, API, persistence and UI are
  intentionally left to follow-up issues.

## Commit

- Contract implementation commit: `adeb5e6` (`feat: define endgame challenge contract`).
- The handoff file is committed in the follow-up local commit; no branch switch,
  push, or merge was performed.

---

# Issue #84 handoff

## Summary

Added the authenticated MVP Syzygy evaluation API backed exclusively by the
fixed Lichess tablebase endpoint. It validates and canonicalizes FENs using the
shared endgame challenge validator, normalizes root and candidate WDL/DTZ, and
returns a best move plus legal candidate moves with SAN generated locally.
There is no engine/corpus fallback, generator, persistence, UI, runner, or
progress implementation.

## Changed paths

- `server/app.ts` — register the route and apply per-IP rate limiting and a
  2 KiB request-body cap.
- `server/endgame.ts` — authenticated `POST /api/endgame/evaluate` route and
  strict FEN-only request validation plus a bounded per-user rate limit.
- `server/syzygy.ts` — fixed-endpoint client, bounded timeout/response parsing,
  response normalization (including rejection of inherited category keys),
  and bounded in-memory TTL cache.
- `server/tests/endgame.test.ts` — response, client, route, validation,
  authentication, timeout, unsupported-position, malformed-category, and
  per-IP/per-user rate-limit tests.
- `HANDOFF.md` — this issue handoff.

## Tests and checks

- `corepack pnpm test server/tests` — passed, 20 files / 159 tests after review fixes.
- `corepack pnpm tsc` — passed (frontend and server TypeScript projects).
- `corepack pnpm exec prettier --check --end-of-line auto server/app.ts server/endgame.ts server/syzygy.ts server/tests/endgame.test.ts`
  — passed after review fixes.
- `git diff --check` — passed after review fixes.
- No live Syzygy request was made; upstream behavior is covered with test
  responses.

## Decisions and security notes

- The route requires a valid session and accepts exactly one JSON field, `fen`.
  The FEN is capped at 128 characters and validated/canonicalized against the
  shared seven-piece legal-position contract before any outbound request.
- Requests are throttled both per IP by the existing app limiter and per
  authenticated user by a bounded route-local limiter. The account-scoped limit
  prevents changing `X-Forwarded-For` from bypassing the per-user allowance.
- Outbound requests use only
  `https://tablebase.lichess.ovh/standard`; redirects are rejected. No URL,
  host, path, or fallback source is caller-selectable.
- Upstream calls have a 3-second abort timeout. Responses are capped at 64 KiB,
  schemas and numeric fields are checked, and every candidate UCI move is
  checked against legal moves from the requested position. Returned SAN is
  regenerated by `chess.js`.
- Successful results only are cached for 60 seconds, with a 256-entry LRU
  bound. Both rate limits and the cache are per-process rather than global.
- Security review of changed paths: no arbitrary URL proxy path; authentication
  precedes FEN parsing/upstream use; request and response sizes, chess work,
  upstream time, and cache size are bounded. No unresolved issue was found in
  this focused static review. The inherited-category-key response-validation
  edge case found during review is fixed. Edge/WAF limits are still needed for a
  global quota across serverless instances.
- Tablebase service availability remains an external dependency. Unsupported
  positions return a clear 422; timeout and upstream/validation failures return
  safe 504/502 errors. There is intentionally no evaluation fallback.

## Commit

- Implementation commit: `96a845a9dae826bdb6f1ccb6a16003fd89c26991`
  (`feat: add bounded Syzygy evaluation API`).
- Integrator review-fix commit: `af9be9f` (reject inherited WDL category keys;
  enforce per-user throttling).
- This handoff update is committed separately after the implementation commit.
  No push, branch switch, PR, or merge was performed.

---

# Issue #77 handoff

## Summary

Added reproducible, bounded generation of legal pawn-versus-king challenges
and idempotent challenge/progress persistence with a bounded per-user attempt
history. Positions are generated locally, checked with the shared endgame
contract before probing, and returned only when the fixed Syzygy client
confirms support and its WDL meets the requested objective. No position
corpus, new evaluation source, route, frontend, or runner was added.

## Changed paths

- `server/endgameGenerator.ts` — seeded candidate sampler for `KPvK` and
  `KvKP`, optional side-to-train selection, shared contract validation, fixed
  Syzygy client by default, injectable probe for tests, and explicit
  `no-candidate` result.
- `server/endgameRepository.ts` — canonical challenge persistence and
  user-scoped attempt/progress reads and writes in a transaction.
- `server/schema.ts` — idempotent challenge, attempt, and progress tables and
  indexes.
- `server/tests/endgameGenerator.test.ts` — legal generation, both material
  orientations, objective filtering, deterministic seed, bounded exhaustion,
  and invalid budgets/families.
- `server/tests/endgameRepository.test.ts` — repeated migration, canonical
  persistence, deduplication, user scoping, unknown challenges, and attempt
  retention bound.
- `HANDOFF.md` — this handoff.

## Decisions and constraints

- Supported generated families are `KPvK` and `KvKP` only. Side to train may
  be supplied; by default it is the side with the pawn. The shared validator
  enforces legality, side-to-move consistency, and the seven-piece limit.
- The seed drives a deterministic local PRNG. A generation call considers at
  most eight candidates/probes; Syzygy requests use the adapter's 3-second
  timeout, so upstream wait is bounded to at most 24 seconds. Unsupported,
  failed, timed-out, and objective-mismatched probes are skipped. Exhaustion
  returns `no-candidate`; there is no evaluation fallback.
- Persisted challenges retain challenge ID, normalized FEN, objective, side,
  material family, WDL, and DTZ. Repository writes revalidate the contract and
  accept only the two generated families and their fixed generated FEN state.
- Attempt insert and progress aggregation are atomic. Attempts are keyed by
  user and ID; retries deduplicate while an attempt is retained. Progress is
  keyed by user and stable challenge ID. Progress aggregates are retained for
  life; only the newest 1,000 attempt details per user are kept, bounding
  history size.

## Tests and checks

- `corepack pnpm test server/tests/endgameGenerator.test.ts server/tests/endgameRepository.test.ts`
  — passed, 2 files / 10 tests.
- `corepack pnpm test server/tests` — passed, 22 files / 169 tests.
- `corepack pnpm tsc` — passed (frontend and server TypeScript projects).
- `corepack pnpm exec prettier --check --end-of-line auto server/schema.ts server/endgameGenerator.ts server/endgameRepository.ts server/tests/endgameGenerator.test.ts server/tests/endgameRepository.test.ts`
  — passed.
- `git diff --cached --check` — passed before implementation commit.
- No live Syzygy request was made; generator filtering uses an injectable
  deterministic test probe.

## Review, risks, and blockers

- Focused code/security review of the changed generator, repository, and schema
  found no required findings. Generated FENs are validated before outbound
  probing; the generator uses only the fixed Syzygy adapter. SQL values are
  parameterized, writes are transactional, and user-owned reads/writes include
  `user_id`. No new route was added; a future route must pass the authenticated
  server-session user ID, never a client-supplied ID. No dependencies or
  deployment configuration changed; no dependency audit or formal Checkmarx
  scan was run.
- No live upstream availability or real-position success rate was measured.
  The deliberately small eight-probe budget can report no candidate even when
  a suitable position exists outside that seed's sampled budget.
- Route registration, server runner/result validation, and UI integration
  remain for their owning issues. No other blocker.

## Commit

- Implementation commit: `67d7f8f600a1ce2e492ffc8a71ea60a13e27044a`
  (`feat: add bounded endgame challenge generator and persistence`).
- This handoff update is committed separately. No push, branch switch, PR, or
  merge was performed.

---

# Issue #79 handoff

## Summary

Added authenticated endgame challenge generation and a setup page for the
supported generated families, training side, and win/draw objective. The API
validates the exact request shape, creates the seed on the server, probes only
the fixed Syzygy adapter through the bounded generator, persists the canonical
challenge, and returns the challenge without the seed or generator internals.
The page exposes an accessible loading state, actionable no-candidate/retry and
error states, then navigates to the planned runner URL. The runner, move
handling, attempts, and progress remain out of scope.

## Changed paths

- `shared/endgame.ts` — shared generated-family list/type and generation DTOs.
- `server/endgame.ts` — authenticated strict `POST /api/endgame/generate`,
  server UUID seed, 5/minute per-user generation limiter, persisted challenge
  response, retryable no-candidate response, and explicit timeout/upstream
  failure responses. Generation uses the route's fixed Syzygy client so
  configured/test fetch behavior remains bounded and consistent.
- `server/endgameGenerator.ts` — use the shared generated-family type and
  distinguish Syzygy timeouts/upstream failures from genuine search exhaustion.
- `server/tests/endgame.test.ts` — auth, strict request validation, challenge
  persistence/output, no-candidate, timeout, and upstream-failure coverage.
- `server/tests/endgameGenerator.test.ts` — bounded upstream-error result
  coverage.
- `src/endpoints.ts`, `src/routing.ts`, `src/view/layout.ts` — setup page in
  endpoint/home list, auth-gated route, and Training dropdown link.
- `src/endgame/api.ts`, `src/page/endgame.ts` — generation API client and
  selection/loading/error/retry UI.
- `src/page/tests/endgame.test.ts`, `src/routing.test.ts`,
  `src/view/tests/layout.test.ts` — page states/selections/navigation,
  authentication redirect, home and dropdown entry links.
- `HANDOFF.md` — this handoff.

## API and navigation decisions

- Request is `POST /api/endgame/generate` with exactly
  `{ materialFamily, objective, sideToTrain }`; supported family values are
  `KPvK` and `KvKP`. Unknown, missing, or extra fields are rejected before
  generation. Client seeds and user IDs are not accepted.
- `crypto.randomUUID()` creates each seed on the server. The generator is
  bounded at eight candidate probes; its fixed Syzygy adapter retains the
  3-second per-probe timeout. Generation is limited to five requests per
  authenticated user per minute.
- A found challenge is saved with `saveEndgameChallenge` before the response.
  Success is `{ challenge }` with canonical challenge identity, normalized
  FEN, selected goal, and Syzygy result; seed, candidate counts, and probe
  counts are not exposed. If all bounded probes are unsupported, no-candidate
  returns HTTP 422 with `error: "no-candidate"` and a retryable message. If no
  challenge is found and any probe timed out or failed upstream, the API
  returns HTTP 504 (`tablebase-timeout`) or 502 (`tablebase-unavailable`)
  instead of misreporting a tablebase outage as search exhaustion.
- Entry page is `/endpoint/endgame`. The reserved navigation contract for the
  follow-up runner is `/endpoint/endgame/runs/:id`, with the challenge ID
  encoded as one path segment. It is intentionally not registered here; #83
  owns the runner route and loading its persisted challenge.
- Internal page links use the existing `href()` helper and route navigation
  uses page.js under the configured `BASE_PATH`.

## Checks

- `corepack pnpm test server/tests/endgame.test.ts server/tests/endgameGenerator.test.ts src/page/tests/endgame.test.ts src/routing.test.ts src/view/tests/layout.test.ts`
  — passed, 5 files / 34 tests after review fixes.
- `corepack pnpm test` — passed, 45 files / 321 tests after review fixes.
- `corepack pnpm tsc` — passed (frontend and server TypeScript projects).
- `corepack pnpm build` — passed (`tsc && vite build`).
- `corepack pnpm exec prettier --check --end-of-line auto` on all changed
  source, test, and handoff files — passed.
- `git diff --check` — passed.
- `corepack pnpm audit --prod` — no known vulnerabilities reported.

## Security review and risks

- Static review of changed API/UI paths: session middleware runs before route
  logic; all selection values and exact object keys are checked before
  generation; no client-supplied seed, user ID, URL, or evaluator is trusted.
  The generator uses only the fixed Syzygy adapter and validates legal
  candidates via the shared contract; persistence revalidates the returned
  challenge. The response is limited to the canonical challenge, and body,
  generation probes, route rates, and upstream timeout remain bounded. No
  Critical/High findings identified in the changed paths. The review traced
  request JSON through validation/generation to the fixed Syzygy client and
  challenge repository; there are no new SQL, shell, filesystem, redirect, or
  dynamic HTML sinks.
- A bounded search may return no candidate even when one exists outside its
  sample. Unsupported sampled positions can exhaust the sample and return the
  retryable no-candidate result. Timeouts and upstream failures now have
  distinct retryable API errors. Per-process rate limits are not global across
  serverless instances.
- No live Syzygy request or formal Checkmarx scan was run. The dependency
  audit reported no known production dependency vulnerabilities.
- No runner route exists until #83; navigating to a generated challenge is
  therefore the documented handoff contract, not a runnable board in this
  issue.

## Commit

- Implementation commit: `14b9cdc` (`feat: add endgame challenge setup flow`).
- Integrator review fix: distinguish Syzygy timeout/upstream failures from
  bounded no-candidate results; focused and full checks passed.
- This handoff update and review fix are committed separately. No push, branch
  switch, PR, or merge was performed.

---

# Issue #83 handoff

## Summary

Added the authenticated endgame runner at `/endpoint/endgame/runs/:id`. It
loads and revalidates the saved challenge, uses chess.js for legal play and
terminal game state, requests every opponent reply and position evaluation
from the existing Syzygy API, and validates the returned UCI move against the
current legal move set before applying it. The page supports either board
orientation, a SAN move list, promotions, restart, best-move reveal, give-up,
and explicit retry/error states. No Stockfish or other position/move source
was added. Attempt persistence and progress remain for #85.

## Changed paths

- `shared/endgame.ts` — shared position-evaluation and move response DTOs.
- `server/syzygy.ts` — use the shared Syzygy response types.
- `server/endgame.ts` — authenticated challenge lookup at
  `GET /api/endgame/challenges/:id`.
- `server/tests/endgame.test.ts` — encoded challenge lookup, authentication,
  missing-challenge coverage.
- `src/endgame/api.ts` — challenge lookup and position-evaluation clients with
  common API error handling.
- `src/page/endgameRun.ts` — Chessground/chess.js runner, Syzygy-only replies,
  objective checks, accessible loading/error feedback, move list, promotions,
  restart/reveal/give-up controls, and widget cleanup.
- `src/page/tests/endgameRun.test.ts` — win/draw objective handling, legal
  progression, promotion/checkmate, unsupported position, give-up/restart/
  reveal, and board lifecycle tests.
- `src/routing.ts`, `src/routing.test.ts` — authenticated run route.
- `HANDOFF.md` — this handoff.

## API and runner decisions

- Runner URL remains `/endpoint/endgame/runs/:id`; the challenge ID is encoded
  as one path segment by the setup page. Its corresponding authenticated
  lookup is `GET /api/endgame/challenges/:id`, returning `{ challenge }` or a 404. Persisted challenges are generated position data shared across users;
  no user-owned attempt or progress data is exposed by this read.
- On load, the runner requests the root evaluation and checks its WDL/DTZ
  against the saved challenge. After a user move it evaluates the opponent's
  position, checks that the configured objective remains achievable, then
  applies only Syzygy's best move after matching that UCI against chess.js
  legal moves. It evaluates again after the reply before enabling user input.
- Win remains achievable only at user-perspective WDL `2`; draw remains
  achievable at user-perspective WDL `-1` through `2` (a win is at least a
  draw). A checkmate or draw is resolved from actual chess.js game state.
  A position that no longer meets the target ends as a tablebase-verified
  failure; the browser never submits a success flag.
- Restart restores the saved FEN and initial verified evaluation. Reveal
  displays the current Syzygy best move. Give-up is local until #85 adds
  attempt submission.

## Checks

- Focused API/runner/routing tests — passed, 4 files / 32 tests.
- `corepack pnpm test` — passed, 46 files / 329 tests.
- `corepack pnpm tsc` — passed (frontend and server TypeScript projects).
- `corepack pnpm build` — passed (`tsc && vite build`).
- Prettier changed-file check (`--end-of-line auto`) — passed.
- `git diff --check` — passed.
- `corepack pnpm audit --prod` — no known vulnerabilities reported.

## Security review and risks

- Read-only review at implementation ref `879957f`: no required findings.
  Challenge lookup runs behind `requireUser`; the bounded challenge ID flows
  through the repository's parameterized SQL and row-level canonical
  validation. Move input is locally checked by chess.js; tablebase UCI is
  matched to legal moves before use. UI text is rendered through Snabbdom text
  nodes and internal links use the app URL helper. No new outbound host,
  dynamic HTML sink, or client-supplied evaluator was introduced.
- The app and per-user endgame limit bound evaluation requests. Each complete
  player turn can require two sequential Syzygy requests, each with the
  adapter's 3-second timeout, so slow tablebase responses can delay a move by
  up to roughly six seconds. Failures are shown with retry and never switch
  evaluators.
- Production dependency audit reported no known vulnerabilities. No live
  Syzygy request or formal Checkmarx scan was run.
- #85 still owns server-validated attempt submission and progress; no result is
  persisted by this runner yet.

## Commit

- Implementation commit: `879957f` (`feat: add Syzygy endgame runner`).
- No push, branch switch, PR, or merge was performed.

---

# Issue #85 handoff

## Summary

Added authenticated endgame attempt submission with server-side line replay,
durable idempotency receipts, per-user progress aggregates, and recent-session
history. The runner now submits terminal, failed, and abandoned attempts and
reuses the exact same payload when retrying a save. Attempt results are derived
from legal chess replay and Syzygy, never trusted from the browser.

## Changed paths

- `server/endgame.ts` — strict attempt request validation, Syzygy-backed replay
  and objective verification, authenticated progress and submission routes.
- `server/endgameRepository.ts` — durable receipt hashing, transactional attempt
  and progress writes, bounded recent history, per-user overview queries, and
  move persistence.
- `server/schema.ts`, `server/db.ts` — receipt schema, moves storage, and
  migration/backfill for older attempt rows.
- `shared/endgame.ts`, `src/endgame/api.ts` — attempt and progress DTOs and API
  clients.
- `src/page/endgameRun.ts`, `src/page/endgame.ts` — submit/retry UI, move-cap
  feedback, progress summaries, position history, and recent sessions.
- `server/tests/endgame.test.ts`,
  `server/tests/endgameRepository.test.ts`,
  `src/page/tests/endgameRun.test.ts`,
  `src/page/tests/endgame.test.ts` — replay, authorization, idempotency,
  migration, ownership, failure/abandonment, retry, and progress coverage.

## API and persistence decisions

- `POST /api/endgame/attempts` accepts only an attempt ID, challenge ID, UCI
  move list, duration, and `abandoned` flag. It rejects more than 32 plies,
  malformed UCI, IDs over 128 characters, and durations outside 0–1 hour.
- The route gets `userId` only from the authenticated session. It replays
  against the saved challenge, checks user moves for legality, checks every
  recorded opponent move against Syzygy's best legal reply, and derives
  solved/failed/abandoned server-side. Checkmate by the trained side also
  satisfies a draw-or-better objective.
- The same transaction records the result and moves, updates aggregate
  progress, and prunes detailed history to the newest 1,000 attempts per user.
  A compact SHA-256 receipt remains after history pruning, so a retry remains
  idempotent and reuse of the ID with a changed payload conflicts.
- `GET /api/endgame/progress` returns per-family and recent-position summaries
  plus the latest 20 saved attempts. All attempt and progress queries are
  session-user scoped.

## Verification

- Focused endgame API, persistence, setup, and runner tests — passed, 4 files /
  38 tests.
- Full regression suite on the #85 implementation plus #82 documentation/test
  working changes — passed, 47 files / 336 tests.
- `corepack pnpm tsc` — passed for frontend and server.
- `corepack pnpm build` — passed.
- `corepack pnpm exec prettier --check --end-of-line auto .` — passed.
- `git diff --check` — passed.
- `corepack pnpm audit --prod` — no known vulnerabilities.
- Plain `pnpm check-format` flags CRLF normalization in many untouched baseline
  files; repository-wide Prettier with `--end-of-line auto` passes.

## Code and security review

- Reviewed implementation ref: `047c20a` on `feature/endgame-training`.
- Static source-to-sink review covered the attempt and progress routes,
  repository, migration, DTOs, and runner submission/retry path. The global
  mutating-request CSRF header guard and `requireUser` precede user-owned work;
  JSON bodies are capped at 2 KiB, request shape and move counts are bounded,
  the replay uses chess.js and the fixed Syzygy client, and all SQL values are
  parameterized. Attempt IDs cannot select another user's rows, progress reads
  use the authenticated user ID, and frontend output is rendered as Snabbdom
  text. No Critical/High or required code-review findings remain.
- Review fixed a result mismatch where a checkmate win was counted as failure
  for a draw-or-better challenge; a regression test now covers it.
- Medium operational risk accepted for the MVP: receipt rows are retained
  indefinitely to preserve idempotency after attempt-history pruning. Auth,
  rate limits, and bounded request size mitigate abuse but do not cap long-term
  database growth. Owner: integrator; follow-up is to evaluate a product
  retention/quota policy without silently weakening the retry contract.
- Per-process rate limits are not global across serverless instances. Syzygy
  requests remain sequential and can delay replay when the upstream is slow.
  No live Syzygy query, production database exercise, or formal Checkmarx scan
  was performed.

## Commit

- Implementation commit: `047c20a` (`feat: validate endgame attempts and track progress`).
- No push, branch switch, PR, or merge was performed.

---

# Issue #82 handoff

## Summary

Completed the user-facing MVP guide for Endgame training in the in-app Help
page and README. The guide explains the supported king-and-pawn families,
session sampling, Syzygy-only evaluation and replies, draw semantics, controls,
the 32-ply limit, server-validated attempts, and saved per-account progress.
Added a Help-page rendering test for the new section.

## Changed paths

- `src/page/help.ts` — Endgame training help section and route link.
- `README.md` — Endgame training feature documentation.
- `src/page/tests/help.test.ts` — content/link regression test.
- `HANDOFF.md` and the external `board.json` — issue status, evidence, and
  review notes.

## Verification

- `corepack pnpm test` — passed, 47 files / 336 tests.
- `corepack pnpm tsc` — passed for frontend and server.
- `corepack pnpm build` — passed.
- `corepack pnpm exec prettier --check --end-of-line auto .` — passed.
- `git diff --check` — passed.
- `corepack pnpm audit --prod` — no known vulnerabilities.
- Plain `pnpm check-format` continues to flag baseline CRLF normalization in
  untouched files; Prettier with `--end-of-line auto` passes repository-wide.

## Review, limitations, and status

- Reviewed ref: `cc9b832` on `feature/endgame-training`. This is a
  documentation/test-only change; it adds no route, rendering sink, dependency,
  configuration, or data handling. No separate code security review was
  applicable. The #85 implementation review and its accepted database-growth
  risk are recorded above.
- The new copy was checked against the implemented API and UI behavior:
  generated families are `KPvK` / `KvKP`, attempts cap at 32 plies, opponent
  replies and replay verification use Syzygy, and progress is user-scoped.
- No live Syzygy request, production database exercise, or formal Checkmarx
  scan was performed.
- Endgame MVP child issues #78, #84, #77, #79, #83, #85, and #82 are on the
  local feature branch and pending integration. The parent #76 remains open
  until the user approves the merge gate.

## Commit

- Implementation commit: `cc9b832` (`docs: document endgame training MVP`).
- No push, branch switch, PR, or merge was performed.

---

# Issue #76 integration verification

## Summary

Fixed the endgame runner's “This endgame challenge could not be found” error.
The hashbang router decodes a run ID while the FEN portion of the canonical
challenge ID is itself percent-encoded. The route now restores the canonical
encoded FEN before passing the ID to the challenge lookup. Follow-up browser
verification found the runner's board was missing its shared sizing class; it
now renders at the saved board size with squares and pieces visible. The
temporary Syzygy checking message is now shown below the board in a reserved
status slot, so appearing/disappearing text no longer shifts the board.

## Changed paths

- `src/routing.ts` — normalize a decoded endgame challenge ID before loading
  the runner.
- `src/routing.test.ts` — cover raw, canonical, and fully encoded route IDs.
- `src/page/endgameRun.ts` — apply the `.woodpecker-board` class required by
  shared chessboard sizing and piece styles; move progress status below the
  board.
- `scss/style.scss` — reserve a fixed-height slot for the progress message.
- `src/page/tests/endgameRun.test.ts` — cover board sizing and status position
  while tablebase requests are pending.

## Verification

- Browser repro: generating a challenge and opening its run now displays the
  runner instead of the not-found message. Challenge lookup and evaluation
  requests returned HTTP 200.
- Browser screenshot follow-up: the board now renders as a full 720×720 board
  with squares and pieces, rather than a collapsed row of coordinates.
- Browser verification: the empty status slot sits below the board; a focused
  test verifies the message appears there during delayed Syzygy calls.
- `corepack pnpm test src/routing.test.ts` — passed, 3 tests.
- `corepack pnpm test src/page/tests/endgameRun.test.ts` — passed, 8 tests.
- `corepack pnpm test` — passed, 47 files / 338 tests.
- `corepack pnpm tsc` — passed for frontend and server.
- `corepack pnpm build` — passed.
- Repository-wide Prettier check with `--end-of-line auto` — passed.
- `git diff --check` — passed.

## Review and status

- Reviewed implementation refs: `9d7c3a0`, `678c4be`, and `b7186a0` on
  `feature/endgame-training`.
- The route remains behind the existing authenticated guard. The normalization
  only transforms the route parameter before the existing validated lookup; it
  introduces no new data source, query, or rendering sink.
- No push or merge was performed. The parent issue remains pending explicit
  user approval to integrate the feature branch.

## Commit

- Fix commit: `9d7c3a0` (`fix: normalize endgame challenge route IDs`).
- Board fix commit: `678c4be` (`fix: apply chessboard sizing to endgame runner`).
- Stable-status commit: `b7186a0` (`fix: keep Syzygy status below endgame board`).

---

# Issue #78 follow-up — material coverage and attempt history

## Summary

Expanded Endgame training from two pawn-only families to every non-bare-kings
material family with 3–7 total pieces (3,002 families using QRBNP). Candidate
positions place the selected pieces on distinct legal squares, constrain pawns
to ranks 2–7, and are validated and filtered through Syzygy before persistence.
The family selector groups choices by piece count and uses descriptive labels.
README and Help copy now document the full material range.

The existing uncommitted runner changes also replace text promotion controls
with shared on-board piece graphics and persist trainee-only move counts in
durable attempt receipts, including a migration backfill for retained move
history that runs only when the new receipt column is first added. Promotion
choices are included in UCI submissions; a server-side
promotion attempt test accepts the `c7c8q` line.

## Changed paths

- `shared/endgame.ts`, `server/endgameGenerator.ts`, `server/endgame.ts`, and
  `server/endgameRepository.ts` — enumerate, generate, validate, and persist all
  supported families.
- `src/page/endgame.ts`, `src/page/help.ts`, `src/endpoints.ts`, and `README.md`
  — expose and explain the material choices.
- `server/tests/endgameGenerator.test.ts`, `server/tests/endgame.test.ts`, and
  `src/page/tests/endgame.test.ts` — cover enumeration, generation, API
  persistence, and UI choices.
- Promotion graphics, durable trainee move counts, migration/backfill, and
  regression tests are included in the outstanding local changes described
  above.

## Verification and blocker

- Focused endgame tests passed: 4 files / 46 tests after the family expansion.
- `corepack pnpm test` — passed, 47 files / 346 tests.
- `corepack pnpm tsc` — passed for frontend and server.
- `corepack pnpm build` — passed.
- Repository-wide Prettier check with `--end-of-line auto` and `git diff --check`
  — passed.
- `corepack pnpm audit --prod` — no known vulnerabilities.
- Read-only security review covered the authenticated Hono endgame routes,
  family validation, bounded Syzygy requests and response parsing, parameterized
  database writes, and session-scoped progress queries. No findings; no live
  tablebase or production database was probed, and no formal Checkmarx scan was
  run.
- The reported “submitted line contains an illegal user move” save failure has
  not been reproduced. The promotion UI test submits `c7c8q`, and the server
  attempt test accepts that same legal promotion line. Keep the local commit
  gated until the original failure is explained or reliably reproduced.
- No push or merge was performed. Branch remains `feature/endgame-training`.

---

# Issue #78 follow-up — weekly daily-plan challenge and move references

## Summary

Added a configurable weekly Syzygy challenge to Daily plan. The same saved
challenge is reused across plans until the trainee solves it by following every
Syzygy best move; only then can a new challenge begin in the following week.
Setup can disable the task and configure material family, trainee side, and
objective. Unattempted challenges can be replaced by pre-start setup changes;
attempted challenges retain their original settings until solved.

The first fully optimal solved run also establishes a canonical trainee-move
count for that challenge. Later endgame session history shows each session's
trainee move count beside this Syzygy reference. Legacy progress responses
without a stored move count are rendered using the persisted UCI move list,
avoiding the reported “undefined moves by you” display.

## Changed paths

- `server/dailyPlan/endgame.ts`, `generation.ts`, `routes.ts`, `serving.ts`,
  `store.ts`, and `validation.ts` — weekly lifecycle, plan routing, settings,
  configuration validation, and completion.
- `server/endgame.ts`, `endgameRepository.ts`, `schema.ts`, and `db.ts` — replay
  optimality, secure daily credit, canonical move-count persistence, and
  additive migrations.
- `shared/dailyPlan.ts`, `shared/endgame.ts` — daily-plan and progress DTOs.
- `src/page/dailyPlan.ts`, `dailyPlanRun.ts`, `endgameRun.ts`, `endgame.ts`,
  `help.ts`, routing/API modules, and `README.md` — setup, navigation, feedback,
  move-count reference, and documentation.
- Daily-plan/endgame API, migration, generator, and page tests.
- `HANDOFF.md` — this evidence and review record.

## Decisions and security review

- Reviewer state: `feature/endgame-training`, base `51cac18` plus the uncommitted
  working-tree diff, reviewed 2026-12-23. The task remains local and
  uncommitted; no push or merge was performed.
- The reference is established only after authenticated server replay confirms
  a solved attempt and every trainee move equals the deterministic Syzygy best
  move; opponent moves must also match Syzygy. Its count is trainee turns, not
  total plies. This reuses the already-bounded validation path and issues no
  extra tablebase requests. Older attempts are not retroactively called optimal.
- Weekly completion checks the authenticated user's persisted daily-plan item
  and active challenge. Rollover week is derived from the server completion
  timestamp (UTC), not the client-supplied plan date, so replaying a valid
  attempt against an older plan cannot prematurely roll the challenge forward.
- Static source-to-sink review covered the app CSRF/body/rate guards,
  authenticated daily-plan and endgame routes, settings/date/family validation,
  Syzygy-only replay, user-scoped parameterized SQL, transactions, migrations,
  and Snabbdom output. User input is bounded and validated before the fixed
  Syzygy endpoint; candidate moves are replayed through chess.js; challenge
  completion and move-count references are only written from server-derived
  state. No new SQL, URL, shell, filesystem, redirect, or unsafe HTML sink was
  introduced. No Critical/High or required findings remain.
- `corepack pnpm audit --prod` reported no known production dependency
  vulnerabilities. No formal Checkmarx scan, live Syzygy request, or production
  database exercise was performed. Existing operational limitations remain:
  per-process rate limits are not global across serverless instances, and the
  durable attempt receipts remain unbounded as noted under #85.
- No shared-skill candidate or merge blocker was identified. The earlier report
  of “The submitted line contains an illegal user move” remains unreproduced.

## Verification

- `corepack pnpm test` — passed, 47 files / 350 tests.
- `corepack pnpm tsc` — passed for frontend and server.
- `corepack pnpm build` — passed (`tsc && vite build`).
- `corepack pnpm exec prettier --check --end-of-line auto .` — passed after
  formatting the changed files.
- `git diff --check` — passed.
- Plain `corepack pnpm check-format` still reports repository-wide CRLF/style
  differences across baseline files; do not normalize unrelated files. The
  repository-wide Prettier check with `--end-of-line auto` is the applicable
  passing check.
