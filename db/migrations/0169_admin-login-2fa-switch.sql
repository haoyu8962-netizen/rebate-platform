-- Up Migration
-- Per-account switch of the console login's second step (BR-ID-34, 负责人 2026-12-26:
-- 后台登录的两步验证可以按账号关闭; 规划/04 §3.2 row admin_users, column name chosen by the
-- implementer).
-- Compatibility: additive. One new NOT NULL column with a constant default: every existing row and
-- every INSERT that omits it reads true, which is the behaviour before this migration (the second
-- step is required). Nothing in 0016, 0024 or 0050 changes.
-- Recovery: restore from backup; no down migration.
--
-- login_2fa_enabled: false = the holder or a super admin switched the login second step off. The
-- column alone waives nothing: the admin module honours it only in the environments its policy
-- names, so a stray false never opens the production login.
--
-- Grants: couli_app gets column-level UPDATE on the new column; its table-level SELECT and INSERT
-- from 0016 already cover it. No other role gets a privilege on it.
--
-- Timeouts: ADD COLUMN with a constant default is a catalog-only change; 5s lock wait so a blocked
-- deploy fails fast instead of queueing login traffic behind it.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.admin_users
  ADD COLUMN login_2fa_enabled boolean NOT NULL DEFAULT true;

GRANT UPDATE (login_2fa_enabled) ON app.admin_users TO couli_app;
