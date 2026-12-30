ALTER TABLE daily_plans ADD COLUMN session_id text NOT NULL DEFAULT gen_random_uuid()::text;
CREATE TABLE daily_plan_session_history (
  user_id text NOT NULL,
  plan_date text NOT NULL,
  session_id text NOT NULL,
  plan_json text NOT NULL,
  hanging_json text NOT NULL,
  archived_at bigint NOT NULL,
  PRIMARY KEY (user_id, plan_date, session_id)
);
