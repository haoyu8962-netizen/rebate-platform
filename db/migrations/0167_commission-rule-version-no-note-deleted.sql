-- Up Migration
-- app.commission_rule_versions gains the three columns of the admin rule version console (规划/08
-- BR-CALC-22, BR-CALC-11; contract CT-24zzw tag admin-commission-rules; orchestrator rulings D10-4147,
-- D10-4150, D10-4160). Task B2-03l.
--   version_no integer: the number of the version within its app, assigned by the publication service
--     (commission, couli_app) when a draft is saved — the app's greatest number so far plus one, deleted
--     drafts included, never reused. Existing rows (the seed's placeholder version and any earlier
--     drafts) are numbered here per app in created_at order, from 1. Unique per app through
--     commission_rule_versions_app_id_version_no_key; CHECK version_no >= 1.
--     The column stays nullable in this expand step: db/seeds/0002_commission-rules.sql and the test
--     fixtures that insert version rows directly do not name it yet; NULLs do not collide in the unique
--     index. Making it NOT NULL is a later contract migration once every writer names it.
--   note text: the drafter's optional note, at most 40 characters (CHECK char_length(note) <= 40;
--     NULL when none was given). Written once with the draft, never updated.
--   deleted_at timestamptz: set once when a draft is deleted (a soft delete: the row, its rule and
--     reserve rows and its version_no stay). CHECK deleted_at IS NULL OR status = 'draft': only drafts
--     are deleted, and a deleted draft can no longer be published (the status update would break it).
-- Grants: couli_app gets UPDATE (deleted_at) only — no DELETE, no UPDATE of version_no or note; the
-- table-level SELECT / INSERT it holds since 0032 covers the new columns. couli_readonly's table-level
-- SELECT covers them as well.
-- Guard: app.commission_rule_versions is a funds table (prefix commission) and takes no squawk
-- exception, so the three CHECKs are added NOT VALID here and validated by the next migration
-- (commission-rule-version-no-note-deleted-validate; precedent 0161 / 0162). New named constraints and a
-- new named index are not changes of an existing guard definition, so no APPROVED_GUARD_CHANGES entry
-- is needed. require-concurrent-index-creation is excluded globally in .squawk.toml (one transaction).
-- Compatibility: expand only. Old code that does not name the columns keeps working (version_no and
-- note stay NULL, deleted_at NULL).
-- Recovery: restore from backup; no down migration.
--
-- Timeouts: ADD COLUMN (nullable, no default) and ADD CONSTRAINT … NOT VALID are catalog-only but take
-- ACCESS EXCLUSIVE on the table, held to commit (the runner uses one transaction); the backfill and the
-- index build touch the few version rows of each app. 5s lock wait so a blocked deploy fails fast
-- instead of queueing snapshot writers behind it, 60s overall as a ceiling.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE app.commission_rule_versions ADD COLUMN version_no integer;

ALTER TABLE app.commission_rule_versions ADD COLUMN note text;

ALTER TABLE app.commission_rule_versions ADD COLUMN deleted_at timestamptz;

UPDATE app.commission_rule_versions AS v
SET version_no = n.version_no
FROM (
  SELECT
    rule_version_id,
    row_number() OVER (PARTITION BY app_id ORDER BY created_at, rule_version_id) AS version_no
  FROM app.commission_rule_versions
) AS n
WHERE v.rule_version_id = n.rule_version_id;

CREATE UNIQUE INDEX commission_rule_versions_app_id_version_no_key
  ON app.commission_rule_versions (app_id, version_no);

ALTER TABLE app.commission_rule_versions ADD CONSTRAINT commission_rule_versions_version_no_check
  CHECK (version_no >= 1) NOT VALID;

ALTER TABLE app.commission_rule_versions ADD CONSTRAINT commission_rule_versions_note_check
  CHECK (char_length(note) <= 40) NOT VALID;

ALTER TABLE app.commission_rule_versions ADD CONSTRAINT commission_rule_versions_deleted_at_check
  CHECK (deleted_at IS NULL OR status = 'draft') NOT VALID;

GRANT UPDATE (deleted_at) ON app.commission_rule_versions TO couli_app;
