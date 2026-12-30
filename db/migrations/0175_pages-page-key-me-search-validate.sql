-- Up Migration
-- Validates pages_page_key_check and page_versions_page_key_check, re-added NOT VALID by the
-- previous migration (pages-page-key-me-search: + me, search; 规划/08 BR-TEXT-28). Task B1-36.
-- Precedent 0163 / 0164.
-- Compatibility: no shape change; existing rows are checked, not rewritten. The new CHECKs are
-- wider than the ones they replaced, so no existing row can fail.
-- Grants: unchanged.
-- Recovery: restore from backup; no down migration.
--
-- The migration runner (packages/db/scripts/migrate.ts) applies all pending migrations in one
-- transaction, so when both are deployed together the validation runs under the ACCESS EXCLUSIVE
-- locks the previous migration took.
--
-- Timeouts: VALIDATE CONSTRAINT takes a SHARE UPDATE EXCLUSIVE lock and scans each table (one row
-- per page or page version, small); 5s lock wait so a blocked deploy fails fast, 60s overall as a
-- ceiling for the scans.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE app.pages VALIDATE CONSTRAINT pages_page_key_check;

ALTER TABLE app.page_versions VALIDATE CONSTRAINT page_versions_page_key_check;
