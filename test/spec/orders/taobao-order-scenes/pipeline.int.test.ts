import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createOrderBindingReader } from '../../../../apps/api/src/modules/linking/index.ts';
import {
  createOrderPipeline,
  type OrderPipelineContext,
} from '../../../../apps/api/src/modules/orders/application/pipeline-port.ts';
import {
  createOrderUpdateStep,
  type OrderUpdateDeps,
} from '../../../../apps/api/src/modules/orders/application/update-step.ts';
import { orderContentHash } from '../../../../apps/api/src/modules/orders/domain/content-hash.ts';
import type {
  StatusMap,
  StatusMapEntry,
} from '../../../../apps/api/src/modules/orders/domain/status-map.ts';
import { FixedClock, type EventBus } from '../../../../apps/api/src/modules/platform/index.ts';
import {
  createUnionOrderReaders,
  type OrderScene,
  type UnionOrder,
} from '../../../../apps/api/src/modules/union/index.ts';
import { databaseFixture } from '../../union/reauth-session/kit.ts';
import { instant, listed, num, onePage, setup, win } from '../../union/taobao-orders/kit.ts';
import { capture, snapshot, traceQueries } from '../attribution/kit.ts';
import { ADZONE, paidRow, SITE } from '../taobao-slot-match/adapter-kit.ts';
import { account, at, BOUND, pid, user } from '../wiring/db-kit.ts';

const database = databaseFixture(createTestDatabase);
const relation = '819700002';
const source = { source: 'synthetic', verified: false, note: '' };
const statuses: StatusMap = {
  platform: 'taobao',
  entries: new Map<string, StatusMapEntry>([
    ['12', { ...source, event: 'PLATFORM_PAID' }],
    ['13', { ...source, event: 'PLATFORM_INVALID' }],
  ]),
};

type Rebate = OrderUpdateDeps['rebate'];

async function fixture(
  tradeId: string,
  ordering = false,
  recordedSubsidy?: Rebate['recordedSubsidy'],
) {
  const db = database();
  const acc = await account(db, { platform: 'taobao' });
  await pid(db, acc, { pid: ADZONE, site_id: SITE });
  const owner = await user(db, acc.app_id);
  await db
    .insertInto('union_bindings')
    .values({
      id: randomUUID(),
      app_id: acc.app_id,
      union_account_id: acc.id,
      user_id: owner.id,
      platform: 'taobao',
      relation_id: relation,
      status: 'active',
      bound_at: at(BOUND),
      created_at: at(BOUND),
      updated_at: at(BOUND),
    })
    .execute();
  const ctx: OrderPipelineContext = {
    app_id: acc.app_id,
    platform: 'taobao',
    union_account_id: acc.id,
    query_kind: 'increment',
    scene: '-',
    window_start: win.from,
    window_end: win.to,
    requestId: randomUUID(),
  };
  const publish = vi.fn<EventBus['publish']>(async () => ({
    eventId: randomUUID(),
    duplicate: false,
  }));
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const traced = traceQueries(db);
  const deps = {
    db: traced.db,
    clock: new FixedClock(instant),
    mtimeOrdering: () => ordering,
    statusMaps: () => statuses,
    ...createUnionOrderReaders(db),
    bindings: createOrderBindingReader(db),
    users: { findByAttrCode: async () => null },
    events: { publish },
    logger,
  };
  const onUpdated = vi.fn<Rebate['onUpdated']>(async () => undefined);
  const pipeline = createOrderPipeline({
    ...deps,
    rebate: { onImported: async () => undefined },
    updateStep: createOrderUpdateStep({
      ...deps,
      rebate: {
        onUpdated,
        onUnmappedStatus: async () => undefined,
        ...(recordedSubsidy === undefined ? {} : { recordedSubsidy }),
      },
    }),
  });

  async function read(orderScene: OrderScene, fields: Record<string, unknown> = {}) {
    const row = paidRow(tradeId, {
      ...(orderScene === 2 ? { relation_id: num(relation) } : {}),
      ...fields,
    });
    const { adapter } = setup(onePage([row]), { slots: [ADZONE] });
    const call = {
      appId: acc.app_id,
      requestId: ctx.requestId,
      purpose: 'order_sync',
      rowErrors: 'collect',
    } as const;
    const page = await listed(adapter.listOrders(win, { orderScene }, call));
    expect(page.items).toHaveLength(1);
    return page.items[0]!;
  }

  return {
    read,
    owner: owner.id,
    process: (order: UnionOrder) => capture(() => pipeline.process(order, ctx)),
    saved: () => snapshot(db, acc.app_id),
    onUpdated,
    publish,
    logger,
    queries: traced.queries,
  };
}

