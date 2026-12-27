CREATE TABLE IF NOT EXISTS "lichess_batch_cache" (
  "user_id" text NOT NULL,
  "angle" text NOT NULL,
  "difficulty" text NOT NULL,
  "puzzle_id" text NOT NULL,
  "fetched_at" bigint NOT NULL,
  PRIMARY KEY ("user_id", "angle", "difficulty", "puzzle_id")
);

CREATE INDEX IF NOT EXISTS "idx_lichess_batch_cache_key"
  ON "lichess_batch_cache" ("user_id", "angle", "difficulty");

CREATE TABLE IF NOT EXISTS "lichess_batch_refresh" (
  "user_id" text NOT NULL,
  "angle" text NOT NULL,
  "difficulty" text NOT NULL,
  "in_flight_until" bigint NOT NULL,
  "last_refresh_at" bigint NOT NULL,
  PRIMARY KEY ("user_id", "angle", "difficulty")
);
