-- Phase 3: Engine hardening, auto-SSL tracking, monitor groups & colored tags,
-- password-protected status pages, subscriber webhooks, and AlertManager ingestion.

-- 1. Collapsible / nested monitor groups & colored tags
CREATE TABLE IF NOT EXISTS monitor_groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    parent_id UUID REFERENCES monitor_groups(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_monitor_groups_org ON monitor_groups (org_id, sort_order, name);

CREATE TABLE IF NOT EXISTS monitor_tags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#c6f19d',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, name)
);
CREATE INDEX IF NOT EXISTS idx_monitor_tags_org ON monitor_tags (org_id, name);

-- 2. Monitors: group assignment + automatic HTTPS SSL certificate tracking
ALTER TABLE monitors
    ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES monitor_groups(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS ssl_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ssl_issuer TEXT,
    ADD COLUMN IF NOT EXISTS ssl_days_remaining INT,
    ADD COLUMN IF NOT EXISTS ssl_last_alert_threshold INT;

CREATE INDEX IF NOT EXISTS idx_monitors_group ON monitors (group_id) WHERE group_id IS NOT NULL;

-- 3. Inbound alert integrations (Prometheus AlertManager webhook receiver, etc.)
CREATE TABLE IF NOT EXISTS inbound_integrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    name TEXT NOT NULL,
    integration_type TEXT NOT NULL DEFAULT 'alertmanager',
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    auto_resolve BOOLEAN NOT NULL DEFAULT TRUE,
    severity_map JSONB NOT NULL DEFAULT '{"critical":"critical","warning":"major","info":"minor"}'::jsonb,
    title_template TEXT,
    default_monitor_id UUID REFERENCES monitors(id) ON DELETE SET NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inbound_integrations_org ON inbound_integrations (org_id);

-- 4. Incidents: anti-spam failing-region tracking, manual edit flag, and AlertManager fingerprint
ALTER TABLE incidents
    ADD COLUMN IF NOT EXISTS fingerprint TEXT,
    ADD COLUMN IF NOT EXISTS integration_id UUID REFERENCES inbound_integrations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS last_failing_regions TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS title_edited BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_incidents_open_fingerprint
    ON incidents (org_id, fingerprint)
    WHERE resolved_at IS NULL AND fingerprint IS NOT NULL;

-- 5. Status pages: Argon2id password protection, uptime precision, and Postgres rate limiting
ALTER TABLE status_pages
    ADD COLUMN IF NOT EXISTS password_hash TEXT,
    ADD COLUMN IF NOT EXISTS uptime_precision SMALLINT NOT NULL DEFAULT 2;

CREATE TABLE IF NOT EXISTS status_page_auth_attempts (
    status_page_id UUID NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
    client_key TEXT NOT NULL,
    failed_count INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (status_page_id, client_key)
);

-- 6. Status page subscribers: support both email and webhook subscribers
ALTER TABLE status_page_subscribers
    ALTER COLUMN email DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS subscriber_type TEXT NOT NULL DEFAULT 'email',
    ADD COLUMN IF NOT EXISTS webhook_url TEXT,
    ADD COLUMN IF NOT EXISTS webhook_secret TEXT;

ALTER TABLE status_page_subscribers
    DROP CONSTRAINT IF EXISTS status_page_subscribers_status_page_id_email_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscribers_page_email
    ON status_page_subscribers (status_page_id, LOWER(email))
    WHERE subscriber_type = 'email' AND email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscribers_page_webhook
    ON status_page_subscribers (status_page_id, webhook_url)
    WHERE subscriber_type = 'webhook' AND webhook_url IS NOT NULL;
