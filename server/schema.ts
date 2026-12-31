import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  real,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const epochMs = (name: string) => bigint(name, { mode: 'number' });

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull(),
  chessComUsername: text('chess_com_username'),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  tokenExpiresAt: epochMs('token_expires_at'),
  createdAt: epochMs('created_at').notNull(),
  updatedAt: epochMs('updated_at').notNull(),
});

export const repertoireSettings = pgTable('repertoire_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  settings: text('settings').notNull(),
});

export const repertoireGenerationReceipts = pgTable('repertoire_generation_receipts', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  summary: text('summary').notNull(),
  createdAt: epochMs('created_at').notNull(),
});

export const repertoireGeneratedPgn = pgTable(
  'repertoire_generated_pgn',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    color: text('color').notNull(),
    pgn: text('pgn').notNull(),
    complete: integer('complete').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  t => [
    primaryKey({ columns: [t.userId, t.color] }),
    check('repertoire_generated_pgn_color_check', sql`${t.color} IN ('white', 'black')`),
  ],
);

export const repertoireStudies = pgTable(
  'repertoire_studies',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    color: text('color').notNull(),
    studyId: text('study_id').notNull().unique(),
    name: text('name').notNull(),
    revision: text('revision'),
  },
  t => [primaryKey({ columns: [t.userId, t.color] })],
);

export const repertoireChapters = pgTable(
  'repertoire_chapters',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    studyId: text('study_id').notNull(),
    chapterId: text('chapter_id').notNull(),
    revision: text('revision').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.studyId, t.chapterId] })],
);

export const repertoireOperations = pgTable(
  'repertoire_operations',
  {
    id: text('id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    color: text('color').notNull(),
    kind: text('kind').notNull(),
    state: text('state').notNull(),
    studyId: text('study_id'),
    chapterId: text('chapter_id'),
    marker: text('marker').notNull(),
    expectedRevision: text('expected_revision'),
    targetRevision: text('target_revision'),
    targetTagKeys: text('target_tag_keys'),
    targetTagRevision: text('target_tag_revision'),
    publishedRevision: text('published_revision'),
    dispatchedAt: epochMs('dispatched_at'),
    beforePgn: text('before_pgn'),
    undoOf: text('undo_of'),
    error: text('error'),
    createdAt: epochMs('created_at').notNull(),
  },
  t => [
    primaryKey({ columns: [t.userId, t.id] }),
    index('repertoire_operations_pending').on(t.userId, t.color, t.state),
  ],
);

export const repertoireRemoteState = pgTable('repertoire_remote_state', {
  id: integer('id').primaryKey(),
  cooldownUntil: epochMs('cooldown_until').notNull().default(0),
});

export const repertoireProgress = pgTable(
  'repertoire_progress',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    decisionKey: text('decision_key').notNull(),
    revision: text('revision').notNull(),
    dueAt: epochMs('due_at').notNull(),
    repetitions: integer('repetitions').notNull(),
    intervalDays: doublePrecision('interval_days').notNull(),
    ease: doublePrecision('ease').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.decisionKey] })],
);

export const repertoireTrainingAttempts = pgTable(
  'repertoire_training_attempts',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    decisionKey: text('decision_key').notNull(),
    color: text('color').notNull(),
    studyId: text('study_id').notNull(),
    studyRevision: text('study_revision').notNull(),
    chapterId: text('chapter_id').notNull(),
    decisionSignature: text('decision_signature').notNull(),
    hinted: integer('hinted').notNull().default(0),
    superseded: integer('superseded').notNull().default(0),
    submittedUci: text('submitted_uci'),
    outcome: text('outcome'),
    dueAt: epochMs('due_at'),
    createdAt: epochMs('created_at').notNull(),
    completedAt: epochMs('completed_at'),
  },
  t => [
    primaryKey({ columns: [t.userId, t.id] }),
    index('repertoire_training_attempts_decision').on(t.userId, t.decisionKey, t.completedAt),
    check('repertoire_training_attempts_color_check', sql`${t.color} IN ('white', 'black')`),
    check(
      'repertoire_training_attempts_outcome_check',
      sql`${t.outcome} IN ('correct', 'off-repertoire', 'game-mistake')`,
    ),
  ],
);

