-- Up Migration
-- Numbers the rule versions that still have no version_no (规划/08 BR-CALC-22, BR-CALC-11). Task B2-03zc.
-- 0167 numbered the rows present when it ran. On a database built from scratch the migrations run
-- before db/seeds/0002_commission-rules.sql, which did not name version_no, so its placeholder version
-- stayed NULL and the admin list of rule versions (listAdminCommissionRules) answered 500. The seed
-- names the column from this change on; this migration numbers the rows already written.
--   Per app, in created_at order, after the app's greatest number so far; numbered rows are not touched.
-- Only version_no is written: ratios, reserves, status and effective_from stay as they are, so no order
-- is split differently.
-- Lock: per app, the advisory lock drafting takes before it picks a number (lockAppVersions in
-- rule-publication-store.ts), so a draft being written at the same moment cannot take the same one.
-- Compatibility: data only, no shape change. The code in service reads version_no and fails on NULL;
-- both that code and the new one work with the numbered rows.
-- Recovery: restore from backup; no down migration.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

SELECT pg_advisory_xact_lock(hashtextextended('commission.rule_versions:' || a.app_id, 0))
FROM (
  SELECT DISTINCT app_id
  FROM app.commission_rule_versions
  WHERE version_no IS NULL
  ORDER BY app_id
) AS a;

UPDATE app.commission_rule_versions AS v
SET version_no = n.version_no
FROM (
  SELECT
    m.rule_version_id,
    coalesce(g.greatest_no, 0)
      + row_number() OVER (PARTITION BY m.app_id ORDER BY m.created_at, m.rule_version_id)
      AS version_no
  FROM app.commission_rule_versions AS m
  LEFT JOIN (
    SELECT app_id, max(version_no) AS greatest_no
    FROM app.commission_rule_versions
    GROUP BY app_id
  ) AS g ON g.app_id = m.app_id
  WHERE m.version_no IS NULL
) AS n
WHERE v.rule_version_id = n.rule_version_id;
