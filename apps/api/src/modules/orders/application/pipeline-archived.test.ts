// B2-19a 源码旁单元测试：日跑从旧归档重映射来的 DTO（ctx.archived）在锁内重核；内容没变的同步报文推进归档号。
// 不连库：脚本化驱动按语句回行，对 orders 的 UPDATE 照 SQL 的条件改内存里的那一行。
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
import { orderContentHash } from '../domain/content-hash.ts';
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
/** 归档 7 的入档时刻。 */
const FETCHED = '2026-11-02T02:00:00.000Z';

interface Refused {
  readonly raw_payload_id: bigint | null;
  readonly detected_at: Date;
}

interface Rows {
  readonly key?: readonly unknown[];
  readonly order?: Omit<typeof stored, 'raw_payload_id'> & { raw_payload_id: bigint | null };
  /** 该单 open 的 ILLEGAL_TRANSITION（同键至多一条）。 */
  readonly refused?: Refused;
}

function scriptedDb(rows: Rows) {
  const sqls: string[] = [];
  const orderWrites: { sql: string; parameters: readonly unknown[] }[] = [];
  let row = rows.order ?? stored;
  /** 锁内重核的查询：按 SQL 里写了的比较逐条求值（少写一条就少认一种）。 */
  const matches = (sql: string, parameters: readonly unknown[], refused: Refused): boolean => {
    const id = parameters.find((value) => typeof value === 'bigint');
    const time = parameters.find((value) => value instanceof Date);
    const newerId =
      sql.includes('"raw_payload_id" > ') &&
      id !== undefined &&
      refused.raw_payload_id !== null &&
      refused.raw_payload_id > id;
    const later =
      sql.includes('"detected_at" > ') &&
      time !== undefined &&
      refused.detected_at.getTime() > time.getTime();
    return newerId || later;
  };
  const answer = (sql: string, parameters: readonly unknown[]): readonly unknown[] => {
    if (sql.includes('"app"."order_keys"')) return rows.key ?? [key];
    if (sql.startsWith('select "id" from "app"."order_sync_pending"')) {
      // 锁内重核的查询带两种原因（or）；解决 ORDER_ROW_INVALID 前的查询只有一种，这里恒有一条 open。
      if (!sql.includes(' or ')) return [{ id: 1n }];
      return rows.refused !== undefined && matches(sql, parameters, rows.refused)
        ? [{ id: 1n }]
        : [];
    }
    if (sql.startsWith('update "app"."orders"')) {
      orderWrites.push({ sql, parameters });
      const id = parameters.find((value) => typeof value === 'bigint');
      if (id !== undefined) row = { ...row, raw_payload_id: id };
      return [];
    }
    return sql.startsWith('select') && sql.includes('"app"."orders"') ? [row] : [];
  };
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: {
          sql: string;
          parameters: readonly unknown[];
        }): Promise<QueryResult<R>> {
          sqls.push(compiled.sql);
          return Promise.resolve({ rows: answer(compiled.sql, compiled.parameters) as R[] });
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
  return { db, sqls, orderWrites, row: () => row };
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

async function process(
  rows: Rows,
  archived: boolean,
  incoming: UnionOrder = order,
  scripted = scriptedDb(rows),
) {
  const { db, sqls, orderWrites } = scripted;
  const apply = vi.fn<NonNullable<OrderPipelineDeps['updateStep']>['apply']>(() =>
    Promise.resolve({ kind: 'updated', order_id: key.order_id }),
  );
  const find = vi.fn(() => Promise.resolve([]));
  const ctx: OrderPipelineContext = {
    app_id: 'unit-app',
    platform: incoming.platform as OrderPipelineContext['platform'],
    union_account_id: 'unit-account',
    query_kind: 'increment',
    scene: '-',
    window_start: NOW,
    window_end: NOW,
    requestId: 'unit-request',
    ...(archived ? { archived: { raw_payload_id: '7', fetched_at: FETCHED } } : {}),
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
  const result = await pipeline.process(incoming, ctx);
  const writes = sqls.filter((sql) => !sql.startsWith('select'));
  return { result, apply, find, writes, orderWrites };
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
  ['之后有被拒收的报文', { refused: { raw_payload_id: 8n, detected_at: at(FETCHED) } }],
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

/** 归档 6（拒）→ 7（收）→ 8（拒）：8 并进 6 那条 open 记录，归档号仍是 6，只刷新 detected_at。 */
const FIRST_REFUSED = { raw_payload_id: 6n, detected_at: at('2026-11-01T02:00:00.000Z') };
const MERGED = { raw_payload_id: 6n, detected_at: at('2026-11-02T02:00:00.001Z') };

// 错实现：只比归档号 → 前两例红（8 的拒收认不出，旧归档照样结算）；只看有没有 open → 后两例红；detected_at 用 >= → #25 红。
// 改成只比 detected_at → 上面「之后有被拒收的报文」红；入档时刻取此刻的时钟 → jd-archived-orders.test.ts #17、#18 红。
it.each<[string, Refused, 'stale' | 'updated']>([
  ['拒 → 收 → 拒（合并）：不处理', MERGED, 'stale'],
  ['拒（报文未归档）→ 收 → 拒（合并）：不处理', { ...MERGED, raw_payload_id: null }, 'stale'],
  ['拒 → 收：照常处理', FIRST_REFUSED, 'updated'],
  ['detected_at 等于入档时刻：照常处理', { ...MERGED, detected_at: at(FETCHED) }, 'updated'],
])(
  '[AC-B2-19a-UNIT#24] 旧归档遇到 open 的 ILLEGAL_TRANSITION——%s',
  async (_name, refused, kind) => {
    const { result, apply, writes } = await process({ refused }, true);
    expect(result).toMatchObject({ kind });
    expect(apply).toHaveBeenCalledTimes(kind === 'updated' ? 1 : 0);
    expect(writes).toEqual([]);
  },
);

// 错实现：两个比较与别的原因并列（括号错位）：别的原因的旧待处理也会挡住补拉。
it('[AC-B2-19a-UNIT#25] 重核的条件：ORDER_ROW_INVALID，或 ILLEGAL_TRANSITION 且（归档号更大或 detected_at 更晚）', async () => {
  const scripted = scriptedDb({});
  await process({}, true, order, scripted);
  const sql = scripted.sqls.find((text) => text.includes('"detected_at" > '));
  expect(sql?.replaceAll(/\$\d+/g, '?')).toContain(
    'and ("reason" = ? or ("reason" = ? and ("raw_payload_id" > ? or "detected_at" > ?)))',
  );
});

/** 内容相同、只换了归档号的同步报文；未到 payMonth 所以结算字段都空。 */
const unsettled: UnionOrder = {
  ...order,
  settle_commission_fen: null,
  settled_at: null,
  raw_payload_id: '8',
};
const sameContent = { ...stored, content_hash: orderContentHash(unsettled) };

// 错实现：unchanged 不推进 → 归档号停在 7，补拉按旧 payMonth 结算；顺手改 row_version / updated_at、WHERE 不核旧号与状态。
it('[AC-B2-19a-UNIT#26] 京东 17、RECEIVED、内容没变：只把归档号推进到这页，旧归档随后不再处理', async () => {
  const scripted = scriptedDb({ order: sameContent });
  const synced = await process({}, false, unsettled, scripted);
  expect(synced.result).toEqual({ kind: 'unchanged', order_id: key.order_id });
  expect(synced.apply).not.toHaveBeenCalled();
  expect(synced.orderWrites).toEqual([
    {
      sql:
        'update "app"."orders" set "raw_payload_id" = $1 where "order_id" = $2 and "attr_at" = $3' +
        ' and "app_id" = $4 and "platform_status" = $5 and "raw_payload_id" < $6',
      parameters: [8n, key.order_id, key.attr_at, key.app_id, 'RECEIVED', 8n],
    },
  ]);
  // 除归档号外整行不动；历史、结算记录都不写。
  expect(scripted.row()).toEqual({ ...sameContent, raw_payload_id: 8n });
  expect(synced.writes.filter((sql) => !sql.includes('"order_sync_pending"'))).toHaveLength(1);
  const late = await process({}, true, order, scripted);
  expect(late.result).toEqual({ kind: 'stale', order_id: key.order_id });
  expect(late.apply).not.toHaveBeenCalled();
});

type Stored = NonNullable<Rows['order']>;

// 错实现：不限平台 / 码 / 状态 → 前几例红；不比新旧号（回退、同号也写）、补拉自己也推进、没归档号时乱写 → 后几例红。
it.each<[string, Partial<UnionOrder>, Partial<Stored>, boolean]>([
  ['拼多多', { platform: 'pdd' }, { platform: 'pdd' }, false],
  ['淘宝', { platform: 'taobao' }, { platform: 'taobao' }, false],
  ['京东 16', { raw_status: '16' }, {}, false],
  ['京东没有码', { raw_status: null }, {}, false],
  ['库内 PAID', {}, { platform_status: 'PAID' }, false],
  ['库内 SETTLED', {}, { platform_status: 'SETTLED' }, false],
  ['库内 INVALID', {}, { platform_status: 'INVALID' }, false],
  ['旧号', { raw_payload_id: '6' }, {}, false],
  ['位数更少的旧号', { raw_payload_id: '9' }, { raw_payload_id: 10n }, false],
  ['同号', { raw_payload_id: '7' }, {}, false],
  ['报文没有归档', { raw_payload_id: null }, {}, false],
  ['订单没有归档号', {}, { raw_payload_id: null }, false],
  ['补拉自己', { raw_payload_id: '8' }, {}, true],
])(
  '[AC-B2-19a-UNIT#27] 内容没变而不该推进（%s）：unchanged，orders 一列不写',
  async (_name, report, row, archived) => {
    const incoming: UnionOrder = { ...unsettled, ...report };
    const scripted = scriptedDb({
      order: { ...stored, ...row, content_hash: orderContentHash(incoming) },
    });
    const { result, apply, orderWrites } = await process({}, archived, incoming, scripted);
    expect(result).toEqual({ kind: 'unchanged', order_id: key.order_id });
    expect(apply).not.toHaveBeenCalled();
    expect(orderWrites).toEqual([]);
  },
);
