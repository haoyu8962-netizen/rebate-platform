-- Up Migration
-- Background pictures of the invite poster (08 BR-INV-18: reviewed by a person before use, keeping
-- the reviewer, the time and the conclusion; 04 §6.6 poster-backgrounds; writer: content).
-- Task B1-15zg.
-- Compatibility: additive. One new ordinary table in schema app; no existing object changes.
-- Recovery: restore from backup; no down migration.
--
-- poster_backgrounds: one row per upload, never deleted. version counts up from 1 per app; the same
-- picture uploaded again is a new row with the same sha256.
-- - No status column; the status follows from the review and disable columns:
--     review_result NULL                              pending
--     review_result = 'rejected'                      rejected (final)
--     review_result = 'approved', disabled_at NULL    active (at most one per app, unique index)
--     review_result = 'approved', disabled_at set     disabled (final)
-- - uploaded_by / reviewed_by / disabled_by are login-name snapshots for display; the *_admin_id
--   columns carry the reference. The same account may upload and review.
-- - created_at is the upload time. ids are UUIDv7 from the application; times come from the injected
--   Clock.
-- Foreign keys do not cascade (db/AGENTS.md rule 7).
--
-- Grants: couli_app gets SELECT, INSERT and UPDATE (no DELETE); couli_readonly gets SELECT; no other
-- role.
-- Timeouts: only a new, empty table is created; the sole lock on an existing table is the brief one
-- on app.admin_users for the foreign keys. 5s lock wait so a blocked deploy fails fast, 30s overall
-- as a ceiling.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.poster_backgrounds (
  id uuid NOT NULL,
  app_id text NOT NULL,
  version integer NOT NULL,
  sha256 text NOT NULL,
  format text NOT NULL,
  bytes integer NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  uploaded_by text NOT NULL,
  uploaded_by_admin_id uuid NOT NULL,
  review_result text,
  reviewed_by text,
  reviewed_by_admin_id uuid,
  reviewed_at timestamptz,
  review_note text,
  disabled_by text,
  disabled_by_admin_id uuid,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT poster_backgrounds_pkey PRIMARY KEY (id),
  CONSTRAINT poster_backgrounds_app_id_version_key UNIQUE (app_id, version),
  CONSTRAINT poster_backgrounds_version_check CHECK (version >= 1),
  CONSTRAINT poster_backgrounds_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT poster_backgrounds_format_check CHECK (format IN ('png', 'jpg')),
  CONSTRAINT poster_backgrounds_bytes_check CHECK (bytes > 0),
  CONSTRAINT poster_backgrounds_size_check CHECK (width = 1080 AND height = 1920),
  CONSTRAINT poster_backgrounds_review_result_check
    CHECK (review_result IN ('approved', 'rejected')),
  CONSTRAINT poster_backgrounds_review_check
    CHECK (num_nonnulls(review_result, reviewed_by, reviewed_by_admin_id, reviewed_at) IN (0, 4)),
  CONSTRAINT poster_backgrounds_reject_note_check
    CHECK (review_result IS DISTINCT FROM 'rejected' OR review_note IS NOT NULL),
  CONSTRAINT poster_backgrounds_disable_check
    CHECK (num_nonnulls(disabled_by, disabled_by_admin_id, disabled_at) IN (0, 3)),
  -- IS NOT DISTINCT FROM: a plain comparison with a NULL review_result would let the row pass.
  CONSTRAINT poster_backgrounds_disable_approved_check
    CHECK (disabled_at IS NULL OR review_result IS NOT DISTINCT FROM 'approved'),
  CONSTRAINT poster_backgrounds_uploaded_by_admin_id_fkey FOREIGN KEY (uploaded_by_admin_id)
    REFERENCES app.admin_users (id),
  CONSTRAINT poster_backgrounds_reviewed_by_admin_id_fkey FOREIGN KEY (reviewed_by_admin_id)
    REFERENCES app.admin_users (id),
  CONSTRAINT poster_backgrounds_disabled_by_admin_id_fkey FOREIGN KEY (disabled_by_admin_id)
    REFERENCES app.admin_users (id)
);

-- At most one background in use per app.
CREATE UNIQUE INDEX poster_backgrounds_active_key
  ON app.poster_backgrounds (app_id) WHERE review_result = 'approved' AND disabled_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON app.poster_backgrounds TO couli_app;
GRANT SELECT ON app.poster_backgrounds TO couli_readonly;
