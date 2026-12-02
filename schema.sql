CREATE TABLE IF NOT EXISTS dating_users (
  telegram_id BIGINT PRIMARY KEY,
  username TEXT,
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
  vip_expires_at TIMESTAMPTZ,
  flow_state JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  CHECK (char_length(bio) <= 300)
);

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
  CHECK (reporter_id <> reported_user_id)
);

CREATE INDEX IF NOT EXISTS reports_reported_idx ON reports (reported_user_id, created_at DESC);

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
