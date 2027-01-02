ALTER TABLE daily_plan_settings
  ADD COLUMN IF NOT EXISTS analyzed_blunders_count integer NOT NULL DEFAULT 5;
