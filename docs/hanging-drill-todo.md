# Todo: "Don't hang your pieces" drill

Implementation todo for a drill inspired by https://qchess.net/donthangyourpieces.

## Decisions

- [x] Positions come from the imported Lichess puzzle library (`puzzles.fen` / `puzzles.moves`), not from Lichess games.
- [x] The leaderboard is personal bests only (no cross-user leaderboard).
- [x] Exercise pattern is T1, T2, T1, T2, T3, repeating; no penalties, the clock is the pressure.
- [x] Timed mode is 5 minutes; untimed mode exists and stays off the leaderboard.
- [x] Answers are validated server-side; the client never receives them.

## Exercise types

- [x] **T1 - one-move blunder (+1):** position plus a named move. The user plays that move, then the opponent's best refutation. Wrong moves reset the position.
- [x] **T2 - variation blunder (+2):** a SAN line is shown as "these moves happened". The user visualizes it and clicks the start and end square of the move that wins material at the end. Line length grows during the run.
- [x] **T3 - loose pieces (+1):** the user marks every undefended non-pawn, non-king piece of one color. Advances only on the exact set.

## Generation (`server/hangingExercises.ts`, pure and unit-testable)

- [x] SEE helper (recursive exchange evaluation over chess.js attackers, depth-capped).
- [x] T1: random FEN, skip check/game over. Scan legal non-promotion moves; keep ones where the best opponent capture newly wins at least a pawn. Prefer the largest gain and a unique best refutation. Store blunder UCI/SAN and refutation UCI.
- [x] T2: puzzles with a 3-7 ply solution. Show SAN of all but the final user move; the answer is that move, required to be a capture with SEE > 0 or mate. Format move numbers; weight longer lines higher as the run progresses.
- [x] T3: random FEN, one color, non-pawn/non-king pieces with no friendly attacker. Require 1-5 loose pieces, otherwise retry the other color or position.

## Data model (`server/schema.ts`)

- [x] `hanging_runs`: id, user_id, mode (`timed` | `untimed`), status, score, started_at, finished_at.
- [x] `hanging_exercises`: id, run_id, position, type, fen, payload JSON, answer JSON, served_at, solved_at, wrong_attempts.
- [x] Run `pnpm migrate` against `local.db`.

## Shared DTOs (`shared/hanging.ts`)

- [x] Exercise types, modes, points per type, time limit, labels.
- [x] `HangingRun`, `HangingExercise` (answers stripped), `HangingAnswer` union (`moves` for T1, `squares` for T2/T3), leaderboard entry.

## API (`server/hanging.ts`, mounted at `/api/hanging` in `server/app.ts`)

- [x] `POST /runs` `{ mode }` -> run plus the first exercise.
- [x] `GET /runs/:id` -> resume; return the current unanswered exercise or generate the next.
- [x] `POST /runs/:id/answers` -> validate, score (+1/+2/+1), return `{ correct, run, nextExercise? }` (next prefetched to hide latency).
- [x] `POST /runs/:id/finish` -> finalize; auto-finish timed runs after expiry.
- [x] `GET /runs` -> recent runs and personal bests.
- [x] Auth via `requireUser`; every query scoped by the session user id.

## Frontend

- [x] `src/hanging/api.ts` typed client (same shape as `src/woodpecker/api.ts`).
- [x] `src/page/hanging.ts` setup page: mode choice, personal bests, recent runs.
- [x] `src/page/hangingRun.ts` drill page: chessground board with existing themes/size/sounds, instruction, score, countdown, `f`/Escape keys, end panel.
  - [x] T1: all legal moves allowed; expected move advances, wrong resets; then the opponent reply.
  - [x] T2: board locked; clicking squares toggles shapes; checked when two are selected.
  - [x] T3: click to toggle marks; exact-set check.
- [x] Register `/endpoint/hanging` and `/endpoint/hanging/run/:id` in `src/endpoints.ts` and `src/routing.ts` (`withAuth`).
- [x] Keep the board-settings panel local to the run page instead of extracting it from `woodpeckerRun.ts` (duplication stayed small).

## Tests and checks

- [x] `server/tests/hanging.test.ts`: generation invariants (legal answers, the piece really hangs, exact T3 sets) and the API flow (create/answer/score/finish/personal leaderboard scoping).
- [x] `src/page/tests/hanging.test.ts`: setup and run render smoke tests.
- [x] `pnpm tsc`
- [x] `pnpm check-format`
- [x] `pnpm test`
- [x] `pnpm build`

## Documentation

- [x] Add a section to `README.md` describing the drill, scoring and modes.

## Integration notes

- T1 generation excludes promoting refutations: the board UI has no promotion picker for the reply move.
- T2 keeps the starting position on the board; the SAN line is deliberately not replayed so it has to be visualized.
- Lichess puzzle move lists start with the opponent's setup move and end with the solver's move (even ply count). The variation generator originally required an odd count and rejected every real puzzle, which stalled runs after the first exercise; generation also retries a few batches now so a sparse library cannot interrupt a run.
- Scores only count server-validated answers, and the personal-bests list only includes finished timed runs.

## Out of scope for the first pass

- Lichess result submission (these are not Lichess puzzle attempts).
- Review-queue integration.
- Mini-board review of solved positions.
- Rating-adaptive exercise selection.
- Cross-user leaderboard.