const inserted = { ok: true, value: { kind: 'inserted' } };
const updated = { ok: true, value: { kind: 'updated' } };
const unchanged = { ok: true, value: { kind: 'unchanged' } };

it.each([
  ['同一时刻', '2026-10-30 10:45:30', '4900000000000000001'],
  ['更早', '2026-10-30 10:45:29', '4900000000000000002'],
  ['缺时间', undefined, '4900000000000000003'],
] as const)('[AC-B1-04zzzzt#9] 关闭排序，%s同内容交替零写入', async (_, time, id) => {
  const f = await fixture(id);
  const channel = await f.read(2, { special_id: num('817000231') });
  const ordinary = await f.read(1, { modified_time: time });
  expect(await f.process(channel)).toMatchObject(inserted);
  const before = await f.saved();
  expect(before.orders).toMatchObject([
    { user_id: f.owner, relation_id: relation, platform_status: 'PAID' },
  ]);
  f.queries.length = 0;
  f.publish.mockClear();
  for (const incoming of [ordinary, channel, ordinary]) {
    expect(await f.process(incoming)).toMatchObject(unchanged);
  }
  expect(f.queries.filter(({ sql }) => /^\s*(insert|update|delete)\b/i.test(sql))).toEqual([]);
  expect(await f.saved()).toEqual(before);
  expect(f.publish).not.toHaveBeenCalled();
});

async function expectNoChanges(
  f: Awaited<ReturnType<typeof fixture>>,
  before: Awaited<ReturnType<typeof f.saved>>,
  ...rows: UnionOrder[]
) {
  f.queries.length = 0;
  f.publish.mockClear();
  for (const row of rows) {
    expect(await f.process(row)).toMatchObject(unchanged);
  }
  expect(f.queries.filter(({ sql }) => /^\s*(insert|update|delete)\b/i.test(sql))).toEqual([]);
  expect(await f.saved()).toEqual(before);
  expect(f.publish).not.toHaveBeenCalled();
}

async function expectInvalidReplays(
  f: Awaited<ReturnType<typeof fixture>>,
  after: Awaited<ReturnType<typeof f.saved>>,
  invalid: UnionOrder,
  channelInvalid: UnionOrder,
  behind: boolean,
) {
  expect(f.publish.mock.calls.map(([, event]) => event.name)).not.toContain(
    'order.attr_param_changed',
  );
  await expectNoChanges(f, after, invalid);
  if (!behind) {
    await expectNoChanges(f, after, channelInvalid, invalid, channelInvalid);
    return;
  }

  // 落后行之间可以去重，但不能挡住首次到达库内时刻的同内容渠道行。
  expect(await f.process(channelInvalid)).toMatchObject(updated);
  const current = await f.saved();
  expect(current.orders).toMatchObject([
    {
      order_id: after.orders[0]!.order_id,
      user_id: f.owner,
      relation_id: relation,
      platform_status: 'INVALID',
      platform_modified_at: after.orders[0]!.platform_modified_at,
    },
  ]);
  expect(f.publish.mock.calls.map(([, event]) => event.name)).not.toContain(
    'order.attr_param_changed',
  );
  await expectNoChanges(f, current, invalid, channelInvalid, invalid, channelInvalid);
}

it.each([
  ['2026-10-30 10:45:30', false, '4900000000000000008'],
  ['2026-10-30 10:45:30', true, '4900000000000000009'],
  ['2026-10-30 10:45:29', false, '4900000000000000010'],
  [undefined, false, '4900000000000000011'],
] as const)('[AC-B1-04zzzzt#23] 全量失效保留归属 %s 排序=%s', async (time, ordering, id) => {
  const f = await fixture(id, ordering);
  expect(await f.process(await f.read(2))).toMatchObject(inserted);
  const before = await f.saved();
  expect(before.orders).toMatchObject([
    { user_id: f.owner, relation_id: relation, platform_status: 'PAID' },
  ]);
  const invalid = await f.read(1, { modified_time: time, tk_status: num('13') });
  expect(await f.process(invalid)).toMatchObject(updated);
  const after = await f.saved();
  const channelInvalid = await f.read(2, { tk_status: num('13') });
  expect(after.orders).toMatchObject([
    {
      order_id: before.orders[0]!.order_id,
      user_id: f.owner,
      relation_id: relation,
      platform_status: 'INVALID',
      platform_modified_at: channelInvalid.modified_at,
    },
  ]);
  await expectInvalidReplays(f, after, invalid, channelInvalid, time !== '2026-10-30 10:45:30');
});

