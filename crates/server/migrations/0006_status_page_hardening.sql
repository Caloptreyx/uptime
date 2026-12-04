-- Status page hardening.

-- 1. A maintenance window created for a status page with no monitors selected used to store an
--    empty list, which puts every monitor of the organization into maintenance. New windows store
--    the page's monitors instead; give windows that have not started yet the same scope. Windows
--    already running or over are left alone so the watcher restores exactly what it changed.
UPDATE maintenance_windows mw
SET monitor_ids = ARRAY(
    SELECT spm.monitor_id
    FROM status_page_monitors spm
    WHERE spm.status_page_id = mw.status_page_id
    ORDER BY spm.monitor_id
)
WHERE mw.status_page_id IS NOT NULL
  AND cardinality(mw.monitor_ids) = 0
  AND mw.starts_at > NOW()
  AND EXISTS (SELECT 1 FROM status_page_monitors spm WHERE spm.status_page_id = mw.status_page_id);

-- 2. Unlock attempt counters now expire after the lockout window and are pruned periodically.
CREATE INDEX IF NOT EXISTS idx_status_page_auth_attempts_updated
    ON status_page_auth_attempts (updated_at);
