CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Distributed probe workers (org_id NULL = global shared probe managed by Server Admins)
CREATE TABLE IF NOT EXISTS workers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT,
    name TEXT NOT NULL,
    region TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    version TEXT,
    hostname TEXT,
    capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
    online BOOLEAN NOT NULL DEFAULT FALSE,
    active_monitors INT NOT NULL DEFAULT 0,
    spooled_results INT NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_workers_org ON workers (org_id);
CREATE INDEX IF NOT EXISTS idx_workers_region ON workers (region);

-- Monitors (supports all 16 monitor types including passive heartbeat/cron)
CREATE TABLE IF NOT EXISTS monitors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    name TEXT NOT NULL,
    monitor_type TEXT NOT NULL,
    config JSONB NOT NULL,
    interval_secs INT NOT NULL DEFAULT 60,
    timeout_ms INT NOT NULL DEFAULT 10000,
    retries SMALLINT NOT NULL DEFAULT 1,
    quorum_min_regions SMALLINT NOT NULL DEFAULT 1,
    confirm_failures SMALLINT NOT NULL DEFAULT 2,
    assigned_regions TEXT[] NOT NULL DEFAULT '{}',
    tags TEXT[] NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    paused BOOLEAN NOT NULL DEFAULT FALSE,
    revision BIGINT NOT NULL DEFAULT 1,
    heartbeat_token TEXT UNIQUE,
    last_heartbeat_at TIMESTAMPTZ,
    last_heartbeat_payload JSONB,
    last_checked_at TIMESTAMPTZ,
    status_since TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_monitors_org ON monitors (org_id);
CREATE INDEX IF NOT EXISTS idx_monitors_type ON monitors (monitor_type);
CREATE INDEX IF NOT EXISTS idx_monitors_heartbeat_token ON monitors (heartbeat_token) WHERE heartbeat_token IS NOT NULL;

-- Per-region current state for multi-region quorum evaluation
CREATE TABLE IF NOT EXISTS monitor_region_state (
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    region TEXT NOT NULL,
    worker_id UUID REFERENCES workers(id) ON DELETE SET NULL,
    status TEXT NOT NULL,
    consecutive_failures INT NOT NULL DEFAULT 0,
    consecutive_successes INT NOT NULL DEFAULT 0,
    last_latency_ms REAL,
    last_error TEXT,
    last_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_checked_at TIMESTAMPTZ NOT NULL,
    status_since TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (monitor_id, region)
);

-- Time-series check results stored in a TimescaleDB Hypertable
CREATE TABLE IF NOT EXISTS check_results (
    checked_at TIMESTAMPTZ NOT NULL,
    id UUID NOT NULL,
    monitor_id UUID NOT NULL,
    org_id TEXT NOT NULL,
    worker_id UUID,
    region TEXT NOT NULL,
    status SMALLINT NOT NULL,
    latency_ms REAL NOT NULL,
    dns_ms REAL,
    tcp_ms REAL,
    tls_ms REAL,
    ttfb_ms REAL,
    status_code INT,
    error TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

SELECT create_hypertable('check_results', 'checked_at', chunk_time_interval => INTERVAL '1 day', if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS idx_check_results_monitor_time ON check_results (monitor_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_check_results_org_time ON check_results (org_id, checked_at DESC);
SELECT add_retention_policy('check_results', INTERVAL '90 days', if_not_exists => TRUE);

-- Incidents & timeline updates
CREATE TABLE IF NOT EXISTS incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    monitor_id UUID REFERENCES monitors(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'investigating',
    severity TEXT NOT NULL DEFAULT 'major',
    auto_created BOOLEAN NOT NULL DEFAULT TRUE,
    cause TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    acknowledged_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    created_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_incidents_org ON incidents (org_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_monitor_open ON incidents (monitor_id) WHERE resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS incident_updates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    message TEXT NOT NULL,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_incident_updates_incident ON incident_updates (incident_id, created_at ASC);

-- Notification channels (Discord, Slack, Telegram, Webhook, ntfy, SMTP)
CREATE TABLE IF NOT EXISTS notification_channels (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    name TEXT NOT NULL,
    channel_type TEXT NOT NULL,
    config JSONB NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_channels_org ON notification_channels (org_id);

CREATE TABLE IF NOT EXISTS monitor_channels (
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
    PRIMARY KEY (monitor_id, channel_id)
);

-- Public status pages, components, maintenance windows, and subscribers
CREATE TABLE IF NOT EXISTS status_pages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT,
    custom_domain TEXT UNIQUE,
    theme TEXT NOT NULL DEFAULT 'dark',
    published BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_status_pages_org ON status_pages (org_id);

CREATE TABLE IF NOT EXISTS status_page_monitors (
    status_page_id UUID NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    group_name TEXT NOT NULL DEFAULT 'Services',
    display_name TEXT,
    sort_order INT NOT NULL DEFAULT 0,
    PRIMARY KEY (status_page_id, monitor_id)
);

CREATE TABLE IF NOT EXISTS maintenance_windows (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id TEXT NOT NULL,
    status_page_id UUID REFERENCES status_pages(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    monitor_ids UUID[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_maintenance_org_window ON maintenance_windows (org_id, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS status_page_subscribers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    status_page_id UUID NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    verified BOOLEAN NOT NULL DEFAULT TRUE,
    unsubscribe_token TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (status_page_id, email)
);
