CREATE TABLE repertoire_training_attempts (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id text NOT NULL,
  decision_key text NOT NULL,
  color text NOT NULL CHECK (color IN ('white', 'black')),
  study_id text NOT NULL,
  study_revision text NOT NULL,
  chapter_id text NOT NULL,
  decision_signature text NOT NULL,
  hinted integer NOT NULL DEFAULT 0,
  superseded integer NOT NULL DEFAULT 0,
  submitted_uci text,
  outcome text CHECK (outcome IN ('correct', 'off-repertoire', 'game-mistake')),
  due_at bigint,
  created_at bigint NOT NULL,
  completed_at bigint,
  PRIMARY KEY (user_id, id)
);
--> statement-breakpoint
CREATE INDEX repertoire_training_attempts_decision
  ON repertoire_training_attempts(user_id, decision_key, completed_at);
--> statement-breakpoint
CREATE TABLE repertoire_training_attempt_sources (
  user_id text NOT NULL,
  attempt_id text NOT NULL,
  game_id text NOT NULL,
  analysis_version text NOT NULL,
  decision_key text NOT NULL,
  ply integer NOT NULL,
  kind text NOT NULL,
  PRIMARY KEY (user_id, attempt_id, game_id, analysis_version, decision_key, ply, kind),
  FOREIGN KEY (user_id, attempt_id)
    REFERENCES repertoire_training_attempts(user_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX repertoire_training_sources_acknowledged
  ON repertoire_training_attempt_sources(user_id, game_id, analysis_version, decision_key, ply, kind);
