-- Up Migration
-- Per-sub-order report marks, and the right to draw an archive row id ahead of its insert (task
-- B2-19c; 08 BR-FUND-02 细则「京东、拼多多已结算时的结算佣金」第 1 点; orchestrator rulings D10-4108,
-- D10-4109, D10-4124). Order reports are to be compared by when their response was received. The
-- receive number is the union_raw_payloads row id, drawn as soon as the response arrives, so a
-- response whose archive insert fails still has a number.
--
-- app.order_report_marks: one row per (app_id, platform, sub_order_id). Writer: orders. No code
-- reads or writes it yet; the next task does.
--   - last_seq: the largest receive number seen for the sub-order, whatever became of the report.
--   - accepted_seq: the largest receive number of an accepted report; NULL before the first one.
--   - accepted_payload_id: the archive row of the accepted_seq report, which by construction is the
--     same number; NULL when that archive insert failed. A logical reference without a foreign key,
--     as orders.raw_payload_id: union_raw_payloads is partitioned and its rows expire.
--   - order_report_marks_payload_check spells out accepted_seq IS NOT NULL: a comparison with NULL
--     is unknown and a CHECK lets unknown through.
--   - updated_at has no default: the application writes the injected Clock.
--   - Ordinary table (not partitioned): couli_app SELECT, INSERT, UPDATE, no DELETE / TRUNCATE;
--     couli_readonly SELECT. No trigger: rows are updated in place.
--
-- app.union_raw_payloads_id_seq: couli_app gets USAGE (nextval only, no UPDATE so no setval). Until
-- now the identity column drew the numbers itself and needed no grant. union_raw_payloads grants
-- are unchanged.
--
-- No backfill: a sub-order without a row here simply has no report seen yet.
--
-- Compatibility: additive. One new table with named constraints and grants; no existing object's
-- definition changes. The old application never draws a number ahead and is unaffected.
-- Recovery: restore from backup; no down migration. Without the table's readers and with the
-- sequence USAGE revoked, the archive falls back to the identity default.
--
-- Timeouts: the new table is empty and the grants touch only the catalogue; nothing is scanned. 5s
-- lock wait so a blocked deploy fails fast, 30s overall.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.order_report_marks (
  app_id              text NOT NULL,
  platform            text NOT NULL,
  sub_order_id        text NOT NULL,
  last_seq            bigint NOT NULL,
  accepted_seq        bigint,
  accepted_payload_id bigint,
  updated_at          timestamptz NOT NULL,
  CONSTRAINT order_report_marks_pkey PRIMARY KEY (app_id, platform, sub_order_id),
  CONSTRAINT order_report_marks_accepted_check CHECK (accepted_seq <= last_seq),
  CONSTRAINT order_report_marks_payload_check CHECK (
    accepted_payload_id IS NULL
    OR (accepted_seq IS NOT NULL AND accepted_payload_id = accepted_seq)
  )
);

GRANT SELECT, INSERT, UPDATE ON app.order_report_marks TO couli_app;
GRANT SELECT ON app.order_report_marks TO couli_readonly;

GRANT USAGE ON SEQUENCE app.union_raw_payloads_id_seq TO couli_app;
