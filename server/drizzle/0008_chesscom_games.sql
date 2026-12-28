CREATE TABLE "chesscom_games" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"game_url" text NOT NULL,
	"pgn" text NOT NULL,
	"end_time" bigint NOT NULL,
	"time_class" text NOT NULL,
	"rated" integer DEFAULT 0 NOT NULL,
	"white_username" text NOT NULL,
	"white_result" text NOT NULL,
	"black_username" text NOT NULL,
	"black_result" text NOT NULL,
	"imported_at" bigint NOT NULL,
	"analyzed_at" bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chesscom_games_user_game_url" ON "chesscom_games" USING btree ("user_id","game_url");
--> statement-breakpoint
CREATE INDEX "idx_chesscom_games_user_end_time" ON "chesscom_games" USING btree ("user_id","end_time");
