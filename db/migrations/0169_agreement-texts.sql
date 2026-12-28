-- Up Migration
-- The file the apps fetch, check and sign for a labor agreement version (task F1-08czf; 08 BR-WDR-31;
-- owner decision 2026-12-22: the labor agreement is published from the console). The apps read
-- config legal.labor_agreement.text_url / text_sha256, download the file and compare the SHA-256 of
-- its raw bytes, so those exact bytes are stored here and served by the api entry as they are.
--
-- app.agreement_texts: one row per published labor agreement version, insert-only, written in the
-- publish transaction. Writer: content.
--   - (app_id, type, version) is the primary key and references the agreements row it belongs to.
--   - type is labor_agreement only; the other types are shown by the H5 page from the article.
--   - content: the file bytes (UTF-8 plain text), 1 byte to 1 MiB, the most the apps accept.
--   - sha256: lowercase hex digest of content, computed again here by a CHECK, so a row whose digest
--     does not match its bytes cannot exist. Distinct from agreements.text_sha256, which stays the
--     digest of the stored article body.
--   - created_at has no default: the application writes the injected Clock.
--   - Two versions (or apps) may publish identical bytes: sha256 is indexed, not unique; the public
--     read is by sha256 and any matching row holds the same bytes.
--
-- Grants: couli_app SELECT and INSERT only; no UPDATE, DELETE or TRUNCATE for any role, so a
-- published file can never change. couli_readonly SELECT. No trigger.
--
-- No backfill: versions published before this migration have no file; the next publish has one.
-- Compatibility: additive. One new table; the old application never reads or writes it.
-- Recovery: restore from backup; no down migration.
--
-- Timeouts: the table is new and empty; the only lock on an existing table is the brief SHARE ROW
-- EXCLUSIVE lock on app.agreements for the foreign key. 5s lock wait, 30s overall.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.agreement_texts (
  app_id     text NOT NULL,
  type       text NOT NULL,
  version    integer NOT NULL,
  sha256     text NOT NULL,
  content    bytea NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT agreement_texts_pkey PRIMARY KEY (app_id, type, version),
  CONSTRAINT agreement_texts_agreement_fkey FOREIGN KEY (app_id, type, version)
    REFERENCES app.agreements (app_id, type, version),
  CONSTRAINT agreement_texts_type_check CHECK (type = 'labor_agreement'),
  CONSTRAINT agreement_texts_size_check CHECK (octet_length(content) BETWEEN 1 AND 1048576),
  CONSTRAINT agreement_texts_sha256_check CHECK (sha256 = encode(sha256(content), 'hex'))
);

CREATE INDEX agreement_texts_sha256_idx ON app.agreement_texts (sha256);

GRANT SELECT, INSERT ON app.agreement_texts TO couli_app;
GRANT SELECT ON app.agreement_texts TO couli_readonly;
