ALTER TABLE "sets" ADD COLUMN "difficulty" text DEFAULT 'normal' NOT NULL;
--> statement-breakpoint
ALTER TABLE "sets" DROP COLUMN "rating_min";
--> statement-breakpoint
ALTER TABLE "sets" DROP COLUMN "rating_max";
