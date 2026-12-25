// SQLite (libSQL/Turso) schema. All statements are idempotent.
export const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    access_token TEXT,
    refresh_token TEXT,
    token_expires_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS oauth_states (
    state TEXT PRIMARY KEY,
    code_verifier TEXT NOT NULL,
    redirect_to TEXT,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS puzzles (
    id TEXT PRIMARY KEY,
    fen TEXT NOT NULL,
    moves TEXT NOT NULL,
    rating INTEGER NOT NULL,
    rating_deviation INTEGER NOT NULL DEFAULT 0,
    popularity INTEGER,
    plays INTEGER,
    game_url TEXT,
    opening_tags TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_puzzles_rating ON puzzles(rating)`,
  `CREATE TABLE IF NOT EXISTS puzzle_themes (
    puzzle_id TEXT NOT NULL,
    theme TEXT NOT NULL,
    PRIMARY KEY (puzzle_id, theme)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_puzzle_themes_theme ON puzzle_themes(theme)`,
  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    themes TEXT NOT NULL,
    rating_min INTEGER NOT NULL,
    rating_max INTEGER NOT NULL,
    puzzle_count INTEGER NOT NULL,
    repetitions INTEGER NOT NULL,
    mode TEXT NOT NULL DEFAULT 'normal',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sets_user ON sets(user_id)`,
  `CREATE TABLE IF NOT EXISTS set_puzzles (
    set_id TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (set_id, puzzle_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_set_puzzles_set ON set_puzzles(set_id, position)`,
  `CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    set_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    seed TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    report TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_runs_user ON runs(user_id, set_id)`,
  `CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    round INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    result TEXT NOT NULL,
    moves_played INTEGER NOT NULL DEFAULT 0,
    failed_at_move INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attempts_run ON attempts(run_id, round)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_attempts_unique ON attempts(run_id, puzzle_id, round)`,
  `CREATE TABLE IF NOT EXISTS lichess_submissions (
    attempt_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    needs_reconnect INTEGER NOT NULL DEFAULT 0,
    submitted_at INTEGER,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_lichess_submissions_user ON lichess_submissions(user_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_lichess_submissions_run ON lichess_submissions(run_id)`,
  `CREATE TABLE IF NOT EXISTS lichess_dashboard (
    user_id TEXT NOT NULL,
    days INTEGER NOT NULL,
    payload TEXT NOT NULL,
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, days)
  )`,
  `CREATE TABLE IF NOT EXISTS lichess_puzzle_rating (
    user_id TEXT PRIMARY KEY,
    rating INTEGER NOT NULL,
    fetched_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS review_cards (
    user_id TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    interval_days REAL NOT NULL DEFAULT 0,
    ease REAL NOT NULL DEFAULT 2.5,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    last_result TEXT,
    last_reviewed_at INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, puzzle_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_review_cards_due ON review_cards(user_id, due_at)`,
  `CREATE TABLE IF NOT EXISTS review_attempts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    result TEXT NOT NULL,
    moves_played INTEGER NOT NULL DEFAULT 0,
    failed_at_move INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_review_attempts_user ON review_attempts(user_id, started_at)`,
  `CREATE TABLE IF NOT EXISTS daily_plans (
    user_id TEXT NOT NULL,
    plan_date TEXT NOT NULL,
    puzzle_rating INTEGER,
    rating_min INTEGER,
    rating_max INTEGER,
    hanging_ready INTEGER NOT NULL DEFAULT 0,
    blind_ready INTEGER NOT NULL DEFAULT 0,
    settings_applied INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, plan_date)
  )`,
  `CREATE TABLE IF NOT EXISTS daily_plan_settings (
    user_id TEXT PRIMARY KEY,
    review_count INTEGER NOT NULL DEFAULT 50,
    rating_count INTEGER NOT NULL DEFAULT 5,
    calculation_count INTEGER NOT NULL DEFAULT 5,
    blind_count INTEGER NOT NULL DEFAULT 5,
    hanging_count INTEGER NOT NULL DEFAULT 5,
    endgame_enabled INTEGER NOT NULL DEFAULT 1,
    endgame_material_family TEXT NOT NULL DEFAULT 'KPvK',
    endgame_side TEXT NOT NULL DEFAULT 'white',
    endgame_objective TEXT NOT NULL DEFAULT 'win'
  )`,
  `CREATE TABLE IF NOT EXISTS daily_plan_weekly_endgame (
    user_id TEXT PRIMARY KEY,
    challenge_id TEXT NOT NULL,
    week_key TEXT NOT NULL,
    completed_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS daily_plan_items (
    user_id TEXT NOT NULL,
    plan_date TEXT NOT NULL,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    completed_at INTEGER,
    result TEXT,
    PRIMARY KEY (user_id, plan_date, position),
    UNIQUE (user_id, plan_date, puzzle_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_plan_items_plan ON daily_plan_items(user_id, plan_date, position)`,
  `CREATE TABLE IF NOT EXISTS daily_plan_hanging_exercises (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    plan_date TEXT NOT NULL,
    type TEXT NOT NULL,
    fen TEXT NOT NULL,
    payload TEXT NOT NULL,
    answer TEXT NOT NULL,
    puzzle_rating INTEGER NOT NULL DEFAULT 1500,
    puzzle_deviation REAL NOT NULL DEFAULT 0,
    completed_at INTEGER,
    UNIQUE (user_id, plan_date, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_plan_hanging_user_date
    ON daily_plan_hanging_exercises(user_id, plan_date)`,
  `CREATE TABLE IF NOT EXISTS daily_plan_attempts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    plan_date TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    result TEXT NOT NULL,
    moves_played INTEGER NOT NULL DEFAULT 0,
    failed_at_move INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_plan_attempts_user ON daily_plan_attempts(user_id, plan_date)`,
  `CREATE TABLE IF NOT EXISTS solve_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    selection TEXT NOT NULL,
    mode TEXT NOT NULL,
    puzzle_rating INTEGER,
    rating_min INTEGER,
    rating_max INTEGER,
    focus_themes TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_solve_sessions_user ON solve_sessions(user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS solve_session_items (
    session_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    completed_at INTEGER,
    result TEXT,
    PRIMARY KEY (session_id, position),
    UNIQUE (session_id, puzzle_id)
  )`,
  `CREATE TABLE IF NOT EXISTS solve_attempts (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    puzzle_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    result TEXT NOT NULL,
    moves_played INTEGER NOT NULL DEFAULT 0,
    failed_at_move INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_solve_attempts_session ON solve_attempts(session_id)`,
  `CREATE INDEX IF NOT EXISTS idx_solve_attempts_user ON solve_attempts(user_id, started_at)`,
  // Seed the review queue from failures that predate the feature. due_at 0
  // means "due now"; OR IGNORE keeps existing schedules untouched on later
  // migrations.
  `INSERT OR IGNORE INTO review_cards (user_id, puzzle_id, due_at, created_at)
   SELECT r.user_id, a.puzzle_id, 0, MAX(a.started_at)
   FROM attempts a JOIN runs r ON r.id = a.run_id
   WHERE a.result = 'failed'
   GROUP BY r.user_id, a.puzzle_id`,
  `CREATE TABLE IF NOT EXISTS hanging_runs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_hanging_runs_user ON hanging_runs(user_id, status, score)`,
  `CREATE TABLE IF NOT EXISTS hanging_exercises (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    type TEXT NOT NULL,
    fen TEXT NOT NULL,
    payload TEXT NOT NULL,
    answer TEXT NOT NULL,
    puzzle_rating INTEGER NOT NULL DEFAULT 1500,
    puzzle_deviation REAL NOT NULL DEFAULT 0,
    served_at INTEGER NOT NULL,
    solved_at INTEGER,
    wrong_attempts INTEGER NOT NULL DEFAULT 0,
    gave_up_at INTEGER,
    UNIQUE (run_id, position)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_hanging_exercises_run ON hanging_exercises(run_id, position)`,
  `CREATE TABLE IF NOT EXISTS hanging_attempts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    exercise_id TEXT NOT NULL,
    selected_squares TEXT NOT NULL,
    result TEXT NOT NULL,
    duration_ms INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_hanging_attempts_user ON hanging_attempts(user_id, exercise_id)`,
  `CREATE TABLE IF NOT EXISTS attacked_runs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attacked_runs_user ON attacked_runs(user_id, status, score)`,
  `CREATE TABLE IF NOT EXISTS attacked_exercises (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    fen TEXT NOT NULL,
    orientation TEXT NOT NULL,
    answer TEXT NOT NULL,
    puzzle_rating INTEGER NOT NULL DEFAULT 1500,
    puzzle_deviation REAL NOT NULL DEFAULT 0,
    served_at INTEGER NOT NULL,
    solved_at INTEGER,
    gave_up_at INTEGER,
    wrong_clicks INTEGER NOT NULL DEFAULT 0,
    level_index INTEGER NOT NULL DEFAULT 0,
    found TEXT NOT NULL DEFAULT '[]',
    UNIQUE (run_id, position)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attacked_exercises_run ON attacked_exercises(run_id, position)`,
  `CREATE TABLE IF NOT EXISTS app_rating_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    module TEXT NOT NULL,
    dedupe_key TEXT,
    skill_type TEXT NOT NULL DEFAULT 'unclassified',
    puzzle_rating INTEGER NOT NULL,
    puzzle_deviation REAL NOT NULL DEFAULT 0,
    score INTEGER NOT NULL,
    played_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_app_rating_events_user ON app_rating_events(user_id, played_at, id)`,
  // Running Glicko-2 state materialized from app_rating_events. The ledger
  // remains the audit source; this row keeps the overview from replaying it.
  `CREATE TABLE IF NOT EXISTS app_rating_state (
    user_id TEXT PRIMARY KEY,
    rating REAL NOT NULL,
    deviation REAL NOT NULL,
    volatility REAL NOT NULL,
    games INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    modules TEXT NOT NULL DEFAULT '{}',
    last_event_id TEXT,
    updated_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS app_rating_skill_state (
    user_id TEXT NOT NULL,
    skill_type TEXT NOT NULL,
    rating REAL NOT NULL,
    deviation REAL NOT NULL,
    volatility REAL NOT NULL,
    games INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    last_event_id TEXT,
    updated_at INTEGER,
    PRIMARY KEY (user_id, skill_type)
  )`,
  `CREATE TABLE IF NOT EXISTS app_rating_performance_cache (
    user_id TEXT PRIMARY KEY,
    games INTEGER NOT NULL,
    last_event_id TEXT,
    computed_at INTEGER NOT NULL,
    summary_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS app_rating_performance_locks (
    user_id TEXT PRIMARY KEY,
    lock_token TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS app_rating_overview_rate_limits (
    user_id TEXT PRIMARY KEY,
    window_started_at INTEGER NOT NULL,
    request_count INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS endgame_challenges (
    challenge_id TEXT PRIMARY KEY,
    material_family TEXT NOT NULL,
    normalized_fen TEXT NOT NULL,
    objective TEXT NOT NULL,
    side_to_train TEXT NOT NULL,
    wdl INTEGER NOT NULL,
    dtz INTEGER NOT NULL,
    optimal_move_count INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS endgame_attempts (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    challenge_id TEXT NOT NULL,
    result TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    moves_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS endgame_attempt_receipts (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    challenge_id TEXT NOT NULL,
    result TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    training_move_count INTEGER NOT NULL DEFAULT 0,
    optimal INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `INSERT OR IGNORE INTO endgame_attempt_receipts
    (user_id, id, challenge_id, result, request_hash, started_at)
    SELECT user_id, id, challenge_id, result, '', started_at FROM endgame_attempts`,
  `CREATE INDEX IF NOT EXISTS idx_endgame_attempt_receipts_user
    ON endgame_attempt_receipts(user_id, started_at)`,
  `CREATE INDEX IF NOT EXISTS idx_endgame_attempts_user
    ON endgame_attempts(user_id, started_at)`,
  `CREATE INDEX IF NOT EXISTS idx_endgame_attempts_challenge
    ON endgame_attempts(user_id, challenge_id, started_at)`,
  `CREATE TABLE IF NOT EXISTS endgame_progress (
    user_id TEXT NOT NULL,
    challenge_id TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    solved INTEGER NOT NULL DEFAULT 0,
    first_attempted_at INTEGER NOT NULL,
    last_attempted_at INTEGER NOT NULL,
    last_result TEXT NOT NULL,
    PRIMARY KEY (user_id, challenge_id)
  )`,
];
