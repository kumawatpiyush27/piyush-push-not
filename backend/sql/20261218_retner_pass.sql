-- Retner Pass: storefront login with a one-time code (additive; pass.js creates the same tables on first use).
CREATE TABLE IF NOT EXISTS pass_otps (
    store_id TEXT NOT NULL, target TEXT NOT NULL, purpose TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), via TEXT, profile_id INTEGER,
    PRIMARY KEY (store_id, target, purpose));
CREATE TABLE IF NOT EXISTS pass_sessions (
    token_hash TEXT PRIMARY KEY, store_id TEXT NOT NULL, profile_id INTEGER NOT NULL, phone TEXT, vid TEXT, user_agent TEXT, customer_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS pass_sessions_profile_idx ON pass_sessions (store_id, profile_id);
CREATE TABLE IF NOT EXISTS pass_events (
    id TEXT PRIMARY KEY, store_id TEXT NOT NULL, kind TEXT NOT NULL, via TEXT, profile_id INTEGER, target_hash TEXT, at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE INDEX IF NOT EXISTS pass_events_store_at_idx ON pass_events (store_id, at);
CREATE INDEX IF NOT EXISTS pass_events_profile_idx ON pass_events (store_id, profile_id, kind);
