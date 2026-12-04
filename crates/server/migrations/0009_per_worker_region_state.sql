-- Region state per reporter (audit L32).
--
-- `monitor_region_state` held one row per (monitor, region), so two workers in one region
-- overwrote each other: one flapping worker flipped the whole region and their consecutive
-- failure counts mixed. Each reporter now keeps its own row: a probe worker (`worker_id`), or the
-- server itself for heartbeat monitors (`worker_id` NULL, reporter = the nil UUID). Ingest
-- aggregates a region's fresh reporters into one region view (see `services/checks.rs`).

-- 1. Rows whose worker was deleted (the old foreign key set `worker_id` to NULL) no longer
--    belong to anyone and would otherwise keep counting under the server reporter. The only rows
--    the server writes itself are those of heartbeat monitors; keep those.
DELETE FROM monitor_region_state s
WHERE s.worker_id IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM monitors m
      WHERE m.id = s.monitor_id AND m.monitor_type = 'heartbeat'
  );

-- 2. The reporter key: the worker, or the nil UUID for the server. Generated, so it always
--    matches `worker_id` and the upsert can target it.
ALTER TABLE monitor_region_state
    ADD COLUMN IF NOT EXISTS reporter UUID NOT NULL
    GENERATED ALWAYS AS (COALESCE(worker_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED;

ALTER TABLE monitor_region_state DROP CONSTRAINT IF EXISTS monitor_region_state_pkey;
ALTER TABLE monitor_region_state
    ADD CONSTRAINT monitor_region_state_pkey PRIMARY KEY (monitor_id, region, reporter);

-- 3. Deleting a worker removes its state, so it stops counting towards its region.
ALTER TABLE monitor_region_state DROP CONSTRAINT IF EXISTS monitor_region_state_worker_id_fkey;
ALTER TABLE monitor_region_state
    ADD CONSTRAINT monitor_region_state_worker_id_fkey
    FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_monitor_region_state_worker
    ON monitor_region_state (worker_id) WHERE worker_id IS NOT NULL;
