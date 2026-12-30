import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { config } from "./config.js";

fs.mkdirSync(path.dirname(config.databasePath), { recursive: true, mode: 0o700 });

export const db = new Database(config.databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

db.exec(`
  CREATE TABLE IF NOT EXISTS webauthn_credentials (
    id TEXT PRIMARY KEY,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports TEXT NOT NULL DEFAULT '[]',
    device_type TEXT NOT NULL,
    backed_up INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );

  CREATE TABLE IF NOT EXISTS auth_challenges (
    id TEXT PRIMARY KEY,
    flow TEXT NOT NULL CHECK(flow IN ('registration', 'authentication')),
    challenge TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    recovery_session INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS recovery_codes (
    salt TEXT NOT NULL,
    code_hash TEXT PRIMARY KEY,
    used_at TEXT
  );

  CREATE TABLE IF NOT EXISTS import_runs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('open', 'complete', 'failed')),
    expected_count INTEGER,
    received_count INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    warnings TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS data_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activities (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL UNIQUE,
    source_name TEXT NOT NULL,
    title TEXT NOT NULL,
    route_title TEXT,
    start_location TEXT,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    timezone TEXT NOT NULL,
    indoor INTEGER NOT NULL DEFAULT 0,
    duration_s REAL,
    moving_time_s REAL,
    distance_m REAL,
    energy_kcal REAL,
    elevation_gain_m REAL,
    average_speed_mps REAL,
    maximum_speed_mps REAL,
    average_heart_rate_bpm REAL,
    maximum_heart_rate_bpm REAL,
    average_power_w REAL,
    maximum_power_w REAL,
    average_cadence_rpm REAL,
    maximum_cadence_rpm REAL,
    has_route INTEGER NOT NULL DEFAULT 0,
    route_preview TEXT NOT NULL DEFAULT '[]',
    seen_import_id TEXT NOT NULL REFERENCES import_runs(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS activities_start_at_idx ON activities(start_at DESC);
  CREATE INDEX IF NOT EXISTS activities_seen_import_idx ON activities(seen_import_id);

  CREATE TABLE IF NOT EXISTS excluded_activities (
    source_id TEXT PRIMARY KEY,
    deleted_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activity_payloads (
    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    schema_version TEXT NOT NULL,
    payload_gzip BLOB NOT NULL
  );

  -- Administrative GPX repairs survive subsequent Apple Health imports.
  CREATE TABLE IF NOT EXISTS activity_route_repairs (
    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    payload_gzip BLOB NOT NULL,
    original_payload_gzip BLOB NOT NULL,
    provenance_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activity_analyses (
    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'blocked')),
    content_json TEXT,
    model TEXT,
    comparison_count INTEGER NOT NULL DEFAULT 0,
    comparison_activity_ids TEXT NOT NULL DEFAULT '[]',
    input_fingerprint TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    error_code TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS activity_analyses_queue_idx
    ON activity_analyses(status, next_attempt_at, updated_at);

  CREATE TABLE IF NOT EXISTS analytics_preferences (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    timezone TEXT NOT NULL DEFAULT 'Europe/Madrid',
    maximum_heart_rate_bpm REAL,
    resting_heart_rate_bpm REAL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS period_goals (
    period TEXT PRIMARY KEY,
    distance_m REAL,
    duration_s REAL,
    elevation_gain_m REAL,
    rides INTEGER,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS coach_profile (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    timezone TEXT NOT NULL,
    experience_level TEXT NOT NULL CHECK(experience_level IN ('beginner', 'intermediate', 'advanced')),
    available_days TEXT NOT NULL DEFAULT '[]',
    weekly_minutes_available INTEGER NOT NULL DEFAULT 180,
    preferred_ride_days TEXT NOT NULL DEFAULT '[]',
    strength_equipment TEXT NOT NULL DEFAULT '[]',
    indoor_trainer INTEGER NOT NULL DEFAULT 0,
    ftp_w REAL,
    limitations TEXT NOT NULL DEFAULT '',
    medications_or_conditions TEXT NOT NULL DEFAULT '',
    ai_context_consent INTEGER NOT NULL DEFAULT 0,
    safety_answers TEXT NOT NULL DEFAULT '{}',
    onboarding_complete INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS coaching_goals (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('fat_loss', 'endurance', 'performance', 'consistency', 'custom')),
    priority TEXT NOT NULL CHECK(priority IN ('primary', 'supporting')),
    title TEXT NOT NULL,
    target_value REAL,
    target_unit TEXT,
    target_date TEXT,
    notes TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_primary_coaching_goal
    ON coaching_goals(priority) WHERE priority = 'primary' AND active = 1;

  CREATE TABLE IF NOT EXISTS body_metrics (
    id TEXT PRIMARY KEY,
    metric_type TEXT NOT NULL,
    value REAL NOT NULL,
    unit TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('health_auto_export', 'manual')),
    source_id TEXT NOT NULL,
    original_value REAL,
    original_unit TEXT,
    supersedes_id TEXT REFERENCES body_metrics(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE(metric_type, source, source_id)
  );
  CREATE INDEX IF NOT EXISTS body_metrics_type_date_idx ON body_metrics(metric_type, observed_at DESC);

  CREATE TABLE IF NOT EXISTS coach_assessments (
    id TEXT PRIMARY KEY,
    performed_at TEXT NOT NULL,
    duration_s INTEGER NOT NULL,
    average_heart_rate_bpm REAL,
    perceived_effort INTEGER NOT NULL,
    recovered_after_minutes INTEGER,
    movement_comfort TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    safety_flag INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS coach_calibrations (
    id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS training_plans (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('draft', 'active', 'superseded', 'completed')),
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL,
    title TEXT NOT NULL,
    rationale TEXT NOT NULL,
    generated_by TEXT NOT NULL CHECK(generated_by IN ('deterministic', 'openai')),
    created_at TEXT NOT NULL,
    approved_at TEXT
  );

  CREATE TABLE IF NOT EXISTS planned_sessions (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
    scheduled_date TEXT NOT NULL,
    scheduled_time TEXT,
    sport TEXT NOT NULL CHECK(sport IN ('cycling', 'strength', 'recovery', 'rest', 'assessment')),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    duration_s INTEGER NOT NULL,
    rpe_target INTEGER,
    heart_rate_zone INTEGER,
    power_target_w REAL,
    high_stress INTEGER NOT NULL DEFAULT 0,
    exercises_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned', 'completed', 'skipped')),
    matched_activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL,
    match_confidence REAL
  );
  CREATE INDEX IF NOT EXISTS planned_sessions_date_idx ON planned_sessions(scheduled_date, status);

  CREATE TABLE IF NOT EXISTS session_checkins (
    session_id TEXT PRIMARY KEY REFERENCES planned_sessions(id) ON DELETE CASCADE,
    perceived_effort INTEGER NOT NULL,
    fatigue INTEGER NOT NULL,
    pain INTEGER NOT NULL DEFAULT 0,
    pain_area TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS coach_messages (
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS coach_proposals (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('initial_plan', 'plan_adjustment', 'goal_reconciliation')),
    status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected')),
    summary TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
`);

const activityColumns = db.prepare("PRAGMA table_info(activities)").all() as Array<{ name: string }>;
db.exec(`
  CREATE TABLE IF NOT EXISTS activity_merges (
    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    timezone TEXT NOT NULL,
    review_reason TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS activity_merge_parts (
    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    merged_activity_id TEXT NOT NULL REFERENCES activity_merges(activity_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS activity_merge_parts_parent_idx ON activity_merge_parts(merged_activity_id);
  CREATE TABLE IF NOT EXISTS activity_merge_sessions (
    merged_activity_id TEXT NOT NULL REFERENCES activity_merges(activity_id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES planned_sessions(id) ON DELETE CASCADE,
    original_activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL,
    original_confidence REAL,
    PRIMARY KEY (merged_activity_id, session_id)
  );
  CREATE VIEW IF NOT EXISTS visible_activities AS
    SELECT a.* FROM activities a WHERE NOT EXISTS
      (SELECT 1 FROM activity_merge_parts p WHERE p.activity_id = a.id);
`);
if (!activityColumns.some((column) => column.name === "route_segments_preview")) {
  db.exec("ALTER TABLE activities ADD COLUMN route_segments_preview TEXT NOT NULL DEFAULT '[]'");
}
if (!activityColumns.some((column) => column.name === "route_speed_preview")) {
  db.exec("ALTER TABLE activities ADD COLUMN route_speed_preview TEXT NOT NULL DEFAULT '[]'");
}
if (!activityColumns.some((column) => column.name === "route_title")) {
  db.exec("ALTER TABLE activities ADD COLUMN route_title TEXT");
}
if (!activityColumns.some((column) => column.name === "route_summary")) {
  db.exec("ALTER TABLE activities ADD COLUMN route_summary TEXT");
}
if (!activityColumns.some((column) => column.name === "start_location")) {
  db.exec("ALTER TABLE activities ADD COLUMN start_location TEXT");
}

const coachProfileColumns = db.prepare("PRAGMA table_info(coach_profile)").all() as Array<{ name: string }>;
if (!coachProfileColumns.some((column) => column.name === "ai_context_consent")) {
  db.exec("ALTER TABLE coach_profile ADD COLUMN ai_context_consent INTEGER NOT NULL DEFAULT 0");
}

db.prepare(
  `INSERT INTO analytics_preferences(id, timezone, updated_at)
   VALUES (1, 'Europe/Madrid', ?)
   ON CONFLICT(id) DO NOTHING`,
).run(new Date().toISOString());

db.prepare(
  `INSERT INTO coach_profile(id, timezone, experience_level, available_days,
    weekly_minutes_available, preferred_ride_days, strength_equipment, safety_answers, updated_at)
   VALUES (1, 'Europe/Madrid', 'beginner', '[1,3,5,6]', 180, '[3,6]', '["bodyweight"]',
    '{"chestPain":false,"faintingOrDizziness":false,"medicalRestriction":false,"currentInjury":false}', ?)
   ON CONFLICT(id) DO NOTHING`,
).run(new Date().toISOString());

export function cleanupExpiredAuthState() {
  const now = new Date().toISOString();
  db.prepare("DELETE FROM auth_challenges WHERE expires_at < ?").run(now);
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
}

if (!coachProfileColumns.some((column) => column.name === "training_preferences")) {
  db.exec("ALTER TABLE coach_profile ADD COLUMN training_preferences TEXT");
}
db.exec(`CREATE TABLE IF NOT EXISTS coach_cycle_reviews (
  plan_id TEXT PRIMARY KEY REFERENCES training_plans(id),
  reviewed_at TEXT NOT NULL
)`);
if (!(db.prepare("PRAGMA table_info(activity_analyses)").all() as Array<{name: string}>).some(column => column.name === "context_fingerprint")) {
  db.exec("ALTER TABLE activity_analyses ADD COLUMN context_fingerprint TEXT NOT NULL DEFAULT ''");
}

// Bike metadata is owned by the journal, never by Health imports.
db.exec(`
  CREATE TABLE IF NOT EXISTS bikes (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, brand TEXT, model TEXT, type TEXT,
    archived INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS bike_defaults (
    id INTEGER PRIMARY KEY CHECK(id=1),
    outdoor_bike_id TEXT REFERENCES bikes(id), indoor_bike_id TEXT REFERENCES bikes(id)
  );
  INSERT OR IGNORE INTO bike_defaults(id) VALUES (1);
  CREATE TABLE IF NOT EXISTS activity_bikes (
    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    bike_id TEXT REFERENCES bikes(id)
  );
  CREATE INDEX IF NOT EXISTS activity_bikes_bike_idx ON activity_bikes(bike_id);
`);

// Journal-owned maintenance data survives reimports and is included in SQLite backups.
db.exec(`
  CREATE TABLE IF NOT EXISTS bike_components (
    id TEXT PRIMARY KEY,
    bike_id TEXT NOT NULL REFERENCES bikes(id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    retired_on TEXT
  );
  CREATE INDEX IF NOT EXISTS bike_components_bike_idx ON bike_components(bike_id);
  CREATE TABLE IF NOT EXISTS bike_maintenance_events (
    id TEXT PRIMARY KEY,
    component_id TEXT NOT NULL REFERENCES bike_components(id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS bike_maintenance_events_component_idx ON bike_maintenance_events(component_id);
`);