export const repertoireTrainingAttemptSources = pgTable(
  'repertoire_training_attempt_sources',
  {
    userId: text('user_id').notNull(),
    attemptId: text('attempt_id').notNull(),
    gameId: text('game_id').notNull(),
    analysisVersion: text('analysis_version').notNull(),
    decisionKey: text('decision_key').notNull(),
    ply: integer('ply').notNull(),
    kind: text('kind').notNull(),
  },
  t => [
    primaryKey({
      columns: [t.userId, t.attemptId, t.gameId, t.analysisVersion, t.decisionKey, t.ply, t.kind],
    }),
    foreignKey({
      columns: [t.userId, t.attemptId],
      foreignColumns: [repertoireTrainingAttempts.userId, repertoireTrainingAttempts.id],
    }).onDelete('cascade'),
    index('repertoire_training_sources_acknowledged').on(
      t.userId,
      t.gameId,
      t.analysisVersion,
      t.decisionKey,
      t.ply,
      t.kind,
    ),
  ],
);

export const repertoireAnalysisReceipts = pgTable(
  'repertoire_analysis_receipts',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    gameId: text('game_id').notNull(),
    analysisVersion: text('analysis_version').notNull(),
    state: text('state').notNull().default('pending'),
    createdAt: epochMs('created_at').notNull(),
    error: text('error'),
  },
  t => [
    primaryKey({ columns: [t.userId, t.gameId, t.analysisVersion] }),
    index('repertoire_analysis_receipts_pending').on(t.userId, t.state, t.createdAt),
  ],
);

export const repertoireOccurrences = pgTable(
  'repertoire_occurrences',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    gameId: text('game_id').notNull(),
    analysisVersion: text('analysis_version').notNull(),
    decisionKey: text('decision_key').notNull(),
    color: text('color').notNull(),
    positionKey: text('position_key').notNull(),
    ply: integer('ply').notNull(),
    platform: text('platform').notNull(),
    kind: text('kind').notNull(),
    evidence: text('evidence').notNull(),
    studyId: text('study_id'),
    chapterId: text('chapter_id'),
    revision: text('revision'),
  },
  t => [
    primaryKey({ columns: [t.userId, t.gameId, t.ply, t.kind] }),
    index('repertoire_occurrences_decision').on(t.userId, t.decisionKey),
  ],
);

export const repertoireAnalysisChecks = pgTable(
  'repertoire_analysis_checks',
  {
    userId: text('user_id').notNull(),
    gameId: text('game_id').notNull(),
    analysisVersion: text('analysis_version').notNull(),
    positionKey: text('position_key').notNull(),
    playedUci: text('played_uci').notNull(),
    frequency: doublePrecision('frequency').notNull(),
  },
  t => [
    primaryKey({
      columns: [t.userId, t.gameId, t.analysisVersion, t.positionKey, t.playedUci, t.frequency],
    }),
    foreignKey({
      columns: [t.userId, t.gameId, t.analysisVersion],
      foreignColumns: [
        repertoireAnalysisReceipts.userId,
        repertoireAnalysisReceipts.gameId,
        repertoireAnalysisReceipts.analysisVersion,
      ],
    }).onDelete('cascade'),
  ],
);

export const repertoireAnalysisRepairs = pgTable(
  'repertoire_analysis_repairs',
  {
    userId: text('user_id').notNull(),
    gameId: text('game_id').notNull(),
    analysisVersion: text('analysis_version').notNull(),
    operationId: text('operation_id').notNull(),
    state: text('state').notNull(),
  },
  t => [
    primaryKey({ columns: [t.userId, t.operationId] }),
    index('repertoire_analysis_repairs_pending').on(t.userId, t.state),
    foreignKey({
      columns: [t.userId, t.gameId, t.analysisVersion],
      foreignColumns: [
        repertoireAnalysisReceipts.userId,
        repertoireAnalysisReceipts.gameId,
        repertoireAnalysisReceipts.analysisVersion,
      ],
    }).onDelete('cascade'),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  t => [index('idx_sessions_user').on(t.userId)],
);

export const oauthStates = pgTable('oauth_states', {
  state: text('state').primaryKey(),
  codeVerifier: text('code_verifier').notNull(),
  redirectTo: text('redirect_to'),
  expiresAt: epochMs('expires_at').notNull(),
});

export const puzzles = pgTable(
  'puzzles',
  {
    id: text('id').primaryKey(),
    fen: text('fen').notNull(),
    moves: text('moves').notNull(),
    rating: integer('rating').notNull(),
    ratingDeviation: integer('rating_deviation').notNull().default(0),
    popularity: integer('popularity'),
    plays: integer('plays'),
    gameUrl: text('game_url'),
    openingTags: text('opening_tags'),
  },
  t => [index('idx_puzzles_rating').on(t.rating)],
);

export const puzzleThemes = pgTable(
  'puzzle_themes',
  {
    puzzleId: text('puzzle_id').notNull(),
    theme: text('theme').notNull(),
  },
  t => [primaryKey({ columns: [t.puzzleId, t.theme] }), index('idx_puzzle_themes_theme').on(t.theme)],
);

export const meta = pgTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const sets = pgTable(
  'sets',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    themes: text('themes').notNull(),
    difficulty: text('difficulty').notNull().default('normal'),
    puzzleCount: integer('puzzle_count').notNull(),
    repetitions: integer('repetitions').notNull(),
    mode: text('mode').notNull().default('normal'),
    createdAt: epochMs('created_at').notNull(),
  },
  t => [index('idx_sets_user').on(t.userId)],
);

