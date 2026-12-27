-- Migration 001: Core tables for SevaAngan (SQLite, offline-first UUID + soft delete)
-- Foreign keys must be enabled per connection: PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS centres (
  id TEXT PRIMARY KEY,
  name_hi TEXT NOT NULL,
  name_en TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  village_block TEXT NOT NULL,
  district TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('worker', 'supervisor')),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  preferred_lang TEXT NOT NULL DEFAULT 'hi' CHECK (preferred_lang IN ('hi', 'en')),
  is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- A worker is assigned to 1 centre; a supervisor can be assigned to many centres.
CREATE TABLE IF NOT EXISTS user_centres (
  user_id TEXT NOT NULL,
  centre_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, centre_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (centre_id) REFERENCES centres(id) ON DELETE CASCADE
);

-- Children's records: NO face images, NO biometrics, only minimum data needed (DPDP Act).
CREATE TABLE IF NOT EXISTS children (
  id TEXT PRIMARY KEY,
  centre_id TEXT NOT NULL,
  name_hi TEXT NOT NULL,
  name_en TEXT NOT NULL,
  sex TEXT NOT NULL CHECK (sex IN ('M', 'F')),
  dob TEXT NOT NULL,
  guardian_name TEXT,
  consent_recorded_at INTEGER,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  FOREIGN KEY (centre_id) REFERENCES centres(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  centre_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  att_date TEXT NOT NULL,
  present INTEGER NOT NULL CHECK (present IN (0, 1)),
  marked_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  UNIQUE (child_id, att_date),
  FOREIGN KEY (centre_id) REFERENCES centres(id) ON DELETE CASCADE,
  FOREIGN KEY (child_id) REFERENCES children(id) ON DELETE CASCADE,
  FOREIGN KEY (marked_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS growth_entries (
  id TEXT PRIMARY KEY,
  centre_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  entry_date TEXT NOT NULL,
  weight_kg REAL NOT NULL CHECK (weight_kg >= 5 AND weight_kg <= 40),
  height_cm REAL CHECK (height_cm IS NULL OR (height_cm >= 40 AND height_cm <= 140)),
  status TEXT NOT NULL CHECK (status IN ('ok', 'watch', 'under', 'severe')),
  drop_kg REAL NOT NULL DEFAULT 0,
  entered_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  UNIQUE (child_id, entry_date),
  FOREIGN KEY (centre_id) REFERENCES centres(id) ON DELETE CASCADE,
  FOREIGN KEY (child_id) REFERENCES children(id) ON DELETE CASCADE,
  FOREIGN KEY (entered_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS home_visits (
  id TEXT PRIMARY KEY,
  centre_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  visit_date TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('ab', 'wt', 'mo', 'vx')),
  note_hi TEXT,
  note_en TEXT,
  visited_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  FOREIGN KEY (centre_id) REFERENCES centres(id) ON DELETE CASCADE,
  FOREIGN KEY (child_id) REFERENCES children(id) ON DELETE CASCADE,
  FOREIGN KEY (visited_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  cat TEXT NOT NULL CHECK (cat IN ('kahani', 'geet', 'khel')),
  title_hi TEXT NOT NULL,
  title_en TEXT NOT NULL,
  area_hi TEXT NOT NULL,
  area_en TEXT NOT NULL,
  min_age INTEGER NOT NULL CHECK (min_age >= 0 AND min_age <= 10),
  max_age INTEGER NOT NULL CHECK (max_age >= min_age AND max_age <= 10),
  materials_hi TEXT NOT NULL,
  materials_en TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  centre_id TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  log_date TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 1 CHECK (done IN (0, 1)),
  logged_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  UNIQUE (centre_id, activity_id, log_date),
  FOREIGN KEY (centre_id) REFERENCES centres(id) ON DELETE CASCADE,
  FOREIGN KEY (activity_id) REFERENCES activities(id),
  FOREIGN KEY (logged_by) REFERENCES users(id)
);

-- WHO weight-for-age limits (APPROXIMATE — verify against official WHO table before real use)
CREATE TABLE IF NOT EXISTS who_reference (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sex TEXT NOT NULL CHECK (sex IN ('M', 'F')),
  age_months INTEGER NOT NULL CHECK (age_months >= 0 AND age_months <= 72),
  sd3 REAL NOT NULL,
  sd2 REAL NOT NULL,
  median REAL NOT NULL,
  source_note TEXT NOT NULL,
  UNIQUE (sex, age_months)
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  centre_id TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  manual_hours REAL NOT NULL DEFAULT 3,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (centre_id) REFERENCES centres(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS sync_log (
  id TEXT PRIMARY KEY,
  client_mutation_id TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  centre_id TEXT,
  entity TEXT NOT NULL,
  record_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
  client_ts INTEGER NOT NULL,
  server_ts INTEGER NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('applied', 'duplicate', 'conflict_client_won', 'conflict_server_won', 'rejected')),
  conflict INTEGER NOT NULL DEFAULT 0 CHECK (conflict IN (0, 1)),
  incoming_payload TEXT,
  losing_payload TEXT,
  reason TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  centre_id TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  record_id TEXT,
  detail TEXT,
  ip_address TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Migration 002: Performance indexes for common Anganwadi queries

CREATE INDEX IF NOT EXISTS idx_children_centre_active ON children(centre_id, active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_attendance_centre_date ON attendance(centre_id, att_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_attendance_child_date ON attendance(child_id, att_date);
CREATE INDEX IF NOT EXISTS idx_growth_child_date ON growth_entries(child_id, entry_date DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_growth_centre_status ON growth_entries(centre_id, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_visits_centre_date ON home_visits(centre_id, visit_date DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_visits_child_date ON home_visits(child_id, visit_date DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_centre_date ON activity_logs(centre_id, log_date DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sync_log_centre_ts ON sync_log(centre_id, server_ts DESC);
CREATE INDEX IF NOT EXISTS idx_sync_log_conflict ON sync_log(conflict, server_ts DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
-- Migration 003: WHO weight-for-age approximate anchors
-- WARNING: Verify against the official WHO Child Growth Standards table before real use.

INSERT OR IGNORE INTO who_reference (sex, age_months, sd3, sd2, median, source_note) VALUES
  ('M', 36, 10.0, 11.3, 14.3, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('M', 48, 11.2, 12.7, 16.3, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('M', 60, 12.4, 14.1, 18.3, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('F', 36,  9.6, 10.8, 13.9, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('F', 48, 10.8, 12.3, 16.1, 'APPROXIMATE — verify against the official WHO table before real use'),
  ('F', 60, 11.8, 13.7, 18.2, 'APPROXIMATE — verify against the official WHO table before real use');
