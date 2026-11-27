-- Phase 3.5: Status Page Structure (Sections/Categories) & Rich Theme Customization

ALTER TABLE status_pages
    ADD COLUMN IF NOT EXISTS layout_theme TEXT NOT NULL DEFAULT 'classic',
    ADD COLUMN IF NOT EXISTS bar_style TEXT NOT NULL DEFAULT 'bars',
    ADD COLUMN IF NOT EXISTS bar_days SMALLINT NOT NULL DEFAULT 90,
    ADD COLUMN IF NOT EXISTS sections_collapsible_default BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS sections_collapsed_default BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS favicon_url TEXT;

CREATE TABLE IF NOT EXISTS status_page_sections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    status_page_id UUID NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    collapsible BOOLEAN NOT NULL DEFAULT TRUE,
    collapsed_by_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_status_page_sections_page
    ON status_page_sections(status_page_id, sort_order);

ALTER TABLE status_page_monitors
    ADD COLUMN IF NOT EXISTS section_id UUID REFERENCES status_page_sections(id) ON DELETE SET NULL;

-- Backfill sections from existing status_page_monitors group_name values
INSERT INTO status_page_sections (status_page_id, name, sort_order, collapsible, collapsed_by_default)
SELECT
    sub.status_page_id,
    sub.group_name,
    (ROW_NUMBER() OVER (PARTITION BY sub.status_page_id ORDER BY sub.group_name ASC) - 1)::int,
    TRUE,
    FALSE
FROM (
    SELECT DISTINCT status_page_id, group_name
    FROM status_page_monitors
) sub
WHERE NOT EXISTS (
    SELECT 1 FROM status_page_sections s
    WHERE s.status_page_id = sub.status_page_id AND s.name = sub.group_name
);

UPDATE status_page_monitors spm
SET section_id = s.id
FROM status_page_sections s
WHERE spm.section_id IS NULL
  AND s.status_page_id = spm.status_page_id
  AND s.name = spm.group_name;
