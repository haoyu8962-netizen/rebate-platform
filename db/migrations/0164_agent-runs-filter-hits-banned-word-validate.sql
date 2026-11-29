-- Up Migration
-- Validates agent_runs_filter_hits_check, re-added NOT VALID by the previous migration
-- (agent-runs-filter-hits-banned-word: + banned_word, 规划/08 BR-AI-06 细则补条「禁用词」). Task
-- B3-06e. Precedent 0115 / 0116, 0159 / 0160.
-- Compatibility: no shape change; existing rows are checked, not rewritten. The new CHECK is wider
-- than the one it replaced (every former value is still listed), so no existing row can fail.
-- Grants: unchanged.
-- Recovery: restore from backup; no down migration.
--
-- The migration runner (packages/db/scripts/migrate.ts) applies all pending migrations in one
-- transaction, so when both are deployed together the validation runs under the ACCESS EXCLUSIVE
-- lock the previous migration took.
--
-- Timeouts: VALIDATE CONSTRAINT takes a SHARE UPDATE EXCLUSIVE lock and scans app.agent_runs; 5s
-- lock wait so a blocked deploy fails fast, 60s overall as a ceiling for the scan.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE app.agent_runs VALIDATE CONSTRAINT agent_runs_filter_hits_check;
