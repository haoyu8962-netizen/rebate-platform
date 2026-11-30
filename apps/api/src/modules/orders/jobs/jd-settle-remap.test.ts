// B2-19a 源码旁单元测试：日跑补拉的翻页、单张失败与投递（不连库：候选由脚本化驱动回行）。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import { FixedClock, type JobQueue, type ReceivedJob } from '../../platform/index.ts';
import type { JdArchivedOrder, JdArchivedOrderRef, UnionOrder } from '../../union/index.ts';
import type { OrderPipelinePort } from '../application/pipeline-types.ts';
import type { SyncAccount } from '../application/sync-ports.ts';
import { createJdSettleRemapDispatch, handleJdSettleRemap } from './jd-settle-remap.ts';

const NOW = '2026-11-21T02:00:00.000Z';
const FETCHED = new FixedClock('2026-11-02T02:00:00.000Z').now();

interface Candidate {
  readonly order_id: string;
  readonly sub_order_id: string;
  readonly raw_payload_id: bigint | null;
}

const candidates = (count: number, from = 0): Candidate[] =>
  Array.from({ length: count }, (_, i) => ({
    order_id: `order-${String(from + i).padStart(4, '0')}`,
    sub_order_id: `sub-${String(from + i)}`,
    raw_payload_id: BigInt(from + i + 1),
  }));

function candidateDb(pages: readonly (readonly Candidate[])[]) {
  const queue = [...pages];
  const asked: (readonly unknown[])[] = [];
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: { parameters: readonly unknown[] }): Promise<QueryResult<R>> {
          asked.push(compiled.parameters);
          return Promise.resolve({ rows: (queue.shift() ?? []) as R[] });
        },
        streamQuery() {
          throw new Error('not used');
        },
      });
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new ScriptedDriver(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return { db, asked };
}

const job = (payload: ReceivedJob['payload']): ReceivedJob => ({
  id: 'unit-job',
  queue: 'order-sync',
  name: 'jd_settle_remap',
  payload,
  attempt: 1,
});
const PAYLOAD = { app_id: 'unit-app', union_account_id: 'unit-account' };

function dto(ref: JdArchivedOrderRef, settled: boolean): UnionOrder {
  const now = new FixedClock(NOW).now();
  return {
    platform: 'jd',
    order_id: 'unit-order',
    sub_order_id: ref.subOrderId,
    raw_status: '17',
    paid_fen: 100n,
    commission_fen: 10n,
    settle_commission_fen: settled ? 10n : null,
    settled_at: settled ? now : null,
    raw_payload_id: ref.rawPayloadId,
  };
}

async function remap(
  pages: readonly (readonly Candidate[])[],
  read: (ref: JdArchivedOrderRef) => Promise<JdArchivedOrder>,
) {
  const { db, asked } = candidateDb(pages);
  const process = vi.fn<OrderPipelinePort['process']>(() => Promise.resolve());
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const failure = await handleJdSettleRemap(job(PAYLOAD), {
    db,
    clock: new FixedClock(NOW),
    logger,
    pipeline: { process },
    archived: { read },
  }).then(
    () => null,
    (error: unknown) => String(error),
  );
  return { asked, process, logger, failure };
}

it('[AC-B2-19a-UNIT#12] 整页就翻下一页，翻到不满一页为止；送流水线的上下文带归档 id 与任务的账号', async () => {
  const first = candidates(500);
  const second = candidates(1, 500);
  const { asked, process, failure } = await remap([first, second], (ref) =>
    Promise.resolve({ kind: 'order', order: dto(ref, true), fetchedAt: FETCHED }),
  );
  expect(failure).toBeNull();
  expect(process).toHaveBeenCalledTimes(501);
  expect(asked).toHaveLength(2);
  expect(asked[0]).not.toContain('order-0499');
  expect(asked[1]).toContain('order-0499');
  expect(process.mock.calls[500]?.[1]).toMatchObject({
    ...PAYLOAD,
    platform: 'jd',
    archived: { raw_payload_id: '501', fetched_at: FETCHED.toISOString() },
  });
});

// 错实现：未到 payMonth 的单也拿旧归档去走更新（配置或映射变过时会改写订单）。
it('[AC-B2-19a-UNIT#13] 重映射后仍未到已结算的不送流水线，也不告警', async () => {
  const { process, logger, failure } = await remap([candidates(1)], (ref) =>
    Promise.resolve({ kind: 'order', order: dto(ref, false), fetchedAt: FETCHED }),
  );
  expect(failure).toBeNull();
  expect(process).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();
});

// 错实现：一单抛错整批停；吞掉错误不让队列重试；错误原文（可能带单号）进日志。
it('[AC-B2-19a-UNIT#14] 一单抛错：其余照跑，最后任务失败；日志只带错误名', async () => {
  const { process, logger, failure } = await remap([candidates(2)], (ref) =>
    ref.subOrderId === 'sub-0'
      ? Promise.reject(new Error('unit failure of sub-0'))
      : Promise.resolve({ kind: 'order', order: dto(ref, true), fetchedAt: FETCHED }),
  );
  expect(failure).toContain('JD_SETTLE_REMAP_FAILED: 1 orders');
  expect(process).toHaveBeenCalledTimes(1);
  expect(logger.error).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain('sub-0');
});

