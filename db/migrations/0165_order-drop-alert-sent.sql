-- Up Migration
-- Sent record of the SITE_MISMATCH P1 alert (task B1-08zzl, FU-ORDER-DROP-ALERT-OUTBOX; 08 BR-ATTR-02;
-- orchestrator rulings D10-4017, D10-4036 option 乙, D10-3163). The alert is raised after the
-- transaction that first inserts the drop key into app.order_sync_drop_keys commits; a lost commit
-- acknowledgement used to lose it for good. Now app.order_sync_drop_keys (unchanged: structure,
-- grants and the append-only trigger of 0035 stay as they are) is the source of alerts still owed,
-- and this table records which keys have had their alert sent. The order-sync job re-sends the
-- alert for SITE_MISMATCH keys older than a grace period that have no row here (at least once: two
-- concurrent rounds may send one key twice, only one row is kept).
--
-- app.order_drop_alert_sent: one row per drop key whose alert was sent.
--   - (app_id, platform, sub_order_id, reason) is the drop key of app.order_sync_drop_keys;
--     order_drop_alert_sent_key makes it unique, writers insert with ON CONFLICT DO NOTHING.
--   - No foreign key to order_sync_drop_keys: that table's unique key is not referenced by anything
--     today and its constraints are not touched here; the writer inserts only keys it read from it.
--   - created_at: the application writes the injected Clock; the default only covers this
--     migration's backfill and manual inserts.
--   - Insert-only: couli_app SELECT, INSERT (no UPDATE / DELETE / TRUNCATE), and the
--     app.reject_update_delete() trigger as a second line of defence, as order_sync_drop_keys in 0035.
--     couli_readonly SELECT.
--
-- Backfill (existing keys are not alerted again): every SITE_MISMATCH key already in
-- app.order_sync_drop_keys when this migration runs had its alert raised by the old code in the
-- same process (or lost it long ago); it gets a sent row with the key's own created_at, so the new
-- re-send never alerts the backlog. Other reasons get no row (only SITE_MISMATCH alerts). The
-- statement only reads app.order_sync_drop_keys (no lock beyond ACCESS SHARE, no row written there)
-- and is safe to run again: ON CONFLICT ON CONSTRAINT order_drop_alert_sent_key DO NOTHING skips
-- keys that already have a row.
-- Deploy window: keys the old application inserts after this migration commits and before the new
-- application runs get no sent row; the new order-sync round alerts them once more (a duplicate P1,
-- never a lost one; at-least-once, D10-3163).
--
-- Compatibility: additive. One new ordinary table with named constraints, one trigger, grants, and
-- the backfill above; no existing object changes.
-- Recovery: restore from backup; no down migration. To stop using the table the application stops
-- reading and writing it.
--
-- Timeouts: the new table is empty; the backfill scans app.order_sync_drop_keys once under ACCESS
-- SHARE (no index on reason). 5s lock wait so a blocked deploy fails fast, 60s overall for the scan.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE app.order_drop_alert_sent (
  id           bigint GENERATED ALWAYS AS IDENTITY,
  app_id       text NOT NULL,
  platform     text NOT NULL,
  sub_order_id text NOT NULL,
  reason       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_drop_alert_sent_pkey PRIMARY KEY (id),
  CONSTRAINT order_drop_alert_sent_key UNIQUE (app_id, platform, sub_order_id, reason),
  CONSTRAINT order_drop_alert_sent_reason_check CHECK (reason <> '')
);

CREATE TRIGGER order_drop_alert_sent_append_only
  BEFORE UPDATE OR DELETE ON app.order_drop_alert_sent
  FOR EACH ROW EXECUTE FUNCTION app.reject_update_delete();

GRANT SELECT, INSERT ON app.order_drop_alert_sent TO couli_app;
GRANT SELECT ON app.order_drop_alert_sent TO couli_readonly;

INSERT INTO app.order_drop_alert_sent (app_id, platform, sub_order_id, reason, created_at)
SELECT k.app_id, k.platform, k.sub_order_id, k.reason, k.created_at
  FROM app.order_sync_drop_keys AS k
 WHERE k.reason = 'SITE_MISMATCH'
ON CONFLICT ON CONSTRAINT order_drop_alert_sent_key DO NOTHING;
