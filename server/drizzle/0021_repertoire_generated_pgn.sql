CREATE TABLE repertoire_generated_pgn (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  color text NOT NULL CHECK (color IN ('white', 'black')),
  pgn text NOT NULL,
  complete integer NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (user_id, color)
);