export const setPuzzles = pgTable(
  'set_puzzles',
  {
    setId: text('set_id').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    position: integer('position').notNull(),
    puzzlePayload: text('puzzle_payload'),
  },
  t => [primaryKey({ columns: [t.setId, t.puzzleId] }), index('idx_set_puzzles_set').on(t.setId, t.position)],
);

export const runs = pgTable(
  'runs',
  {
    id: text('id').primaryKey(),
    setId: text('set_id').notNull(),
    userId: text('user_id').notNull(),
    seed: text('seed').notNull(),
    status: text('status').notNull(),
    startedAt: epochMs('started_at').notNull(),
    finishedAt: epochMs('finished_at'),
    report: text('report'),
  },
  t => [index('idx_runs_user').on(t.userId, t.setId)],
);

export const attempts = pgTable(
  'attempts',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    round: integer('round').notNull(),
    startedAt: epochMs('started_at').notNull(),
    durationMs: integer('duration_ms').notNull(),
    result: text('result').notNull(),
    movesPlayed: integer('moves_played').notNull().default(0),
    failedAtMove: integer('failed_at_move'),
    firstMoveMs: integer('first_move_ms'),
    firstMoveTimeMs: integer('first_move_time_ms'),
    timeToFirstMoveMs: integer('time_to_first_move_ms'),
    preFirstMoveMs: integer('pre_first_move_ms'),
    preFirstMoveTimeMs: integer('pre_first_move_time_ms'),
    calculationMs: integer('calculation_ms'),
    calculationTimeMs: integer('calculation_time_ms'),
    hiddenPly: integer('hidden_ply'),
    hiddenPlyCount: integer('hidden_ply_count'),
    hiddenPlies: integer('hidden_plies'),
    timeLimitViolated: integer('time_limit_violated'),
    timedOut: integer('timed_out'),
    solutionLength: integer('solution_length'),
  },
  t => [
    index('idx_attempts_run').on(t.runId, t.round),
    uniqueIndex('idx_attempts_unique').on(t.runId, t.puzzleId, t.round),
  ],
);

export const lichessSubmissions = pgTable(
  'lichess_submissions',
  {
    attemptId: text('attempt_id').primaryKey(),
    userId: text('user_id').notNull(),
    runId: text('run_id').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    status: text('status').notNull(),
    error: text('error'),
    needsReconnect: integer('needs_reconnect').notNull().default(0),
    submittedAt: epochMs('submitted_at'),
    updatedAt: epochMs('updated_at').notNull(),
  },
  t => [
    index('idx_lichess_submissions_user').on(t.userId, t.status),
    index('idx_lichess_submissions_run').on(t.runId),
  ],
);

export const lichessDashboard = pgTable(
  'lichess_dashboard',
  {
    userId: text('user_id').notNull(),
    days: integer('days').notNull(),
    payload: text('payload').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.days] })],
);

export const lichessPuzzleRating = pgTable('lichess_puzzle_rating', {
  userId: text('user_id').primaryKey(),
  rating: integer('rating').notNull(),
  fetchedAt: epochMs('fetched_at').notNull(),
});

export const lichessPuzzleActivity = pgTable(
  'lichess_puzzle_activity',
  {
    userId: text('user_id').notNull(),
    max: integer('max').notNull(),
    payload: text('payload').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.max] })],
);

export const lichessCacheLeases = pgTable(
  'lichess_cache_leases',
  {
    userId: text('user_id').notNull(),
    resource: text('resource').notNull(),
    inFlightUntil: epochMs('in_flight_until').notNull().default(0),
    lastRefreshAt: epochMs('last_refresh_at').notNull().default(0),
    invalidatedAt: epochMs('invalidated_at'),
    cooldownUntil: epochMs('cooldown_until'),
  },
  t => [primaryKey({ columns: [t.userId, t.resource] })],
);

