-- Shopper personas on visitors (persona-store.js). Additive; the backend also
-- adds these itself on first use.
ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS persona TEXT;
ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS persona_tags TEXT[];
ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS personas JSONB;
ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS persona_at TIMESTAMPTZ;
ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS persona_final BOOLEAN;
CREATE INDEX IF NOT EXISTS push_visitors_last_seen_idx ON push_visitors (last_seen_at);
