ALTER TABLE daily_plan_openings ADD COLUMN task_id text NOT NULL DEFAULT gen_random_uuid()::text;
--> statement-breakpoint
CREATE UNIQUE INDEX daily_plan_openings_task_id ON daily_plan_openings(task_id);
