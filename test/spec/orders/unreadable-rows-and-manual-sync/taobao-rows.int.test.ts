import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { failAfter } from '../../settlement/credit/kit.ts';
import { databaseFixture, harness } from '../../settlement/rights-credit/kit.ts';
import { jsonText, pageData, row as orderRow } from '../../union/taobao-orders/kit.ts';
import { capture } from '../attribution/kit.ts';
import { moneyOf, orderNo, pendingOf, seedOrder } from '../taobao-punish-unfreeze/db-kit.ts';
import { pendingRow, punish, refund, scenario } from './rows-kit.ts';
import { SLOT, fieldAlert } from './worker-kit.ts';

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
    const before = await s.h.read(bad);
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
    expect(await s.h.rightsRows(bad)).toEqual([]);
    expect(await s.h.read(bad)).toEqual(before);
  },
  timeout,
);

it(
  '[AC-B1-08zzm#2] 已入账订单的成功维权缺应扣佣金应告警，重复上报仍只有一条待处理，金额和流水不变',
  async () => {
    const s = await scenario(pool.db, 'rights');
    const o = await s.order(true);
    const amounts = async () => {
      const order = await s.h.read(o);
      return Object.fromEntries(Object.entries(order).filter(([key]) => key.endsWith('_fen')));
    };
    const before = await amounts();
    const orderBefore = await s.h.read(o);
    const money = await moneyOf(pool.db, s.h.appId);
    const row = { ...refund(o.subOrderId), refund_status: '2', tk_commission_fee_refund: null };
    await s.run([row]);
    expect(await amounts()).toEqual(before);
    expect(await moneyOf(pool.db, s.h.appId)).toEqual(money);
    const first = await s.pending();
    expect(first).toMatchObject([{ order_id: o.orderId, status: 'open' }]);
    fieldAlert(s.w, /tk_commission_fee_refund|应扣佣金/, [o.subOrderId, row.refund_suit_id]);
    expect(await s.h.rightsRows(o)).toEqual([]);
    expect(await s.h.read(o)).toEqual(orderBefore);
    await s.run([row], 2);
    expect(await s.pending()).toMatchObject([{ id: first[0]!.id, status: 'open' }]);
    expect(await amounts()).toEqual(before);
    expect(await moneyOf(pool.db, s.h.appId)).toEqual(money);
    expect(await s.h.rightsRows(o)).toEqual([]);
    expect(await s.h.read(o)).toEqual(orderBefore);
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
    if (kind === 'rights') expect(await s.h.rightsRows(o)).toEqual([]);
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
    if (kind === 'rights') expect(await s.h.rightsRows(o)).toEqual([]);
    broken = false;
    await expect(s.run([row], 2)).resolves.toBeUndefined();
    expect(await s.pending()).toMatchObject([pendingRow(o.subOrderId, o.orderId)]);
    await s.completed();
    if (kind === 'rights') expect(await s.h.rightsRows(o)).toEqual([]);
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
    await expectArchivedCount(s, field, 1);
  },
  timeout,
);

async function expectArchivedCount(
  s: Awaited<ReturnType<typeof scenario>>,
  field: RegExp,
  count: number,
) {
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
    const values = Object.values(JSON.parse(line) as Record<string, unknown>);
    const index = values.indexOf(count);
    return index >= 0 && values.some((value, i) => i !== index && String(value) === id);
  });
  expect(linked).toBe(true);
}

function badRows(kind: 'rights' | 'punish', no: string) {
  if (kind === 'rights') {
    const row = { ...refund(no), tk_commission_fee_refund: 'invalid' };
    return [row, { ...row, refund_status: '3' }] as const;
  }
  const row = { ...punish(no), settle_month: null };
  return [row, { ...row, punish_status: '1' }] as const;
}

it.each(['rights', 'punish'] as const)(
  '[AC-B1-08zzm#25] %s 同页同一子订单两条内容不同的坏行应只留一条未关闭的待处理',
  async (kind) => {
    const s = await scenario(pool.db, kind);
    const o = await s.order();
    const [first, changed] = badRows(kind, o.subOrderId);
    expect(await capture(() => s.run([first, changed]))).toMatchObject({ ok: true });
    expect(await s.pending()).toMatchObject([pendingRow(o.subOrderId, o.orderId)]);
    await s.completed();
    if (kind === 'rights') expect(await s.h.rightsRows(o)).toEqual([]);
  },
  timeout,
);

