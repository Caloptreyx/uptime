-- Custom domain ownership verification.
--
-- A custom domain now serves its status page only after the owner publishes a DNS TXT record
-- (`_uptime-verify.<domain>` = `uptime-verify=<token>`) and the server has seen it. Setting or
-- changing the domain issues a new token and clears the verification.

-- 1. Verification state. Domains connected before this release keep working: they are marked
--    verified once, when the column is first created, so re-running this file never verifies a
--    domain that was added later.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'status_pages'
          AND column_name = 'custom_domain_verified_at'
    ) THEN
        ALTER TABLE status_pages ADD COLUMN custom_domain_verified_at TIMESTAMPTZ;
        UPDATE status_pages SET custom_domain_verified_at = NOW() WHERE custom_domain IS NOT NULL;
    END IF;
END $$;

ALTER TABLE status_pages ADD COLUMN IF NOT EXISTS custom_domain_token TEXT;
UPDATE status_pages
SET custom_domain_token = replace(gen_random_uuid()::text, '-', '')
WHERE custom_domain IS NOT NULL AND custom_domain_token IS NULL;

-- 2. Uniqueness applies to verified domains only. Before, the first page to claim a hostname
--    held it, so anyone could block the real owner by entering a domain they do not control.
--    Drop the inline UNIQUE from 0001 (whatever its generated name) and the 0002 index.
DO $$
DECLARE
    con record;
BEGIN
    FOR con IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.conrelid = 'status_pages'::regclass
          AND c.contype = 'u'
          AND cardinality(c.conkey) = 1
          AND a.attname = 'custom_domain'
    LOOP
        EXECUTE format('ALTER TABLE status_pages DROP CONSTRAINT %I', con.conname);
    END LOOP;
END $$;

DROP INDEX IF EXISTS idx_status_pages_custom_domain_lower;

-- Also serves the public host lookup, which matches verified domains only.
CREATE UNIQUE INDEX IF NOT EXISTS idx_status_pages_verified_domain
    ON status_pages (LOWER(custom_domain))
    WHERE custom_domain IS NOT NULL AND custom_domain_verified_at IS NOT NULL;
