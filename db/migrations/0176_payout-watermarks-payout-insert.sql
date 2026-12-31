-- Up Migration
-- couli_payout may insert app.payout_watermarks (规划/08 BR-WDR-18 细则「W 的自动取数」; planning
-- change record 20261230). Task B2-06n: the payout process reads the enterprise Alipay balance
-- itself and stores it as the channel's W, as couli_app does for the manual entry.
-- Grants: couli_payout gets INSERT (it already has SELECT); no UPDATE, DELETE or TRUNCATE, so a
--   stored reading is never changed. Every other role is unchanged.
-- Compatibility: expand only; code that never inserts is not affected. No row changes.
-- Recovery: restore from backup; no down migration.
--
-- Timeouts: GRANT is catalog-only; 5s lock wait so a blocked deploy fails fast, 60s overall.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

GRANT INSERT ON app.payout_watermarks TO couli_payout;