it.each(['rights', 'punish'] as const)(
  '[AC-B1-08zzm#26] %s 坏行留下的待处理在同一子订单正常同步更新后应保持未关闭',
  async (kind) => {
    const s = await scenario(pool.db, kind);
    const paid = new Date('2032-06-20T10:00:00+08:00');
    const o = await seedOrder(pool.db, s.h.appId, {
      platform_status: 'PAID',
      rebate_status: 'UNATTRIBUTED',
      attr_at: paid,
      paid_at: paid,
      created_at: paid,
      updated_at: paid,
      received_at: null,
      settle_period: null,
    });
    await s.run([badRows(kind, o.sub_order_id)[0]]);
    const pending = await s.pending();
    expect(pending).toMatchObject([pendingRow(o.sub_order_id, o.order_id)]);

    const normal = orderRow({
      trade_id: o.sub_order_id,
      trade_parent_id: o.parent_order_id,
      adzone_id: SLOT,
      site_id: '2002',
      pub_id: '1001',
      tk_status: 12,
      click_time: '2032-06-20 09:58:00',
      tk_create_time: '2032-06-20 09:59:00',
      tk_paid_time: '2032-06-20 10:00:00',
      tb_paid_time: '2032-06-20 10:00:00',
      tk_earning_time: '--',
      modified_time: '2032-07-24 09:59:00',
      pub_share_pre_fee_for_commission: '7.99',
      pub_share_pre_fee_for_sdy: '0.00',
    });
    const body = jsonText({ code: 0, data: pageData([normal]) });
    s.w.network.mockImplementation(async () => new Response(body));
    await expect(s.w.handle(s.w.window('increment'))).resolves.toBeUndefined();
    const updated = await pool.db
      .selectFrom('orders')
      .select('platform_modified_at')
      .where('app_id', '=', s.h.appId)
      .where('order_id', '=', o.order_id)
      .execute();
    expect(updated).toEqual([{ platform_modified_at: new Date('2032-07-24T09:59:00+08:00') }]);
    expect(await s.pending()).toMatchObject([{ id: pending[0]!.id, status: 'open' }]);
  },
  timeout,
);

it.each(['rights', 'punish'] as const)(
  '[AC-B1-08zzm#27] %s 人工选择不处理后，相同坏行应保持关闭，内容变化才新建待处理',
  async (kind) => {
    const s = await scenario(pool.db, kind);
    const o = await s.order();
    const [first, changed] = badRows(kind, o.subOrderId);
    await s.run([first]);
    const pending = await s.pending();
    expect(pending).toMatchObject([pendingRow(o.subOrderId, o.orderId)]);
    await pool.db
      .updateTable('order_sync_pending')
      .set({ status: 'dismissed', resolved_at: s.w.clock.now(), resolution_note: '不处理' })
      .where('id', '=', pending[0]!.id)
      .execute();
    const closed = await s.pending();
    expect(closed).toMatchObject([{ status: 'dismissed' }]);
    await s.run([first]);
    expect(await s.pending()).toEqual(closed);
    await s.run([changed]);
    const after = await s.pending();
    expect(after).toHaveLength(2);
    expect(after).toContainEqual(closed[0]);
    expect(after).toContainEqual(expect.objectContaining(pendingRow(o.subOrderId, o.orderId)));
  },
  timeout,
);

it(
  '[AC-B1-08zzm#28] 自家推广位违规缺结算月，子订单仅在别的 App 时应留空订单关联，不动对方订单、资金和待处理',
  async () => {
    const s = await scenario(pool.db, 'punish');
    const other = await harness(pool.db);
    const o = await other.credited({ subOrderId: orderNo() });
    const before = await other.read(o);
    const money = await moneyOf(pool.db, other.appId);
    const pending = await pendingOf(pool.db, other.appId);
    await s.run([{ ...punish(o.subOrderId), settle_month: null }]);
    expect(await s.pending()).toMatchObject([pendingRow(o.subOrderId, null)]);
    expect(await other.read(o)).toEqual(before);
    expect(await moneyOf(pool.db, other.appId)).toEqual(money);
    expect(await pendingOf(pool.db, other.appId)).toEqual(pending);
    fieldAlert(s.w, /settle_month/, [o.subOrderId]);
  },
  timeout,
);

it.each(['未入库', '只在别的 App 入库'])(
  '[AC-B1-08zzm#29] 子订单%s时应扣佣金读不懂应只告警，水位照常推进',
  async (where) => {
    const s = await scenario(pool.db, 'rights');
    const no = orderNo();
    const other = await harness(pool.db);
    if (where === '只在别的 App 入库') await other.order({ subOrderId: no });
    const row = { ...refund(no), tk_commission_fee_refund: 'invalid' };
    await s.run([row]);
    expect(await s.pending()).toEqual([]);
    expect(await pendingOf(pool.db, other.appId)).toEqual([]);
    await s.completed();
    fieldAlert(s.w, /tk_commission_fee_refund/, [no, row.refund_suit_id]);
    await expectArchivedCount(s, /tk_commission_fee_refund/, 1);
  },
  timeout,
);

it.each(['rights', 'punish'] as const)(
  '[AC-B1-08zzm#30] %s 同页两张子订单的同一字段读不懂，告警应列明两条及对应归档编号',
  async (kind) => {
    const s = await scenario(pool.db, kind);
    const orders = [await s.order(), await s.order()];
    await s.run(orders.map((o) => badRows(kind, o.subOrderId)[0]));
    const field = kind === 'rights' ? /tk_commission_fee_refund/ : /settle_month/;
    await expectArchivedCount(s, field, 2);
    const numbers = orders.map((o) => o.subOrderId);
    fieldAlert(s.w, field, numbers);
    if (kind === 'rights') {
      for (const o of orders) expect(await s.h.rightsRows(o)).toEqual([]);
    }
  },
  timeout,
);
