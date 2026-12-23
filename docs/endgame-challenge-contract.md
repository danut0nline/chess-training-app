# Endgame challenge contract (v1)

The shared contract lives in `shared/endgame.ts`. It defines a validated
challenge as a legal, normalized chess position with a material family, a
side to train, an objective, and a Syzygy result. The contract does not generate
positions, call a tablebase, persist records, or implement an attempt runner.

## Position and family rules

- FEN must have all six valid fields and describe a legal position state:
  exactly one king per side; the side not to move must not already be in check;
  castling rights must match the kings and rooks on their home squares; and
  any en-passant target must match the preceding two-square pawn move. FEN
  input is capped at 128 characters; malformed board, turn, castling,
  en-passant, and move-counter fields are rejected.
- Positions contain at most seven pieces total, including both kings.
- Material notation is canonical: White first, then `v`, then Black, with each
  side's king followed by other pieces in `Q`, `R`, `B`, `N`, `P` order (for
  example, `KQvK`, `KBvK`, or `KNNvKP`). Repeated letters represent multiple
  pieces. The supplied family must match the FEN.
- Side to train must be the FEN side to move.
- The normalized FEN is produced by chess.js, retaining the halfmove clock
  and legal castling/en-passant state, while setting the irrelevant fullmove
  counter to `1`.

## Objectives and Syzygy metadata

Only `win` and `draw` are allowed. A win means the side to train can force a
tablebase win (which in chess rules concludes by checkmate or another forced
win condition); a draw means it can force a draw under Syzygy's 50-move-rule
semantics. The WDL is from the position's side-to-move perspective:

| Syzygy WDL | Meaning under the 50-move rule | Accepted objective |
| ---------: | ------------------------------ | ------------------ |
|       `-2` | Loss                           | Neither            |
|       `-1` | Blessed loss / draw            | `draw`             |
|        `0` | Draw                           | `draw`             |
|        `1` | Cursed win / draw              | `draw`             |
|        `2` | Win                            | `win`              |

`tablebase.source` must be `syzygy`, WDL must be one of `-2..2`, and DTZ is a
signed integer number of plies to the next zeroing move. No Stockfish or other
evaluation fallback is part of this contract.

The test fixtures provide representative `KQvK` win and `KBvK` draw positions
with their expected Syzygy WDL/DTZ metadata. They are contract fixtures, not a
position corpus or a replacement for querying Syzygy at generation time.

## Identity and reproduction

`challengeId` is the v1 content key:

`eg1:<encoded-family>:<objective>:<side-to-train>:<encoded-normalized-FEN>`

The normalized FEN preserves the halfmove clock because it affects the
50-move-rule result. Fullmove number is normalized away because it does not
affect legal moves or tablebase evaluation. Family, objective, side, and FEN
are all included so materially different contracts cannot share an ID.

Persist `challengeId`, material family, normalized FEN, objective, side to
train, and the Syzygy WDL/DTZ response together. This gives attempt validation
the exact served position and result without needing to reproduce a random
generator seed. If deterministic generation is later required, its
generator/version/seed belongs in a separate generation contract.

The only position and evaluation source for generated challenges is Syzygy.
Do not import or reuse positions from Lichess puzzles, another corpus, or a
reference project.
