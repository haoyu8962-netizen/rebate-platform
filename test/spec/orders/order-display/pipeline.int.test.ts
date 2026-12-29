import {
  createOrderPipeline,
  readPersonalDataCopyOrders,
} from '../../../../apps/api/src/modules/orders/index.ts';
import * as pdd from '../../union/pdd-orders/kit.ts';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';

// Global setup supplies the migrated template; this file clones it and queries as couli_app.
let database: TestDatabase | undefined;
let db: Kysely<DB>;
beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 8 });
}, 180_000);
afterAll(async () => {
  try {
    if (db) await destroyDb(db);
  } finally {
    await database?.drop();
  }
}, 30_000);
import { scenario } from '../platform-status/kit.ts';
import { fixture, queries } from '../list-detail/kit.ts';
const display = {
  title: '样品',
  image_url: 'https://img.example.test/item.jpg',
  shop_name: '样品店',
  quantity: 3,
  commission_rate_bp: 625,
};
const empty = {
  title: null,
  image_url: null,
  shop_name: null,
  quantity: null,
  commission_rate_bp: null,
};
const other = {
  title: '新标题',
  shop_name: '新店',
  quantity: 8,
  image_url: 'https://img.example.test/new.jpg',
  commission_rate_bp: 900,
};
const writes = (f: Awaited<ReturnType<typeof scenario>>) =>
  f.queries.filter((q) => /^update "app"\."orders" /i.test(q.sql));

it('[AC-B1-08zzp#9] 首次入库写展示列，顶层件数优先，缺失信息保持空值', async () => {
  expect((await scenario(db)).original).toMatchObject({ ...empty, refunded_quantity: null });
  expect((await scenario(db, { display })).original).toMatchObject({
    ...display,
    refunded_quantity: null,
  });
  expect(
    (await scenario(db, { display, quantity: 6, refunded_quantity: 1 })).original,
  ).toMatchObject({ ...display, quantity: 6, refunded_quantity: 1 });
});

it('[AC-B1-08zzp#10] 内容相同时补空并跟随费率，不改版本、更新时间、历史或通知下游', async () => {
  const bad = await pdd.oneIncrement(
    pdd.row({ goods_thumbnail_url: 'https://img.example.test:bad/a.jpg' }),
  );
  expect(bad.display?.image_url).toBeNull();
  const f = await scenario(db, { display: { ...empty, image_url: bad.display!.image_url } });
  expect(f.original.image_url).toBeNull();
  const partial = { ...empty, title: display.title, commission_rate_bp: 0 };
  expect(await f.pipeline.process({ ...f.incoming, display: partial }, f.ctx)).toMatchObject({
    kind: 'unchanged',
  });
  expect((await f.read()).orders[0]).toEqual({ ...f.original, ...partial });
  expect(await f.pipeline.process({ ...f.incoming, display: other }, f.ctx)).toMatchObject({
    kind: 'unchanged',
  });
  const filled = { ...f.original, ...other, title: display.title };
  expect((await f.read()).orders[0]).toEqual(filled);
  for (const rate of [0, 625]) {
    const incoming = {
      ...f.incoming,
      display: { ...display, title: '替换标题', commission_rate_bp: rate },
    };
    expect(await f.pipeline.process(incoming, f.ctx)).toMatchObject({ kind: 'unchanged' });
    expect((await f.read()).orders[0]).toEqual({ ...filled, commission_rate_bp: rate });
  }
  expect((await f.read()).history).toEqual(f.before.history);
  expect(f.publish).not.toHaveBeenCalled();
  expect(f.onUpdated).not.toHaveBeenCalled();
});

it('[AC-B1-08zzp#11] 内容相同且无空列可补时，费率相同或缺失不更新订单', async () => {
  const f = await scenario(db, { display });
  expect(f.original).toMatchObject(display);
  for (const incoming of [{ ...other, commission_rate_bp: display.commission_rate_bp }, empty]) {
    expect(await f.pipeline.process({ ...f.incoming, display: incoming }, f.ctx)).toMatchObject({
      kind: 'unchanged',
    });
  }
  expect(writes(f)).toHaveLength(0);
  expect((await f.read()).orders[0]).toEqual(f.original);
  expect(f.onUpdated).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
});

it('[AC-B1-08zzp#12] 默认旧报文也同步更新佣金和费率，开启时间排序才丢弃旧报文', async () => {
  const f = await scenario(db, {
    display: { ...empty, shop_name: display.shop_name, commission_rate_bp: 625 },
  });
  expect(
    await f.pipeline.process(
      f.next({ est_commission_fen: 801n, display: { ...other, quantity: 3 } }),
      f.ctx,
    ),
  ).toMatchObject({ kind: 'updated' });
  expect(writes(f)).toHaveLength(1);
  expect(writes(f)[0]?.sql.split(' where ')[1]).toContain('"row_version"');
  const stored = { ...other, quantity: 3, shop_name: display.shop_name, refunded_quantity: null };
  expect((await f.read()).orders[0]).toMatchObject({
    ...stored,
    est_commission_fen: 801n,
    row_version: f.original.row_version + 1,
  });
  for (const [incoming, est_commission_fen, commission_rate_bp] of [
    [{ ...display, shop_name: other.shop_name, quantity: 8, commission_rate_bp: 0 }, 700n, 0],
    [{ ...display, quantity: 1 }, 650n, 625],
    [empty, 600n, 625],
  ] as const) {
    f.queries.length = 0;
    f.clock.advanceMs(60000);
    const older = est_commission_fen === 650n;
    const report = f.next({
      display: incoming,
      est_commission_fen,
      ...(older ? { modified_at: f.incoming.modified_at } : {}),
    });
    const previous = (await f.read()).orders[0]!.platform_modified_at;
    if (older) expect(report.modified_at!.getTime()).toBeLessThan(previous!.getTime());
    expect(await f.pipeline.process(report, f.ctx)).toMatchObject({ kind: 'updated' });
    expect(writes(f)).toHaveLength(1);
    expect((await f.read()).orders[0]).toMatchObject({
      ...stored,
      est_commission_fen,
      commission_rate_bp,
      platform_modified_at: older ? previous : report.modified_at,
    });
  }
  const ordered = createOrderPipeline({ ...f.deps, updateStep: f.step, mtimeOrdering: () => true });
  const before = await f.read();
  expect(await ordered.process({ ...f.incoming, display: other }, f.ctx)).toMatchObject({
    kind: 'stale',
  });
  expect(await f.read()).toEqual(before);
  for (const [fields] of [...f.logger.warn.mock.calls, ...f.logger.error.mock.calls]) {
    expect(fields).not.toMatchObject({ event: 'order_quantity_decreased' });
  }
});

