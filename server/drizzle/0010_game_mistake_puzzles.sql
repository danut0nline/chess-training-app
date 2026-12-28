CREATE TABLE IF NOT EXISTS "game_mistake_puzzles" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source" text NOT NULL,
	"source_game_id" text NOT NULL,
	"game_url" text,
	"ply" integer NOT NULL,
	"classification" text NOT NULL,
	"played_san" text NOT NULL,
	"played_uci" text NOT NULL,
	"best_uci" text,
	"fen_before" text NOT NULL,
	"puzzle_id" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "game_mistake_puzzles_user_source_game_ply" ON "game_mistake_puzzles" USING btree ("user_id","source","source_game_id","ply");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_game_mistake_puzzles_user_created" ON "game_mistake_puzzles" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_game_mistake_puzzles_user_puzzle" ON "game_mistake_puzzles" USING btree ("user_id","puzzle_id");