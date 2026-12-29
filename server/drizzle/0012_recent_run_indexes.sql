CREATE INDEX IF NOT EXISTS "idx_hanging_runs_user_started_at" ON "hanging_runs" USING btree ("user_id", "started_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_attacked_runs_user_started_at" ON "attacked_runs" USING btree ("user_id", "started_at" DESC);
