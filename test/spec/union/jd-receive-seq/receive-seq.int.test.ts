import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { orderContentHash } from '../../../../apps/api/src/modules/orders/domain/content-hash.ts';
import { createArchivingTransport } from '../../../../apps/api/src/modules/union/infra/archive.ts';
import type {
  UnionTransport,
  UnionTransportRequest,
  UnionTransportResponse,
} from '../../../../apps/api/src/modules/union/infra/replay.ts';
import { sqlState } from '../../db/partitions/kit.ts';
import { harness, rows } from '../archive/kit.ts';
import { setup as setupDataoke } from '../dataoke-core/kit.ts';
import { instant, setup as setupJd } from '../jd-core/kit.ts';
import { listing as jdGoodsReply } from '../jd-goods/kit.ts';
import { ctx, inner, reply, rowId, win } from '../jd-orders/kit.ts';
import { envelope, pdd, reply as pddReply, sourceRow } from '../orders-shape/kit.ts';
import { ctx as pddCtx, win as pddWin } from '../pdd-orders/kit.ts';
import { JD } from '../row-quarantine/wires.ts';
import { setup as setupTaobao } from '../taobao-core/kit.ts';
import { detailBody, detailRow, ref as taobaoRef } from '../taobao-goods/kit.ts';
import {
  ctx as taobaoCtx,
  pageData,
  reply as dataokeReply,
  setup as setupTaobaoOrders,
  win as taobaoWin,
} from '../taobao-orders/kit.ts';

const TIMEOUT = 120_000;
const ORDERS = [JD.good(1), JD.bad(2)];

let database: TestDatabase;
let app: Kysely<DB>;
let reader: Kysely<DB>;

beforeAll(async () => {
  database = await createTestDatabase();
  app = createDb({ connectionString: database.urlFor('couli_app'), max: 3 });
  reader = createDb({ connectionString: database.urlFor('couli_readonly') });
}, TIMEOUT);

afterAll(async () => {
  if (reader) await destroyDb(reader);
  if (app) await destroyDb(app);
  if (database) await database.drop();
}, TIMEOUT);

function jdArchive(db: Kysely<DB>, upstream: UnionTransport, callCtx = ctx) {
  const archive = harness(db);
  archive.clock.set(instant);
  const transport = createArchivingTransport(upstream, archive);
  const returned: UnionTransportResponse[] = [];
  function page(appId = archive.appId, archiveBody?: UnionTransportRequest['archiveBody']) {
    const { adapter } = setupJd({
      clock: archive.clock,
      transport: async (request) => {
        const response = await transport(
          archiveBody === undefined ? request : { ...request, archiveBody },
        );
        returned.push(response);
        return response;
      },
    });
    return adapter.listOrders(win, {}, { ...callCtx, appId, rowErrors: 'collect' });
  }
  return { ...archive, page, returned };
}

async function archivedId(appId: string) {
  const archived = await rows(app, appId);
  expect(archived).toHaveLength(1);
  return archived[0]!.id;
}

function receiveSeq(value: object): unknown {
  return Reflect.get(value, 'receive_seq');
}

function withoutReceiveSeq<T extends object>(value: T) {
  const { receive_seq, ...content } = value as T & { readonly receive_seq?: string };
  void receive_seq;
  return content;
}

function decimalId(value: unknown) {
  expect(value).toBeTypeOf('string');
  expect(value).toMatch(/^[0-9]+$/);
  return BigInt(value as string);
}

async function lastSequenceValue() {
  const result = await sql<{ last_value: bigint | null }>`
    SELECT last_value FROM pg_sequences
    WHERE schemaname = 'app' AND sequencename = 'union_raw_payloads_id_seq'
  `.execute(app);
  expect(result.rows).toHaveLength(1);
  return result.rows[0]!.last_value;
}

