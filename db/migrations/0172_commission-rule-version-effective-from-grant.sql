-- Up Migration
-- couli_app may write app.commission_rule_versions.effective_from when a draft is published (规划/08
-- BR-CALC-22, BR-CALC-11; planning change record 20261217 §1.2, §2). Task B2-03zd.
--   A draft may be saved without effective_from (“takes effect on publishing”; the column has been
--   nullable for drafts since 0032, CHECK commission_rule_versions_effective_from_check). Publishing it
--   sets effective_from to the first whole second not before the publishing moment, in the same UPDATE
--   that sets status, publisher_id and published_at.
-- Grants: couli_app gets UPDATE (effective_from) only; every other column keeps the grant it has.
--   couli_readonly is unchanged. The grant cannot say “drafts only”: that a published or revoked
--   version is never changed is kept by the publication service (it writes the column only while the
--   row is a draft without one, under the app's version lock) and its tests, as for status.
-- Compatibility: expand only; code that never updates the column is not affected. No row changes.
-- Recovery: restore from backup; no down migration.
--
-- Timeouts: GRANT is catalog-only; 5s lock wait so a blocked deploy fails fast, 60s overall.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

GRANT UPDATE (effective_from) ON app.commission_rule_versions TO couli_app;
