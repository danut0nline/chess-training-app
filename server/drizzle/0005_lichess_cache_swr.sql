CREATE TABLE IF NOT EXISTS "lichess_cache_leases" (
  "user_id" text NOT NULL,
  "resource" text NOT NULL,
  "in_flight_until" bigint NOT NULL DEFAULT 0,
  "last_refresh_at" bigint NOT NULL DEFAULT 0,
  "invalidated_at" bigint,
  "cooldown_until" bigint,
  PRIMARY KEY ("user_id", "resource")
);

CREATE TABLE IF NOT EXISTS "lichess_puzzle_activity" (
  "user_id" text NOT NULL,
  "max" integer NOT NULL,
  "payload" text NOT NULL,
  "fetched_at" bigint NOT NULL,
  PRIMARY KEY ("user_id", "max")
);
