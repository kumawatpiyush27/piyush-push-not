-- 2026-12-17: a plan set by the team from the master admin is marked, so billing
-- syncs from the Shopify app (no subscription, uninstall, cancelled/expired
-- webhooks) no longer put the store back on Free. Additive; also applied on
-- first use by entitlements.ensureColumns(). NULL / FALSE = not set by the team.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS plan_manual BOOLEAN;
