import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { failAfter } from '../../settlement/credit/kit.ts';
import { databaseFixture } from '../../settlement/rights-credit/kit.ts';
import { capture } from '../attribution/kit.ts';
import { moneyOf, orderNo } from '../taobao-punish-unfreeze/db-kit.ts';
import { pendingRow, punish, refund, scenario } from './rows-kit.ts';
import { fieldAlert } from './worker-kit.ts';

const pool = databaseFixture(createTestDatabase);
const timeout = 60_000;

it.each([
  { status: '2', field: 'tk_commission_fee_refund', value: undefined },
  { status: '3', field: 'tk_commission_fee_refund', value: 'invalid' },
  { status: '4', field: 'tk_commission_fee_refund', value: '' },
  { status: '2', field: 'tk_commission_alimm_refund_fee', value: undefined },
  { status: '2', field: 'tk_commission_agent_refund_fee', value: 'invalid' },
  { status: '2', field: 'tk_subsidy_fee_refund', value: 'invalid' },
  { status: '2', field: 'tk_subsidy_alimm_refund_fee', value: undefined },
  { status: '2', field: 'tk_subsidy_agent_refund_fee', value: 'invalid' },
  { status: '2', field: 'tk_subsidy_fee_refund', value: '0.05' },
  { status: '4', field: 'refund_suit_id', value: '--' },
  { status: '4', field: 'refund_suit_id', value: '9137210\u0000bad' },
  { status: '4', field: 'tb_trade_id', value: '9137210\u0000bad' },
])(
  '[AC-B1-08zzm#1] 维权状态 $status 的 $field 异常（$value）应告警，能定位的进待处理，同页好单照常并推进水位',
  async ({ status, field, value }) => {
    const s = await scenario(pool.db, 'rights');
    const bad = await s.order();
    const good = await s.order();
    const row = refund(bad.subOrderId);
    const neighbor = refund(good.subOrderId);
    const page = [{ ...row, refund_status: status, [field]: value }, neighbor];
    expect(await capture(() => s.run(page))).toMatchObject({ ok: true });
    const expected = field === 'tb_trade_id' ? [] : [pendingRow(bad.subOrderId, bad.orderId)];
    expect(await s.pending()).toMatchObject(expected);
    await s.completed();
    expect(await s.h.rightsRows(good)).toMatchObject([
      { platform_rights_no: neighbor.refund_suit_id, status: 'PROCESSING' },
    ]);
    fieldAlert(s.w, value === '0.05' ? /subsidy|补贴/ : new RegExp(field), [
      bad.subOrderId,
      good.subOrderId,
      row.refund_suit_id,
      neighbor.refund_suit_id,
      '9137210',
      '76391.29',
      '7639129',
    ]);
  },
  timeout,
);

it(
  '[AC-B1-08zzm#2] 已入账订单的成功维权缺应扣佣金应告警，重复上报仍只有一条待处理',
  async () => {
    const s = await scenario(pool.db, 'rights');
    const o = await s.order(true);
    const row = { ...refund(o.subOrderId), refund_status: '2', tk_commission_fee_refund: null };
    await s.run([row]);
    const first = await s.pending();
    expect(first).toMatchObject([{ order_id: o.orderId, status: 'open' }]);
    fieldAlert(s.w, /tk_commission_fee_refund|应扣佣金/, [o.subOrderId, row.refund_suit_id]);
    await s.run([row], 2);
    expect(await s.pending()).toMatchObject([{ id: first[0]!.id, status: 'open' }]);
  },
  timeout,
);

it.each([
  { field: 'punish_status', value: false },
  { field: 'punish_status', value: { status: 0 } },
  { field: 'punish_status', value: [0] },
  { field: 'punish_status', value: '0\u0000' },
  { field: 'settle_month', value: undefined },
  { field: 'settle_month', value: '2032\u000006' },
  { field: 'tk_adzone_id', value: 'unknown' },
  { field: 'tb_trade_id', value: '8137210\u0000bad' },
  { field: 'tb_trade_id', value: undefined },
])(
  '[AC-B1-08zzm#3] 违规 $field 异常（$value）应告警，能定位的留待处理，已入账不扣回、未入账不作废，均不暂停',
  async ({ field, value }) => {
    const s = await scenario(pool.db, 'punish');
    const orders = [await s.order(true), await s.order()];
    const before = await Promise.all(orders.map((o) => s.h.read(o)));
    const money = await moneyOf(pool.db, s.h.appId);
    const rows = orders.map((o) => ({ ...punish(o.subOrderId), [field]: value }));
    expect(await capture(() => s.run(rows))).toMatchObject({ ok: true });
    const pending = await s.pending();
    const expected =
      field === 'tb_trade_id' ? [] : orders.map((o) => pendingRow(o.subOrderId, o.orderId));
    expect(pending).toHaveLength(expected.length);
    for (const row of expected) expect(pending).toContainEqual(expect.objectContaining(row));
    fieldAlert(s.w, new RegExp(field), [...orders.map((o) => o.subOrderId), '8137210']);
    expect(await Promise.all(orders.map((o) => s.h.read(o)))).toEqual(before);
    expect(await moneyOf(pool.db, s.h.appId)).toEqual(money);
    for (const o of orders) expect(await s.h.rightsRows(o)).toEqual([]);
    await s.completed();
  },
  timeout,
);

