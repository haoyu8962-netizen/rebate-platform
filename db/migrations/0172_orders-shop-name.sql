-- Up Migration
-- The shop's name as the union order payload reports it (Taobao seller_shop_title, JD
-- goodsInfo.shopName, Pinduoduo mall_name), shown on the console's order detail (F-ADM-05). Display
-- only: never read by attribution, commission or settlement; app.orders.shop_id stays the shop's
-- identity. Task B1-08zzp.
-- Compatibility: additive. app.orders (partitioned by attr_at) gains shop_name text, nullable, no
-- default, no constraint; ALTER TABLE on the partitioned parent (not ONLY) adds it to every
-- partition. No backfill: existing rows read NULL until a later sync of the order carries the name.
-- Inserts and updates that omit the column keep working. Grants are unchanged: the table-level
-- grants of couli_app and couli_readonly cover the new column.
-- Recovery: no down migration. To stop using it, the application stops reading and writing it and
-- the column stays nullable and unused.
--
-- Timeouts: ADD COLUMN without a default is a catalog-only change (no table rewrite, no scan) but
-- takes ACCESS EXCLUSIVE on app.orders and its partitions, held to commit. 5s lock wait so a blocked
-- deploy fails fast instead of queueing order sync traffic behind it; 30s overall.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.orders ADD COLUMN shop_name text;