it('[AC-B1-04zzzzt#25] 关闭排序，全量行晚五秒只更新一次，之后两路交替零写入', async () => {
  const f = await fixture('4900000000000000013');
  const channel = await f.read(2);
  const ordinary = await f.read(1, { modified_time: '2026-10-30 10:45:35' });
  expect(await f.process(channel)).toMatchObject(inserted);
  expect((await f.saved()).orders[0]!.platform_modified_at).toEqual(at('2026-10-30T02:45:30Z'));

  expect(await f.process(ordinary)).toMatchObject(updated);
  const after = await f.saved();
  expect(after.orders).toMatchObject([
    {
      user_id: f.owner,
      relation_id: relation,
      platform_status: 'PAID',
      platform_modified_at: at('2026-10-30T02:45:35Z'),
    },
  ]);
  await expectNoChanges(f, after, channel, ordinary, channel, ordinary);
});

it('[AC-B1-04zzzzt#26] 关闭排序，较早全量行与晚五秒的渠道行失效后各处理一次', async () => {
  const f = await fixture('4900000000000000014');
  const later = { modified_time: '2026-10-30 10:45:35' };
  const channel = await f.read(2, later);
  const ordinary = await f.read(1);
  expect(await f.process(channel)).toMatchObject(inserted);
  const before = await f.saved();
  expect(before.orders[0]!.platform_modified_at).toEqual(at('2026-10-30T02:45:35Z'));
  await expectNoChanges(f, before, ordinary);

  const invalid = await f.read(1, { tk_status: num('13') });
  const channelInvalid = await f.read(2, { ...later, tk_status: num('13') });
  expect(await f.process(invalid)).toMatchObject(updated);
  const after = await f.saved();
  expect(after.orders).toMatchObject([
    {
      order_id: before.orders[0]!.order_id,
      user_id: f.owner,
      relation_id: relation,
      platform_status: 'INVALID',
      platform_modified_at: at('2026-10-30T02:45:35Z'),
    },
  ]);
  await expectInvalidReplays(f, after, invalid, channelInvalid, true);
});

it('[AC-B1-04zzzzt#27] 关闭排序，两条落后失效行合计只写一次，缺时间的同内容行再更新一次', async () => {
  const f = await fixture('4900000000000000015');
  const channel = await f.read(2);
  expect(await f.process(channel)).toMatchObject(inserted);
  const fields = { tk_status: num('13') };
  const early = await f.read(1, { ...fields, modified_time: '2026-10-30 10:45:25' });
  const later = await f.read(1, { ...fields, modified_time: '2026-10-30 10:45:27' });
  const missing = await f.read(1, { ...fields, modified_time: undefined });
  expect([early.modified_at, later.modified_at, missing.modified_at]).toEqual([
    at('2026-10-30T02:45:25Z'),
    at('2026-10-30T02:45:27Z'),
    null,
  ]);
  expect(await f.process(early)).toMatchObject(updated);
  const after = await f.saved();
  expect(after.orders).toMatchObject([
    {
      user_id: f.owner,
      relation_id: relation,
      platform_status: 'INVALID',
      platform_modified_at: channel.modified_at,
    },
  ]);
  expect(f.publish.mock.calls.map(([, event]) => event.name)).not.toContain(
    'order.attr_param_changed',
  );
  await expectNoChanges(f, after, later);

  expect(await f.process(missing)).toMatchObject(updated);
  const settled = await f.saved();
  expect(settled.orders).toMatchObject([
    {
      order_id: after.orders[0]!.order_id,
      user_id: f.owner,
      user_basis: after.orders[0]!.user_basis,
      relation_id: relation,
      platform_status: 'INVALID',
      rebate_status: after.orders[0]!.rebate_status,
      platform_modified_at: channel.modified_at,
    },
  ]);
  expect(f.publish.mock.calls.map(([, event]) => event.name)).not.toContain(
    'order.attr_param_changed',
  );
  await expectNoChanges(f, settled, early, later, missing, later, early, missing);
});

