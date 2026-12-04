-- Email subscribers confirm their address before they receive anything (double opt-in).
-- Rows that already exist keep their current `verified` value; only new rows start unverified.
-- The confirmation link reuses the subscriber's unsubscribe token.
ALTER TABLE status_page_subscribers ALTER COLUMN verified SET DEFAULT FALSE;

-- Per-page counts and the cleanup of stale unconfirmed rows on subscribe.
CREATE INDEX IF NOT EXISTS idx_subscribers_page_verified
    ON status_page_subscribers (status_page_id, verified);
