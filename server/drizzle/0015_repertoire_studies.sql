CREATE TABLE repertoire_settings (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings text NOT NULL
);
--> statement-breakpoint
CREATE TABLE repertoire_studies (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  color text NOT NULL CHECK (color IN ('white', 'black')),
  study_id text NOT NULL UNIQUE,
  name text NOT NULL,
  revision text,
  PRIMARY KEY (user_id, color)
);
--> statement-breakpoint
CREATE TABLE repertoire_chapters (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  study_id text NOT NULL,
  chapter_id text NOT NULL,
  revision text NOT NULL,
  PRIMARY KEY (user_id, study_id, chapter_id)
);
--> statement-breakpoint
CREATE TABLE repertoire_operations (
  id text NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  color text NOT NULL CHECK (color IN ('white', 'black')),
  kind text NOT NULL CHECK (kind IN ('create', 'import', 'update', 'undo')),
  state text NOT NULL CHECK (state IN ('pending', 'verified', 'conflict', 'failed')),
  study_id text,
  chapter_id text,
  marker text NOT NULL,
  expected_revision text,
  target_revision text,
  target_tag_keys text,
  target_tag_revision text,
  published_revision text,
  dispatched_at bigint,
  before_pgn text,
  undo_of text,
  error text,
  created_at bigint NOT NULL,
  PRIMARY KEY (user_id, id)
);
--> statement-breakpoint
CREATE INDEX repertoire_operations_pending ON repertoire_operations(user_id, color, state);
--> statement-breakpoint
CREATE TABLE repertoire_remote_state (
  id integer PRIMARY KEY CHECK (id = 1),
  cooldown_until bigint NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO repertoire_remote_state (id) VALUES (1);
--> statement-breakpoint
CREATE TABLE repertoire_progress (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  decision_key text NOT NULL,
  revision text NOT NULL,
  due_at bigint NOT NULL,
  repetitions integer NOT NULL,
  interval_days double precision NOT NULL,
  ease double precision NOT NULL,
  PRIMARY KEY (user_id, decision_key)
);