it('[AC-B1-08zzp#13] 用户列表实返与详情一致，仅发生追回才带追回金额，未入账省略两键', async () => {
  const f = await fixture(db);
  const credited = { rebate_status: 'CREDITED', booked_base_fen: 500n } as const;
  const paid = await f.seed(credited, { actual_fen: 321n, clawback_fen: 0n });
  const part = await f.seed(credited, { actual_fen: 199n, clawback_fen: 70n, has_clawback: true });
  const pending = await f.seed();
  const zero = await f.seed(credited, { actual_fen: 0n, has_clawback: true, clawback_fen: null });
  const back = await f.seed(
    { rebate_status: 'CLAWED_BACK', reason: 'REFUND' },
    { actual_fen: null, clawback_fen: 85n, has_clawback: true },
  );
  const share = await f.seed({ ...credited, buy_type: 'share' }, { actual_fen: 117n });
  const q = await queries(f.deps);
  const self = await q.list(f.subject, { scope: 'self' });
  const shared = await q.list(f.subject, { scope: 'share' });
  for (const [row, actual, clawed] of [
    [paid, 321, 0],
    [part, 199, 70],
    [pending, null, null],
    [zero, 0, null],
    [back, null, 85],
    [share, 117, null],
  ] as const) {
    const list = row === share ? shared : self;
    const item = list.items.find((i) => i.order_id === row.order_id);
    expect(item).toBeDefined();
    const detail = await q.get(f.subject, row.order_id);
    expect(detail).toMatchObject({ actual_fen: actual, clawback_fen: clawed });
    if (actual === null) expect(item).not.toHaveProperty('actual_fen');
    else expect(item).toHaveProperty('actual_fen', actual);
    if (clawed) expect(item).toHaveProperty('clawback_fen', clawed);
    else expect(item).not.toHaveProperty('clawback_fen');
  }
});

it('[AC-B1-08zzp#20] 个人信息副本隐藏分享单标题并按列表规则掩码，自购及未标购买类型保留原值', async () => {
  const f = await fixture(db);
  const shared = await f.seed({
    buy_type: 'share',
    parent_order_id: null,
    sub_order_id: '12345678901234',
    title: '好友购买的其他商品',
  });
  const own = await f.seed({ buy_type: 'self', title: '自购样品' });
  const unknown = await f.seed({ buy_type: null, title: '未标类型样品' });
  const q = await queries(f.deps);
  const list = await q.list(f.subject, { scope: 'share' });
  const masked = list.items.find((item) => item.order_id === shared.order_id)?.masked_order_no;
  expect(masked).toBe('1234****34');
  const copy = await readPersonalDataCopyOrders(db, {
    appId: f.subject.app_id,
    userId: f.subject.user_id,
  });
  expect(copy).toHaveLength(3);
  for (const row of [shared, own, unknown]) {
    const {
      order_id,
      platform,
      pay_amount_fen,
      platform_status,
      rebate_status,
      paid_at,
      created_at,
    } = row;
    expect(copy.find((item) => item.order_id === order_id)).toStrictEqual({
      order_id,
      platform,
      pay_amount_fen,
      platform_status,
      rebate_status,
      paid_at,
      created_at,
      title: row === shared ? null : row.title,
      sub_order_id: row === shared ? masked : row.sub_order_id,
    });
  }
});

it('[AC-B1-08zzp#21] 分享标题搜索的游标不泄露其他商品，翻页只返回尚未展示的匹配订单', async () => {
  for (const withOlder of [false, true]) {
    const f = await fixture(db);
    const shared = { buy_type: 'share', link_id: await f.link('jd:i_12345') };
    const older = withOlder ? await f.seed({ ...shared, title: '样品旧款' }) : null;
    await f.seed({ ...shared, product_key: 'jd:i_99999', title: '样品隐藏款' });
    const latest = await f.seed({ ...shared, title: '样品新款' });
    const q = await queries(f.deps);
    const filter = { scope: 'share', q: '样品', limit: 1 } as const;
    const first = await q.list(f.subject, filter);
    expect(first.items.map((item) => item.order_id)).toEqual([latest.order_id]);
    if (!older) {
      const exact = await q.list(f.subject, { ...filter, q: '样品新款' });
      expect(first).toStrictEqual(exact);
      expect(first.next_cursor).toBeNull();
      expect(await q.list(f.subject, { ...filter, q: '隐藏款' })).toStrictEqual(
        await q.list(f.subject, { ...filter, q: '不存在' }),
      );
    } else {
      expect(first.next_cursor).not.toBeNull();
      const second = await q.list(f.subject, { ...filter, cursor: first.next_cursor! });
      expect(second.items.map((item) => item.order_id)).toEqual([older.order_id]);
      expect(second.next_cursor).toBeNull();
    }
  }
});
