ALTER TABLE "set_puzzles" ADD COLUMN IF NOT EXISTS "puzzle_payload" text;
ALTER TABLE "solve_session_items" ADD COLUMN IF NOT EXISTS "puzzle_payload" text;
ALTER TABLE "daily_plan_items" ADD COLUMN IF NOT EXISTS "puzzle_payload" text;
ALTER TABLE "hanging_exercises" ADD COLUMN IF NOT EXISTS "source_puzzle_id" text;
ALTER TABLE "hanging_exercises" ADD COLUMN IF NOT EXISTS "source_puzzle_payload" text;
ALTER TABLE "daily_plan_hanging_exercises" ADD COLUMN IF NOT EXISTS "source_puzzle_id" text;
ALTER TABLE "daily_plan_hanging_exercises" ADD COLUMN IF NOT EXISTS "source_puzzle_payload" text;
