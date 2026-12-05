-- Per-window choice to tell status page subscribers about a maintenance window.
--
-- Until now the "scheduled" notice followed the create request's `notify_subscribers`, while the
-- "started" and "completed" notices went out for every window. The flag is now stored and gates
-- all three. Existing windows keep sending their start and end notices.
ALTER TABLE maintenance_windows
    ADD COLUMN IF NOT EXISTS notify_subscribers BOOLEAN NOT NULL DEFAULT TRUE;
