CREATE TABLE IF NOT EXISTS "lichess_game_pgn_cache" (
  "game_id" text PRIMARY KEY NOT NULL,
  "pgn" text NOT NULL,
  "bytes" integer NOT NULL,
  "fetched_at" bigint NOT NULL,
  "last_used_at" bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_lichess_game_pgn_cache_last_used"
  ON "lichess_game_pgn_cache" ("last_used_at");