it.each([{}, { app_id: 'unit-app' }, { app_id: '', union_account_id: 'a' }])(
  '[AC-B2-19a-UNIT#15] 任务 payload 缺字段（%j）→ 失败，不列候选',
  async (payload) => {
    const { db, asked } = candidateDb([]);
    await expect(
      handleJdSettleRemap(job(payload), {
        db,
        clock: new FixedClock(NOW),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        pipeline: { process: vi.fn<OrderPipelinePort['process']>() },
        archived: { read: vi.fn<(ref: JdArchivedOrderRef) => Promise<JdArchivedOrder>>() },
      }),
    ).rejects.toThrow(/invalid/);
    expect(asked).toEqual([]);
  },
);

// 错实现：投递失败也记成已投（当天漏掉）；已投的账号重复投；给别的平台的循环也投；当日投完仍每轮查库。
it('[AC-B2-19a-UNIT#16] 投递：失败的账号下一轮再投，已投的当天不重投、不再查库；次日（+08:00）再投；别的平台的轮不投', async () => {
  const clock = new FixedClock(NOW);
  const account = (id: string, platform: SyncAccount['platform'] = 'jd'): SyncAccount => ({
    app_id: 'unit-app',
    platform,
    union_account_id: id,
    sync_start_at: null,
  });
  const send = vi.fn<JobQueue['send']>(async () => 'unit');
  send.mockResolvedValueOnce('unit').mockRejectedValueOnce(new Error('unit: queue down'));
  const listEnabledAccounts = vi.fn(() =>
    Promise.resolve([account('a'), account('p', 'pdd'), account('b')]),
  );
  const dispatch = createJdSettleRemapDispatch({
    clock,
    queue: { send },
    access: { listEnabledAccounts },
  });
  const sent = () => send.mock.calls.map(([, , payload]) => payload['union_account_id']);
  await dispatch('pdd');
  expect(listEnabledAccounts).not.toHaveBeenCalled();
  await expect(dispatch('jd')).rejects.toThrow('queue down');
  expect(sent()).toEqual(['a', 'b']);
  await dispatch('jd');
  expect(sent()).toEqual(['a', 'b', 'b']);
  // 北京当日 23:59:59.999 仍不投，次日 00:00 再投。
  clock.set('2026-11-21T15:59:59.999Z');
  await dispatch('jd');
  expect(listEnabledAccounts).toHaveBeenCalledTimes(2);
  clock.set('2026-11-21T16:00:00.000Z');
  await dispatch('jd');
  expect(sent()).toEqual(['a', 'b', 'b', 'a', 'b']);
});

/** 排他队列：同键任务还没完就返回 null，不入队（platform/queue 第 4 节）。 */
function exclusiveQueue() {
  const held = new Set<string>();
  const accepted: string[] = [];
  const send = vi.fn<JobQueue['send']>(async (_queue, _name, _payload, options) => {
    const { singletonKey = '' } = options;
    if (held.has(singletonKey)) return null;
    held.add(singletonKey);
    accepted.push(singletonKey);
    return 'unit';
  });
  return { send, accepted, finish: (singletonKey: string) => held.delete(singletonKey) };
}

const dispatcher = (clock: FixedClock, send: JobQueue['send']) =>
  createJdSettleRemapDispatch({
    clock,
    queue: { send },
    access: {
      listEnabledAccounts: () =>
        Promise.resolve([
          { ...PAYLOAD, platform: 'jd' as const, sync_start_at: null },
          { ...PAYLOAD, union_account_id: 'other', platform: 'jd' as const, sync_start_at: null },
        ]),
    },
  });

// 错实现：键不带会计日（前一天的任务还在，当天返回 null 却记成已投，漏一天）→ 次日没有新任务；键按 UTC 日 → 北京 00:00
// 仍是同一个键；键少了账号 → 第二个账号被挡；键带时刻 → 同一天重启后又投。
it('[AC-B2-19a-UNIT#28] 昨天的任务还没跑完，北京次日 00:00 起照投当天的；各账号各一个', async () => {
  const clock = new FixedClock('2026-11-28T15:59:59.999Z');
  const { send, accepted } = exclusiveQueue();
  const dispatch = dispatcher(clock, send);
  await dispatch('jd');
  expect(accepted).toHaveLength(2);
  clock.set('2026-11-28T16:00:00.000Z');
  await dispatch('jd');
  expect(accepted).toEqual([
    'jd-settle-remap:unit-app:unit-account:2026-11-28',
    'jd-settle-remap:unit-app:other:2026-11-28',
    'jd-settle-remap:unit-app:unit-account:2026-11-29',
    'jd-settle-remap:unit-app:other:2026-11-29',
  ]);
});

// 错实现：返回 null 当没投成，每轮重投重查。
it('[AC-B2-19a-UNIT#29] 同一会计日 send 返回 null（重启后同日任务还在）：记已投，当天不再投；次日照投', async () => {
  const clock = new FixedClock('2026-11-29T02:00:00.000Z');
  const { send, accepted, finish } = exclusiveQueue();
  await dispatcher(clock, send)('jd');
  const restarted = dispatcher(clock, send);
  await restarted('jd');
  expect(send).toHaveBeenCalledTimes(4);
  expect(accepted).toHaveLength(2);
  // 同日的任务跑完、键放开后也不再投。
  for (const singletonKey of accepted) finish(singletonKey);
  clock.set('2026-11-29T15:59:59.999Z');
  await restarted('jd');
  expect(send).toHaveBeenCalledTimes(4);
  clock.set('2026-11-29T16:00:00.000Z');
  await restarted('jd');
  expect(accepted.slice(2)).toEqual([
    'jd-settle-remap:unit-app:unit-account:2026-11-30',
    'jd-settle-remap:unit-app:other:2026-11-30',
  ]);
});