async function waitForBlockedInsert(blocker: number, finished: () => boolean) {
  const deadline = performance.now() + 15_000;
  while (!finished() && performance.now() < deadline) {
    const result = await sql<{ blocked: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND ${blocker} = ANY (pg_blocking_pids(pid))
      ) AS blocked
    `.execute(app);
    if (result.rows[0]?.blocked === true) return true;
  }
  return false;
}

// 错实现：失败后取号、成功另取号、坏行丢号或把序号算进哈希。
it('[AC-B2-19c#1] [AC-B2-19c#2] [AC-B2-19c#4] [AC-B2-19c#6] 京东先收到的页写失败也保有较小的号，成功页的好行和坏行只带归档号', async () => {
  const seed = jdArchive(app, async () => reply(inner(ORDERS, false)));
  await seed.page();
  const previousId = await archivedId(seed.appId);
  const nextId = previousId + 1n;
  const firstWire = reply(inner(ORDERS, false));
  const firstReply = Promise.withResolvers<UnionTransportResponse>();
  const first = jdArchive(app, () => firstReply.promise);
  const second = jdArchive(app, async () => reply(inner(ORDERS, false)));
  const { adapter } = setupJd({ transport: async () => reply(inner(ORDERS, false)) });
  const reference = await adapter.listOrders(win, {}, { ...ctx, rowErrors: 'collect' });

  let firstDone = false;
  const firstPage = first.page().finally(() => {
    firstDone = true;
  });
  void firstPage.catch(() => undefined);

  // 全局测试夹具不给测试 worker 超级用户凭据。显式占用下一行的主键，使 A 等到本事务提交才因重号失败。
  // OVERRIDING SYSTEM VALUE 不推进序列。B 分到下一号，可在本事务持有冲突行时提交。
  const secondPage = await app
    .transaction()
    .execute(async (trx) => {
      const { rows: sessions } = await sql<{ pid: number }>`
        SELECT pg_backend_pid() AS pid
      `.execute(trx);
      await sql`
        INSERT INTO app.union_raw_payloads
          (id, app_id, platform, kind, payload, fetched_at, content_hash, request_summary, latency_ms)
        OVERRIDING SYSTEM VALUE
        VALUES (${nextId}, 'jd-reservation-conflict-fixture', 'jd', 'order', ''::bytea,
          ${instant}::timestamptz, 'synthetic-conflict', '{}'::jsonb, 0)
      `.execute(trx);
      firstReply.resolve(firstWire);
      expect(await waitForBlockedInsert(sessions[0]!.pid, () => firstDone)).toBe(true);
      const result = await second.page();
      expect(firstDone).toBe(false);
      return result;
    })
    .finally(async () => {
      firstReply.resolve(firstWire);
      await firstPage.catch(() => undefined);
    });

  const failed = await firstPage;
  expect(failed.items).toHaveLength(1);
  const accepted = failed.items[0]!;
  const received = decimalId(receiveSeq(accepted));
  const saved = await archivedId(second.appId);
  expect(received).toBeGreaterThan(previousId);
  expect(received).toBeLessThan(saved);
  expect(received).toBe(nextId);
  expect(saved).toBe(nextId + 1n);
  expect(accepted.raw_payload_id).toBeNull();
  expect(await rows(app, first.appId)).toEqual([]);
  expect(first.logger.error).toHaveBeenCalledTimes(1);
  expect(first.returned[0]).toBe(firstWire);
  expect(firstWire).not.toHaveProperty('raw_payload_id');
  expect(Object.getOwnPropertyDescriptor(firstWire, 'receive_seq')).toMatchObject({
    enumerable: false,
    value: received.toString(),
  });

  expect(failed.rejected).toHaveLength(1);
  expect(decimalId(receiveSeq(failed.rejected![0]!))).toBe(received);
  expect(failed.rejected![0]).toMatchObject({ sub_order_id: rowId(7, 2), raw_payload_id: null });
  expect(failed.items.map(withoutReceiveSeq)).toStrictEqual(reference.items);
  expect(failed.rejected!.map(withoutReceiveSeq)).toStrictEqual(reference.rejected);
  expect(failed.nextCursor).toBe(reference.nextCursor);

  expect(secondPage.items).toHaveLength(1);
  expect(secondPage.rejected).toHaveLength(1);
  for (const dto of [...secondPage.items, ...secondPage.rejected!]) {
    expect(decimalId(dto.raw_payload_id)).toBe(saved);
    expect(Object.hasOwn(dto, 'receive_seq')).toBe(false);
  }
  expect(second.logger.error).not.toHaveBeenCalled();

  const sameOrder = withoutReceiveSeq(accepted);
  const earlier = { ...sameOrder, receive_seq: received.toString() };
  const later = { ...sameOrder, receive_seq: saved.toString() };
  expect(orderContentHash(earlier)).toBe(orderContentHash(later));
  expect(orderContentHash(earlier)).toBe(orderContentHash(sameOrder));
});

// 错实现：取号失败改变订单查询结果，留空值字段或对两次归档错误分别记日志。
it('[AC-B2-19c#3] 写失败时有可用序列才给号，取号和写入均失败只记一条日志', async () => {
  const allowed = jdArchive(app, async () => reply(inner(ORDERS, false)));
  // NUL 不能写进 PostgreSQL text，以实际列取值错误阻断 INSERT。
  const failed = await allowed.page(`${allowed.appId}\u0000`);
  expect(failed.items).toHaveLength(1);
  decimalId(receiveSeq(failed.items[0]!));
  expect(failed.items[0]?.raw_payload_id).toBeNull();
  expect(allowed.logger.error).toHaveBeenCalledTimes(1);

  // 错实现：只有直连分支给京东订单请求标记预取号。
  const gateSignal = new AbortController().signal;
  let upstreamSignal: AbortSignal | undefined;
  const gated = jdArchive(
    app,
    async (request) => {
      upstreamSignal = request.signal;
      return reply(inner(ORDERS, false));
    },
    { ...ctx, gateUpstream: (send) => send(gateSignal) },
  );
  const gatedPage = await gated.page(`${gated.appId}\u0000`);
  expect(upstreamSignal).toBe(gateSignal);
  expect(gatedPage.items).toHaveLength(1);
  expect(gatedPage.rejected).toHaveLength(1);
  const gatedSeq = decimalId(receiveSeq(gatedPage.items[0]!));
  expect(decimalId(receiveSeq(gatedPage.rejected![0]!))).toBe(gatedSeq);
  expect(gatedPage.items[0]?.raw_payload_id).toBeNull();
  expect(gatedPage.rejected![0]?.raw_payload_id).toBeNull();
  expect(gated.logger.error).toHaveBeenCalledTimes(1);

  expect(await sqlState(sql`SELECT nextval('app.union_raw_payloads_id_seq')`.execute(reader))).toBe(
    '42501',
  );
  const before = await lastSequenceValue();
  const wire = reply(inner(ORDERS, false));
  const denied = jdArchive(reader, async () => wire);
  const noId = await denied.page();
  expect(noId.items).toStrictEqual(failed.items.map(withoutReceiveSeq));
  expect(noId.rejected).toStrictEqual(failed.rejected?.map(withoutReceiveSeq));
  expect(noId.nextCursor).toBe(failed.nextCursor);
  expect(denied.returned[0]).toBe(wire);
  expect(receiveSeq(wire)).toBeUndefined();
  expect(wire).not.toHaveProperty('raw_payload_id');
  expect(await lastSequenceValue()).toBe(before);
  expect(await rows(app, denied.appId)).toEqual([]);
  expect(denied.logger.error).toHaveBeenCalledTimes(1);
});

// 错实现：在发请求前预取号，使先发后到的响应排到先收到的响应之前。
it('[AC-B2-19c#10] 按响应到达顺序取号，已发未收到响应的请求不推进序列', async () => {
  const before = await lastSequenceValue();
  const firstStarted = Promise.withResolvers<void>();
  const firstReply = Promise.withResolvers<UnionTransportResponse>();
  const firstWire = reply(inner(ORDERS, false));
  const first = jdArchive(app, () => {
    firstStarted.resolve();
    return firstReply.promise;
  });
  const second = jdArchive(app, async () => reply(inner(ORDERS, false)));

  const firstPage = first.page(`${first.appId}\u0000`);
  try {
    await Promise.race([firstStarted.promise, firstPage]);
    expect(await lastSequenceValue()).toBe(before);
    await second.page();
    const saved = await archivedId(second.appId);

    firstReply.resolve(firstWire);
    const failed = await firstPage;
    expect(failed.items).toHaveLength(1);
    expect(decimalId(receiveSeq(failed.items[0]!))).toBeGreaterThan(saved);
    expect(failed.items[0]?.raw_payload_id).toBeNull();
  } finally {
    firstReply.resolve(firstWire);
    await firstPage.catch(() => undefined);
  }
});

// 错实现：首条取号语句失败就放弃归档，或回退成功后仍给 DTO 接收号。
it('[AC-B2-19c#11] 取号失败后仍用身份列归档，订单结果只增加实际归档号', async () => {
  let firstQueryFailed = false;
  const db = app.withPlugin({
    transformQuery({ node }) {
      if (!firstQueryFailed) {
        firstQueryFailed = true;
        throw new Error('合成的首条归档语句失败');
      }
      return node;
    },
    async transformResult({ result }) {
      return result;
    },
  });
  const wire = reply(inner(ORDERS, false));
  const archive = jdArchive(db, async () => wire);
  const { adapter } = setupJd({ transport: async () => reply(inner(ORDERS, false)) });
  const reference = await adapter.listOrders(win, {}, { ...ctx, rowErrors: 'collect' });

  const page = await archive.page();
  expect(firstQueryFailed).toBe(true);
  const rawPayloadId = (await archivedId(archive.appId)).toString();
  expect(page).toStrictEqual({
    ...reference,
    items: reference.items.map((dto) => ({ ...dto, raw_payload_id: rawPayloadId })),
    rejected: reference.rejected?.map((dto) => ({ ...dto, raw_payload_id: rawPayloadId })),
  });
  for (const dto of [...page.items, ...page.rejected!]) {
    expect(Object.hasOwn(dto, 'receive_seq')).toBe(false);
  }
  expect(archive.returned[0]).toBe(wire);
  expect(archive.logger.error.mock.calls.length).toBeLessThanOrEqual(1);
});

async function expectIdentityInsert(
  platform: string,
  kind: string,
  response: UnionTransportResponse,
  invoke: (transport: UnionTransport, appId: string) => Promise<unknown>,
) {
  const before = await lastSequenceValue();
  expect(before).toBeTypeOf('bigint');
  const expectedId = before! + 1n;
  const fixture = harness(app);
  const transport = createArchivingTransport(async () => response, fixture);
  await invoke(transport, fixture.appId);
  expect(await rows(app, fixture.appId)).toMatchObject([{ id: expectedId, kind, platform }]);
  expect(await lastSequenceValue()).toBe(expectedId);
  expect(receiveSeq(response)).toBeUndefined();
  expect(fixture.logger.error).not.toHaveBeenCalled();

  // Bind 拒绝 NUL 后，身份列默认值还未执行。若请求预取了号，序列会在这里多走一格。
  const bad = harness(app);
  const failedResponse = {
    status: response.status,
    headers: response.headers,
    body: response.body,
  };
  const failedTransport = createArchivingTransport(async () => failedResponse, bad);
  await invoke(failedTransport, `${bad.appId}\u0000`);
  expect(await lastSequenceValue()).toBe(expectedId);
  expect(receiveSeq(failedResponse)).toBeUndefined();
  expect(bad.logger.error).toHaveBeenCalledTimes(1);
}

// 错实现：先改写再取号，或把预取号扩到其他平台、京东非订单调用。
it('[AC-B2-19c#5] 京东订单改写正文前已取号，其余请求只消耗身份列的号', async () => {
  const seed = jdArchive(app, async () => reply(inner(ORDERS, false)));
  await seed.page();
  const before = await archivedId(seed.appId);
  const order = jdArchive(app, async () => reply(inner(ORDERS, false)));
  let atRewrite: bigint | null | undefined;
  const page = await order.page(order.appId, async (body) => {
    atRewrite = await lastSequenceValue();
    return body;
  });
  expect(atRewrite).toBe(before + 1n);
  expect(await archivedId(order.appId)).toBe(atRewrite);
  expect(decimalId(page.items[0]?.raw_payload_id)).toBe(atRewrite);

  const pddWire = pddReply(envelope('increment', sourceRow('increment')));
  await expectIdentityInsert('pdd', 'order', pddWire, (transport, appId) =>
    pdd(transport).listOrders(pddWin, {}, { ...pddCtx, appId }),
  );

  const taobaoWire = { status: 200, headers: {}, body: detailBody([detailRow()]) };
  await expectIdentityInsert('taobao', 'query', taobaoWire, (transport, appId) =>
    setupTaobao({ transport }).adapter.getItem(taobaoRef, { ...taobaoCtx, appId }),
  );

  await expectIdentityInsert('taobao', 'order', dataokeReply(pageData([])), (transport, appId) => {
    const { client } = setupDataoke({ transport });
    const { adapter } = setupTaobaoOrders(undefined, { overrides: { orderSource: client } });
    return adapter.listOrders(taobaoWin, {}, { ...taobaoCtx, appId });
  });

  await expectIdentityInsert('jd', 'query', jdGoodsReply([]), (transport, appId) =>
    setupJd({ transport }).adapter.searchItems({ keyword: '合成商品' }, { ...ctx, appId }),
  );
});