export const lichessBatchCache = pgTable(
  'lichess_batch_cache',
  {
    userId: text('user_id').notNull(),
    angle: text('angle').notNull(),
    difficulty: text('difficulty').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  t => [
    primaryKey({ columns: [t.userId, t.angle, t.difficulty, t.puzzleId] }),
    index('idx_lichess_batch_cache_key').on(t.userId, t.angle, t.difficulty),
  ],
);

export const lichessBatchRefresh = pgTable(
  'lichess_batch_refresh',
  {
    userId: text('user_id').notNull(),
    angle: text('angle').notNull(),
    difficulty: text('difficulty').notNull(),
    inFlightUntil: epochMs('in_flight_until').notNull(),
    lastRefreshAt: epochMs('last_refresh_at').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.angle, t.difficulty] })],
);

export const lichessGamePgnCache = pgTable(
  'lichess_game_pgn_cache',
  {
    gameId: text('game_id').primaryKey(),
    pgn: text('pgn').notNull(),
    bytes: integer('bytes').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
    lastUsedAt: epochMs('last_used_at').notNull(),
  },
  t => [index('idx_lichess_game_pgn_cache_last_used').on(t.lastUsedAt)],
);

export const reviewCards = pgTable(
  'review_cards',
  {
    userId: text('user_id').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    dueAt: epochMs('due_at').notNull(),
    intervalDays: real('interval_days').notNull().default(0),
    ease: real('ease').notNull().default(2.5),
    reps: integer('reps').notNull().default(0),
    lapses: integer('lapses').notNull().default(0),
    lastResult: text('last_result'),
    lastReviewedAt: epochMs('last_reviewed_at'),
    createdAt: epochMs('created_at').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.puzzleId] }), index('idx_review_cards_due').on(t.userId, t.dueAt)],
);

export const reviewAttempts = pgTable(
  'review_attempts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    startedAt: epochMs('started_at').notNull(),
    durationMs: integer('duration_ms').notNull(),
    result: text('result').notNull(),
    movesPlayed: integer('moves_played').notNull().default(0),
    failedAtMove: integer('failed_at_move'),
    firstMoveMs: integer('first_move_ms'),
    firstMoveTimeMs: integer('first_move_time_ms'),
    timeToFirstMoveMs: integer('time_to_first_move_ms'),
    preFirstMoveMs: integer('pre_first_move_ms'),
    preFirstMoveTimeMs: integer('pre_first_move_time_ms'),
    calculationMs: integer('calculation_ms'),
    calculationTimeMs: integer('calculation_time_ms'),
    hiddenPly: integer('hidden_ply'),
    hiddenPlyCount: integer('hidden_ply_count'),
    hiddenPlies: integer('hidden_plies'),
    timeLimitViolated: integer('time_limit_violated'),
    timedOut: integer('timed_out'),
    solutionLength: integer('solution_length'),
  },
  t => [index('idx_review_attempts_user').on(t.userId, t.startedAt)],
);

export const gameMistakePuzzles = pgTable(
  'game_mistake_puzzles',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    source: text('source').notNull(),
    sourceGameId: text('source_game_id').notNull(),
    gameUrl: text('game_url'),
    ply: integer('ply').notNull(),
    classification: text('classification').notNull(),
    playedSan: text('played_san').notNull(),
    playedUci: text('played_uci').notNull(),
    bestUci: text('best_uci'),
    fenBefore: text('fen_before').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  t => [
    uniqueIndex('game_mistake_puzzles_user_source_game_ply').on(t.userId, t.source, t.sourceGameId, t.ply),
    index('idx_game_mistake_puzzles_user_created').on(t.userId, t.createdAt),
    index('idx_game_mistake_puzzles_user_puzzle').on(t.userId, t.puzzleId),
  ],
);
export const dailyPlans = pgTable(
  'daily_plans',
  {
    userId: text('user_id').notNull(),
    planDate: text('plan_date').notNull(),
    puzzleRating: integer('puzzle_rating'),
    sessionId: text('session_id')
      .notNull()
      .default(sql`gen_random_uuid()::text`),
    ratingMin: integer('rating_min'),
    ratingMax: integer('rating_max'),
    hangingReady: integer('hanging_ready').notNull().default(0),
    blindReady: integer('blind_ready').notNull().default(0),
    settingsApplied: integer('settings_applied').notNull().default(1),
    openingEnabled: integer('opening_enabled').notNull().default(0),
    openingCount: integer('opening_count').notNull().default(10),
    openingReady: integer('opening_ready').notNull().default(0),
    openingError: text('opening_error'),
    mistakeExplanation: text('mistake_explanation'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.planDate] })],
);

