ALTER TABLE "attacked_exercises" ADD COLUMN IF NOT EXISTS "source_puzzle_id" text;
ALTER TABLE "attacked_exercises" ADD COLUMN IF NOT EXISTS "source_puzzle_payload" text;
