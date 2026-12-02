CREATE OR REPLACE FUNCTION dating_distance_km(
  latitude_a DOUBLE PRECISION,
  longitude_a DOUBLE PRECISION,
  latitude_b DOUBLE PRECISION,
  longitude_b DOUBLE PRECISION
) RETURNS DOUBLE PRECISION
LANGUAGE SQL
IMMUTABLE
STRICT
AS $$
  SELECT 6371.0 * 2 * ASIN(SQRT(LEAST(1.0,
    POWER(SIN(RADIANS(latitude_b - latitude_a) / 2), 2)
    + COS(RADIANS(latitude_a)) * COS(RADIANS(latitude_b))
      * POWER(SIN(RADIANS(longitude_b - longitude_a) / 2), 2)
  )));
$$;

CREATE TABLE IF NOT EXISTS dating_users (
  telegram_id BIGINT PRIMARY KEY,
  username TEXT,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'am')),
  adult_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  display_name TEXT,
  age INTEGER CHECK (age IS NULL OR age >= 18),
  gender TEXT CHECK (gender IS NULL OR gender IN ('woman', 'man', 'nonbinary')),
  interested_in TEXT[] NOT NULL DEFAULT '{}',
  city TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  bio TEXT NOT NULL DEFAULT '',
  photos TEXT[] NOT NULL DEFAULT '{}',
  is_complete BOOLEAN NOT NULL DEFAULT FALSE,
  is_paused BOOLEAN NOT NULL DEFAULT FALSE,
  share_username BOOLEAN NOT NULL DEFAULT FALSE,
  phone_number TEXT,
  share_phone BOOLEAN NOT NULL DEFAULT FALSE,
  preferred_min_age INTEGER NOT NULL DEFAULT 18,
  preferred_max_age INTEGER NOT NULL DEFAULT 120,
  max_distance_km INTEGER NOT NULL DEFAULT 50,
  is_banned BOOLEAN NOT NULL DEFAULT FALSE,
  verification_status TEXT NOT NULL DEFAULT 'unverified',
  verification_selfie_file_id TEXT,
  verification_id_file_id TEXT,
  verification_user_message_ids INTEGER[] NOT NULL DEFAULT '{}',
  verification_admin_message_ids INTEGER[] NOT NULL DEFAULT '{}',
  verification_submitted_at TIMESTAMPTZ,
  verification_reviewed_at TIMESTAMPTZ,
  verification_reviewed_by BIGINT,
  banned_at TIMESTAMPTZ,
  banned_by BIGINT,
  vip_expires_at TIMESTAMPTZ,
  flow_state JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  CHECK (preferred_min_age <= preferred_max_age),
  CHECK (char_length(bio) <= 300)
);

ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS phone_number TEXT;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'en';
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS share_phone BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS preferred_min_age INTEGER NOT NULL DEFAULT 18;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS preferred_max_age INTEGER NOT NULL DEFAULT 120;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS max_distance_km INTEGER NOT NULL DEFAULT 50;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'unverified';
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS verification_selfie_file_id TEXT;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS verification_id_file_id TEXT;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS verification_user_message_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS verification_admin_message_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS verification_submitted_at TIMESTAMPTZ;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS verification_reviewed_at TIMESTAMPTZ;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS verification_reviewed_by BIGINT;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ;
ALTER TABLE dating_users ADD COLUMN IF NOT EXISTS banned_by BIGINT;

UPDATE dating_users SET max_distance_km = 50 WHERE max_distance_km IS NULL;
ALTER TABLE dating_users ALTER COLUMN max_distance_km SET NOT NULL;
ALTER TABLE dating_users DROP CONSTRAINT IF EXISTS dating_users_distance_check;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dating_users_preferred_age_range_check') THEN
    ALTER TABLE dating_users ADD CONSTRAINT dating_users_preferred_age_range_check
      CHECK (preferred_min_age BETWEEN 18 AND 120 AND preferred_max_age BETWEEN 18 AND 120 AND preferred_min_age <= preferred_max_age);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dating_users_language_check') THEN
    ALTER TABLE dating_users ADD CONSTRAINT dating_users_language_check
      CHECK (language IN ('en', 'am'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dating_users_distance_check') THEN
    ALTER TABLE dating_users ADD CONSTRAINT dating_users_distance_check
      CHECK (max_distance_km BETWEEN 1 AND 5000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dating_users_verification_status_check') THEN
    ALTER TABLE dating_users ADD CONSTRAINT dating_users_verification_status_check
      CHECK (verification_status IN ('unverified', 'pending', 'approved', 'rejected'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS dating_users_discovery_idx
  ON dating_users (is_complete, is_paused, age);

CREATE TABLE IF NOT EXISTS profile_views (
  viewer_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  candidate_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (viewer_id, candidate_id),
  CHECK (viewer_id <> candidate_id)
);

CREATE TABLE IF NOT EXISTS likes (
  from_user_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  to_user_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'like' CHECK (kind IN ('like', 'super')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (from_user_id, to_user_id),
  CHECK (from_user_id <> to_user_id)
);

CREATE INDEX IF NOT EXISTS likes_incoming_idx ON likes (to_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS likes_daily_limit_idx ON likes (from_user_id, created_at);

CREATE TABLE IF NOT EXISTS matches (
  user_a BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  user_b BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b)
);

CREATE TABLE IF NOT EXISTS hidden_profiles (
  owner_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  hidden_user_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner_id, hidden_user_id),
  CHECK (owner_id <> hidden_user_id)
);

CREATE TABLE IF NOT EXISTS reports (
  id BIGSERIAL PRIMARY KEY,
  reporter_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  reported_user_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('spam', 'fake', 'inappropriate', 'underage')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  reviewed_by BIGINT,
  CHECK (reporter_id <> reported_user_id)
);

ALTER TABLE reports ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS reviewed_by BIGINT;

CREATE INDEX IF NOT EXISTS reports_reported_idx ON reports (reported_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS reports_pending_idx ON reports (created_at DESC) WHERE reviewed_at IS NULL;

CREATE TABLE IF NOT EXISTS relay_sessions (
  id BIGSERIAL PRIMARY KEY,
  user_a BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  user_b BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  CHECK (user_a < user_b)
);

CREATE UNIQUE INDEX IF NOT EXISTS relay_one_active_per_user_a
  ON relay_sessions (user_a) WHERE active;
CREATE UNIQUE INDEX IF NOT EXISTS relay_one_active_per_user_b
  ON relay_sessions (user_b) WHERE active;

CREATE TABLE IF NOT EXISTS activity_events (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('relay_message')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS activity_events_rate_idx ON activity_events (user_id, event_type, created_at);

CREATE TABLE IF NOT EXISTS vip_purchases (
  telegram_payment_charge_id TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES dating_users(telegram_id) ON DELETE CASCADE,
  amount_stars INTEGER NOT NULL CHECK (amount_stars > 0),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bot_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO bot_settings (key, value)
VALUES ('discovery_paused', 'false')
ON CONFLICT (key) DO NOTHING;