export const dailyPlanSessionHistory = pgTable(
  'daily_plan_session_history',
  {
    userId: text('user_id').notNull(),
    planDate: text('plan_date').notNull(),
    sessionId: text('session_id').notNull(),
    planJson: text('plan_json').notNull(),
    hangingJson: text('hanging_json').notNull(),
    archivedAt: epochMs('archived_at').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.planDate, t.sessionId] })],
);

export const dailyPlanSettings = pgTable('daily_plan_settings', {
  userId: text('user_id').primaryKey(),
  reviewCount: integer('review_count').notNull().default(50),
  reviewMistakesCount: integer('review_mistakes_count').notNull().default(5),
  ratingCount: integer('rating_count').notNull().default(5),
  calculationCount: integer('calculation_count').notNull().default(5),
  blindCount: integer('blind_count').notNull().default(5),
  hangingCount: integer('hanging_count').notNull().default(5),
  openingEnabled: integer('opening_enabled').notNull().default(0),
  openingCount: integer('opening_count').notNull().default(10),
  endgameEnabled: integer('endgame_enabled').notNull().default(1),
  endgameMaterialFamily: text('endgame_material_family').notNull().default('KPvK'),
  endgameSide: text('endgame_side').notNull().default('white'),
  endgameObjective: text('endgame_objective').notNull().default('win'),
});

export const dailyPlanWeeklyEndgame = pgTable('daily_plan_weekly_endgame', {
  userId: text('user_id').primaryKey(),
  challengeId: text('challenge_id').notNull(),
  weekKey: text('week_key').notNull(),
  completedAt: epochMs('completed_at'),
});

export const dailyPlanItems = pgTable(
  'daily_plan_items',
  {
    userId: text('user_id').notNull(),
    planDate: text('plan_date').notNull(),
    position: integer('position').notNull(),
    kind: text('kind').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    puzzlePayload: text('puzzle_payload'),
    completedAt: epochMs('completed_at'),
    result: text('result'),
  },
  t => [
    primaryKey({ columns: [t.userId, t.planDate, t.position] }),
    uniqueIndex('daily_plan_items_user_date_puzzle').on(t.userId, t.planDate, t.puzzleId),
    index('idx_daily_plan_items_plan').on(t.userId, t.planDate, t.position),
    index('idx_daily_plan_items_user_date_completed').on(t.userId, t.planDate, t.completedAt),
  ],
);

export const dailyPlanOpenings = pgTable(
  'daily_plan_openings',
  {
    userId: text('user_id').notNull(),
    planDate: text('plan_date').notNull(),
    position: integer('position').notNull(),
    decisionKey: text('decision_key').notNull(),
    taskId: text('task_id')
      .notNull()
      .default(sql`gen_random_uuid()::text`),
    color: text('color').notNull(),
    studyId: text('study_id').notNull(),
    chapterId: text('chapter_id').notNull(),
    studyRevision: text('study_revision').notNull(),
    decisionSignature: text('decision_signature').notNull(),
    priority: text('priority').notNull(),
    attemptId: text('attempt_id'),
  },
  t => [
    primaryKey({ columns: [t.userId, t.planDate, t.position] }),
    foreignKey({
      columns: [t.userId, t.planDate, t.position],
      foreignColumns: [dailyPlanItems.userId, dailyPlanItems.planDate, dailyPlanItems.position],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    index('daily_plan_openings_decision').on(t.userId, t.decisionKey),
    uniqueIndex('daily_plan_openings_task_id').on(t.taskId),
  ],
);

export const dailyPlanHangingExercises = pgTable(
  'daily_plan_hanging_exercises',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    planDate: text('plan_date').notNull(),
    type: text('type').notNull(),
    fen: text('fen').notNull(),
    payload: text('payload').notNull(),
    answer: text('answer').notNull(),
    puzzleRating: integer('puzzle_rating').notNull().default(1500),
    puzzleDeviation: real('puzzle_deviation').notNull().default(0),
    sourcePuzzleId: text('source_puzzle_id'),
    sourcePuzzlePayload: text('source_puzzle_payload'),
    completedAt: epochMs('completed_at'),
    gaveUpAt: epochMs('gave_up_at'),
  },
  t => [
    uniqueIndex('daily_plan_hanging_exercises_user_date_id').on(t.userId, t.planDate, t.id),
    index('idx_daily_plan_hanging_user_date').on(t.userId, t.planDate),
  ],
);

export const dailyPlanAttempts = pgTable(
  'daily_plan_attempts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    planDate: text('plan_date').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    kind: text('kind').notNull(),
    startedAt: epochMs('started_at').notNull(),
    durationMs: integer('duration_ms').notNull(),
    result: text('result').notNull(),
    movesPlayed: integer('moves_played').notNull().default(0),
    failedAtMove: integer('failed_at_move'),
    firstMoveMs: integer('first_move_ms'),
    firstMoveTimeMs: integer('first_move_time_ms'),
    timeToFirstMoveMs: integer('time_to_first_move_ms'),
    preFirstMoveMs: integer('pre_first_move_ms'),
    preFirstMoveTimeMs: integer('pre_first_move_time_ms'),
    calculationMs: integer('calculation_ms'),
    calculationTimeMs: integer('calculation_time_ms'),
    hiddenPly: integer('hidden_ply'),
    hiddenPlyCount: integer('hidden_ply_count'),
    hiddenPlies: integer('hidden_plies'),
    timeLimitViolated: integer('time_limit_violated'),
    timedOut: integer('timed_out'),
    solutionLength: integer('solution_length'),
  },
  t => [index('idx_daily_plan_attempts_user').on(t.userId, t.planDate)],
);

