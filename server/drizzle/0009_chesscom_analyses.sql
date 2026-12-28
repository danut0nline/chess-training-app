CREATE TABLE "chesscom_analyses" (
	"user_id" text NOT NULL,
	"game_id" text NOT NULL,
	"analysis_json" text NOT NULL,
	"accuracy_white" real,
	"accuracy_black" real,
	"engine" text NOT NULL,
	"depth" integer NOT NULL,
	"analyzed_at" bigint NOT NULL,
	CONSTRAINT "chesscom_analyses_user_id_game_id_pk" PRIMARY KEY("user_id","game_id")
);
--> statement-breakpoint
CREATE INDEX "idx_chesscom_analyses_user" ON "chesscom_analyses" USING btree ("user_id");
