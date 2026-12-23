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