export const solveSessions = pgTable(
  'solve_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    selection: text('selection').notNull(),
    mode: text('mode').notNull(),
    puzzleRating: integer('puzzle_rating'),
    ratingMin: integer('rating_min'),
    ratingMax: integer('rating_max'),
    focusThemes: text('focus_themes'),
    createdAt: epochMs('created_at').notNull(),
    finishedAt: epochMs('finished_at'),
  },
  t => [index('idx_solve_sessions_user').on(t.userId, t.createdAt)],
);

export const solveSessionItems = pgTable(
  'solve_session_items',
  {
    sessionId: text('session_id').notNull(),
    position: integer('position').notNull(),
    kind: text('kind').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    puzzlePayload: text('puzzle_payload'),
    completedAt: epochMs('completed_at'),
    result: text('result'),
  },
  t => [
    primaryKey({ columns: [t.sessionId, t.position] }),
    uniqueIndex('solve_session_items_session_puzzle').on(t.sessionId, t.puzzleId),
    index('idx_solve_session_items_session_position').on(t.sessionId, t.position),
  ],
);

export const solveAttempts = pgTable(
  'solve_attempts',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    userId: text('user_id').notNull(),
    puzzleId: text('puzzle_id').notNull(),
    startedAt: epochMs('started_at').notNull(),
    durationMs: integer('duration_ms').notNull(),
    result: text('result').notNull(),
    movesPlayed: integer('moves_played').notNull().default(0),
    failedAtMove: integer('failed_at_move'),
    firstMoveMs: integer('first_move_ms'),
    firstMoveTimeMs: integer('first_move_time_ms'),
    timeToFirstMoveMs: integer('time_to_first_move_ms'),
    preFirstMoveMs: integer('pre_first_move_ms'),
    preFirstMoveTimeMs: integer('pre_first_move_time_ms'),
    calculationMs: integer('calculation_ms'),
    calculationTimeMs: integer('calculation_time_ms'),
    hiddenPly: integer('hidden_ply'),
    hiddenPlyCount: integer('hidden_ply_count'),
    hiddenPlies: integer('hidden_plies'),
    timeLimitViolated: integer('time_limit_violated'),
    timedOut: integer('timed_out'),
    solutionLength: integer('solution_length'),
  },
  t => [
    index('idx_solve_attempts_session').on(t.sessionId),
    index('idx_solve_attempts_user').on(t.userId, t.startedAt),
  ],
);

export const hangingRuns = pgTable(
  'hanging_runs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    mode: text('mode').notNull(),
    status: text('status').notNull(),
    score: integer('score').notNull().default(0),
    startedAt: epochMs('started_at').notNull(),
    finishedAt: epochMs('finished_at'),
  },
  t => [
    index('idx_hanging_runs_user').on(t.userId, t.status, t.score),
    index('idx_hanging_runs_user_started_at').on(t.userId, t.startedAt.desc()),
  ],
);