async function applyEarlySubsidy(tradeId: string) {
  const recordedSubsidy = vi.fn<NonNullable<Rebate['recordedSubsidy']>>().mockResolvedValue(100n);
  const f = await fixture(tradeId, false, recordedSubsidy);
  const initial = await f.read(2, { pub_share_pre_fee_for_sdy: '1.00' });
  const fields = { pub_share_pre_fee_for_sdy: '2.00' };
  const early = await f.read(1, { ...fields, modified_time: '2026-10-30 10:45:25' });
  const channel = await f.read(2, fields);
  expect(early.modified_at).toEqual(at('2026-10-30T02:45:25Z'));
  expect(channel.modified_at).toEqual(initial.modified_at);
  expect(await f.process(initial)).toMatchObject(inserted);
  const before = (await f.saved()).orders[0]!;
  expect(before).toMatchObject({
    user_id: f.owner,
    relation_id: relation,
    platform_status: 'PAID',
    platform_modified_at: at('2026-10-30T02:45:30Z'),
    subsidy_commission_fen: 100n,
  });

  const changed = {
    order_id: before.order_id,
    platform_modified_at: before.platform_modified_at,
    est_commission_fen: before.est_commission_fen,
    subsidy_commission_fen: 200n,
  };
  expect(await f.process(early)).toMatchObject(updated);
  expect(recordedSubsidy).toHaveBeenCalledTimes(1);
  expect((await f.saved()).orders).toMatchObject([
    { ...changed, commission_version: before.commission_version },
  ]);
  expect(f.onUpdated.mock.calls.map(([, change]) => change)).toMatchObject([
    { order_id: before.order_id, commission_moved: false },
  ]);
  expect(f.onUpdated.mock.calls[0]![1]).not.toHaveProperty('subsidy_only');
  return { f, recordedSubsidy, fields, early, channel, before, changed };
}

it('[AC-B1-04zzzzt#28][BR-CALC-27] 关闭排序，较早全量行只更新补贴，库内时刻的渠道行推进一次版本', async () => {
  const scenario = await applyEarlySubsidy('4900000000000000016');
  const { f, recordedSubsidy, early, channel, before, changed } = scenario;
  expect(await f.process(channel)).toMatchObject(updated);
  expect(recordedSubsidy).toHaveBeenCalledTimes(2);
  const after = await f.saved();
  expect(after.orders).toMatchObject([
    { ...changed, commission_version: before.commission_version + 1 },
  ]);
  expect(f.onUpdated.mock.calls.map(([, change]) => change)).toMatchObject([
    { commission_moved: false },
    { order_id: before.order_id, commission_moved: true, subsidy_only: true },
  ]);

  recordedSubsidy.mockResolvedValue(200n);
  await expectNoChanges(f, after, early, channel, early, channel);
  expect(f.onUpdated).toHaveBeenCalledTimes(2);
});

it('[AC-B1-04zzzzt#29][BR-CALC-27] 关闭排序，落后行不推版本，缺时间的同补贴行推进一次，渠道行不再推进', async () => {
  const scenario = await applyEarlySubsidy('4900000000000000017');
  const { f, recordedSubsidy, fields, early, channel, before, changed } = scenario;
  const missing = await f.read(1, { ...fields, modified_time: undefined });
  expect(missing.modified_at).toBeNull();
  expect(await f.process(missing)).toMatchObject(updated);
  const advanced = { ...changed, commission_version: before.commission_version + 1 };
  expect((await f.saved()).orders).toMatchObject([advanced]);
  expect(f.onUpdated.mock.calls.map(([, change]) => change)).toMatchObject([
    { commission_moved: false },
    { order_id: before.order_id, commission_moved: true, subsidy_only: true },
  ]);

  recordedSubsidy.mockResolvedValue(200n);
  f.onUpdated.mockClear();
  expect(await f.process(channel)).toMatchObject({
    ok: true,
    value: { kind: expect.stringMatching(/^(updated|unchanged)$/) },
  });
  const after = await f.saved();
  expect(after.orders).toMatchObject([advanced]);
  for (const [, change] of f.onUpdated.mock.calls) {
    expect(change.commission_moved).toBe(false);
    expect(change).not.toHaveProperty('subsidy_only');
  }
  f.onUpdated.mockClear();
  await expectNoChanges(f, after, early, missing, channel, missing, early, channel);
  expect(f.onUpdated).not.toHaveBeenCalled();
});