it.each([
  { field: 'punish_status', value: '93' },
  { field: 'punish_status', value: true },
  { field: 'settle_month', value: undefined },
  { field: 'tk_adzone_id', value: null },
])(
  '[AC-B1-08zzm#4] 尚未入库的违规单 $field 异常（$value）应留待处理并告警，不建订单和唯一键',
  async ({ field, value }) => {
    const s = await scenario(pool.db, 'punish');
    const no = orderNo();
    await s.run([{ ...punish(no), [field]: value }]);
    expect(await s.pending()).toMatchObject([pendingRow(no, null)]);
    fieldAlert(s.w, new RegExp(field), [no]);
    for (const table of ['orders', 'order_keys'] as const) {
      const rows = await pool.db
        .selectFrom(table)
        .select('order_id')
        .where('sub_order_id', '=', no)
        .execute();
      expect(rows).toEqual([]);
    }
  },
  timeout,
);

it.each(['rights', 'punish'] as const)(
  '[AC-B1-08zzm#5] %s 坏行重报只刷新检测时间，正常回报不自动关闭，人工关闭后只有内容变化才新建',
  async (kind) => {
    const s = await scenario(pool.db, kind);
    const o = await s.order();
    const original = kind === 'rights' ? refund(o.subOrderId) : punish(o.subOrderId);
    const field = kind === 'rights' ? 'tk_commission_agent_refund_fee' : 'settle_month';
    const row = { ...original, [field]: '' };
    await s.run([row]);
    const first = await s.pending();
    expect(first).toMatchObject([pendingRow(o.subOrderId, o.orderId)]);
    s.w.clock.advanceMs(30_000);
    await s.run([row], 2);
    const refreshed = await s.pending();
    expect(refreshed).toEqual([{ ...first[0], detected_at: s.w.clock.now() }]);
    await s.run([original]);
    expect(await s.pending()).toEqual(refreshed);
    await pool.db
      .updateTable('order_sync_pending')
      .set({ status: 'resolved', resolved_at: s.w.clock.now(), resolution_note: '人工核对' })
      .where('id', '=', first[0]!.id)
      .execute();
    const closed = await s.pending();
    await s.run([row]);
    expect(await s.pending()).toEqual(closed);
    const changed =
      kind === 'rights'
        ? { ...row, tk_commission_fee_refund: '2.12' }
        : { ...row, punish_status: '1' };
    await s.run([changed]);
    const after = await s.pending();
    expect(after).toHaveLength(2);
    expect(after).toContainEqual(closed[0]);
    expect(after).toContainEqual(expect.objectContaining(pendingRow(o.subOrderId, o.orderId)));
  },
  timeout,
);

it.each(['rights', 'punish'] as const)(
  '[AC-B1-08zzm#6] %s 待处理写入失败应让任务失败、保持水位，重跑同窗应补齐记录',
  async (kind) => {
    let broken = true;
    const fault = failAfter(
      pool.db,
      ({ sql }) => broken && /insert into .*order_sync_pending/i.test(sql),
    );
    const s = await scenario(fault.db, kind);
    const o = await s.order();
    if (kind === 'rights') {
      const start = s.job.payload.window_start;
      await pool.db
        .insertInto('sync_cursors')
        .values({
          app_id: s.h.appId,
          platform: 'taobao',
          union_account_id: String(s.job.payload.union_account_id),
          query_kind: 'rights',
          scene: '-',
          cursor_at: String(start),
          updated_at: s.w.clock.now(),
        })
        .execute();
    }
    const before = await s.w.cursors();
    const row =
      kind === 'rights'
        ? { ...refund(o.subOrderId), tk_commission_fee_refund: 'bad' }
        : { ...punish(o.subOrderId), settle_month: null };
    expect(await capture(() => s.run([row]))).toMatchObject({ ok: false });
    expect(await s.pending()).toEqual([]);
    expect(await s.w.cursors()).toEqual(before);
    broken = false;
    await expect(s.run([row], 2)).resolves.toBeUndefined();
    expect(await s.pending()).toMatchObject([pendingRow(o.subOrderId, o.orderId)]);
    await s.completed();
  },
  timeout,
);

it.each(['rights', 'punish'] as const)(
  '[AC-B1-08zzm#21] %s 坏行告警应能核对字段、条数和归档编号，不暴露单号或金额',
  async (kind) => {
    const s = await scenario(pool.db, kind);
    const o = await s.order();
    const row =
      kind === 'rights'
        ? { ...refund(o.subOrderId), tk_subsidy_fee_refund: 'invalid' }
        : { ...punish(o.subOrderId), settle_month: null };
    await s.run([row]);
    const field = kind === 'rights' ? /tk_subsidy_fee_refund/ : /settle_month/;
    fieldAlert(s.w, field, [o.subOrderId, '76391.29', '7639129']);
    const archives = await pool.db
      .selectFrom('union_raw_payloads')
      .select('id')
      .where('app_id', '=', s.h.appId)
      .where('platform', '=', 'taobao')
      .execute();
    expect(archives).toHaveLength(1);
    const id = String(archives[0]!.id);
    const linked = s.w.warnings().some((line) => {
      if (!field.test(line)) return false;
      const fields = Object.entries(JSON.parse(line) as Record<string, unknown>);
      const count = fields.some(([key, v]) => /count|rows|条数/i.test(key) && String(v) === '1');
      const ref = fields.some(([key, v]) => /archive|payload|归档/i.test(key) && String(v) === id);
      return count && ref;
    });
    expect(linked).toBe(true);
  },
  timeout,
);
