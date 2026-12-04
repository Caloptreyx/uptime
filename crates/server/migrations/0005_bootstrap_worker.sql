-- The global probe worker managed by BOOTSTRAP_WORKER_* is one row flagged `bootstrap`, so a new
-- BOOTSTRAP_WORKER_TOKEN replaces the old token instead of adding a second worker. Existing rows
-- are adopted at startup (the configured name is only known there).
ALTER TABLE workers ADD COLUMN IF NOT EXISTS bootstrap BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_workers_bootstrap ON workers (bootstrap) WHERE bootstrap;
