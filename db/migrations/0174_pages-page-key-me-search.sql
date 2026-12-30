-- Up Migration
-- Opens app.pages.page_key and app.page_versions.page_key to me and search (规划/08 BR-TEXT-28
-- 运营位准入表; 规划/04 §6.2「运营位」; the contract's page_key already lists both). Task B1-36.
-- Compatibility: widening only. pages_page_key_check and page_versions_page_key_check (0039) keep
-- their names; home and custom:<slug> stay as they were, so every row the old CHECKs accepted is
-- accepted by the new ones. Columns, defaults, indexes, foreign keys and grants are unchanged.
-- Writer: content (couli_app, the admin page configuration), as before. Not funds or attribution
-- tables.
-- The new CHECKs are added NOT VALID (new rows and updates are checked at once; existing rows were
-- checked by the narrower CHECKs, so they hold): squawk's constraint-missing-not-valid applies
-- (precedent 0163). The next migration, 0175_pages-page-key-me-search-validate.sql, validates them.
-- Recovery: no down migration. Undoing it is a later migration that narrows the CHECKs again, once
-- no row holds me or search.
--
-- Timeouts: DROP CONSTRAINT and ADD CONSTRAINT … NOT VALID are catalog-only but take ACCESS
-- EXCLUSIVE on both tables, held to commit (the runner uses one transaction); 5s lock wait so a
-- blocked deploy fails fast instead of queueing page reads behind it, 30s overall as a ceiling.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.pages DROP CONSTRAINT pages_page_key_check;

ALTER TABLE app.pages ADD CONSTRAINT pages_page_key_check CHECK (
  page_key ~ '^(home|me|search|custom:[a-z0-9_-]{1,57})$'
) NOT VALID;

ALTER TABLE app.page_versions DROP CONSTRAINT page_versions_page_key_check;

ALTER TABLE app.page_versions ADD CONSTRAINT page_versions_page_key_check CHECK (
  page_key ~ '^(home|me|search|custom:[a-z0-9_-]{1,57})$'
) NOT VALID;