export const hangingExercises = pgTable(
  'hanging_exercises',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    position: integer('position').notNull(),
    type: text('type').notNull(),
    fen: text('fen').notNull(),
    payload: text('payload').notNull(),
    answer: text('answer').notNull(),
    puzzleRating: integer('puzzle_rating').notNull().default(1500),
    puzzleDeviation: real('puzzle_deviation').notNull().default(0),
    sourcePuzzleId: text('source_puzzle_id'),
    sourcePuzzlePayload: text('source_puzzle_payload'),
    servedAt: epochMs('served_at').notNull(),
    solvedAt: epochMs('solved_at'),
    wrongAttempts: integer('wrong_attempts').notNull().default(0),
    gaveUpAt: epochMs('gave_up_at'),
  },
  t => [
    uniqueIndex('hanging_exercises_run_position').on(t.runId, t.position),
    index('idx_hanging_exercises_run').on(t.runId, t.position),
  ],
);

export const hangingAttempts = pgTable(
  'hanging_attempts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    runId: text('run_id').notNull(),
    exerciseId: text('exercise_id').notNull(),
    selectedSquares: text('selected_squares').notNull(),
    result: text('result').notNull(),
    durationMs: integer('duration_ms'),
    createdAt: epochMs('created_at').notNull(),
  },
  t => [index('idx_hanging_attempts_user').on(t.userId, t.exerciseId)],
);

export const attackedRuns = pgTable(
  'attacked_runs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    mode: text('mode').notNull(),
    status: text('status').notNull(),
    score: integer('score').notNull().default(0),
    startedAt: epochMs('started_at').notNull(),
    finishedAt: epochMs('finished_at'),
  },
  t => [
    index('idx_attacked_runs_user').on(t.userId, t.status, t.score),
    index('idx_attacked_runs_user_started_at').on(t.userId, t.startedAt.desc()),
  ],
);

export const attackedExercises = pgTable(
  'attacked_exercises',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    position: integer('position').notNull(),
    fen: text('fen').notNull(),
    orientation: text('orientation').notNull(),
    answer: text('answer').notNull(),
    puzzleRating: integer('puzzle_rating').notNull().default(1500),
    puzzleDeviation: real('puzzle_deviation').notNull().default(0),
    sourcePuzzleId: text('source_puzzle_id'),
    sourcePuzzlePayload: text('source_puzzle_payload'),
    servedAt: epochMs('served_at').notNull(),
    solvedAt: epochMs('solved_at'),
    gaveUpAt: epochMs('gave_up_at'),
    wrongClicks: integer('wrong_clicks').notNull().default(0),
    levelIndex: integer('level_index').notNull().default(0),
    found: text('found').notNull().default('[]'),
  },
  t => [
    uniqueIndex('attacked_exercises_run_position').on(t.runId, t.position),
    index('idx_attacked_exercises_run').on(t.runId, t.position),
  ],
);

export const appRatingEvents = pgTable(
  'app_rating_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    module: text('module').notNull(),
    dedupeKey: text('dedupe_key'),
    skillType: text('skill_type').notNull().default('unclassified'),
    puzzleRating: integer('puzzle_rating').notNull(),
    puzzleDeviation: real('puzzle_deviation').notNull().default(0),
    score: integer('score').notNull(),
    playedAt: epochMs('played_at').notNull(),
  },
  t => [
    index('idx_app_rating_events_user').on(t.userId, t.playedAt, t.id),
    index('idx_app_rating_events_user_played').on(t.userId, t.playedAt),
    index('idx_app_rating_events_user_skill').on(t.userId, t.skillType, t.playedAt, t.id),
    index('idx_app_rating_events_user_module').on(t.userId, t.module, t.playedAt, t.id),
    uniqueIndex('idx_app_rating_events_dedupe').on(t.dedupeKey),
  ],
);

export const appRatingState = pgTable(
  'app_rating_state',
  {
    userId: text('user_id').primaryKey(),
    rating: doublePrecision('rating').notNull(),
    deviation: doublePrecision('deviation').notNull(),
    volatility: doublePrecision('volatility').notNull(),
    games: integer('games').notNull().default(0),
    wins: integer('wins').notNull().default(0),
    modules: text('modules').notNull().default('{}'),
    lastEventId: text('last_event_id'),
    updatedAt: epochMs('updated_at'),
  },
  t => [index('idx_app_rating_state_user').on(t.userId)],
);

export const appRatingSkillState = pgTable(
  'app_rating_skill_state',
  {
    userId: text('user_id').notNull(),
    skillType: text('skill_type').notNull(),
    rating: doublePrecision('rating').notNull(),
    deviation: doublePrecision('deviation').notNull(),
    volatility: doublePrecision('volatility').notNull(),
    games: integer('games').notNull().default(0),
    wins: integer('wins').notNull().default(0),
    lastEventId: text('last_event_id'),
    updatedAt: epochMs('updated_at'),
  },
  t => [primaryKey({ columns: [t.userId, t.skillType] })],
);