it('[AC-B1-04zzzzt#24] 开启排序，更早的全量行零写入，缺时间逐次计数并按内容判断', async () => {
  const f = await fixture('4900000000000000012', true);
  expect(await f.process(await f.read(2))).toMatchObject(inserted);
  const before = await f.saved();
  const incoming = await f.read(1, { modified_time: '2026-10-30 10:45:29', tk_status: num('13') });
  f.queries.length = 0;
  f.publish.mockClear();
  expect(await f.process(incoming)).toMatchObject({ ok: true, value: { kind: 'stale' } });
  expect(f.queries.filter(({ sql }) => /^\s*(insert|update|delete)\b/i.test(sql))).toEqual([]);
  expect(await f.saved()).toEqual(before);
  expect(f.publish).not.toHaveBeenCalled();

  const missing = { modified_time: undefined };
  const counter = { counter: 'order_sync_no_mtime', platform: 'taobao', day: '2026-10-30' };
  expect(await f.process(await f.read(1, missing))).toMatchObject(unchanged);
  const same = await f.saved();
  expect(same.counters).toMatchObject([{ ...counter, count: 1n }]);
  expect(same.orders).toEqual(before.orders);
  expect(same.history).toEqual(before.history);
  expect(f.publish).not.toHaveBeenCalled();

  const invalid = await f.read(1, { ...missing, tk_status: num('13') });
  expect(await f.process(invalid)).toMatchObject(updated);
  const after = await f.saved();
  expect(after.counters).toMatchObject([{ ...counter, count: 2n }]);
  expect(after.orders).toMatchObject([
    { user_id: f.owner, relation_id: relation, platform_status: 'INVALID' },
  ]);
  const names = f.publish.mock.calls.map(([, event]) => event.name);
  expect(names).not.toContain('order.attr_param_changed');
});

it('[AC-B1-04zzzzt#10] 更晚的全量失效行沿用已知渠道更新状态，不发参数变化事件或告警', async () => {
  const f = await fixture('4900000000000000004');
  expect(await f.process(await f.read(2))).toMatchObject(inserted);
  const fields = { modified_time: '2026-10-30 10:45:31', tk_status: num('13') };
  const later = await f.read(1, fields);
  const reported = await f.read(2, fields);
  expect(await f.process(later)).toMatchObject(updated);
  expect((await f.saved()).orders).toMatchObject([
    {
      user_id: f.owner,
      relation_id: relation,
      platform_status: 'INVALID',
      platform_modified_at: reported.modified_at,
      content_hash: orderContentHash(reported),
    },
  ]);
  const names = f.publish.mock.calls.map(([, event]) => event.name);
  expect(names).not.toContain('order.attr_param_changed');
  expect(f.logger.warn.mock.calls.map(([fields]) => fields)).not.toContainEqual(
    expect.objectContaining({ event: 'order_attr_param_changed' }),
  );
  expect(await f.process(reported)).toMatchObject({ ok: true, value: { kind: 'unchanged' } });
});

it('[AC-B1-04zzzzt#11] 只在全量出现的单先入未归因池，随后同一时刻渠道补报可归属原单', async () => {
  const f = await fixture('4900000000000000005');
  const ordinary = await f.read(1);
  expect(await f.process(ordinary)).toMatchObject(inserted);
  const before = await f.saved();
  expect(before.orders).toMatchObject([
    { user_id: null, relation_id: null, rebate_status: 'UNATTRIBUTED' },
  ]);
  expect(ordinary).toHaveProperty('relation_unreported', true);
  expect(await f.process(ordinary)).toMatchObject({ ok: true, value: { kind: 'unchanged' } });
  expect(await f.process(await f.read(2))).toMatchObject(updated);
  const after = await f.saved();
  expect(after.keys).toHaveLength(1);
  expect(after.orders).toMatchObject([
    {
      order_id: before.orders[0]!.order_id,
      user_id: f.owner,
      user_basis: 'param',
      relation_id: relation,
    },
  ]);
});

it('[AC-B1-04zzzzt#19] 有渠道号但尚未匹配用户的订单也保留编号，没渠道号的全量单照常更新', async () => {
  const known = await fixture('4900000000000000006');
  const unmatched = await known.read(2, { relation_id: num('819700003') });
  expect(await known.process(unmatched)).toMatchObject(inserted);
  const fields = { modified_time: '2026-10-30 10:45:31' };
  expect(await known.process(await known.read(1, fields))).toMatchObject(updated);
  expect((await known.saved()).orders).toMatchObject([
    { user_id: null, relation_id: '819700003', rebate_status: 'UNATTRIBUTED' },
  ]);

  const unknown = await fixture('4900000000000000007');
  expect(await unknown.process(await unknown.read(1))).toMatchObject(inserted);
  const invalid = await unknown.read(1, { tk_status: num('13') });
  expect(await unknown.process(invalid)).toMatchObject(updated);
  expect((await unknown.saved()).orders).toMatchObject([
    { user_id: null, relation_id: null, platform_status: 'INVALID' },
  ]);
});
