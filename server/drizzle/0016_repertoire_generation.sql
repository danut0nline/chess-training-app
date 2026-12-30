CREATE TABLE repertoire_generation_receipts (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  summary text NOT NULL,
  created_at bigint NOT NULL
);
