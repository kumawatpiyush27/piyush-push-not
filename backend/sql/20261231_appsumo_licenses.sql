-- 2026-12-31: AppSumo licensing (appsumo.js). One row per AppSumo license; the
-- store it is on gets the plan of its tier. Additive; also created on first use
-- by appsumo.ensureTables(). Keys (private key, client id/secret) are not here:
-- they come from env or are sealed in push_system_state ('appsumo:config').
CREATE TABLE IF NOT EXISTS appsumo_licenses (
    license_key TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'inactive',      -- inactive | active | deactivated
    tier INTEGER,
    plan_name TEXT,                                -- partner_plan_name from AppSumo
    unit_quantity INTEGER,
    prev_license_key TEXT,                         -- the key this one replaced (upgrade / downgrade)
    next_license_key TEXT,                         -- the key that replaced this one
    parent_license_key TEXT,                       -- add-ons only
    store_id TEXT,                                 -- the store the license is on (NULL = not redeemed yet)
    linked_at TIMESTAMPTZ,
    last_event TEXT,
    last_event_at BIGINT,                          -- created_at of the last event applied (ms)
    last_rank INTEGER,
    reason TEXT,
    test BOOLEAN NOT NULL DEFAULT FALSE,           -- AppSumo's test events; never put on a store
    oauth_at TIMESTAMPTZ,                          -- the buyer came through the redirect
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS appsumo_licenses_store_idx ON appsumo_licenses (store_id);
