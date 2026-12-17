-- Up Migration
-- Validates the three CHECKs added NOT VALID by the previous migration
-- (commission-rule-version-no-note-deleted: version_no, note and deleted_at of the admin rule version
-- console, 规划/08 BR-CALC-22, BR-CALC-11; contract CT-24zzw). Task B2-03l.
-- Precedent 0161 / 0162: a funds table takes no squawk exception, so the validation of a new
-- constraint is its own migration.
-- Compatibility: no shape change; existing rows are checked, not rewritten. version_no was numbered
-- from 1 by the previous migration (or is NULL), note and deleted_at are NULL on every existing row, so
-- no existing row can fail.
-- Grants: unchanged.
-- Recovery: restore from backup; no down migration.
--
-- The migration runner (packages/db/scripts/migrate.ts) applies all pending migrations in one
-- transaction, so when both are deployed together the validation runs under the ACCESS EXCLUSIVE
-- lock the previous migration took.
--
-- Timeouts: VALIDATE CONSTRAINT takes a SHARE UPDATE EXCLUSIVE lock and scans the rows; 5s lock wait
-- so a blocked deploy fails fast, 60s overall as a ceiling for the scans.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE app.commission_rule_versions VALIDATE CONSTRAINT commission_rule_versions_version_no_check;

ALTER TABLE app.commission_rule_versions VALIDATE CONSTRAINT commission_rule_versions_note_check;

ALTER TABLE app.commission_rule_versions VALIDATE CONSTRAINT commission_rule_versions_deleted_at_check;
