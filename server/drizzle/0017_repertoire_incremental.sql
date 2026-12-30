CREATE TABLE repertoire_analysis_receipts (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id text NOT NULL,
  analysis_version text NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  created_at bigint NOT NULL,
  error text,
  PRIMARY KEY (user_id, game_id, analysis_version)
);
--> statement-breakpoint
CREATE INDEX repertoire_analysis_receipts_pending ON repertoire_analysis_receipts (user_id, state, created_at);
--> statement-breakpoint
CREATE TABLE repertoire_analysis_repairs (
  user_id text NOT NULL,
  game_id text NOT NULL,
  analysis_version text NOT NULL,
  operation_id text NOT NULL,
  state text NOT NULL,
  PRIMARY KEY (user_id, operation_id),
  FOREIGN KEY (user_id, game_id, analysis_version)
    REFERENCES repertoire_analysis_receipts (user_id, game_id, analysis_version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX repertoire_analysis_repairs_pending ON repertoire_analysis_repairs (user_id, state);
--> statement-breakpoint
CREATE TABLE repertoire_analysis_checks (
  user_id text NOT NULL,
  game_id text NOT NULL,
  analysis_version text NOT NULL,
  position_key text NOT NULL,
  played_uci text NOT NULL,
  frequency double precision NOT NULL,
  PRIMARY KEY (user_id, game_id, analysis_version, position_key, played_uci, frequency),
  FOREIGN KEY (user_id, game_id, analysis_version)
    REFERENCES repertoire_analysis_receipts (user_id, game_id, analysis_version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE repertoire_occurrences (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id text NOT NULL,
  analysis_version text NOT NULL,
  decision_key text NOT NULL,
  color text NOT NULL,
  position_key text NOT NULL,
  ply integer NOT NULL,
  platform text NOT NULL,
  kind text NOT NULL,
  evidence text NOT NULL,
  study_id text,
  chapter_id text,
  revision text,
  PRIMARY KEY (user_id, game_id, ply, kind)
);
--> statement-breakpoint
CREATE INDEX repertoire_occurrences_decision ON repertoire_occurrences (user_id, decision_key);