export const appRatingPerformanceCache = pgTable('app_rating_performance_cache', {
  userId: text('user_id').primaryKey(),
  games: integer('games').notNull(),
  lastEventId: text('last_event_id'),
  computedAt: epochMs('computed_at').notNull(),
  summaryJson: text('summary_json').notNull(),
});

export const appRatingPerformanceLocks = pgTable('app_rating_performance_locks', {
  userId: text('user_id').primaryKey(),
  lockToken: text('lock_token').notNull(),
  expiresAt: epochMs('expires_at').notNull(),
});

export const appRatingOverviewRateLimits = pgTable('app_rating_overview_rate_limits', {
  userId: text('user_id').primaryKey(),
  windowStartedAt: epochMs('window_started_at').notNull(),
  requestCount: integer('request_count').notNull(),
});

export const endgameChallenges = pgTable('endgame_challenges', {
  challengeId: text('challenge_id').primaryKey(),
  materialFamily: text('material_family').notNull(),
  normalizedFen: text('normalized_fen').notNull(),
  objective: text('objective').notNull(),
  sideToTrain: text('side_to_train').notNull(),
  wdl: integer('wdl').notNull(),
  dtz: integer('dtz').notNull(),
  optimalMoveCount: integer('optimal_move_count'),
  createdAt: epochMs('created_at').notNull(),
});

export const endgameAttempts = pgTable(
  'endgame_attempts',
  {
    id: text('id').notNull(),
    userId: text('user_id').notNull(),
    challengeId: text('challenge_id').notNull(),
    result: text('result').notNull(),
    startedAt: epochMs('started_at').notNull(),
    durationMs: integer('duration_ms').notNull(),
    movesJson: text('moves_json').notNull().default('[]'),
  },
  t => [
    primaryKey({ columns: [t.userId, t.id] }),
    index('idx_endgame_attempts_user').on(t.userId, t.startedAt),
    index('idx_endgame_attempts_challenge').on(t.userId, t.challengeId, t.startedAt),
  ],
);

export const endgameAttemptReceipts = pgTable(
  'endgame_attempt_receipts',
  {
    userId: text('user_id').notNull(),
    id: text('id').notNull(),
    challengeId: text('challenge_id').notNull(),
    result: text('result').notNull(),
    requestHash: text('request_hash').notNull(),
    startedAt: epochMs('started_at').notNull(),
    trainingMoveCount: integer('training_move_count').notNull().default(0),
    optimal: integer('optimal').notNull().default(0),
  },
  t => [
    primaryKey({ columns: [t.userId, t.id] }),
    index('idx_endgame_attempt_receipts_user').on(t.userId, t.startedAt),
  ],
);

export const endgameProgress = pgTable(
  'endgame_progress',
  {
    userId: text('user_id').notNull(),
    challengeId: text('challenge_id').notNull(),
    attempts: integer('attempts').notNull().default(0),
    solved: integer('solved').notNull().default(0),
    firstAttemptedAt: epochMs('first_attempted_at').notNull(),
    lastAttemptedAt: epochMs('last_attempted_at').notNull(),
    lastResult: text('last_result').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.challengeId] })],
);

export const chesscomGames = pgTable(
  'chesscom_games',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    gameUrl: text('game_url').notNull(),
    pgn: text('pgn').notNull(),
    endTime: epochMs('end_time').notNull(),
    timeClass: text('time_class').notNull(),
    rated: integer('rated').notNull().default(0),
    whiteUsername: text('white_username').notNull(),
    whiteResult: text('white_result').notNull(),
    blackUsername: text('black_username').notNull(),
    blackResult: text('black_result').notNull(),
    importedAt: epochMs('imported_at').notNull(),
    analyzedAt: epochMs('analyzed_at'),
  },
  t => [
    uniqueIndex('chesscom_games_user_game_url').on(t.userId, t.gameUrl),
    index('idx_chesscom_games_user_end_time').on(t.userId, t.endTime),
  ],
);

export const chesscomAnalyses = pgTable(
  'chesscom_analyses',
  {
    userId: text('user_id').notNull(),
    gameId: text('game_id').notNull(),
    analysisJson: text('analysis_json').notNull(),
    accuracyWhite: real('accuracy_white'),
    accuracyBlack: real('accuracy_black'),
    engine: text('engine').notNull(),
    depth: integer('depth').notNull(),
    analyzedAt: epochMs('analyzed_at').notNull(),
  },
  t => [primaryKey({ columns: [t.userId, t.gameId] }), index('idx_chesscom_analyses_user').on(t.userId)],
);
