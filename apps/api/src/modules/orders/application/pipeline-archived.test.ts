// B2-19a 源码旁单元测试：日跑从旧归档重映射来的 DTO（ctx.archived）在锁内重核。不连库：脚本化驱动按语句回行。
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
import { FixedClock } from '../../platform/index.ts';
import type { UnionOrder } from '../../union/index.ts';
import { createOrderPipeline } from './pipeline-port.ts';
import type { OrderPipelineContext, OrderPipelineDeps } from './pipeline-types.ts';

const NOW = '2026-11-21T02:00:00.000Z';
const at = (iso: string) => new FixedClock(iso).now();
const key = { order_id: 'unit-order-id', app_id: 'unit-app', attr_at: at(NOW) };
const stored = {
  ...key,
  platform: 'jd',
  sub_order_id: '9001',
  platform_status: 'RECEIVED',
  raw_payload_id: 7n,
  content_hash: 'old',
  platform_modified_at: null,
};

interface Rows {
  readonly key?: readonly unknown[];
  readonly order?: unknown;
  /** 锁内重核查到之后被拒收的报文。 */
  readonly refused?: boolean;
}

function scriptedDb(rows: Rows) {
  const sqls: string[] = [];
  const answer = (sql: string): readonly unknown[] => {
    if (sql.includes('"app"."order_keys"')) return rows.key ?? [key];
    if (sql.startsWith('select "id" from "app"."order_sync_pending"')) {
      // 锁内重核的查询带两种原因（or）；解决 ORDER_ROW_INVALID 前的查询只有一种，这里恒有一条 open。
      return !sql.includes(' or ') || rows.refused === true ? [{ id: 1n }] : [];
    }
    return sql.startsWith('select') && sql.includes('"app"."orders"') ? [rows.order ?? stored] : [];
  };
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: { sql: string }): Promise<QueryResult<R>> {
          sqls.push(compiled.sql);
          return Promise.resolve({ rows: answer(compiled.sql) as R[] });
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
  return { db, sqls };
}

const order: UnionOrder = {
  platform: 'jd',
  order_id: '8001',
  sub_order_id: '9001',
  raw_status: '17',
  paid_fen: 4410n,
  commission_fen: 789n,
  est_commission_fen: 789n,
  settle_commission_fen: 789n,
  settled_at: at('2026-11-19T16:00:00.000Z'),
  raw_payload_id: '7',
};

async function process(rows: Rows, archived: boolean) {
  const { db, sqls } = scriptedDb(rows);
  const apply = vi.fn<NonNullable<OrderPipelineDeps['updateStep']>['apply']>(() =>
    Promise.resolve({ kind: 'updated', order_id: key.order_id }),
  );
  const find = vi.fn(() => Promise.resolve([]));
  const ctx: OrderPipelineContext = {
    app_id: 'unit-app',
    platform: 'jd',
    union_account_id: 'unit-account',
    query_kind: 'increment',
    scene: '-',
    window_start: NOW,
    window_end: NOW,
    requestId: 'unit-request',
    ...(archived ? { archived: { raw_payload_id: '7' } } : {}),
  };
  const pipeline = createOrderPipeline({
    db,
    clock: new FixedClock(NOW),
    statusMaps: () => ({ platform: 'jd', entries: new Map() }),
    pids: { find },
    accounts: { syncStartAt: () => Promise.resolve(null) },
    users: { findByAttrCode: () => Promise.resolve(null) },
    bindings: { findByRelation: () => Promise.resolve([]) },
    rebate: { onImported: () => Promise.resolve() },
    updateStep: { apply },
  });
  const result = await pipeline.process(order, ctx);
  return { result, apply, find, writes: sqls.filter((sql) => !sql.startsWith('select')) };
}

it('[AC-B2-19a-UNIT#9] 归档仍是这张单最后的报文 → 走更新步，但不解决 ORDER_ROW_INVALID（不是新的好行）', async () => {
  const archived = await process({}, true);
  expect(archived.result).toMatchObject({ kind: 'updated' });
  expect(archived.apply).toHaveBeenCalledTimes(1);
  expect(archived.writes).toEqual([]);
  // 对照：同一 DTO 作为同步报文会去解决。
  const synced = await process({}, false);
  expect(synced.writes).toHaveLength(1);
  expect(synced.writes[0]).toContain('order_sync_pending');
});

// 错实现：只在列候选时核对、锁内不重核：旧归档把新报文的金额或失效盖回去。
it.each<[string, Rows]>([
  ['已有新报文', { order: { ...stored, raw_payload_id: 8n } }],
  ['报文没有归档', { order: { ...stored, raw_payload_id: null } }],
  ['已失效', { order: { ...stored, platform_status: 'INVALID' } }],
  ['已结算', { order: { ...stored, platform_status: 'SETTLED' } }],
  ['之后有被拒收的报文', { refused: true }],
])('[AC-B2-19a-UNIT#10] 锁内重核不过（%s）→ stale，不走更新步、不写库', async (_name, rows) => {
  const { result, apply, writes } = await process(rows, true);
  expect(result).toEqual({ kind: 'stale', order_id: key.order_id });
  expect(apply).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});

it('[AC-B2-19a-UNIT#11] 没有订单键：旧归档不建新单', async () => {
  const { result, find, writes } = await process({ key: [] }, true);
  expect(result).toEqual({ kind: 'stale' });
  expect(find).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});
