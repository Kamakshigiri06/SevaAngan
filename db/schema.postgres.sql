-- SevaAngan PostgreSQL Migration Schema (Production Upgrade Path)
-- Mirrors SQLite migrations 001-003 with native UUID, TIMESTAMPTZ, JSONB, and Row-Level Security (RLS).

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS centres (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name_hi TEXT NOT NULL,
  name_en TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  village_block TEXT NOT NULL,
  district TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('worker', 'supervisor')),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  preferred_lang TEXT NOT NULL DEFAULT 'hi' CHECK (preferred_lang IN ('hi', 'en')),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_centres (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  centre_id UUID NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, centre_id)
);

CREATE TABLE IF NOT EXISTS children (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  centre_id UUID NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  name_hi TEXT NOT NULL,
  name_en TEXT NOT NULL,
  sex CHAR(1) NOT NULL CHECK (sex IN ('M', 'F')),
  dob DATE NOT NULL,
  guardian_name TEXT,
  consent_recorded_at TIMESTAMPTZ,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  centre_id UUID NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  att_date DATE NOT NULL,
  present BOOLEAN NOT NULL,
  marked_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (child_id, att_date)
);

CREATE TABLE IF NOT EXISTS growth_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  centre_id UUID NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  entry_date DATE NOT NULL,
  weight_kg NUMERIC(4,1) NOT NULL CHECK (weight_kg >= 5 AND weight_kg <= 40),
  height_cm NUMERIC(5,1) CHECK (height_cm IS NULL OR (height_cm >= 40 AND height_cm <= 140)),
  status TEXT NOT NULL CHECK (status IN ('ok', 'watch', 'under', 'severe')),
  drop_kg NUMERIC(4,2) NOT NULL DEFAULT 0,
  entered_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (child_id, entry_date)
);

CREATE TABLE IF NOT EXISTS home_visits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  centre_id UUID NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  visit_date DATE NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('ab', 'wt', 'mo', 'vx')),
  note_hi TEXT,
  note_en TEXT,
  visited_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  cat TEXT NOT NULL CHECK (cat IN ('kahani', 'geet', 'khel')),
  title_hi TEXT NOT NULL,
  title_en TEXT NOT NULL,
  area_hi TEXT NOT NULL,
  area_en TEXT NOT NULL,
  min_age INT NOT NULL,
  max_age INT NOT NULL,
  materials_hi TEXT NOT NULL,
  materials_en TEXT NOT NULL,
  steps_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  centre_id UUID NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
  activity_id TEXT NOT NULL REFERENCES activities(id),
  log_date DATE NOT NULL,
  done BOOLEAN NOT NULL DEFAULT TRUE,
  logged_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (centre_id, activity_id, log_date)
);

CREATE TABLE IF NOT EXISTS sync_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_mutation_id TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id),
  centre_id UUID,
  entity TEXT NOT NULL,
  record_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
  client_ts BIGINT NOT NULL,
  server_ts BIGINT NOT NULL,
  result TEXT NOT NULL,
  conflict BOOLEAN NOT NULL DEFAULT FALSE,
  incoming_payload JSONB,
  losing_payload JSONB,
  reason TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID,
  centre_id UUID,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  record_id TEXT,
  detail TEXT,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Example PostgreSQL Row-Level Security (RLS) policy:
-- Set `app.user_id` per request inside a transaction: SELECT set_config('app.user_id', $1, true);
ALTER TABLE children ENABLE ROW LEVEL SECURITY;
CREATE POLICY children_centre_access ON children
  USING (
    centre_id IN (
      SELECT centre_id FROM user_centres WHERE user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
    )
  );
