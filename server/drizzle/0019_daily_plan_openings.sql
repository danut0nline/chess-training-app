ALTER TABLE daily_plan_settings
  ADD COLUMN opening_enabled integer NOT NULL DEFAULT 0,
  ADD COLUMN opening_count integer NOT NULL DEFAULT 10;
--> statement-breakpoint
ALTER TABLE daily_plans
  ADD COLUMN opening_enabled integer NOT NULL DEFAULT 0,
  ADD COLUMN opening_count integer NOT NULL DEFAULT 10,
  ADD COLUMN opening_ready integer NOT NULL DEFAULT 0,
  ADD COLUMN opening_error text;
--> statement-breakpoint
CREATE TABLE daily_plan_openings (
  user_id text NOT NULL,
  plan_date text NOT NULL,
  position integer NOT NULL,
  decision_key text NOT NULL,
  color text NOT NULL CHECK (color IN ('white', 'black')),
  study_id text NOT NULL,
  chapter_id text NOT NULL,
  study_revision text NOT NULL,
  decision_signature text NOT NULL,
  priority text NOT NULL CHECK (priority IN ('mistake', 'review', 'game', 'new')),
  attempt_id text,
  PRIMARY KEY (user_id, plan_date, position),
  FOREIGN KEY (user_id, plan_date, position)
    REFERENCES daily_plan_items(user_id, plan_date, position) ON DELETE CASCADE ON UPDATE CASCADE
);
--> statement-breakpoint
CREATE INDEX daily_plan_openings_decision ON daily_plan_openings(user_id, decision_key);
