-- Shopper login analytics: how many shoppers saw the login popup and how many came back, per store and day.
-- Counters only, no personal data (additive; pass.js creates the same table on first use).
CREATE TABLE IF NOT EXISTS pass_daily (
    store_id TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (store_id, day, kind));
